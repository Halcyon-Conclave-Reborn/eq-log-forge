namespace Forge.Tests;

[TestClass]
public sealed class RaidSegmentsTests
{
    private static readonly DateTime Start = new(2026, 12, 17, 16, 0, 0);

    private static UnionEvent Line(int second, string who, string action, string? alsoSeenBy = null, bool uncertain = false)
    {
        var e = EqParser.Parse(Start.AddSeconds(second), 0, who, action) ?? throw new ArgumentException(action);
        return new(e.Time, alsoSeenBy == null ? [new(who, e)] : [new(who, e), new(alsoSeenBy, e)], uncertain);
    }

    // A hit every ten seconds from first through last, so it's one period.
    private static IEnumerable<UnionEvent> Fight(string who, string target, int first, int last) =>
        Enumerable.Range(0, (last - first) / 10 + 1).Select(i => Line(first + i * 10, who, $"{who} slashes {target} for 100 points of damage."));

    private static Analysis Build(IEnumerable<UnionEvent> events, string zone = "The Grounds", params Boundary[] more) =>
        new(new Raid("teek", "Aria", Start, Start.AddHours(2), [],
            new([new("Aria", 0, 9, ""), new("Borin", 0, 9, "")], [.. events.OrderBy(e => e.Time)]),
            [new("Aria", Start, $"You have entered {zone}.", EventKind.Zone), .. more]));

    private static Boundary Reset(int second) =>
        new("Aria", Start.AddSeconds(second), "As Miragul loses interest in you, the scene before you fades.", EventKind.Reset);

    private static Analysis Night() => Build([
        // Trash: a pup the raid and a pet fought, a skeleton only the pet did, and a damage over time nobody cast.
        Line(0, "Aria", "Fennix says, 'My leader is Aria.'"),
        Line(0, "Aria", "Corvin joined the raid."),
        Line(0, "Aria", "Dorn joined the raid."),
        Line(5, "Aria", "A rotdog pup hits Aria for 50 points of damage."),
        .. Fight("Aria", "a rotdog pup", 10, 90),
        Line(20, "Aria", "Aria slashes a rotdog pup for 70 points of damage.", "Borin", true),
        Line(30, "Borin", "Aria`s pet hits a rotdog pup for 40 points of damage.", "Aria"),
        Line(40, "Borin", "Fennix hits a decaying skeleton for 40 points of damage."),
        Line(45, "Borin", "A decaying skeleton hits Fennix for 30 points of damage."),
        Line(46, "Borin", "Fennix was slain by a decaying skeleton!"),
        Line(50, "Borin", "Borin has taken 30 damage by Bonechill."),
        Line(55, "Borin", "Cael died."),
        Line(60, "Borin", "Borin healed Aria for 200 hit points by Remedy.", "Aria"),
        // A wipe on Lilth (three of its four players died), then the kill, with an add.
        .. Fight("Aria", "Lilth", 300, 400),
        Line(398, "Aria", "Corvin was slain by Lilth!"),
        Line(399, "Aria", "Dorn was slain by Lilth!"),
        Line(400, "Aria", "Borin was slain by Lilth!"),
        .. Fight("Borin", "Lilth", 600, 700),
        Line(650, "Borin", "A shadow hits Borin for 20 points of damage."),
        Line(660, "Borin", "Borin slashes a shadow for 25 points of damage."),
        Line(700, "Borin", "Lilth was slain by Borin!"),
        // Buffing afterwards: a fight with no damage.
        Line(1500, "Borin", "Borin healed Aria for 300 hit points by Remedy.")]);

    [TestMethod]
    public void EachFightsMobsAddUpToItsFightDetailAndAllFightsToTheWholeRaids()
    {
        var view = Night();
        var segments = RaidSegments.Build(view);
        Assert.AreEqual(view.Periods.Count, segments.Fights.Length);
        foreach (var fight in segments.Fights)
            AssertSums(FightViews.Detail(view, view.Periods[fight.Number - 1].Start, view.Periods[fight.Number - 1].End), segments, [fight]);
        AssertSums(FightViews.Detail(view, view.Raid.Start, view.Raid.End), segments, segments.Fights);
        // Deaths are combat too, so every one is in a fight.
        Assert.AreEqual(6, view.Range(view.Raid.Start, view.Raid.End).Count(i => i.Representative.Kind == EventKind.Death));
        Assert.AreEqual(6, segments.Fights.Sum(f => f.Deaths.Length));
    }

    [TestMethod]
    public void BossPullsOutsideARaidAreAttemptsAWipeEndsAndTheRestIsTrashSplitIntoTheMobsFought()
    {
        var segments = RaidSegments.Build(Night());
        var lilth = segments.Encounters.Single();
        Assert.AreEqual(("Lilth", false), (lilth.Name, lilth.Instance));
        Assert.AreEqual(("wipe", "Lilth · wipe 16:06", (string[]?)null), (lilth.Attempts[0].Outcome, lilth.Attempts[0].Label, lilth.Attempts[0].Killed));
        CollectionAssert.AreEqual(new[] { 2 }, lilth.Attempts[0].Fights);
        CollectionAssert.AreEqual(new[] { 3 }, lilth.Attempts[1].Fights);
        Assert.AreEqual(("killed", "Lilth killed"), (lilth.Attempts[1].Outcome, lilth.Attempts[1].Label));
        CollectionAssert.AreEqual(new[] { "Lilth" }, lilth.Attempts[1].Killed);
        var (trash, wipe, kill, buffing) = (segments.Fights[0], segments.Fights[1], segments.Fights[2], segments.Fights[3]);
        Assert.AreEqual((0, 1, true, 4, 3), (wipe.Encounter, wipe.Attempt, wipe.Wipe, wipe.Players, wipe.Died));
        Assert.IsNull(wipe.Bosses);
        Assert.AreEqual((0, 2, (bool?)null), (kill.Encounter, kill.Attempt, kill.Wipe));
        CollectionAssert.AreEqual(new[] { "Lilth" }, kill.Bosses);
        Assert.AreEqual((-1, 0, (string?)null), (trash.Encounter, trash.Attempt, trash.Raid));
        CollectionAssert.AreEqual(new[] { "Lilth", "a shadow" }, kill.Mobs.Select(m => m.Name).ToArray());

        // The pet's hits are the pup's, the skeleton the pet fought is a mob and the pet isn't, and the tick with no
        // caster is left over. The pup keeps its mid-sentence name.
        CollectionAssert.AreEqual(new[] { "a rotdog pup", "a decaying skeleton", null }, trash.Mobs.Select(m => m.Name).ToArray());
        var pup = trash.Mobs[0];
        Assert.AreEqual(("2026-12-17 16:00:05", "2026-12-17 16:01:30", 86), (pup.Start, pup.End, pup.Seconds));
        Assert.AreEqual(9 * 100 + 70 + 40, pup.Hits.Where(h => segments.Actors[h[1]] == "a rotdog pup").Sum(h => h[2]));
        Assert.AreEqual(30, trash.Mobs[2].Hits.Single()[2]);
        Assert.AreEqual("", segments.Actors[trash.Mobs[2].Hits.Single()[0]]);

        // Healing counts per fight; a fight with no damage is one leftover with none, so it can still be picked.
        Assert.AreEqual(200, trash.Healing.Single()[1]);
        Assert.AreEqual((null, 0), (buffing.Mobs.Single().Name, buffing.Mobs.Single().Hits.Length));
        Assert.AreEqual(300, buffing.Healing.Single()[1]);

        // A death goes with the mob that died, else the one that killed, else the whole fight. The raid's players and pets
        // are marked (Fennix is Aria's pet), not a mob or Cael, whom nobody fought or named in the raid, as in the Deaths
        // tab's timelines, so the tab can be counted before they load.
        string Death(long[] d) => $"{d[0]} {segments.Actors[d[1]]} by {(d[2] < 0 ? "-" : segments.Actors[d[2]])} mob {d[3]}" +
            $"{(d[4] == 1 ? " raid" : "")}{(d[5] == 1 ? " pet" : "")}";
        CollectionAssert.AreEqual(new[] { "41 Fennix by a decaying skeleton mob 1 raid pet", "50 Cael by - mob -1" }, trash.Deaths.Select(Death).ToArray());
        CollectionAssert.AreEqual(new[] { "100 Lilth by Borin mob 0" }, kill.Deaths.Select(Death).ToArray());
        CollectionAssert.AreEqual(new[] { "98 Corvin by Lilth mob 0 raid", "99 Dorn by Lilth mob 0 raid", "100 Borin by Lilth mob 0 raid" },
            wipe.Deaths.Select(Death).ToArray());
        CollectionAssert.AreEqual(DeathTimelines.Build(Night(), segments, new SpellBook([])).SelectMany(f => f.Deaths).Select(d => d.Ours).ToArray(),
            segments.Fights.SelectMany(f => f.Deaths).Select(d => d[4] == 1).ToArray());
        // Whose pets are whose, so a page can fold each into its owner.
        CollectionAssert.AreEquivalent(new[] { "Fennix Aria", "Aria`s pet Aria" },
            segments.Pets.Select(p => $"{segments.Actors[p[0]]} {segments.Actors[p[1]]}").ToArray());
    }

    [TestMethod]
    public void AWipeEndsTheAttemptOnlyAtTheBossesFoughtInIt()
    {
        var view = Build([
            Line(0, "Aria", "Corvin joined the raid."), Line(0, "Aria", "Dorn joined the raid."), Line(0, "Aria", "Eldra joined the raid."),
            // Pulled and left standing, the raid wipes on trash, then kills it: one attempt.
            .. Fight("Aria", "Vyskudra", 0, 200),
            .. Fight("Aria", "a gnoll", 300, 400),
            Line(398, "Aria", "Corvin was slain by a gnoll!"), Line(399, "Aria", "Dorn was slain by a gnoll!"),
            Line(400, "Aria", "Eldra was slain by a gnoll!"),
            .. Fight("Aria", "Vyskudra", 600, 800), Line(800, "Aria", "Vyskudra was slain by Aria!"),
            // Pulled and left standing, then fought again in a wipe led on trash: that wipe ends its first attempt.
            .. Fight("Aria", "Daeneryss", 1000, 1200),
            .. Fight("Aria", "a gnoll", 1300, 1500), .. Fight("Borin", "Daeneryss", 1310, 1400),
            Line(1498, "Aria", "Corvin was slain by a gnoll!"), Line(1499, "Aria", "Dorn was slain by a gnoll!"),
            Line(1500, "Aria", "Eldra was slain by a gnoll!"),
            .. Fight("Aria", "Daeneryss", 1600, 1800), Line(1800, "Aria", "Daeneryss was slain by Aria!")]);

        var found = RaidEncounters.Find(view).ToDictionary(e => e.Name);
        CollectionAssert.AreEqual(new[] { "1 ", "1 Killed" }, found["Vyskudra"].Pulls.Select(p => $"{p.Attempt} {p.Ended}").ToArray());
        CollectionAssert.AreEqual(new[] { "1 ", "1 Wipe", "2 Killed" }, found["Daeneryss"].Pulls.Select(p => $"{p.Attempt} {p.Ended}").ToArray());
        var segments = RaidSegments.Build(view);
        CollectionAssert.AreEqual(new[] { "Vyskudra: 1 3 killed Vyskudra killed", "Daeneryss: 4 5 wipe Daeneryss · wipe 16:25",
            "Daeneryss: 6 killed Daeneryss killed" }, segments.Encounters.SelectMany(e => e.Attempts.Select(a =>
            $"{e.Name}: {string.Join(" ", a.Fights)} {a.Outcome} {a.Label}")).ToArray());
        Assert.AreEqual(-1, segments.Fights[1].Encounter);
    }

    [TestMethod]
    public void InARaidEverythingIsInAttemptsEndedByAResetAfterAKillAWipeOrAKillAndNamedByTheirBosses()
    {
        var view = Build([
            Line(0, "Aria", "Corvin joined the raid."),
            Line(0, "Aria", "Dorn joined the raid."),
            // One boss dies, the next is fought until the event resets; the fight ends there though the raid fights on.
            .. Fight("Aria", "Vexmora", 0, 200), Line(200, "Aria", "Vexmora was slain by Aria!"),
            .. Fight("Borin", "Ossilith", 210, 400),
            .. Fight("Aria", "Ossilith", 410, 700),
            Line(690, "Aria", "Corvin was slain by Ossilith!"),
            Line(695, "Aria", "Dorn was slain by Ossilith!"),
            Line(700, "Aria", "Borin was slain by Ossilith!"),
            // A stray hit after the wipe, then the event resets: still the wipe's attempt.
            Line(800, "Aria", "Aria slashes a cave rat for 5 points of damage."),
            .. Fight("Aria", "Ossilith", 900, 1100), .. Fight("Borin", "Ossilith", 905, 1095),
            Line(1100, "Borin", "Ossilith was slain by Borin!")],
            "The Force of Eternity", Reset(400), Reset(830));

        Assert.AreEqual(4, view.Periods.Count);
        Assert.AreEqual(Start.AddSeconds(400), view.Periods[0].End);
        var segments = RaidSegments.Build(view);
        var raid = segments.Encounters.Single();
        Assert.AreEqual(("The Force of Eternity", true), (raid.Name, raid.Instance));
        CollectionAssert.AreEqual(new[] { "reset", "wipe", "killed" }, raid.Attempts.Select(a => a.Outcome).ToArray());
        CollectionAssert.AreEqual(new[] { "Vexmora killed · Ossilith · reset 16:06", "Ossilith · wipe 16:11", "Ossilith killed" },
            raid.Attempts.Select(a => a.Label).ToArray());
        CollectionAssert.AreEqual(new[] { "1", "2 3", "4" }, raid.Attempts.Select(a => string.Join(" ", a.Fights)).ToArray());
        // The kill is the fight's, whatever ended its attempt; a mob that isn't a boss dying is no boss kill.
        CollectionAssert.AreEqual(new[] { "Vexmora", "", "", "Ossilith" },
            segments.Fights.Select(f => string.Join(",", f.Bosses ?? [])).ToArray());

        var ossilith = RaidEncounters.Find(view).Single(e => e.Name == "Ossilith");
        Assert.AreEqual(2, ossilith.Attempts);
        CollectionAssert.AreEqual(new RaidOutcome?[] { RaidOutcome.Wipe, RaidOutcome.Killed }, ossilith.Pulls.Select(p => p.Ended).ToArray());
    }

    // Sums the fights' rows as segments.js does and compares every figure with the Fights view's detail.
    private static void AssertSums(FightDetail detail, SegmentView segments, IEnumerable<SegmentFight> fights)
    {
        var names = StringComparer.OrdinalIgnoreCase;
        var sums = new Dictionary<string, Dictionary<string, long[]>>
        {
            ["dealt"] = new(names), ["taken"] = new(names), ["healing"] = new(names)
        };
        void Add(string metric, int actor, long[] row, int at)
        {
            var name = segments.Actors[actor];
            if (!sums[metric].TryGetValue(name, out var sum)) sums[metric][name] = sum = new long[row.Length - at];
            for (var i = 0; i < sum.Length; i++) sum[i] += row[at + i];
        }
        foreach (var fight in fights)
        {
            foreach (var hit in fight.Mobs.SelectMany(m => m.Hits))
            {
                Add("dealt", (int)hit[0], hit, 2);
                Add("taken", (int)hit[1], hit, 2);
            }
            foreach (var heal in fight.Healing) Add("healing", (int)heal[0], heal, 1);
        }
        foreach (var metric in detail.Metrics)
        {
            Assert.AreEqual(metric.Rows.Length, sums[metric.Key].Count, metric.Key);
            foreach (var row in metric.Rows)
            {
                var sum = sums[metric.Key][row.Actor];
                Assert.AreEqual((row.Union, row.Uncertain, row.Low, row.High, row.Missing),
                    (sum[0], (int)sum[1], sum[0] - sum[2], sum[0] + sum[3], sum[0] - sum[4]), $"{metric.Key} {row.Actor}");
                CollectionAssert.AreEqual(row.Seen, sum[4..], $"{metric.Key} {row.Actor}");
            }
        }
    }
}
