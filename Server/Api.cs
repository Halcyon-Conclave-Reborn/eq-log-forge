using System.Text.Json;
using System.Text.Json.Serialization;

namespace ForgeServer;

public sealed record CreateRaidRequest(string? Title, bool Listed, string? Reference, string? Start, string? End);
// Null leaves a setting as it is. An empty Reference, or empty Start and End, go back to the automatic choice.
public sealed record EditRaidRequest(string? Title, bool? Listed, string? Reference, string? Start, string? End);
public sealed record UploadRequest(string? Name, string? FileName, long? Size);
// A raid someone is about to start a page for: its times on their clock, and the characters in it (RaidRoster).
public sealed record MatchRequest(string? Start, string? End, string? Reference, string[]? Characters);

public sealed record CreatedRaid(string Id, string EditToken, RaidView Raid);
// Fought: what the last merge found the raid fought ("Tick Tock, The Roots of Evil"), null until merged or when no boss was.
public sealed record RaidListItem(string Id, string Title, string Created, string? Server, int Uploads, string Status,
    string? Reference, string? Start, string? End, string? Fought);
public sealed record RaidList(RaidListItem[] Raids);
// Status: empty (no logs yet), checking (a new clip is being re-filtered), queued, building, ready or failed.
// Results, when set, is the folder of the last finished merge; it stays while a newer one is being made.
public sealed record RaidView(string Id, string Title, bool Listed, string Created, string? Server, string? Reference,
    string? Start, string? End, string Status, string? Message, bool Editor, UploadView[] Uploads, ResultsView? Results);
public sealed record UploadView(string Id, string Name, string FileName, long Size, string State, string? Message,
    string[] Characters, int Lines, string Created);
// Fought and Suggested: what the merge found the raid fought, and the raid page name that suggests (the Title stays the
// creator's).
public sealed record ResultsView(string Base, string Reference, string Start, string End, string Built, string? Fought,
    string? Suggested);
// Upload the zip with an HTTP PUT to Url, with the header x-ms-blob-type: BlockBlob, before Expires; then confirm.
public sealed record UploadTicket(string Id, string Url, string Expires, long MaxBytes);
// Listed raid pages that look like the same raid: Shared of the asker's Mine characters are among the page's Raiders.
// Start and End are the page's, on its own clock.
public sealed record RaidMatch(string Id, string Title, string Start, string End, int Shared, int Mine, int Raiders);
public sealed record RaidMatches(RaidMatch[] Raids);
public sealed record Problem(string Error);

[JsonSourceGenerationOptions(JsonSerializerDefaults.Web, DefaultIgnoreCondition = JsonIgnoreCondition.Never)]
[JsonSerializable(typeof(CreateRaidRequest))]
[JsonSerializable(typeof(EditRaidRequest))]
[JsonSerializable(typeof(UploadRequest))]
[JsonSerializable(typeof(MatchRequest))]
[JsonSerializable(typeof(RaidMatches))]
[JsonSerializable(typeof(CreatedRaid))]
[JsonSerializable(typeof(RaidList))]
[JsonSerializable(typeof(RaidView))]
[JsonSerializable(typeof(UploadView))]
[JsonSerializable(typeof(UploadTicket))]
[JsonSerializable(typeof(Problem))]
[JsonSerializable(typeof(Manifest))]
internal sealed partial class ApiJson : JsonSerializerContext;
