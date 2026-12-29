namespace Forge.Tests;

[TestClass]
public sealed class EventComparisonTests
{
    private static readonly string[] Pair = ["A", "B"];

    private static EventDifference Missed(DateTime time, long amount, string missedBy, string reason)
    {
        var seenBy = missedBy == "A" ? "B" : "A";
        var e = new Observation(time, 1, EventKind.Damage, "Ada", "Boss", amount, "x", "Hit");
        return new(new(time, [new(seenBy, e)], false),
            Pair.Select(o => new Sighting(o, o != missedBy, true, o == missedBy ? reason : "")).ToArray(), true);
    }

    [TestMethod]
    public void SummarySeparatesWhoMissedAndPreservesRepeatedHitsAtWindowEdges()
    {
        var start = Sample.Start;
        var rows = new[]
        {
            Missed(start.AddSeconds(-1), 100, "B", "Ignored"),
            Missed(start, 10, "B", "Loading"),
            Missed(start, 10, "B", "Loading"),
            Missed(start.AddSeconds(4), 30, "B", "Control loss"),
            Missed(start.AddSeconds(9), 50, "B", "Loading"),
            Missed(start.AddSeconds(9), 200, "A", "Loading")
        };
        var summary = DifferenceSummary.Create(rows, Pair, start, start.AddSeconds(9), 3);
        Assert.AreEqual(3, summary.Contexts.Length);
        var loading = summary.Contexts.Single(c => c.Side == "Missed by B" && c.Context == "Loading");
        Assert.AreEqual((1, 3, 70L), (loading.Lane, loading.Count, loading.Amount));
        Assert.HasCount(3, loading.Rows);
        Assert.AreEqual(.7, loading.Share);
        Assert.AreEqual(1d, summary.Contexts.Single(c => c.Side == "Missed by A").Share);
        Assert.AreEqual(200L, summary.Peak);
        CollectionAssert.AreEqual(new long[] { 20, 50 }, loading.Buckets.Select(b => b.Amount).ToArray());
        Assert.AreEqual(start.AddSeconds(8), loading.Buckets[1].Start);
        Assert.AreEqual(start.AddSeconds(9), loading.Buckets[1].End);
        Assert.AreEqual(300L, summary.Contexts.Sum(c => c.Amount));
    }

    [TestMethod]
    public void OneSecondWithZeroHealingHasNoInventedShare()
    {
        var t = Sample.Start;
        var context = DifferenceSummary.Create([Missed(t, 0, "B", "Loading")], Pair, t, t).Contexts.Single();
        Assert.IsNull(context.Share);
        Assert.AreEqual(t, context.Buckets.Single().End);
        Assert.IsEmpty(DifferenceSummary.Create([], Pair, t, t).Contexts);
    }

    [TestMethod]
    public void ExactMetricAndTimeScopeReconcilePairsAndAllObservers()
    {
        var start = Sample.Start;
        var end = start.AddSeconds(20);
        UnionEvent Row(int second, string action, params string[] names)
        {
            var t = start.AddSeconds(second);
            return new(t, names.Select(n => new Witness(n, EqParser.Parse(t, second, n, action)!)).ToArray(), false);
        }
        var events = new[]
        {
            Row(0, "Aria hits a bat for 10 points of damage.", "A"),
            Row(1, "Aria hits a bat for 20 points of damage.", "A", "B"),
            Row(2, "Aria hits a bat for 30 points of damage.", "A", "C"),
            Row(3, "Aria hits a bat for 40 points of damage.", "B"),
            Row(4, "Aria hits a bat for 50 points of damage.", "C"),
            Row(5, "Aria`s pet hits a bat for 60 points of damage.", "B"),
            Row(6, "A bat hits Aria for 70 points of damage.", "B"),
            Row(7, "Aria healed Bob for 80 hit points.", "B")
        };
        var raid = new Raid("teek", "A", start, end, [],
            new([new("A", 0, 0, ""), new("B", 0, 0, ""), new("C", 0, 0, "")], events),
            [new("A", start.AddSeconds(2), "You lose control of yourself!", EventKind.ControlLost),
             new("A", start.AddSeconds(5), "You are no longer afraid.", EventKind.FearEnd)]);
        var view = new Analysis(raid);
        var from = start.AddSeconds(1);
        var scoped = view.MetricEvents(from, end, EventKind.Damage, false, "aria").ToArray();
        var rows = new EventComparison(view, scoped, "A", "B", from, end).Rows;
        Assert.AreEqual(4, rows.Length);
        Assert.AreEqual(20L, rows.Single(r => r.Group == VisibilityGroup.All).Amount);
        Assert.AreEqual(30L, rows.Single(r => r.SeenBy == "A only").Amount);
        Assert.AreEqual(40L, rows.Single(r => r.SeenBy == "B only").Amount);
        Assert.AreEqual("A: Control loss", rows.Single(r => r.SeenBy == "B only").Context);
        Assert.AreEqual(50L, rows.Single(r => r.Group == VisibilityGroup.Neither).Amount);
        Assert.AreEqual(view.Compare(from, end, EventKind.Damage).Single(r => r.Actor == "Aria").Combined,
            rows.Sum(r => r.Amount));
        Assert.AreEqual(70L, view.MetricEvents(from, end, EventKind.Damage, true, "Aria").Single().Representative.Amount);
        Assert.AreEqual(80L, view.MetricEvents(from, end, EventKind.Heal, false, "Aria").Single().Representative.Amount);

        // All three at once: one row per event, with every observer's view of it.
        string[] all = ["A", "B", "C"];
        var three = new EventComparison(view, scoped, all, from, end).Rows;
        CollectionAssert.AreEqual(new[] { "A + B", "A + C", "B only", "C only" }, three.Select(r => r.SeenBy).ToArray());
        Assert.IsTrue(three.All(r => r.Group == VisibilityGroup.Partial));
        CollectionAssert.AreEqual(new[] { "✗ control", "✓", "✗" }, three[2].Marks);
        Assert.AreEqual("A: Control loss  ·  C: No matching event", three[2].Context);
        var totals = EventComparison.Totals(all, three);
        CollectionAssert.AreEqual(new[] { 50L, 60L, 80L }, totals.Select(t => t.SeenAmount).ToArray());
        Assert.AreEqual((2, 90L), (totals[0].Missed, totals[0].MissedAmount));
        var summary = DifferenceSummary.Create(three, all, from, end);
        var missedByB = summary.Contexts.Single(c => c.Side == "Missed by B");
        Assert.AreEqual((2, 80L, EventComparison.NoMatch), (missedByB.Count, missedByB.Amount, missedByB.Context));
        var missedByA = summary.Contexts.Single(c => c.Side == "Missed by A");
        Assert.AreEqual((2, 90L, "Control loss"), (missedByA.Count, missedByA.Amount, missedByA.Context));
        Assert.ThrowsExactly<ArgumentException>(() => new EventComparison(view, scoped, ["A"], from, end));
    }
}
