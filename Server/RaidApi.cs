using System.Text.Json;
using System.Text.Json.Serialization.Metadata;
using Azure;
using Azure.Data.Tables;
using Azure.Storage.Blobs.Models;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Azure.Functions.Worker;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;

namespace ForgeServer;

// The pages' API. No logins: anyone may list raids, open one and send a clip or a raid dump (RaidApi.Dumps.cs); starting a
// raid takes the guild code (X-Create-Code, checked against the RaidCreateCodeHash setting). The creator gets a secret edit
// token (sent back as the X-Edit-Token header) to rename the raid, hide it from the list, choose its clock and times, remove
// uploads and raid dumps and delete the raid.
public sealed partial class RaidApi(Storage storage, Limiter limiter, IConfiguration config, ILogger<RaidApi> log)
{
    private const int MaxBody = 8 * 1024;

    [Function("ListRaids")]
    public Task<IActionResult> List([HttpTrigger(AuthorizationLevel.Anonymous, "get", Route = "raids")] HttpRequest request,
        CancellationToken token) => Handle(request, "read", async () =>
    {
        var listed = new List<RaidEntity>();
        await foreach (var raid in storage.Raids.QueryAsync<RaidEntity>(r => r.PartitionKey == RaidEntity.Partition && r.Listed,
            cancellationToken: token))
            listed.Add(raid);
        var items = listed.OrderByDescending(r => r.Created).Take(200).Select(RaidState.Item).ToArray();
        return Json(new RaidList(items), ApiJson.Default.RaidList, 200, "public, max-age=15");
    });

    [Function("CreateRaid")]
    public Task<IActionResult> Create([HttpTrigger(AuthorizationLevel.Anonymous, "post", Route = "raids")] HttpRequest request,
        CancellationToken token) => Handle(request, "create", async () =>
    {
        var hash = config["RaidCreateCodeHash"];
        if (string.IsNullOrWhiteSpace(hash))
            throw new RefusedException(503, "Starting raid pages isn't switched on for this server yet: it has no guild code set.");
        if (!Tokens.CodeMatches(request.Headers["X-Create-Code"].ToString(), hash))
            throw new RefusedException(403, "That guild code isn't right. Ask your guild's officers for it.");
        var body = await Read(request, ApiJson.Default.CreateRaidRequest, token);
        var window = Rules.Window(body.Start, body.End);
        var editToken = Tokens.NewEditToken();
        var raid = new RaidEntity
        {
            RowKey = Tokens.NewId(), Title = Rules.Title(body.Title), Listed = body.Listed, EditHash = Tokens.Hash(editToken),
            Created = DateTimeOffset.UtcNow, Reference = Rules.Character(body.Reference),
            Start = window is { } w ? Rules.Stamp(w.Start) : null, End = window is { } x ? Rules.Stamp(x.End) : null
        };
        await storage.Raids.AddEntityAsync(raid, token);
        log.LogInformation("Created raid {Raid} (listed: {Listed})", raid.RowKey, raid.Listed);
        return Json(new CreatedRaid(raid.RowKey, editToken, RaidState.View(raid, [], true, storage)), ApiJson.Default.CreatedRaid, 201);
    });

    // Listed raid pages for the same raid as the asker's (RaidMatcher): raids.html offers to add their log to one instead of
    // starting another page.
    [Function("MatchRaids")]
    public Task<IActionResult> Match([HttpTrigger(AuthorizationLevel.Anonymous, "post", Route = "raids/match")] HttpRequest request,
        CancellationToken token) => Handle(request, "match", async () =>
    {
        var body = await Read(request, ApiJson.Default.MatchRequest, token);
        var (start, end) = Rules.Window(body.Start, body.End) ?? throw new RuleException("Send the raid's start and end.");
        var characters = RaidMatcher.Characters(body);
        // The page's times are on its own clock, up to RaidWindowMatch.MaxHours away, and a raid lasts up to a day.
        var (low, high) = (Rules.Stamp(start.AddDays(-2)), Rules.Stamp(end.AddDays(2)));
        var filter = TableClient.CreateQueryFilter(
            $"PartitionKey eq {RaidEntity.Partition} and Listed eq true and BuiltStart ge {low} and BuiltStart le {high}");
        var near = new List<RaidEntity>();
        await foreach (var raid in storage.Raids.QueryAsync<RaidEntity>(filter, cancellationToken: token)) near.Add(raid);
        return Json(new RaidMatches(RaidMatcher.Find(near, start, end, characters)), ApiJson.Default.RaidMatches);
    });

    [Function("GetRaid")]
    public Task<IActionResult> Get([HttpTrigger(AuthorizationLevel.Anonymous, "get", Route = "raids/{id}")] HttpRequest request,
        string id, CancellationToken token) => Handle(request, "read", async () =>
    {
        var raid = await storage.Raid(id, token) ?? throw new MissingException();
        var uploads = await storage.UploadsOf(id, token);
        return Json(RaidState.View(raid, uploads, Editor(request, raid), storage), ApiJson.Default.RaidView);
    });

    [Function("EditRaid")]
    public Task<IActionResult> Edit([HttpTrigger(AuthorizationLevel.Anonymous, "patch", Route = "raids/{id}")] HttpRequest request,
        string id, CancellationToken token) => Handle(request, "edit", async () =>
    {
        var raid = await Owned(request, id, token);
        var body = await Read(request, ApiJson.Default.EditRaidRequest, token);
        var before = RaidState.Settings(raid);
        if (body.Title != null) raid.Title = Rules.Title(body.Title);
        if (body.Listed is { } listed) raid.Listed = listed;
        if (body.Reference != null) raid.Reference = Rules.Character(body.Reference);
        if (body.Start != null || body.End != null)
        {
            var window = Rules.Window(body.Start, body.End);
            (raid.Start, raid.End) = window is { } w ? (Rules.Stamp(w.Start), Rules.Stamp(w.End)) : (null, null);
        }
        // Only the columns edited here, so a merge finishing meanwhile keeps its results. Empty text means unset.
        await storage.Raids.UpdateEntityAsync(new TableEntity(RaidEntity.Partition, id)
        {
            ["Title"] = raid.Title, ["Listed"] = raid.Listed, ["Reference"] = raid.Reference ?? "", ["Start"] = raid.Start ?? "",
            ["End"] = raid.End ?? ""
        }, ETag.All, TableUpdateMode.Merge, token);
        var uploads = await storage.UploadsOf(id, token);
        if (RaidState.Settings(raid) != before && uploads.Any(u => u.State == UploadState.Ready)) await storage.Enqueue(id, token);
        return Json(RaidState.View(raid, uploads, true, storage), ApiJson.Default.RaidView);
    });

    // Removes the raid and everything sent to it. The row goes first: a merge running meanwhile finds the raid gone
    // before it publishes anything, and removes what it wrote.
    [Function("DeleteRaid")]
    public Task<IActionResult> Delete([HttpTrigger(AuthorizationLevel.Anonymous, "delete", Route = "raids/{id}")] HttpRequest request,
        string id, CancellationToken token) => Handle(request, "edit", async () =>
    {
        await Owned(request, id, token);
        await storage.Raids.DeleteEntityAsync(RaidEntity.Partition, id, ETag.All, token);
        foreach (var upload in await storage.UploadsOf(id, token))
            await storage.Uploads.DeleteEntityAsync(id, upload.RowKey, ETag.All, token);
        await storage.DeleteRaidBlobs(id, token);
        log.LogInformation("Deleted raid {Raid}", id);
        return new NoContentResult();
    });

    // Merges the same clips again with the server as it is now: after an update brought new views or fixes (the pages tell a
    // raid merged before them to press this), or when an earlier try was lost. Counting the presses changes the signature,
    // so the job doesn't take it for the merge it already has, and the results go to a new folder (old ones are cached).
    [Function("RebuildRaid")]
    public Task<IActionResult> Rebuild([HttpTrigger(AuthorizationLevel.Anonymous, "post", Route = "raids/{id}/rebuild")]
        HttpRequest request, string id, CancellationToken token) => Handle(request, "rebuild", async () =>
    {
        var raid = await Owned(request, id, token);
        raid.MergedAgain = (raid.MergedAgain ?? 0) + 1;
        // Only these columns, so a merge finishing meanwhile keeps its results (and sees it's out of date).
        raid.FailedSignature = raid.FailedMessage = raid.Building = "";
        await storage.Raids.UpdateEntityAsync(new TableEntity(RaidEntity.Partition, id)
            { ["FailedSignature"] = "", ["FailedMessage"] = "", ["Building"] = "", ["MergedAgain"] = raid.MergedAgain },
            ETag.All, TableUpdateMode.Merge, token);
        await storage.Enqueue(id, token);
        return Json(RaidState.View(raid, await storage.UploadsOf(id, token), true, storage), ApiJson.Default.RaidView, 202);
    });

    // Step 1 of sending a clip: a link to upload one zip straight to storage.
    [Function("RequestUpload")]
    public Task<IActionResult> RequestUpload([HttpTrigger(AuthorizationLevel.Anonymous, "post", Route = "raids/{id}/uploads")]
        HttpRequest request, string id, CancellationToken token) => Handle(request, "upload", async () =>
    {
        var raid = await storage.Raid(id, token) ?? throw new MissingException();
        var body = await Read(request, ApiJson.Default.UploadRequest, token);
        var upload = new UploadEntity
        {
            PartitionKey = raid.RowKey, RowKey = Tokens.NewId(), Name = Rules.Uploader(body.Name), FileName = Rules.FileName(body.FileName),
            Size = Rules.Size(body.Size), State = UploadState.Waiting, Created = DateTimeOffset.UtcNow, Sender = Limiter.Key(request),
            UtcOffset = Rules.UtcOffset(body.UtcOffset)
        };
        var existing = await storage.UploadsOf(id, token);
        var now = DateTimeOffset.UtcNow;
        foreach (var old in existing.Where(u => RaidState.Abandoned(u, now)))
        {
            try
            {
                await storage.Clips.DeleteBlobIfExistsAsync(Storage.Incoming(id, old.RowKey), cancellationToken: token);
                await storage.Uploads.DeleteEntityAsync(id, old.RowKey, old.ETag, token);
            }
            catch (RequestFailedException e) when (e.Status is 404 or 412) { }
        }
        if (RaidState.Full(existing, now, upload.Sender) is { } full) throw new RuleException(full);
        await storage.Uploads.AddEntityAsync(upload, token);
        var (url, expires) = await storage.UploadLink(Storage.Incoming(id, upload.RowKey), token);
        return Json(new UploadTicket(upload.RowKey, url.AbsoluteUri, expires.ToString("O"), Rules.MaxUploadBytes),
            ApiJson.Default.UploadTicket, 201);
    });

    // Step 2: the zip is in storage. Quick checks now; the job re-filters it and merges the raid again.
    [Function("ConfirmUpload")]
    public Task<IActionResult> Confirm([HttpTrigger(AuthorizationLevel.Anonymous, "post", Route = "raids/{id}/uploads/{upload}/confirm")]
        HttpRequest request, string id, string upload, CancellationToken token) => Handle(request, "confirm", async () =>
    {
        if (!Tokens.IsId(upload)) throw new MissingException();
        var raid = await storage.Raid(id, token) ?? throw new MissingException();
        var found = await storage.Uploads.GetEntityIfExistsAsync<UploadEntity>(id, upload, cancellationToken: token);
        if (!found.HasValue) throw new MissingException();
        var entity = found.Value!;
        if (entity.State != UploadState.Waiting) return Json(RaidState.Upload(entity), ApiJson.Default.UploadView);
        var blob = storage.Clips.GetBlobClient(Storage.Incoming(id, upload));
        var folder = Directory.CreateTempSubdirectory("forge-confirm-").FullName;
        try
        {
            BlobProperties properties;
            try { properties = (await blob.GetPropertiesAsync(cancellationToken: token)).Value; }
            catch (RequestFailedException e) when (Storage.IsMissing(e)) { throw new RuleException("The upload didn't arrive. Try sending it again."); }
            var (size, tag) = (properties.ContentLength, properties.ETag);
            if (size > Rules.MaxUploadBytes) throw new RejectedException(Rules.TooBig);
            var path = Path.Combine(folder, "upload.zip");
            // Exactly the blob just measured; the job later refuses it if it's been replaced since.
            try
            {
                await blob.DownloadToAsync(path, new BlobDownloadToOptions
                    { Conditions = new BlobRequestConditions { IfMatch = tag } }, token);
            }
            catch (RequestFailedException e) when (e.Status is 404 or 412) { throw new RejectedException("The upload changed while it was being checked. Send it again."); }
            try
            {
                var logs = Clips.Inspect(path);
                var servers = logs.Select(l => l.Server.ToLowerInvariant()).Distinct().ToArray();
                if (!string.IsNullOrEmpty(raid.Server) && servers[0] != raid.Server)
                    throw new RuleException($"This raid's logs are from {raid.Server}; that clip is from {servers[0]}.");
                entity.Characters = string.Join(",", logs.Select(l => l.Character).Distinct(StringComparer.OrdinalIgnoreCase));
                entity.Server = servers[0];
            }
            catch (RuleException e)
            {
                throw new RejectedException(e.Message);
            }
            entity.Size = size;
            entity.BlobETag = tag.ToString();
            entity.State = UploadState.Checking;
            await storage.Uploads.UpdateEntityAsync(entity, entity.ETag, TableUpdateMode.Replace, token);
            await storage.Enqueue(id, token);
            return Json(RaidState.Upload(entity), ApiJson.Default.UploadView, 202);
        }
        catch (RejectedException e)
        {
            entity.State = UploadState.Rejected;
            entity.Message = e.Message;
            await storage.Uploads.UpdateEntityAsync(entity, ETag.All, TableUpdateMode.Replace, token);
            await blob.DeleteIfExistsAsync(cancellationToken: token);
            throw new RuleException(e.Message);
        }
        finally
        {
            Directory.Delete(folder, true);
        }
    });

    [Function("RemoveUpload")]
    public Task<IActionResult> Remove([HttpTrigger(AuthorizationLevel.Anonymous, "delete", Route = "raids/{id}/uploads/{upload}")]
        HttpRequest request, string id, string upload, CancellationToken token) => Handle(request, "edit", async () =>
    {
        var raid = await Owned(request, id, token);
        if (!Tokens.IsId(upload)) throw new MissingException();
        await storage.Clips.DeleteBlobIfExistsAsync(Storage.Incoming(id, upload), cancellationToken: token);
        await storage.Clips.DeleteBlobIfExistsAsync(Storage.Clean(id, upload), cancellationToken: token);
        await storage.Uploads.DeleteEntityAsync(id, upload, ETag.All, token);
        await storage.Enqueue(id, token);
        return Json(RaidState.View(raid, await storage.UploadsOf(id, token), true, storage), ApiJson.Default.RaidView);
    });

    private async Task<RaidEntity> Owned(HttpRequest request, string id, CancellationToken token)
    {
        var raid = await storage.Raid(id, token) ?? throw new MissingException();
        return Editor(request, raid) ? raid : throw new ForbiddenException();
    }

    private static bool Editor(HttpRequest request, RaidEntity raid) =>
        Tokens.Matches(request.Headers["X-Edit-Token"].ToString(), raid.EditHash);

    private async Task<IActionResult> Handle(HttpRequest request, string action, Func<Task<IActionResult>> work)
    {
        try
        {
            await storage.Ready();
            if (!await limiter.Allow(request, action, request.HttpContext.RequestAborted))
            {
                request.HttpContext.Response.Headers.RetryAfter = "3600";
                return Error(429, "Too many requests from your address. Try again in an hour.");
            }
            return await work();
        }
        catch (RuleException e) { return Error(400, e.Message); }
        catch (MissingException) { return Error(404, "There's no raid here. Check the link."); }
        catch (ForbiddenException) { return Error(403, "That edit link isn't right for this raid."); }
        catch (RefusedException e) { return Error(e.Status, e.Message); }
        catch (JsonException) { return Error(400, "The request wasn't understood."); }
    }

    private static async Task<T> Read<T>(HttpRequest request, JsonTypeInfo<T> type, CancellationToken token, int max = MaxBody)
    {
        if (request.ContentLength > max) throw new RuleException("The request is too large.");
        using var buffer = new MemoryStream();
        var chunk = new byte[4096];
        int read;
        while ((read = await request.Body.ReadAsync(chunk, token)) > 0)
        {
            buffer.Write(chunk, 0, read);
            if (buffer.Length > max) throw new RuleException("The request is too large.");
        }
        return JsonSerializer.Deserialize(buffer.ToArray(), type) ?? throw new RuleException("The request was empty.");
    }

    private static ContentResult Json<T>(T value, JsonTypeInfo<T> type, int status = 200, string cache = "no-store")
    {
        return new ContentResult
        {
            Content = JsonSerializer.Serialize(value, type), ContentType = "application/json; charset=utf-8", StatusCode = status
        }.WithCache(cache);
    }

    private static IActionResult Error(int status, string message) =>
        new ContentResult
        {
            Content = JsonSerializer.Serialize(new Problem(message), ApiJson.Default.Problem),
            ContentType = "application/json; charset=utf-8", StatusCode = status
        };

    private sealed class MissingException : Exception;
    private sealed class ForbiddenException : Exception;
    private sealed class RejectedException(string message) : Exception(message);
    private sealed class RefusedException(int status, string message) : Exception(message)
    {
        public int Status => status;
    }
}

internal static class ResultExtensions
{
    // Cache-Control is set by a small wrapper so each answer says whether a browser may keep it.
    public static ContentResult WithCache(this ContentResult result, string cache) => new CachedContent(cache)
    {
        Content = result.Content, ContentType = result.ContentType, StatusCode = result.StatusCode
    };

    private sealed class CachedContent(string cache) : ContentResult
    {
        public override Task ExecuteResultAsync(ActionContext context)
        {
            context.HttpContext.Response.Headers.CacheControl = cache;
            return base.ExecuteResultAsync(context);
        }
    }
}
