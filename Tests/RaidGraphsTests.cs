namespace Forge.Tests;

[TestClass]
public sealed class RaidGraphsTests
{
    private static readonly DateTime Start = new(2026, 12, 17, 16, 0, 0);
    private static int lines;

    private static UnionEvent Line(int second, string who, string action, string? alsoSeenBy = null)
    {
        var e = EqParser.Parse(Start.AddSeconds(second), Interlocked.Increment(ref lines), who, action) ?? throw new ArgumentException(action);
        return new(e.Time, alsoSeenBy == null ? [new(who, e)] : [new(who, e), new(alsoSeenBy, e)], false);
    }

    // A mob's line, as the reader makes them (EventKind.Speech).
    private static UnionEvent Said(int second, string mob, string text, string target = "") =>
        new(Start.AddSeconds(second), [new("Aria", new(Start.AddSeconds(second), Interlocked.Increment(ref lines), EventKind.Speech,
            mob, target, 0, $"SPEECH|{mob}|{target}", text))], false);

    private static Analysis Build(IEnumerable<Boundary> boundaries, params UnionEvent[] events) =>
        new(new Raid("teek", "Aria", Start, Start.AddHours(3), [],
            new([new("Aria", 0, 9, ""), new("Borin", 0, 9, "")], [.. events.OrderBy(e => e.Time)]),
            [new("Aria", Start, "You have entered The Grounds.", EventKind.Zone), .. boundaries]));

    private static Analysis Night() => Build([new("Aria", Start.AddSeconds(3640),
            "As Miragul loses interest in you, the scene before you fades.", EventKind.Reset)],
        Line(0, "Aria", "Fennix says, 'My leader is Aria.'"),
        Line(0, "Aria", "Corvin joined the raid."),
        Line(10, "Aria", "You slash a gnoll for 100 points of damage."),
        Line(10, "Aria", "You kick a gnoll for 20 points of damage."),
        Line(12, "Aria", "You slash a gnoll for 300 points of damage. (Lucky Critical)", "Borin"),
        Line(13, "Aria", "Fennix bites a gnoll for 60 points of damage."),
        Line(14, "Borin", "A gnoll hits Borin for 90 points of damage."),
        Line(15, "Borin", "Corvin healed Borin for 400 (500) hit points by Light of Life."),
        Line(16, "Aria", "You slash a rat for 7 points of damage."),
        Line(20, "Aria", "A gnoll was slain by Aria!"),
        Said(3595, "Lilth", "Lilth says, 'You will not leave, Borin!'", "Borin"),
        Line(3600, "Borin", "Lilth hits Borin for 999 points of damage."),
        Line(3611, "Borin", "Borin was slain by Lilth!"),
        Line(3612, "Aria", "Aria hits Lilth for 10 points of damage."));

    private static Dictionary<string, long> Totals(GraphFight fight, long[][] rows, bool mob)
    {
        var totals = new Dictionary<string, long>(StringComparer.OrdinalIgnoreCase);
        var buckets = (fight.Seconds + fight.Step - 1) / fight.Step;
        foreach (var row in rows)
            totals[fight.Names[row[0]]] = totals.GetValueOrDefault(fight.Names[row[0]]) + RaidGraphs.Buckets(row, mob, buckets).Sum();
        return totals;
    }

    [TestMethod]
    public void AWholeFightsBucketsAddUpToItsSummaryAndFightsRows()
    {
        var view = Night();
        var segments = RaidSegments.Build(view);
        var graphs = RaidGraphs.Build(view, segments);
        Assert.AreEqual(view.Periods.Count, graphs.Length);
        foreach (var fight in graphs)
        {
            var detail = FightViews.Detail(view, view.Periods[fight.Number - 1].Start, view.Periods[fight.Number - 1].End);
            foreach (var (key, rows, mob) in new[] { ("dealt", fight.Dealt, true), ("taken", fight.Taken, true), ("healing", fight.Healing, false) })
            {
                var want = detail.Metrics.Single(m => m.Key == key).Rows.Select(r => (r.Actor.ToLowerInvariant(), r.Union)).Order().ToArray();
                CollectionAssert.AreEqual(want, Totals(fight, rows, mob).Select(p => (p.Key.ToLowerInvariant(), p.Value)).Order().ToArray(), key);
            }
            // And to the segments' rows, mob by mob.
            var seg = segments.Fights[fight.Number - 1];
            for (var m = 0; m < seg.Mobs.Length; m++)
            {
                var hits = seg.Mobs[m].Hits.GroupBy(h => segments.Actors[h[0]]).ToDictionary(g => g.Key, g => g.Sum(h => h[2]));
                var mine = fight.Dealt.Where(r => r[1] == m).ToDictionary(r => fight.Names[r[0]], r => RaidGraphs.Buckets(r, true, fight.Seconds).Sum());
                CollectionAssert.AreEquivalent(hits.ToArray(), mine.ToArray());
            }
        }
    }

    [TestMethod]
    public void BucketsAreSecondsFromTheFightsStartWithEmptyRunsShortened()
    {
        var fight = RaidGraphs.Build(Night())[0];
        Assert.AreEqual(("2026-12-17 16:00:10", 11, 1), (fight.Start, fight.Seconds, fight.Step));
        var aria = fight.Dealt.Single(r => fight.Names[r[0]] == "Aria" && r[1] == 0);
        // 120 at 16:00:10, nothing for a second, 300 at 16:00:12.
        CollectionAssert.AreEqual(new long[] { 120, -1, 300 }, aria[2..]);
        var rat = fight.Dealt.Single(r => fight.Names[r[0]] == "Aria" && r[1] != aria[1]);
        CollectionAssert.AreEqual(new long[] { -6, 7 }, rat[2..]);
        CollectionAssert.AreEqual(new long[] { -5, 400 }, fight.Healing.Single()[1..]);
        // The gnoll's damage to Borin is damage taken by Borin, from the gnoll's mob.
        CollectionAssert.AreEqual(new long[] { -4, 90 }, fight.Taken.Single(r => fight.Names[r[0]] == "Borin")[2..]);
    }

    [TestMethod]
    public void PetsSayWhoseTheyAreAndTheRaidIsMarked()
    {
        var fight = RaidGraphs.Build(Night())[0];
        CollectionAssert.AreEqual(new[] { ("Fennix", "Aria") }, fight.Pets.Select(p => (fight.Names[p[0]], fight.Names[p[1]])).ToArray());
        CollectionAssert.AreEquivalent(new[] { "Aria", "Borin", "Corvin", "Fennix" }, fight.Raid.Select(i => fight.Names[i]).ToArray());
    }

    [TestMethod]
    public void MarksAreDeathsKillsSpeechAndResets()
    {
        var graphs = RaidGraphs.Build(Night());
        string Show(GraphFight f, long[] m) => $"{m[0]} {m[1]} {(m[2] < 0 ? "-" : f.Names[m[2]])} " +
            $"{(m[1] is RaidGraphs.Death or RaidGraphs.Speech && m[3] >= 0 ? f.Names[m[3]] : m[3].ToString())}";
        CollectionAssert.AreEqual(new[] { "10 1 a gnoll 0" }, graphs[0].Marks.Select(m => Show(graphs[0], m)).ToArray());
        // Lilth's greeting five seconds before the first hit, Borin's death, and the reset after the fight.
        CollectionAssert.AreEqual(new[]
        {
            "-5 2 Lilth Lilth says, 'You will not leave, Borin!'", "11 0 Borin Lilth", "40 4 - -1"
        }, graphs[1].Marks.Select(m => Show(graphs[1], m)).ToArray());
    }

    [TestMethod]
    public void ALongFightHasWiderBucketsThatStillAddUp()
    {
        var events = Enumerable.Range(0, 1500).Select(s => Line(s * 2, "Aria", $"You slash a gnoll for {s + 1} points of damage.")).ToArray();
        var fight = RaidGraphs.Build(Build([], events)).Single();
        Assert.AreEqual((2999, 3), (fight.Seconds, fight.Step));
        var buckets = RaidGraphs.Buckets(fight.Dealt.Single(), true, 1000);
        Assert.AreEqual(1500L * 1501 / 2, buckets.Sum());
        // Seconds 0 and 2 are bucket 0; 4 is bucket 1.
        Assert.AreEqual((3L, 3L), (buckets[0], buckets[1]));
    }
}
