using System.Globalization;

namespace Forge;

// The web page's raid list and merge result (WebForge/wwwroot/app.js shows them), as plain data serialized with ViewJson,
// so the browser (WebForge's Bridge) and the shared-raid server (Server) make the same JSON.
public static class RaidViews
{
    private const string Format = "yyyy-MM-dd HH:mm:ss";

    // Raids and combat sessions in the reference character's logs, likely raids first, newest first.
    public static RaidSession[] Sessions(IReadOnlyCollection<LogSource> logs, CancellationToken token = default) =>
        logs.Count == 0 ? [] : SessionFinder.Find(logs, token).OrderByDescending(s => s.LikelyRaid).Select(s => new RaidSession(
            Stamp(s.Start), Stamp(s.End), s.Kind, s.LikelyRaid, s.Rejoins, s.Evidence)).ToArray();

    // The same figures and wording as the Windows app's summary cards, Clocks & zones table and status line.
    public static RaidResult Describe(Analysis view)
    {
        var raid = view.Raid;
        var excluded = raid.Observers - view.Names.Length;
        var clocks = raid.Result.Alignments.Select(a => new RaidClock(a.Character, a.Offset, a.Evidence, a.Reason,
            string.Join("   ·   ", raid.Result.Leans.Where(l => l.Late == a.Character).Select(l =>
                $"1 s after {l.Early} in {l.Share * 100:0.0}% of {l.Agree + l.Against:N0}" + (l.Learned ? "" : " (not learned)"))))).ToArray();
        var zones = raid.Zones.Select(z => new RaidZoneRow(Stamp(z.Time), z.Text, z.Observers.ToArray())).ToArray();
        var single = view.Names.Length == 1;
        var status = single
            ? $"{raid.Reference} only. " + (excluded > 0 ? $"{excluded} excluded; see Clocks. " : "") +
                "Only recorded activity is visible. Coverage comparisons and master export need two aligned logs."
            : $"{view.Observations:N0} observations → {raid.Result.Events.Count:N0} log lines. " +
                (excluded == 0 ? "" : $"{excluded} excluded; see Clocks. ") +
                $"{view.LeanMatches:N0} one-second matches follow the learned clock lean and {view.Uncertain:N0} stay uncertain; both count once. " +
                $"{view.PossibleLag:N0} possible lag events kept separate. Export uses the full window.";
        return new RaidResult(raid.Reference, raid.Server, Stamp(raid.Start), Stamp(raid.End), raid.FileName, view.Names.Length,
            raid.Observers, view.Combat, view.Recovered, view.Uncertain, view.LeanMatches, view.PossibleLag,
            !single && view.Combat > 0, status, clocks, zones);
    }

    // What a raid list shows a raid fought, at most this long.
    public const int MaxFought = 160;

    // The bosses and raids the merged raid fought (RaidEncounters), the raid page name they suggest, and what that name
    // lists without the day (empty when it fought no boss).
    public static RaidEncounterView Encounters(Analysis view) => Encounters(view.Raid.Start, RaidEncounters.Find(view));

    public static RaidEncounterView Encounters(DateTime start, IReadOnlyList<RaidEncounter> found) =>
        new(RaidEncounters.Title(start, found), Fought(found),
            [.. found.Select(e => new RaidEncounterRow(e.Name, e.Raid, e.Zone, Stamp(e.Start), Stamp(e.End), e.Attempts,
                e.Killed is { } killed ? Stamp(killed) : null, e.Events))]);

    // What RaidEncounters.Title lists after the day, with room for MaxFought characters: the raids fought, or the bosses
    // when none was in a raid the game names, only the ones killed when any were; "A, B + 2 more" when they don't fit.
    private static string Fought(IReadOnlyList<RaidEncounter> found)
    {
        var raids = found.Where(e => e.Raid != null).ToArray();
        var fought = raids.Length > 0 ? raids : found;
        var killed = fought.Where(e => e.Killed != null).ToArray();
        var names = (killed.Length > 0 ? killed : fought).Select(e => e.Raid ?? e.Name)
            .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        if (names.Length == 0) return "";
        for (var shown = names.Length; shown > 1; shown--)
        {
            var more = names.Length - shown;
            var text = string.Join(", ", names.Take(shown)) + (more > 0 ? $" + {more} more" : "");
            if (text.Length <= MaxFought) return text;
        }
        var only = names[0] + (names.Length > 1 ? $" + {names.Length - 1} more" : "");
        return only.Length <= MaxFought ? only : only[..(MaxFought - 1)] + "…";
    }

    private static string Stamp(DateTime time) => time.ToString(Format, CultureInfo.InvariantCulture);
}

public sealed record RaidSession(string Start, string End, string Kind, bool LikelyRaid, int Rejoins, string Evidence);
public sealed record RaidClock(string Character, int? Offset, int Evidence, string Reason, string Lean);
public sealed record RaidZoneRow(string Time, string Text, string[] Observers);
// Name is the boss, or the raid's name for a raid fought with no boss found in it; Killed is null when it didn't die.
public sealed record RaidEncounterRow(string Name, string? Raid, string? Zone, string Start, string End, int Attempts,
    string? Killed, int Events);
public sealed record RaidEncounterView(string Title, string Fought, RaidEncounterRow[] Encounters);
public sealed record RaidResult(string Reference, string Server, string Start, string End, string FileName, int Aligned,
    int Observers, int Combat, int Recovered, int Uncertain, int LeanMatches, int PossibleLag, bool Exportable,
    string Status, RaidClock[] Clocks, RaidZoneRow[] Zones);
