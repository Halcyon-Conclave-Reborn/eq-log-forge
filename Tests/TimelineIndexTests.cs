namespace Forge.Tests;

[TestClass]
public class TimelineIndexTests
{
    private static readonly DateTime Start = new(2026, 12, 27, 23, 59, 57);
    private static DateTime At(int second) => Start.AddSeconds(second);

    private static Analysis Build()
    {
        static UnionEvent Event(int second, string text, params string[] names) =>
            new(At(second), names.Select(n => new Witness(n, EqParser.Parse(At(second), 1, n, text)!)).ToArray(), false);
        const string melee = "Borin slashes a bat for 17 points of damage.";
        return new(new Raid("teek", "Aria", Start, At(10), [],
            new([new("Aria", 0, 0, ""), new("Borin", 0, 0, "")],
                [Event(0, melee, "Aria"), Event(2, melee, "Borin"), Event(2, melee, "Borin"),
                 Event(2, "Dot hit a bat for 50 points of fire damage by Flame.", "Borin"),
                 Event(2, "Calen healed Borin for 12 hit points.", "Aria", "Borin"),
                 Event(5, "Calen begins casting Remedy.", "Borin"), Event(10, melee, "Aria", "Borin")]),
            [new("Aria", At(0), "You have entered The Great Divide.", EventKind.Zone),
             new("Aria", At(1), "You flee in panic.", EventKind.Fear),
             new("Aria", At(4), "You are no longer afraid.", EventKind.FearEnd),
             new("Aria", At(7), "LOADING, PLEASE WAIT...", EventKind.Loading)]));
    }

    [TestMethod]
    public void ZoomRetainsEmptyBinsAndBothEndpointsAcrossMidnight()
    {
        var timeline = Build().Timeline;
        var bins = timeline.Slices(At(2), At(10), 4);
        Assert.AreEqual(3, bins.Length);
        Assert.AreEqual(4, bins[0].Count);
        Assert.AreEqual(1, bins[0].Seen["Aria"]);
        Assert.AreEqual(4, bins[0].Seen["Borin"]);
        Assert.AreEqual(0, bins[1].Count);
        Assert.AreEqual(1, bins[2].Count);
        var uneven = timeline.Slices(At(1), At(10), 4);
        Assert.AreEqual(4, uneven.Length);
        for (int i = 0; i < uneven.Length; i++)
        {
            Assert.AreEqual(At(1 + i * 3), uneven[i].Start);
            Assert.AreEqual(At(Math.Min(10, 3 + i * 3)), uneven[i].End);
        }
        Assert.AreEqual(10, timeline.Slices(At(1), At(10), 500).Length);
        Assert.AreEqual(1, timeline.Slices(At(10), At(10), 500).Single().Count);
    }

    [TestMethod]
    public void HoverCountsOnlyMissingCombatAndUsesOverlappingEvidence()
    {
        var timeline = Build().Timeline;
        var hover = timeline.Describe("Aria", At(2), At(2));
        foreach (var expected in new[] { "1 of 4", "25%", "Missing 3", "Borin 2", "Dot 1",
            "Melee 2", "Spell 1", "The Great Divide", "Fear", "You flee in panic." })
            Assert.IsTrue(hover.Contains(expected), hover);
        Assert.IsFalse(hover.Contains("Calen"));
        var quiet = timeline.Describe("Aria", At(4), At(5));
        Assert.IsTrue(quiet.Contains("No combat"));
        Assert.IsFalse(quiet.Contains('%'));
        Assert.IsFalse(quiet.Contains("Fear"));
        Assert.IsFalse(timeline.Describe("Aria", At(9), At(9)).Contains("The Great Divide"));
    }

    [TestMethod]
    public void FullMissesStopAtQuietIntervalsAndDoNotIncludePartialCoverage()
    {
        var view = Build();
        var bins = view.Timeline.Slices(Start, At(10), 11);
        var gap = view.Timeline.Gaps("Borin", bins).Single();
        Assert.AreEqual(Start, gap.Start);
        Assert.AreEqual(Start, gap.End);
        Assert.AreEqual(1, gap.Missed);
        Assert.IsFalse(gap.DifferentZone);
        Assert.IsFalse(view.Timeline.Gaps("Aria", bins).Any());
    }

    [TestMethod]
    public void MissingStormGiantHasZoneEvidenceButBorinFearIsNotAZoningGap()
    {
        var raid = Sample.Build("Aria", Sample.Start, Sample.Start.AddSeconds(719));
        var timeline = new Analysis(raid).Timeline;
        var bins = timeline.Slices(raid.Start, raid.End, 300);
        var gap = timeline.Gaps("Aria", bins).Single();
        Assert.AreEqual(211, gap.Missed);
        Assert.IsTrue(gap.DifferentZone);
        Assert.AreEqual("The Great Divide", gap.ReportingZone);
        StringAssert.Contains(timeline.Describe("Aria", gap.Start, gap.End), "Combat reported in The Great Divide");
        Assert.IsFalse(timeline.Gaps("Borin", bins).Any(g => g.DifferentZone));
        var loading = raid with
        {
            Boundaries = raid.Boundaries.Append(
            new Boundary("Calen", gap.Start.AddSeconds(5), "LOADING, PLEASE WAIT...", EventKind.Loading)).ToArray()
        };
        Assert.IsFalse(new Analysis(loading).Timeline.Gaps("Aria", bins).Single().DifferentZone);
        var split = raid with
        {
            Boundaries = raid.Boundaries.Append(
            new Boundary("Calen", gap.Start.AddSeconds(-1), "You have entered The Bazaar.", EventKind.Zone)).ToArray()
        };
        Assert.IsFalse(new Analysis(split).Timeline.Gaps("Aria", bins).Single().DifferentZone);
    }

    [TestMethod]
    public void RangeIncludesAllEventsAtBothBoundsAndNotOnlyCombat()
    {
        var view = Build();
        var events = view.Range(At(2), At(5)).ToArray();
        Assert.AreEqual(5, events.Length);
        Assert.AreEqual(EventKind.Cast, events[^1].Representative.Kind);
        Assert.AreEqual(4, view.Range(At(2), At(2)).Count());
        Assert.IsFalse(view.Range(At(11), At(12)).Any());
    }
}
