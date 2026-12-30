// EQ Log Forge shared raid pages: one storage account and one Flex Consumption function app (Server/).
// Deployed by hand with the az CLI (README.md, "Shared raid pages"); .github/workflows/deploy-raids.yml deploys only the code:
//   az group create -n eqlogforge-raids -l centralus
//   az deployment group create -g eqlogforge-raids -f infra/main.bicep -p createCodeHash=<SHA-256 of the guild code>
// Pass createCodeHash every time: this template sets all of the app's settings, so leaving it out switches creating off.
// The names below are also in WebForge/wwwroot/raid-config.js and the raid pages' Content-Security-Policy; change all
// of them together.

@description('Azure region; it must offer the Flex Consumption plan (az functionapp list-flexconsumption-locations).')
param location string = 'centralus'

@description('Function app name: the API is https://<appName>.azurewebsites.net/api.')
param appName string = 'eqlogforge-raids'

@description('Storage account name (3-24 lowercase letters and digits, unique across Azure).')
param storageName string = 'eqlogforgeraids'

@description('The site the raid pages are served from; only it may call the API and upload to storage.')
param pagesOrigin string = 'https://halcyon-conclave-reborn.github.io'

@description('Most instances the app may scale out to. Each one runs one request, or one merge, at a time.')
param maximumInstanceCount int = 40

@description('SHA-256 of the guild code that starting a raid page needs, as lowercase hex. Empty: no one can start one.')
@secure()
param createCodeHash string = ''

@description('Send logs to Application Insights (capped at dailyCapGb a day).')
param monitoring bool = true
param dailyCapGb string = '0.1'

var blobRoles = {
  // Includes generateUserDelegationKey, which the app needs to hand out upload links without account keys.
  contributor: 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'
}
var queueContributor = '974c5e8b-45b9-4653-ba55-5f855dd0fb88'
var tableContributor = '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3'
var metricsPublisher = '3913510d-42f4-4e42-8a64-420c390055eb'

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: storageName
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    accessTier: 'Hot'
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
    // Results are public, one file at a time, at links no one can guess; nothing can be listed.
    allowBlobPublicAccess: true
    // No account keys: the app signs in with its managed identity and hands out user-delegation SAS links.
    allowSharedKeyAccess: false
    defaultToOAuthAuthentication: true
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {
    cors: {
      corsRules: [
        {
          allowedOrigins: [ pagesOrigin ]
          allowedMethods: [ 'GET', 'HEAD', 'PUT', 'OPTIONS' ]
          allowedHeaders: [ 'content-type', 'x-ms-blob-type', 'x-ms-version', 'x-ms-client-request-id' ]
          exposedHeaders: [ 'content-length', 'content-type', 'etag' ]
          maxAgeInSeconds: 3600
        }
      ]
    }
  }
}

// incoming/ holds uploads until the job re-filters them into clean/; results/ holds each raid's latest merge.
resource clips 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'clips'
  properties: { publicAccess: 'None' }
}

resource results 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'results'
  properties: { publicAccess: 'Blob' }
}

resource deployments 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'deployments'
  properties: { publicAccess: 'None' }
}

resource queueService 'Microsoft.Storage/storageAccounts/queueServices@2023-05-01' = {
  parent: storage
  name: 'default'
}

resource rebuildQueue 'Microsoft.Storage/storageAccounts/queueServices/queues@2023-05-01' = {
  parent: queueService
  name: 'rebuild'
}

resource tableService 'Microsoft.Storage/storageAccounts/tableServices@2023-05-01' = {
  parent: storage
  name: 'default'
}

resource tables 'Microsoft.Storage/storageAccounts/tableServices/tables@2023-05-01' = [for name in [ 'raids', 'uploads', 'limits' ]: {
  parent: tableService
  name: name
}]

// Uploads that were never confirmed are removed after a day.
resource lifecycle 'Microsoft.Storage/storageAccounts/managementPolicies@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {
    policy: {
      rules: [
        {
          name: 'unconfirmed-uploads'
          enabled: true
          type: 'Lifecycle'
          definition: {
            filters: { blobTypes: [ 'blockBlob' ], prefixMatch: [ 'clips/incoming/' ] }
            actions: { baseBlob: { delete: { daysAfterModificationGreaterThan: 1 } } }
          }
        }
      ]
    }
  }
}

resource workspace 'Microsoft.OperationalInsights/workspaces@2023-09-01' = if (monitoring) {
  name: '${appName}-logs'
  location: location
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
    workspaceCapping: { dailyQuotaGb: json(dailyCapGb) }
  }
}

resource insights 'Microsoft.Insights/components@2020-02-02' = if (monitoring) {
  name: '${appName}-insights'
  location: location
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: workspace!.id
    DisableLocalAuth: true
  }
}

resource plan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: '${appName}-plan'
  location: location
  kind: 'functionapp'
  sku: { name: 'FC1', tier: 'FlexConsumption' }
  properties: { reserved: true }
}

resource app 'Microsoft.Web/sites@2024-04-01' = {
  name: appName
  location: location
  kind: 'functionapp,linux'
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    siteConfig: {
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      cors: { allowedOrigins: [ pagesOrigin ], supportCredentials: false }
    }
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${storage.properties.primaryEndpoints.blob}${deployments.name}'
          authentication: { type: 'SystemAssignedIdentity' }
        }
      }
      scaleAndConcurrency: {
        maximumInstanceCount: maximumInstanceCount
        // 2 GB: a long raid's merge holds every log's events in memory.
        instanceMemoryMB: 2048
        // One request per instance; merges run in the queue job, one per instance as well (host.json batchSize 1).
        triggers: { http: { perInstanceConcurrency: 1 } }
      }
      runtime: { name: 'dotnet-isolated', version: '10.0' }
    }
  }
}

// No publishing passwords: code goes out with Azure sign-ins (the deploy workflow's OIDC identity, or az as an admin).
resource scmBasicAuth 'Microsoft.Web/sites/basicPublishingCredentialsPolicies@2024-04-01' = {
  parent: app
  name: 'scm'
  properties: { allow: false }
}

resource ftpBasicAuth 'Microsoft.Web/sites/basicPublishingCredentialsPolicies@2024-04-01' = {
  parent: app
  name: 'ftp'
  properties: { allow: false }
}

resource settings 'Microsoft.Web/sites/config@2024-04-01' = {
  parent: app
  name: 'appsettings'
  properties: union({
    AzureWebJobsStorage__accountName: storage.name
    AzureWebJobsStorage__credential: 'managedidentity'
    RaidPagesOrigins: pagesOrigin
    RaidCreateCodeHash: createCodeHash
  }, monitoring ? {
    APPLICATIONINSIGHTS_CONNECTION_STRING: insights!.properties.ConnectionString
    APPLICATIONINSIGHTS_AUTHENTICATION_STRING: 'Authorization=AAD'
  } : {})
}

resource blobAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage
  name: guid(storage.id, app.id, blobRoles.contributor)
  properties: {
    principalId: app.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', blobRoles.contributor)
  }
}

resource queueAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage
  name: guid(storage.id, app.id, queueContributor)
  properties: {
    principalId: app.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', queueContributor)
  }
}

resource tableAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: storage
  name: guid(storage.id, app.id, tableContributor)
  properties: {
    principalId: app.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', tableContributor)
  }
}

resource insightsAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (monitoring) {
  scope: insights
  name: guid(insights.id, app.id, metricsPublisher)
  properties: {
    principalId: app.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', metricsPublisher)
  }
}

output api string = 'https://${app.properties.defaultHostName}/api'
output storage string = 'https://${storage.name}.blob.${environment().suffixes.storage}'
output appName string = app.name
