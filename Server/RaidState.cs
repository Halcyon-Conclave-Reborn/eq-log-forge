namespace ForgeServer;

// A raid's state as the pages see it, worked out from its table rows each time, so it can't drift out of step.
public static class RaidState
{
    public static BuildSettings Settings(RaidEntity raid) => new(raid.Reference,
        string.IsNullOrEmpty(raid.Start) ? null : Rules.Time(raid.Start), string.IsNullOrEmpty(raid.End) ? null : Rules.Time(raid.End));

    public static string Signature(RaidEntity raid, IEnumerable<UploadEntity> uploads) =>
        Builder.Signature(uploads.Where(u => u.State == UploadState.Ready).Select(u => u.RowKey), Settings(raid));

    public static (string Status, string? Message) Status(RaidEntity raid, IReadOnlyCollection<UploadEntity> uploads)
    {
        if (uploads.Any(u => u.State == UploadState.Checking)) return ("checking", null);
        if (!uploads.Any(u => u.State == UploadState.Ready)) return ("empty", null);
        var signature = Signature(raid, uploads);
        if (signature == raid.BuiltSignature) return ("ready", null);
        if (signature == raid.FailedSignature) return ("failed", raid.FailedMessage);
        return (signature == raid.Building ? "building" : "queued", null);
    }

    public static RaidView View(RaidEntity raid, IReadOnlyCollection<UploadEntity> uploads, bool editor, Storage? storage)
    {
        var (status, message) = Status(raid, uploads);
        ResultsView? results = raid.BuiltSignature is { Length: > 0 } built && storage != null
            ? new(storage.ResultsBase(raid.RowKey, built), raid.BuiltReference ?? "", raid.BuiltStart ?? "", raid.BuiltEnd ?? "",
                raid.BuiltAt?.ToString("O") ?? "")
            : null;
        return new(raid.RowKey, raid.Title, raid.Listed, raid.Created.ToString("O"), Value(raid.Server), raid.Reference, raid.Start, raid.End,
            status, message, editor, uploads.Where(u => u.State != UploadState.Waiting).Select(Upload).ToArray(), results);
    }

    public static UploadView Upload(UploadEntity u) => new(u.RowKey, u.Name, u.FileName, u.Size, u.State, u.Message,
        string.IsNullOrEmpty(u.Characters) ? [] : u.Characters.Split(','), u.Lines, u.Created.ToString("O"));

    public static RaidListItem Item(RaidEntity raid)
    {
        var built = !string.IsNullOrEmpty(raid.BuiltSignature);
        return new(raid.RowKey, raid.Title, raid.Created.ToString("O"), Value(raid.Server), raid.Uploads,
            built ? "ready" : raid.Uploads > 0 ? "building" : "empty", built ? raid.BuiltReference : raid.Reference,
            built ? raid.BuiltStart : raid.Start, built ? raid.BuiltEnd : raid.End);
    }

    private static string? Value(string? text) => string.IsNullOrEmpty(text) ? null : text;
}
