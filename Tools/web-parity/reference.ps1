# Writes Forge's own raid sessions and clips for each log, as the reference the web clipper must match.
# Usage: pwsh -File reference.ps1 -Out DIR [-LogList logs.txt] [-Identity 'C:\x\renamed.txt=Durn,teek']
# Without -LogList it takes the logs, and who recorded any renamed ones, from "parity" in Tools\local.json.
param(
    [Parameter(Mandatory)][string]$Out,
    [string]$LogList,
    [string[]]$Identity = @(),
    [int]$CombatSessions = 3,
    [string]$Config = (Join-Path $PSScriptRoot '..\local.json')
)
$ErrorActionPreference = 'Stop'
if ($LogList) {
    $Logs = @(Get-Content $LogList | Where-Object { $_.Trim() })
} else {
    if (-not (Test-Path $Config)) { throw "No -LogList and no $Config (copy local.example.json beside it and fill it in)" }
    $local = Get-Content $Config -Raw | ConvertFrom-Json
    $Logs = @($local.parity.logs | ForEach-Object { Get-ChildItem ([IO.Path]::Combine($local.logs, $_)) -File } | ForEach-Object FullName)
    if ($local.parity.identity) {
        $Identity = @($local.parity.identity.PSObject.Properties | ForEach-Object { '{0}={1}' -f [IO.Path]::Combine($local.logs, $_.Name), $_.Value }) + $Identity
    }
}
$env:DOTNET_ROOT = "$HOME\.dotnet"
Add-Type -Path (Join-Path $PSScriptRoot '..\..\Core\bin\Release\net10.0\Forge.Core.dll')
$names = @{}
foreach ($pair in $Identity) {
    $path, $who = $pair -split '=', 2
    $names[[IO.Path]::GetFullPath($path)] = $who -split ','
}
$text = [Forge.ClipPart].GetProperty('Text', [Reflection.BindingFlags]'Instance,NonPublic')
New-Item -ItemType Directory -Force $Out | Out-Null
$stamp = { param($t) $t.ToString('yyyy-MM-ddTHH:mm:ss') }
$report = foreach ($path in $Logs) {
    $full = [IO.Path]::GetFullPath($path)
    $found = [Forge.LogReader]::DiscoverForImport([Collections.Generic.List[string]]@($full))
    foreach ($source in $found) {
        if ($source.NeedsIdentity) {
            $who = $names[$full]
            if (-not $who) { throw "Needs -Identity: $full" }
            $source = $source.Identify($who[0], $who[1])
        }
        $clock = [Diagnostics.Stopwatch]::StartNew()
        $sessions = [Forge.SessionFinder]::Find($source, [Threading.CancellationToken]::None)
        $findSeconds = $clock.Elapsed.TotalSeconds
        $chosen = @($sessions | Where-Object LikelyRaid) + @($sessions | Where-Object { -not $_.LikelyRaid } | Select-Object -First $CombatSessions)
        $clips = foreach ($s in $chosen) {
            $part = [Forge.RaidClip]::Collect($source, $s.Start, $s.End, [Threading.CancellationToken]::None)
            $file = Join-Path $Out ("{0}_{1}" -f $source.Character, $part.Entry)
            [IO.File]::WriteAllBytes($file, $text.GetValue($part))
            [ordered]@{
                start = & $stamp $s.Start; end = & $stamp $s.End; entry = $part.Entry; file = $file
                kept = $part.Kept; scanned = $part.Scanned; combat = $part.Combat
                first = $(if ($part.Kept) { & $stamp $part.First } else { $null })
                last = $(if ($part.Kept) { & $stamp $part.Last } else { $null })
            }
        }
        [ordered]@{
            path = $full; entry = $source.Entry; character = $source.Character; server = $source.Server
            findSeconds = [math]::Round($findSeconds, 1)
            sessions = @($sessions | ForEach-Object {
                [ordered]@{ start = & $stamp $_.Start; end = & $stamp $_.End; joined = $_.Joined; left = $_.Left
                    rejoins = $_.Rejoins; raidSignals = $_.RaidSignals
                    invitedAt = $(if ($_.InvitedAt) { & $stamp $_.InvitedAt } else { $null }) }
            })
            clips = @($clips)
        }
    }
}
ConvertTo-Json @($report) -Depth 6 | Set-Content (Join-Path $Out 'reference.json') -Encoding utf8
"{0} logs, {1} sessions, {2} clips -> {3}" -f @($report).Count, (@($report) | ForEach-Object { $_.sessions.Count } | Measure-Object -Sum).Sum, (@($report) | ForEach-Object { $_.clips.Count } | Measure-Object -Sum).Sum, $Out
