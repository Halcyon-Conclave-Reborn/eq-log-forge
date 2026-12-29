namespace Forge.Tests;

[TestClass]
public class CoverageTimelineTests
{
    private static Analysis SampleRaid(int seconds, Dictionary<string, FileSpan>? spans = null)
    {
        var raid = Sample.Build("Aria", Sample.Start, Sample.Start.AddSeconds(seconds));
        return new(spans == null ? raid : raid with { FileSpans = spans });
    }

    [TestMethod]
    public void RowsShowTheMissedFightAndObserverStatusesWithTheDesktopWording()
    {
        var view = SampleRaid(719);
        var timeline = CoverageTimeline.Create(view, 300);
        CollectionAssert.AreEqual(view.Names, timeline.Rows.Select(r => r.Name).ToArray());
        Assert.AreEqual(720, timeline.Length);
        Assert.AreEqual(view.Combat, timeline.Activity.Sum());
        Assert.AreEqual(720, timeline.Activity.Length * timeline.BinSeconds);
        Assert.AreEqual("The Great Divide", timeline.Zones.Single().Zone);

        var aria = timeline.Rows[0];
        Assert.IsTrue(aria.Reference);
        Assert.AreEqual($"{100d * aria.Seen / view.Combat:0.#}%", aria.Coverage);
        var gap = aria.Gaps.Single();
        Assert.IsTrue(gap.InFile);
        Assert.AreEqual("211 events missed · Different zone", gap.Label);
        StringAssert.Contains(gap.Detail, "Combat reported in The Great Divide");
        Assert.IsFalse(gap.Detail.Contains('\r'));
        Assert.AreEqual(0, aria.Counts.Skip(gap.Start / timeline.BinSeconds).Take((gap.End - gap.Start + 1) / timeline.BinSeconds).Sum());

        var death = aria.Marks.Single(m => m.Status == "Death");
        Assert.AreEqual(("death", "Death → next action"), (death.Kind, death.Label));
        Assert.IsTrue(death.Recovery > death.Start && death.Last == death.Recovery - 1);
        Assert.AreEqual("zone", aria.Marks.Single(m => m.Status == "Release").Kind);
        Assert.AreEqual(("return", "Rez"), aria.Marks.Where(m => m.Status == "Resurrection").Select(m => (m.Kind, m.Label)).Single());
        CollectionAssert.AreEqual(new[] { "The Great Divide", "The Plane of Knowledge", "The Great Divide" },
            aria.Marks.Where(m => m.Status == "Zone entry").Select(m => m.Zone).ToArray());
        CollectionAssert.IsSubsetOf(new[] { "fear", "control" }, timeline.Rows[1].Marks.Select(m => m.Kind).ToArray());
    }

    [TestMethod]
    public void CombatBeforeOrAfterTheFileIsNoFileRatherThanMissed()
    {
        var whole = CoverageTimeline.Create(SampleRaid(400), 200).Rows[0].Gaps.Single();
        var end = Sample.Start.AddSeconds(330);
        var row = CoverageTimeline.Create(SampleRaid(400, new() { ["Aria"] = new(Sample.Start.AddHours(-1), end) }), 200).Rows[0];
        Assert.AreEqual(0, row.FileFirst);
        Assert.AreEqual(330, row.FileLast);
        Assert.IsNull(row.Covers);
        Assert.AreEqual(2, row.Gaps.Length);
        var (missed, outside) = (row.Gaps[0], row.Gaps[1]);
        Assert.AreEqual((whole.Start, whole.End), (missed.Start, outside.End));
        Assert.AreEqual(missed.End + 1, outside.Start);
        Assert.AreEqual(whole.Missed, missed.Missed + outside.Missed);
        Assert.IsTrue(missed.InFile && missed.Label.StartsWith($"{missed.Missed:N0} events missed"));
        Assert.IsFalse(outside.InFile);
        Assert.AreEqual("no file", outside.Label);
        StringAssert.Contains(outside.Detail, "No file: this log ends at 19:05:30");

        var late = CoverageTimeline.Create(SampleRaid(719, new() { ["Calen"] = new(Sample.Start.AddMinutes(6), Sample.Start.AddDays(1)) }), 300);
        Assert.AreEqual("log covers 19:06–19:11", late.Rows.Single(r => r.Name == "Calen").Covers);
    }

    [TestMethod]
    public void SingleAlignedLogIsSoloAndListsTheExcludedLog()
    {
        var start = new DateTime(2026, 12, 27, 23, 59, 50);
        var hit = EqParser.Parse(start.AddSeconds(3), 1, "Aria", "Borin slashes a bat for 17 points of damage.")!;
        var raid = new Raid("teek", "Aria", start, start.AddSeconds(20), [],
            new([new("Aria", 0, 9, ""), new("Borin", null, 0, "No shared moments")],
                [new(hit.Time, [new("Aria", hit)], false)]), []);
        var timeline = CoverageTimeline.Create(new Analysis(raid), 300);
        Assert.IsTrue(timeline.Single);
        Assert.AreEqual(21, timeline.Activity.Length);
        Assert.AreEqual("Solo", timeline.Rows.Single().Coverage);
        Assert.AreEqual(0, timeline.Rows[0].Gaps.Length);
        CollectionAssert.AreEqual(new[] { "Borin" }, timeline.Excluded);
        Assert.AreEqual(("2026-12-27 23:59:50", "2026-12-28 00:00:10"), (timeline.Start, timeline.End));
    }
}
