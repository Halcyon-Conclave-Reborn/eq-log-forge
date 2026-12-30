using System.Globalization;
using System.Text.Json;

namespace Forge.Tests;

// The roster match (RaidRoster, RaidWindowMatch.Line) on real raid logs, which can't be committed. Runs when FORGE_ROSTER_LOGS
// names a JSON file: { "reference": "<character>", "day": "yyyy-MM-dd", "page": ["<log or clip>", ...],
// "other": [{ "path": "<log>", "day": "yyyy-MM-dd" }] }. The page is the night's raid merged from all "page" logs;
// each of those logs on its own must match it, and each "other" log's raid that day must not.
[TestClass]
public sealed class RaidRosterRealLogTests
{
    public TestContext TestContext { get; set; } = null!;

    [TestMethod]
    public void EachLogOfARaidMatchesItsMergedPageAndAnotherNightsDoesNot()
    {
        var file = Environment.GetEnvironmentVariable("FORGE_ROSTER_LOGS");
        if (string.IsNullOrEmpty(file)) Assert.Inconclusive("Set FORGE_ROSTER_LOGS to run the roster match on real logs.");
        using var config = JsonDocument.Parse(File.ReadAllText(file));
        var root = config.RootElement;
        var paths = root.GetProperty("page").EnumerateArray().Select(p => p.GetString()!).ToArray();

        var all = LogReader.Discover(paths);
        var (start, end) = Night(all, root.GetProperty("day").GetString()!);
        var page = Raid.Build(all, root.GetProperty("reference").GetString()!, start, end);
        var roster = RaidRoster.Of(page);
        TestContext.WriteLine($"page {Stamp(page.Start)}-{Stamp(page.End)}: {roster.Length} on the roster");

        foreach (var (path, i) in paths.Select((p, i) => (p, i + 1)))
        {
            var (overlap, lines, window) = Against(path, root.GetProperty("day").GetString()!, page, roster);
            TestContext.WriteLine($"log {i} {window}: lines up {lines}, shared {overlap.Shared} of its {overlap.Mine}, page {overlap.Theirs}, same {overlap.Same}");
            Assert.IsTrue(lines && overlap.Same, $"log {i}");
        }
        foreach (var (other, i) in root.GetProperty("other").EnumerateArray().Select((o, i) => (o, i + 1)))
        {
            var (overlap, lines, window) = Against(other.GetProperty("path").GetString()!, other.GetProperty("day").GetString()!, page, roster);
            TestContext.WriteLine($"other {i} {window}: lines up {lines}, shared {overlap.Shared} of its {overlap.Mine}, page {overlap.Theirs}, same {overlap.Same}");
            Assert.IsFalse(lines && overlap.Same, $"other {i}");
        }
    }

    // One log's raid that day, as its raider would start a page from it, against the page.
    private static (RosterOverlap Overlap, bool LinesUp, string Window) Against(string path, string day, Raid page, string[] roster)
    {
        var logs = LogReader.Discover([path]);
        var (start, end) = Night(logs, day);
        var raid = Raid.Build(logs, logs[0].Character, start, end);
        return (RaidRoster.Compare(RaidRoster.Of(raid), roster), RaidWindowMatch.Line(raid.Start, raid.End, page.Start, page.End) != null,
            $"{Stamp(raid.Start)}-{Stamp(raid.End)}");
    }

    // The longest likely raid that starts on the day (or the longest session, for a log cut to the raid with nothing in
    // it the session finder takes for one).
    private static (DateTime, DateTime) Night(IReadOnlyCollection<LogSource> logs, string day)
    {
        var sessions = RaidViews.Sessions(logs).Where(s => s.Start.StartsWith(day, StringComparison.Ordinal)).ToArray();
        var session = (sessions.Any(s => s.LikelyRaid) ? sessions.Where(s => s.LikelyRaid) : sessions)
            .MaxBy(s => Time(s.End) - Time(s.Start)) ?? throw new AssertFailedException($"No raid on {day}.");
        return (Time(session.Start), Time(session.End));
    }

    private static DateTime Time(string stamp) => DateTime.ParseExact(stamp, "yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture);
    private static string Stamp(DateTime time) => time.ToString("MM-dd HH:mm", CultureInfo.InvariantCulture);
}
