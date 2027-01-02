using System.Globalization;
using System.Text.Json;

namespace ForgeServer;

// A raid's state as the pages see it, worked out from its table rows each time, so it can't drift out of step.
public static class RaidState
{
    public static BuildSettings Settings(RaidEntity raid) => new(Value(raid.Reference),
        string.IsNullOrEmpty(raid.Start) ? null : Rules.Time(raid.Start), string.IsNullOrEmpty(raid.End) ? null : Rules.Time(raid.End));

    public static string Signature(RaidEntity raid, IEnumerable<UploadEntity> uploads) =>
        Builder.Signature(uploads.Where(u => u.State == UploadState.Ready).Select(u => u.RowKey), Settings(raid),
            Dumps(raid).Select(d => d.Id), raid.MergedAgain ?? 0);

    // The raid dumps added to the raid (RaidEntity.Dumps), oldest first.
    public static DumpView[] Dumps(RaidEntity raid)
    {
        if (string.IsNullOrEmpty(raid.Dumps)) return [];
        try
        {
            return JsonSerializer.Deserialize(raid.Dumps, ApiJson.Default.DumpViewArray) ?? [];
        }
        catch (JsonException)
        {
            return [];
        }
    }

    public static (string Status, string? Message) Status(RaidEntity raid, IReadOnlyCollection<UploadEntity> uploads)
    {
        if (uploads.Any(u => u.State == UploadState.Checking)) return ("checking", null);
        if (!uploads.Any(u => u.State == UploadState.Ready)) return ("empty", null);
        var signature = Signature(raid, uploads);
        if (signature == raid.BuiltSignature) return ("ready", null);
        if (signature == raid.FailedSignature) return ("failed", raid.FailedMessage);
        if (signature != raid.Building) return ("queued", null);
        // A merge that ran out of retries leaves Building set; after the job's time limit it has certainly stopped.
        return raid.BuildingSince is { } since && DateTimeOffset.UtcNow - since > TimeSpan.FromMinutes(35)
            ? ("failed", "The merge stopped before it finished. The raid's creator can press Merge again.")
            : ("building", null);
    }

    public static RaidView View(RaidEntity raid, IReadOnlyCollection<UploadEntity> uploads, bool editor, Storage? storage)
    {
        var (status, message) = Status(raid, uploads);
        ResultsView? results = raid.BuiltSignature is { Length: > 0 } built && storage != null
            ? new(storage.ResultsBase(raid.RowKey, built), raid.BuiltReference ?? "", raid.BuiltStart ?? "", raid.BuiltEnd ?? "",
                raid.BuiltAt?.ToString("O") ?? "", Value(raid.BuiltFought), Value(raid.BuiltTitle), Clock(raid))
            : null;
        return new(raid.RowKey, raid.Title, raid.Listed, raid.Created.ToString("O"), Value(raid.Server), Value(raid.Reference), Value(raid.Start), Value(raid.End),
            status, message, editor, uploads.Where(u => u.State != UploadState.Waiting).Select(Upload).ToArray(), results, Dumps(raid));
    }

    // An upload link that was never confirmed: its link has long expired, so the row only takes up room.
    public static bool Abandoned(UploadEntity upload, DateTimeOffset now) =>
        upload.State == UploadState.Waiting && now - upload.Created > Storage.UploadWindow + TimeSpan.FromMinutes(10);

    // Why a raid can't take another upload from this sender right now, if it can't. Abandoned rows aren't counted.
    public static string? Full(IEnumerable<UploadEntity> uploads, DateTimeOffset now, string? sender = null)
    {
        var live = uploads.Where(u => u.State != UploadState.Rejected && !Abandoned(u, now)).ToList();
        if (live.Count >= Rules.MaxUploadsPerRaid) return $"This raid already has {Rules.MaxUploadsPerRaid} logs.";
        var waiting = live.Where(u => u.State == UploadState.Waiting).ToList();
        if (sender != null && waiting.Count(u => u.Sender == sender) >= Rules.MaxWaitingPerSender)
            return $"You already have {Rules.MaxWaitingPerSender} logs on their way to this raid. Let them finish, or try again in half an hour.";
        if (waiting.Count >= Rules.MaxWaitingPerRaid)
            return "Lots of people are sending logs to this raid right now. Try again in a few minutes.";
        return null;
    }

    public static UploadView Upload(UploadEntity u) => new(u.RowKey, u.Name, u.FileName, u.Size, u.State, u.Message,
        string.IsNullOrEmpty(u.Characters) ? [] : u.Characters.Split(','), u.Lines, u.Created.ToString("O"));

    public static RaidListItem Item(RaidEntity raid)
    {
        var built = !string.IsNullOrEmpty(raid.BuiltSignature);
        return new(raid.RowKey, raid.Title, raid.Created.ToString("O"), Value(raid.Server), raid.Uploads,
            built ? "ready" : raid.Uploads > 0 ? "building" : "empty", Value(built ? raid.BuiltReference : raid.Reference),
            Value(built ? raid.BuiltStart : raid.Start), Value(built ? raid.BuiltEnd : raid.End), built ? Value(raid.BuiltFought) : null,
            built ? Clock(raid) : null);
    }

    // The time zone of the merged raid's clock (RaidTimeZone), when the last merge knew it.
    public static int? Clock(RaidEntity raid) =>
        int.TryParse(raid.BuiltUtcOffset, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var minutes)
            ? Rules.UtcOffset(minutes) : null;

    private static string? Value(string? text) => string.IsNullOrEmpty(text) ? null : text;
}
