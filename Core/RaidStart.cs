using System.Globalization;

namespace Forge;

// A new shared raid page's settings, read from one raider's clip (their own log, then the characters they boxed): the raid
// they picked, on their own clock, and a name from the raids and bosses it fought (RaidEncounters), so a raider can start
// a page from their log without typing any of it. The web page (WebForge's Bridge.Start) shows these for them to change.
public static class RaidStart
{
    public static RaidStartView Suggest(IReadOnlyList<LogSource> clip, string reference, DateTime start, DateTime end,
        CancellationToken token = default)
    {
        var raid = Raid.Build(clip, reference, start, end, token);
        var found = RaidViews.Encounters(new Analysis(raid));
        var characters = clip.Select(s => s.Character).Distinct(StringComparer.OrdinalIgnoreCase)
            .OrderByDescending(c => c.Equals(raid.Reference, StringComparison.OrdinalIgnoreCase)).ToArray();
        return new(found.Title, raid.Reference, raid.Server, Stamp(raid.Start), Stamp(raid.End), characters,
            found.Encounters, RaidRoster.Of(raid));
    }

    // Whether a clip is of a raid page's raid: its raid (start, end on the raider's clock) lines up with the page's times
    // (pageStart, pageEnd on the page's clock, RaidWindowMatch.Line), and how many of the page's people (pageRoster) are in it.
    public static RosterCheck Check(IReadOnlyList<LogSource> clip, string reference, DateTime start, DateTime end,
        DateTime pageStart, DateTime pageEnd, IReadOnlyCollection<string> pageRoster, CancellationToken token = default)
    {
        var raid = Raid.Build(clip, reference, start, end, token);
        var overlap = RaidRoster.Compare(RaidRoster.Of(raid), pageRoster);
        return new(RaidWindowMatch.Line(raid.Start, raid.End, pageStart, pageEnd) != null, overlap.Shared, overlap.Mine,
            overlap.Theirs, overlap.Same);
    }

    private static string Stamp(DateTime time) => time.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture);
}

// Start and End are 'yyyy-MM-dd HH:mm:ss' on Reference's clock; Characters is the reference first, then the boxed ones.
// Roster is who the clip shows on the raid (RaidRoster), to find a raid page it already has.
public sealed record RaidStartView(string Title, string Reference, string Server, string Start, string End,
    string[] Characters, RaidEncounterRow[] Encounters, string[] Roster);

// LinesUp: the clip's raid and the page's times line up. Shared of the clip's Mine characters are among the page's Theirs;
// Same: enough to be the same raid (RosterOverlap).
public sealed record RosterCheck(bool LinesUp, int Shared, int Mine, int Theirs, bool Same);
