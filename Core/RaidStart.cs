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
            found.Encounters);
    }

    private static string Stamp(DateTime time) => time.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture);
}

// Start and End are 'yyyy-MM-dd HH:mm:ss' on Reference's clock; Characters is the reference first, then the boxed ones.
public sealed record RaidStartView(string Title, string Reference, string Server, string Start, string End,
    string[] Characters, RaidEncounterRow[] Encounters);
