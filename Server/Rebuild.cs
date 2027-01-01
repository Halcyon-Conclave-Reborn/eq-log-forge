using System.Globalization;
using System.Text.Json;
using Azure;
using Azure.Data.Tables;
using Azure.Storage.Blobs.Models;
using Azure.Storage.Queues.Models;
using Forge;
using Microsoft.Azure.Functions.Worker;
using Microsoft.Extensions.Logging;

namespace ForgeServer;

// The queue job "rebuild": re-filters newly sent clips, then merges all of a raid's clips with Core, exactly as the
// command-line Forge would, and writes the master log and the view JSON to results/<raid>/<signature>/. The signature
// changes with the inputs, so running the job twice for the same inputs does nothing the second time.
public sealed class Rebuild(Storage storage, ILogger<Rebuild> log)
{
    // One engine job at a time in this process: a big merge needs most of the instance's memory.
    private static readonly SemaphoreSlim Engine = new(1, 1);
    // A message for a raid another instance is working on comes back after this.
    public static readonly TimeSpan Busy = TimeSpan.FromSeconds(20);
    // Tries per upload and per message (host.json allows 3 deliveries); the next try gives up with a reason instead.
    public const int MaxAttempts = 2;

    // Runs just before results are committed; tests use it to change the raid mid-merge.
    public Func<Task>? BeforeCommit { get; set; }

    [Function("Rebuild")]
    public async Task Run([QueueTrigger(Storage.RebuildQueue, Connection = "AzureWebJobsStorage")] QueueMessage message,
        CancellationToken token)
    {
        await storage.Ready();
        await Engine.WaitAsync(token);
        try
        {
            await Process(message.MessageText.Trim(), message.DequeueCount, token);
        }
        finally
        {
            Engine.Release();
        }
    }

    public async Task Process(string id, long delivery, CancellationToken token)
    {
        if (await storage.Raid(id, token) == null) return;
        await using var hold = await RaidLock.Take(storage.Clips, id, token);
        if (hold == null)
        {
            await storage.Enqueue(id, token, Busy);
            return;
        }
        token = hold.Token;
        var raid = await storage.Raid(id, token);
        if (raid == null) return;
        var work = Directory.CreateTempSubdirectory("forge-raid-").FullName;
        try
        {
            var uploads = await storage.UploadsOf(id, token);
            foreach (var upload in uploads.Where(u => u.State == UploadState.Checking))
                await Clean(raid, upload, uploads, work, token);

            var ready = uploads.Where(u => u.State == UploadState.Ready).ToList();
            var signature = RaidState.Signature(raid, ready);
            if (ready.Count == 0)
            {
                await Commit(id, null, new() { ["BuiltSignature"] = null, ["BuiltFought"] = null, ["BuiltTitle"] = null,
                    ["BuiltRoster"] = null, ["BuiltUtcOffset"] = null, ["Uploads"] = 0, ["Server"] = null }, token);
                return;
            }
            if (signature == raid.BuiltSignature || signature == raid.FailedSignature)
            {
                if (raid.Uploads != ready.Count) await Save(id, new() { ["Uploads"] = ready.Count }, token);
                return;
            }
            if (delivery > MaxAttempts)
            {
                // Earlier tries of this message ended without a word (the instance ran out of memory or time, say).
                log.LogWarning("Raid {Raid} gave up merging {Signature} after {Count} tries", id, signature, delivery - 1);
                await Save(id, new() { ["FailedSignature"] = signature, ["Building"] = null, ["Uploads"] = ready.Count,
                    ["FailedMessage"] = "The merge stopped before it finished. The raid's creator can press Merge again." }, token);
                return;
            }

            await Save(id, new() { ["Building"] = signature, ["BuildingSince"] = DateTimeOffset.UtcNow }, token);
            var inputs = Path.Combine(work, "in");
            Directory.CreateDirectory(inputs);
            var clips = new List<string>();
            for (var i = 0; i < ready.Count; i++)
            {
                var path = Path.Combine(inputs, $"{i + 1:D3}-{ready[i].RowKey}.zip");
                await storage.Clips.GetBlobClient(Storage.Clean(id, ready[i].RowKey)).DownloadToAsync(path, token);
                clips.Add(path);
            }
            var dumps = await Dumps(raid, token);
            var output = Path.Combine(work, "out");
            Manifest manifest;
            try
            {
                manifest = Builder.Run(clips, RaidState.Settings(raid), output, token,
                    (file, e) => log.LogError(e, "Raid {Raid} merged without {File}", id, file), dumps,
                    (shifts, reference) => RaidTimeZone.Offset(ready, shifts, reference));
            }
            catch (Exception e) when (e is RuleException or ArgumentException or InvalidDataException or InvalidOperationException)
            {
                log.LogWarning("Raid {Raid} didn't merge: {Message}", id, e.Message);
                await Save(id, new() { ["FailedSignature"] = signature, ["FailedMessage"] = e.Message, ["Building"] = null,
                    ["Uploads"] = ready.Count }, token);
                return;
            }

            foreach (var file in Directory.EnumerateFiles(output))
            {
                var name = Path.GetFileName(file);
                var text = name.EndsWith(".json", StringComparison.Ordinal) ? "application/json" : "text/plain";
                await storage.Results.GetBlobClient($"{id}/{signature}/{name}").UploadAsync(file, new BlobUploadOptions
                {
                    HttpHeaders = new BlobHttpHeaders
                    {
                        ContentType = text + "; charset=utf-8",
                        CacheControl = "public, max-age=31536000, immutable",
                        ContentDisposition = name == manifest.FileName ? $"attachment; filename=\"{name}\"" : null
                    }
                }, token);
            }
            if (BeforeCommit != null) await BeforeCommit();
            var clock = RaidTimeZone.Offset(ready, manifest.Shifts, manifest.Reference);
            if (await Commit(id, signature, new()
                {
                    ["BuiltSignature"] = signature, ["BuiltReference"] = manifest.Reference, ["BuiltStart"] = manifest.Start,
                    ["BuiltEnd"] = manifest.End, ["BuiltAt"] = DateTimeOffset.UtcNow, ["BuiltFought"] = manifest.Fought,
                    ["BuiltTitle"] = manifest.Title, ["BuiltRoster"] = string.Join(",", manifest.Roster),
                    ["BuiltUtcOffset"] = clock?.ToString(CultureInfo.InvariantCulture), ["Building"] = null,
                    ["FailedSignature"] = null, ["FailedMessage"] = null, ["Uploads"] = ready.Count
                }, token))
                log.LogInformation("Raid {Raid} merged from {Count} clips ({Signature})", id, ready.Count, signature);
        }
        catch (RequestFailedException e) when (e.Status == 404)
        {
            // Deleted while this ran (a row it updates is gone): remove anything written since, or try again.
            if (await storage.Raid(id, CancellationToken.None) != null) throw;
            await storage.DeleteRaidBlobs(id, CancellationToken.None);
        }
        finally
        {
            Directory.Delete(work, true);
        }
    }

    // Publishes a merge only if the raid still has the inputs it was made from: an upload removed or a setting changed
    // meanwhile means these results are already out of date, so they're dropped and the raid is queued again. The raid
    // row is written only if it hasn't changed since it was read.
    private async Task<bool> Commit(string id, string? signature, Dictionary<string, object?> values, CancellationToken token)
    {
        for (var attempt = 0; attempt < 5; attempt++)
        {
            var raid = await storage.Raid(id, token);
            if (raid == null)
            {
                // Deleted while merging: leave nothing behind.
                await storage.DeleteRaidBlobs(id, token);
                return false;
            }
            var uploads = await storage.UploadsOf(id, token);
            var current = uploads.Any(u => u.State == UploadState.Ready) ? RaidState.Signature(raid, uploads) : null;
            if (current != signature)
            {
                log.LogInformation("Raid {Raid} changed while merging; merging again", id);
                await Prune(id, raid.BuiltSignature, token);
                await storage.Enqueue(id, token);
                return false;
            }
            try
            {
                await storage.Raids.UpdateEntityAsync(Row(id, values), raid.ETag, TableUpdateMode.Merge, token);
            }
            catch (RequestFailedException e) when (e.Status == 412)
            {
                continue;
            }
            await Prune(id, signature, token);
            return true;
        }
        await storage.Enqueue(id, token);
        return false;
    }

    // Re-filters one confirmed upload into clean/<raid>/<upload>.zip, or rejects it with a reason the page shows.
    private async Task Clean(RaidEntity raid, UploadEntity upload, List<UploadEntity> uploads, string work, CancellationToken token)
    {
        var incoming = storage.Clips.GetBlobClient(Storage.Incoming(raid.RowKey, upload.RowKey));
        var folder = Path.Combine(work, "clean-" + upload.RowKey);
        Directory.CreateDirectory(folder);
        try
        {
            if (upload.Attempts >= MaxAttempts)
                throw new RuleException("Checking that file stopped the server. Send a clip of just the raid instead.");
            upload.Attempts++;
            if (!await Update(upload, token)) return;

            BlobProperties properties;
            try { properties = (await incoming.GetPropertiesAsync(cancellationToken: token)).Value; }
            catch (RequestFailedException e) when (Storage.IsMissing(e)) { throw new RuleException("The upload went missing. Send it again."); }
            if (properties.ContentLength > Rules.MaxUploadBytes) throw new RuleException(Rules.TooBig);
            if (!string.IsNullOrEmpty(upload.BlobETag) && properties.ETag.ToString() != upload.BlobETag)
                throw new RuleException(Changed);
            var path = Path.Combine(folder, "upload.zip");
            try
            {
                await incoming.DownloadToAsync(path, new BlobDownloadToOptions
                    { Conditions = new BlobRequestConditions { IfMatch = properties.ETag } }, token);
            }
            catch (RequestFailedException e) when (e.Status is 404 or 412) { throw new RuleException(Changed); }
            var clean = Clips.Clean(path, Path.Combine(folder, "clean"), token);
            var server = string.IsNullOrEmpty(raid.Server) ? uploads.FirstOrDefault(u => u.State == UploadState.Ready)?.Server : raid.Server;
            if (server != null && server != clean.Server)
                throw new RuleException($"This raid's logs are from {server}; that clip is from {clean.Server}.");
            await storage.Clips.GetBlobClient(Storage.Clean(raid.RowKey, upload.RowKey)).UploadAsync(clean.Path, overwrite: true, token);
            upload.State = UploadState.Ready;
            upload.Characters = string.Join(",", clean.Characters);
            upload.Server = clean.Server;
            upload.Lines = clean.Lines;
            upload.Message = null;
            if (string.IsNullOrEmpty(raid.Server))
            {
                raid.Server = clean.Server;
                await Save(raid.RowKey, new() { ["Server"] = clean.Server }, token);
            }
        }
        catch (RuleException e)
        {
            Reject(upload, e.Message);
        }
        catch (Exception e) when (e is not (OperationCanceledException or RequestFailedException))
        {
            // Anything else about the file itself (a broken archive, or worse) rejects it; the raid carries on.
            log.LogWarning(e, "Upload {Upload} of raid {Raid} couldn't be checked", upload.RowKey, raid.RowKey);
            Reject(upload, e is InvalidDataException ? e.Message : "That file couldn't be checked. Send a clip of just the raid instead.");
        }
        if (!await Update(upload, token))
        {
            // Removed while it was being checked.
            await storage.Clips.DeleteBlobIfExistsAsync(Storage.Clean(raid.RowKey, upload.RowKey), cancellationToken: token);
            upload.State = UploadState.Rejected;
        }
        await incoming.DeleteIfExistsAsync(cancellationToken: token);
    }

    private const string Changed = "The upload changed after it was sent. Send it again.";

    // The raid dumps added to the raid, as stored. One removed meanwhile is left out: the raid's signature has changed
    // with it, so the merge is dropped at Commit and made again.
    private async Task<List<RaidDump>> Dumps(RaidEntity raid, CancellationToken token)
    {
        var dumps = new List<RaidDump>();
        foreach (var added in RaidState.Dumps(raid))
        {
            try
            {
                var blob = storage.Clips.GetBlobClient(Storage.Dump(raid.RowKey, added.Id));
                var content = (await blob.DownloadContentAsync(token)).Value.Content;
                if (JsonSerializer.Deserialize(content.ToMemory().Span, SupportJson.Default.RaidDump) is { } dump) dumps.Add(dump);
            }
            catch (RequestFailedException e) when (e.Status == 404)
            {
                log.LogWarning("Raid {Raid}'s raid dump {Dump} is gone", raid.RowKey, added.Id);
            }
            catch (JsonException e)
            {
                log.LogError(e, "Raid {Raid}'s raid dump {Dump} couldn't be read", raid.RowKey, added.Id);
            }
        }
        return dumps;
    }

    private static void Reject(UploadEntity upload, string message)
    {
        upload.State = UploadState.Rejected;
        upload.Message = message;
    }

    // False if the row was removed or changed meanwhile.
    private async Task<bool> Update(UploadEntity upload, CancellationToken token)
    {
        try
        {
            upload.ETag = (await storage.Uploads.UpdateEntityAsync(upload, upload.ETag, TableUpdateMode.Replace, token)).Headers.ETag
                ?? upload.ETag;
            return true;
        }
        catch (RequestFailedException e) when (e.Status is 404 or 412)
        {
            return false;
        }
    }

    // Writes only these columns, so an edit made meanwhile (a new title, say) isn't lost.
    private Task Save(string id, Dictionary<string, object?> values, CancellationToken token) =>
        storage.Raids.UpdateEntityAsync(Row(id, values), ETag.All, TableUpdateMode.Merge, token);

    private static TableEntity Row(string id, Dictionary<string, object?> values)
    {
        var entity = new TableEntity(RaidEntity.Partition, id);
        // Tables can't store null, so a cleared text column is empty.
        foreach (var (key, value) in values) entity[key] = value ?? "";
        return entity;
    }

    // Removes results other than the ones the raid row points to. Only the lock holder writes results, so nothing newer exists.
    private async Task Prune(string id, string? keep, CancellationToken token)
    {
        await foreach (var blob in storage.Results.GetBlobsAsync(new GetBlobsOptions { Prefix = id + "/" }, token))
            if (string.IsNullOrEmpty(keep) || !blob.Name.StartsWith($"{id}/{keep}/", StringComparison.Ordinal))
                await storage.Results.DeleteBlobIfExistsAsync(blob.Name, cancellationToken: token);
    }
}
