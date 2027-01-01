using Azure;
using Azure.Data.Tables;
using Azure.Identity;
using Azure.Storage.Blobs;
using Azure.Storage.Blobs.Models;
using Azure.Storage.Queues;
using Azure.Storage.Sas;
using Microsoft.Extensions.Configuration;

namespace ForgeServer;

// The one storage account: private clips, public-read results, the rebuild queue and three tables. In Azure the app signs
// in with its managed identity (AzureWebJobsStorage__accountName) and hands out user-delegation upload links; locally
// it uses a connection string (Azurite) and account-key links, and creates what Bicep would.
public sealed class Storage
{
    public const string ClipsContainer = "clips", ResultsContainer = "results", RebuildQueue = "rebuild";
    public static readonly TimeSpan UploadWindow = TimeSpan.FromMinutes(15);

    private readonly TableServiceClient tables;
    private readonly bool local;
    private readonly string[] origins;
    private readonly Lazy<Task> prepared;
    private readonly SemaphoreSlim keyLock = new(1, 1);
    private UserDelegationKey? key;

    public BlobServiceClient Blobs { get; }
    public BlobContainerClient Clips { get; }
    public BlobContainerClient Results { get; }
    public QueueClient Queue { get; }
    public TableClient Raids { get; }
    public TableClient Uploads { get; }
    public TableClient Limits { get; }

    public Storage(IConfiguration config)
    {
        var connection = config["AzureWebJobsStorage"];
        origins = (config["RaidPagesOrigins"] ?? "*").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (!string.IsNullOrEmpty(connection))
        {
            local = true;
            Blobs = new BlobServiceClient(connection);
            Queue = new QueueClient(connection, RebuildQueue);
            tables = new TableServiceClient(connection);
        }
        else
        {
            // App settings named AzureWebJobsStorage__accountName arrive as AzureWebJobsStorage:accountName.
            var account = config["AzureWebJobsStorage:accountName"]
                ?? throw new InvalidOperationException("Set AzureWebJobsStorage (a connection string) or AzureWebJobsStorage__accountName.");
            var credential = new DefaultAzureCredential(new DefaultAzureCredentialOptions
            {
                ManagedIdentityClientId = config["AzureWebJobsStorage:clientId"]
            });
            Blobs = new BlobServiceClient(new Uri($"https://{account}.blob.core.windows.net"), credential);
            Queue = new QueueClient(new Uri($"https://{account}.queue.core.windows.net/{RebuildQueue}"), credential);
            tables = new TableServiceClient(new Uri($"https://{account}.table.core.windows.net"), credential);
        }
        Clips = Blobs.GetBlobContainerClient(ClipsContainer);
        Results = Blobs.GetBlobContainerClient(ResultsContainer);
        Raids = tables.GetTableClient("raids");
        Uploads = tables.GetTableClient("uploads");
        Limits = tables.GetTableClient("limits");
        prepared = new(Prepare);
    }

    // Where the pages read a raid's results from (the results container allows anonymous reads of single blobs).
    public string ResultsBase(string raid, string signature) => $"{Results.Uri.AbsoluteUri.TrimEnd('/')}/{raid}/{signature}/";

    public static string Incoming(string raid, string upload) => $"incoming/{raid}/{upload}.zip";
    public static string Clean(string raid, string upload) => $"clean/{raid}/{upload}.zip";
    // A raid dump's rows (RaidDump, SupportJson), as RaidApi.AddDump read them.
    public static string Dump(string raid, string dump) => $"dumps/{raid}/{dump}.json";

    public Task Ready() => prepared.Value;

    // A link that lets its holder create this one blob, and nothing else, for a short while.
    public async Task<(Uri Url, DateTimeOffset Expires)> UploadLink(string blobName, CancellationToken token)
    {
        var blob = Clips.GetBlobClient(blobName);
        var expires = DateTimeOffset.UtcNow.Add(UploadWindow);
        var sas = new BlobSasBuilder(BlobSasPermissions.Create | BlobSasPermissions.Write, expires)
        {
            BlobContainerName = Clips.Name,
            BlobName = blobName,
            Resource = "b",
            StartsOn = DateTimeOffset.UtcNow.AddMinutes(-5),
            Protocol = local ? SasProtocol.HttpsAndHttp : SasProtocol.Https
        };
        if (blob.CanGenerateSasUri) return (blob.GenerateSasUri(sas), expires);
        var delegation = await DelegationKey(token);
        var query = sas.ToSasQueryParameters(delegation, Blobs.AccountName);
        return (new UriBuilder(blob.Uri) { Query = query.ToString() }.Uri, expires);
    }

    private async Task<UserDelegationKey> DelegationKey(CancellationToken token)
    {
        await keyLock.WaitAsync(token);
        try
        {
            if (key == null || key.SignedExpiresOn < DateTimeOffset.UtcNow.AddMinutes(30))
                key = (await Blobs.GetUserDelegationKeyAsync(DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddHours(2),
                    token)).Value;
            return key;
        }
        finally
        {
            keyLock.Release();
        }
    }

    public async Task Enqueue(string raid, CancellationToken token, TimeSpan? delay = null) =>
        await Queue.SendMessageAsync(raid, delay, cancellationToken: token);

    // Everything stored for a raid: uploads, clean clips, raid dumps, results and its lock (skipped while a job holds it).
    public async Task DeleteRaidBlobs(string raid, CancellationToken token)
    {
        foreach (var (container, prefix) in new[] { (Clips, $"incoming/{raid}/"), (Clips, $"clean/{raid}/"), (Clips, $"dumps/{raid}/"),
                     (Results, $"{raid}/") })
            await foreach (var blob in container.GetBlobsAsync(new GetBlobsOptions { Prefix = prefix }, token))
                await container.DeleteBlobIfExistsAsync(blob.Name, cancellationToken: token);
        try { await Clips.DeleteBlobIfExistsAsync(RaidLock.Name(raid), cancellationToken: token); }
        catch (RequestFailedException e) when (e.Status == 412) { }
    }

    public async Task<RaidEntity?> Raid(string id, CancellationToken token)
    {
        if (!Tokens.IsId(id)) return null;
        var found = await Raids.GetEntityIfExistsAsync<RaidEntity>(RaidEntity.Partition, id, cancellationToken: token);
        return found.HasValue ? found.Value : null;
    }

    public async Task<List<UploadEntity>> UploadsOf(string raid, CancellationToken token)
    {
        var list = new List<UploadEntity>();
        await foreach (var upload in Uploads.QueryAsync<UploadEntity>(u => u.PartitionKey == raid, cancellationToken: token))
            list.Add(upload);
        return list.OrderBy(u => u.Created).ThenBy(u => u.RowKey, StringComparer.Ordinal).ToList();
    }

    // Locally (Azurite) create the containers, queue and tables, and let the pages read results from another port.
    private async Task Prepare()
    {
        if (!local) return;
        await Clips.CreateIfNotExistsAsync();
        await Results.CreateIfNotExistsAsync(PublicAccessType.Blob);
        await Queue.CreateIfNotExistsAsync();
        foreach (var table in new[] { Raids, Uploads, Limits }) await table.CreateIfNotExistsAsync();
        var properties = (await Blobs.GetPropertiesAsync()).Value;
        properties.Cors = [new BlobCorsRule
        {
            AllowedOrigins = string.Join(",", origins), AllowedMethods = "GET,HEAD,PUT,OPTIONS",
            AllowedHeaders = "*", ExposedHeaders = "*", MaxAgeInSeconds = 3600
        }];
        await Blobs.SetPropertiesAsync(properties);
    }

    public static bool IsMissing(RequestFailedException e) => e.Status == 404;
}
