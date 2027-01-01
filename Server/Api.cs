using System.Text.Json;
using System.Text.Json.Serialization;

namespace ForgeServer;

public sealed record CreateRaidRequest(string? Title, bool Listed, string? Reference, string? Start, string? End);
// Null leaves a setting as it is. An empty Reference, or empty Start and End, go back to the automatic choice.
public sealed record EditRaidRequest(string? Title, bool? Listed, string? Reference, string? Start, string? End);
// UtcOffset: the sender's own clock as their browser knows it, in minutes east of UTC (Pacific Standard Time is -480), for
// working out the raid's (RaidTimeZone). Optional; anything that isn't a time zone is ignored.
public sealed record UploadRequest(string? Name, string? FileName, long? Size, int? UtcOffset = null);
// A raid someone is about to start a page for: its times on their clock, and the characters in it (RaidRoster).
public sealed record MatchRequest(string? Start, string? End, string? Reference, string[]? Characters);
// A raid dump (EverQuest's /outputfile raid) for a raid page: the file's text and name. Source says how the time it was made
// is known: "name" (the game's file name, RaidRoster_<server>-<yyyyMMdd>-<HHmmss>.txt), else Made ('yyyy-MM-dd HH:mm:ss' on
// its maker's clock), "modified" (the file's last change) or "asked" (typed in). UtcOffset: the sender's time zone, as for
// UploadRequest. Only the rows read from Text are kept (RaidDumps.Make), and the file name only when it's the game's.
public sealed record DumpRequest(string? FileName, string? Made, string? Source, int? UtcOffset, string? Text);

public sealed record CreatedRaid(string Id, string EditToken, RaidView Raid);
// Fought: what the last merge found the raid fought ("Tick Tock, The Roots of Evil"), null until merged or when no boss was.
// UtcOffset: the time zone of the clock Start and End are on, in minutes east of UTC (RaidTimeZone), so the page can show them
// in the reader's own time; null when unknown.
public sealed record RaidListItem(string Id, string Title, string Created, string? Server, int Uploads, string Status,
    string? Reference, string? Start, string? End, string? Fought, int? UtcOffset);
public sealed record RaidList(RaidListItem[] Raids);
// Status: empty (no logs yet), checking (a new clip is being re-filtered), queued, building, ready or failed.
// Results, when set, is the folder of the last finished merge; it stays while a newer one is being made.
// Dumps: the raid dumps added, oldest first.
public sealed record RaidView(string Id, string Title, bool Listed, string Created, string? Server, string? Reference,
    string? Start, string? End, string Status, string? Message, bool Editor, UploadView[] Uploads, ResultsView? Results,
    DumpView[] Dumps);
public sealed record UploadView(string Id, string Name, string FileName, long Size, string State, string? Message,
    string[] Characters, int Lines, string Created);
// A raid dump added to a raid (RaidDumps.Id): the game's file name (null when it was renamed), when it was made on its
// maker's clock and how that's known (DumpRequest.Source), their time zone when known, how many raiders and groups it
// lists, and when it was added. Where it falls on the raid's clock, and whether it's used, is in the results' support.json.
public sealed record DumpView(string Id, string? FileName, string Made, string Source, int? UtcOffset, int Raiders, int Groups,
    string Added);
// Fought and Suggested: what the merge found the raid fought, and the raid page name that suggests (the Title stays the
// creator's). UtcOffset: the time zone of the Reference's clock, as for RaidListItem.
public sealed record ResultsView(string Base, string Reference, string Start, string End, string Built, string? Fought,
    string? Suggested, int? UtcOffset);
// Upload the zip with an HTTP PUT to Url, with the header x-ms-blob-type: BlockBlob, before Expires; then confirm.
public sealed record UploadTicket(string Id, string Url, string Expires, long MaxBytes);
// Listed raid pages that look like the same raid: Shared of the asker's Mine characters are among the page's Raiders.
// Start and End are the page's, on its own clock, whose time zone is UtcOffset (as for RaidListItem).
public sealed record RaidMatch(string Id, string Title, string Start, string End, int Shared, int Mine, int Raiders, int? UtcOffset);
public sealed record RaidMatches(RaidMatch[] Raids);
public sealed record Problem(string Error);

[JsonSourceGenerationOptions(JsonSerializerDefaults.Web, DefaultIgnoreCondition = JsonIgnoreCondition.Never)]
[JsonSerializable(typeof(CreateRaidRequest))]
[JsonSerializable(typeof(EditRaidRequest))]
[JsonSerializable(typeof(UploadRequest))]
[JsonSerializable(typeof(MatchRequest))]
[JsonSerializable(typeof(DumpRequest))]
[JsonSerializable(typeof(DumpView[]))]
[JsonSerializable(typeof(RaidMatches))]
[JsonSerializable(typeof(CreatedRaid))]
[JsonSerializable(typeof(RaidList))]
[JsonSerializable(typeof(RaidView))]
[JsonSerializable(typeof(UploadView))]
[JsonSerializable(typeof(UploadTicket))]
[JsonSerializable(typeof(Problem))]
[JsonSerializable(typeof(Manifest))]
internal sealed partial class ApiJson : JsonSerializerContext;
