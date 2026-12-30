using System.Globalization;

namespace Forge.Tests;

[TestClass]
public sealed class RaidStartTests
{
    private readonly string folder = Directory.CreateTempSubdirectory("forge-start-").FullName;
    private static readonly DateTime Start = new(2026, 12, 17, 16, 0, 0);

    [TestCleanup]
    public void Clean() => Directory.Delete(folder, true);

    private static string Line(int seconds, string action) =>
        Start.AddSeconds(seconds).ToString("[ddd MMM dd HH:mm:ss yyyy] ", CultureInfo.InvariantCulture) + action;

    // A hit every ten seconds from first through last.
    private static IEnumerable<string> Hits(string who, string target, int first, int last) =>
        Enumerable.Range(0, (last - first) / 10 + 1).Select(i => Line(first + i * 10, $"{who} {target} for 100 points of damage."));

    private LogSource Log(string character, IEnumerable<string> lines)
    {
        var path = Path.Combine(folder, $"eqlog_{character}_teek.txt");
        File.WriteAllLines(path, lines);
        return LogReader.Discover([path]).Single();
    }

    // The clip a raider makes of their raid and a character they boxed, then the settings a raid page would start with.
    [TestMethod]
    public void SuggestsTheRaidsWindowAndANameFromTheRaidsItFought()
    {
        var aria = Log("Aria", [
            Line(-7200, "You have entered The Grounds."),
            Line(-3600, "You say, 'secret'"),
            Line(0, "You have entered House of Thule - First Floor."),
            Line(5, "You have joined the raid."),
            .. Hits("You slash", "Anagorn", 600, 800), Line(800, "You have slain Anagorn!"),
            Line(1500, "You have entered The Roots of Evil."),
            .. Hits("You slash", "Thornbustle", 1600, 1700), Line(1700, "You have slain Thornbustle!"),
            Line(1800, "You were removed from the raid.")]);
        var borin = Log("Borin", [
            Line(0, "You have entered House of Thule - First Floor."),
            .. Hits("Aria slashes", "Anagorn", 600, 800), Line(800, "Anagorn has been slain by Aria!"),
            Line(1500, "You have entered The Roots of Evil."),
            .. Hits("Aria slashes", "Thornbustle", 1600, 1700), Line(1700, "Thornbustle has been slain by Aria!")]);
        var session = SessionFinder.Find(aria).Single(s => s.LikelyRaid);
        var parts = new[] { aria, borin }.Select(s => RaidClip.Collect(s, session.Start, session.End)).ToArray();
        var zip = RaidClip.Save(parts, Path.Combine(folder, "clip")).Path;

        var view = RaidStart.Suggest(LogReader.DiscoverForImport([zip]), "aria", session.Start, session.End);

        Assert.AreEqual("Thu Dec 17 · Tick Tock, The Roots of Evil", view.Title);
        Assert.AreEqual(("Aria", "teek"), (view.Reference, view.Server));
        Assert.AreEqual(("2026-12-17 16:00:05", "2026-12-17 16:30:00"), (view.Start, view.End));
        CollectionAssert.AreEqual(new[] { "Aria", "Borin" }, view.Characters);
        CollectionAssert.AreEqual(new[] { "Anagorn", "Thornbustle" }, view.Encounters.Select(e => e.Name).ToArray());
        CollectionAssert.AreEqual(new[] { "Tick Tock", "The Roots of Evil" }, view.Encounters.Select(e => e.Raid).ToArray());
        Assert.AreEqual("2026-12-17 16:13:20", view.Encounters[0].Killed);
    }
}
