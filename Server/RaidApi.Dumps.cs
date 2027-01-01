using System.Text.Json;
using Azure;
using Azure.Data.Tables;
using Forge;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Azure.Functions.Worker;
using Microsoft.Extensions.Logging;

namespace ForgeServer;

// Raid dumps (EverQuest's /outputfile raid) added to a raid page, for the Support tab's groups. Anyone may add one, as with
// a clip; only the rows read from it strictly are kept (RaidDumps.Make), in the clips container's dumps/<raid>/<dump>.json,
// and the raid's row lists them (RaidEntity.Dumps). The raid's creator can remove them. Either merges the raid again.
public sealed partial class RaidApi
{
    public const int MaxDumps = 20;
    // A dump is at most RaidDumps.MaxBytes of text; JSON escapes its tabs.
    private const int MaxDumpBody = 32 * 1024;

    [Function("AddDump")]
    public Task<IActionResult> AddDump([HttpTrigger(AuthorizationLevel.Anonymous, "post", Route = "raids/{id}/dumps")]
        HttpRequest request, string id, CancellationToken token) => Handle(request, "upload", async () =>
    {
        var raid = await storage.Raid(id, token) ?? throw new MissingException();
        var dump = Dump(raid, await Read(request, ApiJson.Default.DumpRequest, token, MaxDumpBody));
        var status = 200;
        if (!RaidState.Dumps(raid).Any(d => d.Id == dump.Id))
        {
            if (RaidState.Dumps(raid).Length >= MaxDumps) throw new RuleException(Full);
            var view = new DumpView(dump.Id, dump.FileName, Rules.Stamp(dump.Stamp), dump.Source, dump.UtcOffset, dump.Rows.Length,
                dump.Rows.Where(r => r.Group > 0).Select(r => r.Group).Distinct().Count(), DateTimeOffset.UtcNow.ToString("O"));
            // The rows first: a merge that finds a dump listed must find its rows.
            var blob = storage.Clips.GetBlobClient(Storage.Dump(id, dump.Id));
            await blob.UploadAsync(BinaryData.FromString(JsonSerializer.Serialize(dump, SupportJson.Default.RaidDump)), true, token);
            try
            {
                raid = await ChangeDumps(raid, list =>
                {
                    if (list.Any(d => d.Id == dump.Id)) return null;
                    if (list.Length >= MaxDumps) throw new RuleException(Full);
                    status = 201;
                    return [.. list, view];
                }, token);
            }
            catch
            {
                await blob.DeleteIfExistsAsync(cancellationToken: CancellationToken.None);
                throw;
            }
        }
        var uploads = await storage.UploadsOf(id, token);
        if (status == 201)
        {
            log.LogInformation("Raid {Raid} got raid dump {Dump} ({Rows} rows)", id, dump.Id, dump.Rows.Length);
            if (uploads.Any(u => u.State == UploadState.Ready)) await storage.Enqueue(id, token);
        }
        return Json(RaidState.View(raid, uploads, Editor(request, raid), storage), ApiJson.Default.RaidView, status);
    });

    [Function("RemoveDump")]
    public Task<IActionResult> RemoveDump([HttpTrigger(AuthorizationLevel.Anonymous, "delete", Route = "raids/{id}/dumps/{dump}")]
        HttpRequest request, string id, string dump, CancellationToken token) => Handle(request, "edit", async () =>
    {
        var raid = await Owned(request, id, token);
        if (!Tokens.IsId(dump)) throw new MissingException();
        var removed = false;
        raid = await ChangeDumps(raid, list =>
        {
            if (!list.Any(d => d.Id == dump)) return null;
            removed = true;
            return [.. list.Where(d => d.Id != dump)];
        }, token);
        await storage.Clips.DeleteBlobIfExistsAsync(Storage.Dump(id, dump), cancellationToken: token);
        var uploads = await storage.UploadsOf(id, token);
        if (removed && uploads.Any(u => u.State == UploadState.Ready)) await storage.Enqueue(id, token);
        return Json(RaidState.View(raid, uploads, true, storage), ApiJson.Default.RaidView);
    });

    private static string Full => $"This raid already has {MaxDumps} raid dumps. Its creator can remove some.";

    // The dump a request adds, read strictly, and refused when it can't be this raid's: another server's, made long before or
    // after the raid's logs (when the merge knows their times), or with too few of its raiders among the raid's.
    private static RaidDump Dump(RaidEntity raid, DumpRequest body)
    {
        DateTime? made = string.IsNullOrWhiteSpace(body.Made) ? null : Rules.Time(body.Made);
        RaidDump dump;
        try
        {
            dump = RaidDumps.Make(body.Text ?? "", body.FileName, made, body.Source ?? RaidDumps.FromName, Rules.UtcOffset(body.UtcOffset));
        }
        catch (FormatException e)
        {
            throw new RuleException(e.Message);
        }
        if (RaidDumps.FileName(dump.FileName) is { } named && !string.IsNullOrEmpty(raid.Server) &&
            !string.Equals(named.Server, raid.Server, StringComparison.OrdinalIgnoreCase))
            throw new RuleException($"That's a raid dump from the {named.Server} server; this raid's logs are from {raid.Server}.");
        if (!string.IsNullOrEmpty(raid.BuiltStart) && !string.IsNullOrEmpty(raid.BuiltEnd))
        {
            var (start, end) = (Rules.Time(raid.BuiltStart), Rules.Time(raid.BuiltEnd));
            // On the raid's clock when both time zones are known; else within a day either side, for any time zone.
            var (time, slack) = dump.UtcOffset is int own && RaidState.Clock(raid) is int zone
                ? (dump.Stamp.AddMinutes(zone - own), RaidDumps.Slack)
                : (dump.Stamp, TimeSpan.FromDays(1));
            if (time < start - slack || time > end + slack)
                throw new RuleException($"That raid dump was made at {Rules.Stamp(dump.Stamp)}, not during this raid " +
                    $"({raid.BuiltStart} to {raid.BuiltEnd} on its clock).");
        }
        if (raid.BuiltRoster is { Length: > 0 } built)
        {
            var roster = built.Split(',');
            var shared = RaidRoster.Compare(dump.Rows.Select(r => r.Name), roster).Shared;
            // Lenient: the merge's roster misses raiders its logs never saw; the Support tab marks a dump it can't use.
            if (roster.Length >= RaidRoster.MinShared && shared * 4 < dump.Rows.Length)
                throw new RuleException($"Only {shared} of that raid dump's {dump.Rows.Length} raiders are in this raid's logs.");
        }
        return dump;
    }

    // Changes the raid's list of dumps (null from change leaves it as it is), again on a fresh copy of the row when something
    // else changed it meanwhile, such as a merge finishing.
    private async Task<RaidEntity> ChangeDumps(RaidEntity raid, Func<DumpView[], DumpView[]?> change, CancellationToken token)
    {
        for (var attempt = 1; ; attempt++)
        {
            var list = change(RaidState.Dumps(raid));
            if (list is null) return raid;
            var text = JsonSerializer.Serialize(list, ApiJson.Default.DumpViewArray);
            try
            {
                var response = await storage.Raids.UpdateEntityAsync(new TableEntity(RaidEntity.Partition, raid.RowKey) { ["Dumps"] = text },
                    raid.ETag, TableUpdateMode.Merge, token);
                raid.Dumps = text;
                raid.ETag = response.Headers.ETag ?? raid.ETag;
                return raid;
            }
            catch (RequestFailedException e) when (e.Status == 404) { throw new MissingException(); }
            catch (RequestFailedException e) when (e.Status == 412)
            {
                if (attempt >= 5) throw new RefusedException(503, "The raid is busy right now. Try again in a moment.");
                raid = await storage.Raid(raid.RowKey, token) ?? throw new MissingException();
            }
        }
    }
}
