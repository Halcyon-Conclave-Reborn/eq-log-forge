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
        // A wipe on Lord Nagafen, a raid known by its boss in an open zone (three of its four players died), then the kill,
        // with an add.
        .. Fight("Aria", "Lord Nagafen", 300, 400),
        Line(398, "Aria", "Corvin was slain by Lord Nagafen!"),
        Line(399, "Aria", "Dorn was slain by Lord Nagafen!"),
        Line(400, "Aria", "Borin was slain by Lord Nagafen!"),
        .. Fight("Borin", "Lord Nagafen", 600, 700),
        Line(650, "Borin", "A shadow hits Borin for 20 points of damage."),
        Line(660, "Borin", "Borin slashes a shadow for 25 points of damage."),
        Line(700, "Borin", "Lord Nagafen was slain by Borin!"),
        // Buffing afterwards: a fight with no damage.
        Line(1500, "Borin", "Borin healed Aria for 300 hit points by Remedy.")], "Nagafen's Lair");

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
    public void ARaidsBossOutsideAnInstanceIsInAttemptsAWipeEndsAndTheRestIsTrashSplitIntoTheMobsFought()
    {
        var segments = RaidSegments.Build(Night());
        var nagafen = segments.Encounters.Single();
        Assert.AreEqual(("Lord Nagafen", false, "Lord Nagafen"), (nagafen.Name, nagafen.Instance, nagafen.Raid));
        Assert.AreEqual(("wipe", "Lord Nagafen · wipe 16:06", (string[]?)null),
            (nagafen.Attempts[0].Outcome, nagafen.Attempts[0].Label, nagafen.Attempts[0].Killed));
        CollectionAssert.AreEqual(new[] { 2 }, nagafen.Attempts[0].Fights);
        CollectionAssert.AreEqual(new[] { 3 }, nagafen.Attempts[1].Fights);
        Assert.AreEqual(("killed", "Lord Nagafen killed"), (nagafen.Attempts[1].Outcome, nagafen.Attempts[1].Label));
        CollectionAssert.AreEqual(new[] { "Lord Nagafen" }, nagafen.Attempts[1].Killed);
        var (trash, wipe, kill, buffing) = (segments.Fights[0], segments.Fights[1], segments.Fights[2], segments.Fights[3]);
        Assert.AreEqual((0, 1, true, 4, 3), (wipe.Encounter, wipe.Attempt, wipe.Wipe, wipe.Players, wipe.Died));
        Assert.IsNull(wipe.Bosses);
        Assert.AreEqual((0, 2, (bool?)null), (kill.Encounter, kill.Attempt, kill.Wipe));
        CollectionAssert.AreEqual(new[] { "Lord Nagafen" }, kill.Bosses);
        Assert.AreEqual((-1, 0, (string?)null), (trash.Encounter, trash.Attempt, trash.Raid));
        CollectionAssert.AreEqual(new[] { "Lord Nagafen", "a shadow" }, kill.Mobs.Select(m => m.Name).ToArray());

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
        CollectionAssert.AreEqual(new[] { "100 Lord Nagafen by Borin mob 0" }, kill.Deaths.Select(Death).ToArray());
        CollectionAssert.AreEqual(new[] { "98 Corvin by Lord Nagafen mob 0 raid", "99 Dorn by Lord Nagafen mob 0 raid",
            "100 Borin by Lord Nagafen mob 0 raid" }, wipe.Deaths.Select(Death).ToArray());
        CollectionAssert.AreEqual(DeathTimelines.Build(Night(), segments, new SpellBook([])).SelectMany(f => f.Deaths).Select(d => d.Ours).ToArray(),
            segments.Fights.SelectMany(f => f.Deaths).Select(d => d[4] == 1).ToArray());
        // Whose pets are whose, so a page can fold each into its owner.
        CollectionAssert.AreEquivalent(new[] { "Fennix Aria", "Aria`s pet Aria" },
            segments.Pets.Select(p => $"{segments.Actors[p[0]]} {segments.Actors[p[1]]}").ToArray());
    }

    [TestMethod]
    public void ACharmedMobsClaimsToBeAPetMakeNoMobOfItsNameTheRaids()
    {
        // Aria charmed a gnoll: it names her its leader and reports to her what it attacks, and Borin healed it, while other
        // gnolls fought the raid and one died.
        UnionEvent[] night = [
            .. Fight("Aria", "a gnoll", 0, 60),
            Line(5, "Borin", "A gnoll hits Borin for 80 points of damage."),
            Line(10, "Aria", "A gnoll hits an orc for 60 points of damage."),
            Line(30, "Borin", "Borin healed a gnoll for 500 hit points by Remedy."),
            Line(61, "Aria", "A gnoll was slain by Aria!")];
        var plain = Build(night);
        var charmed = new Analysis(Build([.. night, Line(20, "Aria", "A gnoll says, 'My leader is Aria.'")]).Raid with
        {
            PetOwners = [new("a gnoll", "Aria", 3)]
        });

        var side = RaidSide.Of(charmed.Raid);
        Assert.AreEqual((false, false), (side.Ours("a gnoll"), side.Players.Contains("a gnoll")));
        var segments = RaidSegments.Build(charmed);
        Assert.AreEqual(0, segments.Pets.Length);
        Assert.AreEqual("a gnoll", segments.Fights.Single().Mobs[0].Name);
        var death = segments.Fights.Single().Deaths.Single();
        Assert.AreEqual(("a gnoll", 0L, 0L), (segments.Actors[death[1]], death[4], death[5]));
        // Everyone's totals are as if the gnoll had never spoken.
        string Json(Analysis view) => System.Text.Json.JsonSerializer.Serialize(RaidSegments.Build(view), SegmentJson.Default.SegmentView) +
            string.Concat(Breakdowns.Build(view).Select(f => System.Text.Json.JsonSerializer.Serialize(f, ViewJson.Default.BreakdownFight))) +
            string.Concat(RaidGraphs.Build(view).Select(f => System.Text.Json.JsonSerializer.Serialize(f, GraphJson.Default.GraphFight)));
        Assert.AreEqual(Json(plain), Json(charmed));
    }

    [TestMethod]
    public void AWipeEndsTheAttemptOnlyAtTheBossesFoughtInIt()
    {
        var view = Build([
            Line(0, "Aria", "Corvin joined the raid."), Line(0, "Aria", "Dorn joined the raid."), Line(0, "Aria", "Eldra joined the raid."),
            // Pulled and left standing, the raid wipes on trash, then kills it: one attempt.
            .. Fight("Aria", "Silverwing", 0, 200),
            .. Fight("Aria", "a gnoll", 300, 400),
            Line(398, "Aria", "Corvin was slain by a gnoll!"), Line(399, "Aria", "Dorn was slain by a gnoll!"),
            Line(400, "Aria", "Eldra was slain by a gnoll!"),
            .. Fight("Aria", "Silverwing", 600, 800), Line(800, "Aria", "Silverwing was slain by Aria!"),
            // Pulled and left standing, then fought again in a wipe led on trash: that wipe ends its first attempt.
            .. Fight("Aria", "Xygoz", 1000, 1200),
            .. Fight("Aria", "a gnoll", 1300, 1500), .. Fight("Borin", "Xygoz", 1310, 1400),
            Line(1498, "Aria", "Corvin was slain by a gnoll!"), Line(1499, "Aria", "Dorn was slain by a gnoll!"),
            Line(1500, "Aria", "Eldra was slain by a gnoll!"),
            .. Fight("Aria", "Xygoz", 1600, 1800), Line(1800, "Aria", "Xygoz was slain by Aria!")], "Veeshan's Peak");

        var found = RaidEncounters.Find(view).ToDictionary(e => e.Name);
        CollectionAssert.AreEqual(new[] { "1 ", "1 Killed" }, found["Silverwing"].Pulls.Select(p => $"{p.Attempt} {p.Ended}").ToArray());
        CollectionAssert.AreEqual(new[] { "1 ", "1 Wipe", "2 Killed" }, found["Xygoz"].Pulls.Select(p => $"{p.Attempt} {p.Ended}").ToArray());
        var segments = RaidSegments.Build(view);
        CollectionAssert.AreEqual(new[] { "Silverwing: 1 3 killed Silverwing killed", "Xygoz: 4 5 wipe Xygoz · wipe 16:25",
            "Xygoz: 6 killed Xygoz killed" }, segments.Encounters.SelectMany(e => e.Attempts.Select(a =>
            $"{e.Name}: {string.Join(" ", a.Fights)} {a.Outcome} {a.Label}")).ToArray());
        Assert.AreEqual(-1, segments.Fights[1].Encounter);
    }

    [TestMethod]
    public void ANamedMobOutsideTheGamesRaidsIsTrashWhileARaidsBossStaysOne()
    {
        // Fought for minutes and killed in an open zone: named trash, whose loot is trash's.
        IEnumerable<UnionEvent> Named() =>
            [.. Fight("Aria", "Princess Klaknak", 0, 300), Line(300, "Aria", "Princess Klaknak was slain by Aria!")];
        var view = Build([
            .. Named(),
            .. Fight("Aria", "Lilth", 900, 1100), .. Fight("Borin", "Lilth", 905, 1095), Line(1100, "Borin", "Lilth was slain by Borin!")],
            "Al'Kabor's Nightmare",
            new Boundary("Aria", Start.AddSeconds(600), "You have entered House of Thule - Second Floor.", EventKind.Zone));

        CollectionAssert.AreEqual(new[] { "Lilth Guardian of the House" }, RaidEncounters.Find(view).Select(e => $"{e.Name} {e.Raid}").ToArray());
        Assert.AreEqual("Thu Dec 17 · Guardian of the House", RaidViews.Encounters(view).Title);
        var segments = RaidSegments.Build(view);
        Assert.AreEqual(("Guardian of the House", true), (segments.Encounters.Single().Name, segments.Encounters.Single().Instance));
        var (trash, boss) = (segments.Fights[0], segments.Fights[1]);
        Assert.AreEqual((-1, 0, (string[]?)null), (trash.Encounter, trash.Attempt, trash.Bosses));
        CollectionAssert.AreEqual(new[] { "Princess Klaknak" }, trash.Kills);
        Assert.AreEqual((0, 1), (boss.Encounter, boss.Attempt));
        CollectionAssert.AreEqual(new[] { "Lilth" }, boss.Bosses);

        // A night of named trash alone fought no boss, and is named after where it was.
        var night = Build(Named(), "Al'Kabor's Nightmare");
        Assert.AreEqual(0, RaidSegments.Build(night).Encounters.Length);
        var encounters = RaidViews.Encounters(night);
        Assert.AreEqual(("Thu Dec 17 · Al'Kabor's Nightmare", "", 0), (encounters.Title, encounters.Fought, encounters.Encounters.Length));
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
