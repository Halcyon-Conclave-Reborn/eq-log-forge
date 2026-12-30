using System.Globalization;

namespace Forge.Tests;

[TestClass]
public sealed class BoxedLogsTests
{
    private readonly string folder = Directory.CreateTempSubdirectory("forge-boxed-").FullName;
    private static readonly DateTime Start = new(2026, 12, 27, 19, 0, 0);

    [TestCleanup]
    public void Clean() => Directory.Delete(folder, true);

    private LogSource Log(string file, int hits, int offset = 0)
    {
        var path = Path.Combine(folder, file);
        File.WriteAllLines(path, Enumerable.Range(0, hits).Select(i => Start.AddSeconds(offset + i)
            .ToString("[ddd MMM dd HH:mm:ss yyyy] ", CultureInfo.InvariantCulture) + "You hit a giant for 10 points of damage."));
        return LogReader.DiscoverForImport([path]).Single();
    }

    [TestMethod]
    public void ScreensOutLogsThatCannotHoldABoxedCharacter()
    {
        var main = Log("eqlog_Aria_teek.txt", 1);
        var since = Start - RaidClip.Lead;
        Assert.AreEqual(BoxedVerdict.Renamed, BoxedLogs.Screen(Log("raid.txt", 1), main, Start, Start));
        Assert.AreEqual(BoxedVerdict.SameCharacter, BoxedLogs.Screen(Log("eqlog_aria_teek_old.txt", 1), main, Start, Start));
        Assert.AreEqual(BoxedVerdict.OtherServer, BoxedLogs.Screen(Log("eqlog_Borin_tunare.txt", 1), main, Start, Start));
        var borin = Log("eqlog_Borin_teek.txt", 1);
        Assert.AreEqual(BoxedVerdict.NotWrittenSince, BoxedLogs.Screen(borin, main, Start, since.AddSeconds(-1)));
        Assert.IsNull(BoxedLogs.Screen(borin, main, Start, since));
    }

    [TestMethod]
    public void NeedsTenCombatLinesAndKeepsTheFullestCopyPerCharacter()
    {
        var end = Start.AddMinutes(5);
        var empty = RaidClip.Collect(Log("eqlog_Borin_teek.txt", 20, -7200), Start, end);
        var little = RaidClip.Collect(Log("eqlog_Cal_teek.txt", BoxedLogs.MinimumCombat - 1), Start, end);
        var cal = RaidClip.Collect(Log("eqlog_Cal_teek_copy.txt", BoxedLogs.MinimumCombat), Start, end);
        var dan = RaidClip.Collect(Log("eqlog_Dan_teek.txt", 12), Start, end);
        var fuller = RaidClip.Collect(Log("eqlog_cal_teek_full.txt", 15), Start, end);
        Assert.AreEqual(BoxedVerdict.NoLines, BoxedLogs.Judge(empty));
        Assert.AreEqual(BoxedVerdict.LittleCombat, BoxedLogs.Judge(little));
        Assert.AreEqual(BoxedVerdict.Boxed, BoxedLogs.Judge(cal));

        CollectionAssert.AreEqual(new[] { fuller, dan }, BoxedLogs.Best([cal, dan, fuller]));
    }
}
