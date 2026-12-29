using System.Globalization;

namespace Forge.Tests;

[TestClass]
public sealed class ObserverFinderTests
{
    private readonly string folder = Directory.CreateTempSubdirectory("forge-observer-").FullName;
    private static readonly DateTime Start = new(2026, 12, 27, 23, 58, 0);

    [TestCleanup]
    public void Cleanup()
    {
        foreach (var path in Directory.EnumerateFiles(folder)) File.Delete(path);
        Directory.Delete(folder);
    }

    private LogSource Log(string file, string player, int offset = 0, int count = 8, bool repeat = false)
    {
        var path = Path.Combine(folder, file);
        File.WriteAllLines(path, Enumerable.Range(0, count).Select(i =>
        {
            var stamp = Start.AddSeconds(offset + i + (i == 2 ? 1 : 0))
                .ToString("[ddd MMM dd HH:mm:ss yyyy] ", CultureInfo.InvariantCulture);
            int amount = repeat ? 100 : 100 + i;
            string attack = player == "You" ? "You slash" : $"{player} slashes";
            return stamp + (i % 2 == 0 ? $"{attack} a giant for {amount} points of damage."
                : $"Borin healed {player} for {amount} hit points by Remedy.");
        }));
        return LogReader.DiscoverForImport([path]).Single();
    }

    [TestMethod]
    public void SuggestsObserverAcrossClocksAndRequiresAgreement()
    {
        var unknown = Log("raid.txt", "You");
        var a = Log("eqlog_Bob_teek.txt", "Aria", 7200);
        var b = Log("eqlog_Cal_teek.txt", "Aria", -5, 6);
        var conflict = Log("eqlog_Dan_teek.txt", "Other", 2);
        Assert.AreEqual(new ObserverHint("Aria", 8, 2), ObserverFinder.Suggest([unknown], [a, b])[unknown]);
        Assert.IsEmpty(ObserverFinder.Suggest([unknown], [a, conflict]));
        Assert.IsEmpty(ObserverFinder.Suggest([unknown], []));
    }

    [TestMethod]
    public void AnotherUnnamedExcerptCanSupplyNamedEvidence()
    {
        var first = Log("raid.txt", "You");
        var second = Log("more.txt", "Aria", 9);
        var hints = ObserverFinder.Suggest([first, second], []);
        Assert.AreEqual("Aria", hints[first].Character);
        Assert.IsFalse(hints.ContainsKey(second));
    }

    [TestMethod]
    public void WeakRepeatedOrCompetingCandidatesDoNotPreFill()
    {
        var unknown = Log("raid.txt", "You");
        var weak = Log("eqlog_A_teek.txt", "Aria", count: 4);
        Assert.IsEmpty(ObserverFinder.Suggest([unknown], [weak]));
        var a = Log("eqlog_B_teek.txt", "Aria");
        var b = Log("eqlog_C_teek.txt", "Other");
        File.AppendAllLines(a.Path, File.ReadAllLines(b.Path));
        Assert.IsEmpty(ObserverFinder.Suggest([unknown], [a]));
        var repeated = Log("repeated.txt", "You", repeat: true);
        Assert.IsEmpty(ObserverFinder.Suggest([repeated], [b]));
    }
}
