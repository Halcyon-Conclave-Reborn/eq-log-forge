namespace Forge.Tests;

[TestClass]
public sealed class BreakdownTests
{
    private static readonly DateTime Start = new(2026, 12, 17, 16, 0, 0);
    private static int lines;

    // Each line comes after the last, as in a log file.
    private static UnionEvent Line(int second, string who, string action, string? alsoSeenBy = null)
    {
        var e = EqParser.Parse(Start.AddSeconds(second), Interlocked.Increment(ref lines), who, action) ?? throw new ArgumentException(action);
        return new(e.Time, alsoSeenBy == null ? [new(who, e)] : [new(who, e), new(alsoSeenBy, e)], false);
    }

    private static Analysis Build(params UnionEvent[] events) =>
        new(new Raid("teek", "Aria", Start, Start.AddHours(2), [],
            new([new("Aria", 0, 9, ""), new("Borin", 0, 9, "")], [.. events.OrderBy(e => e.Time)]),
            [new("Aria", Start, "You have entered The Grounds.", EventKind.Zone)]));

    private static Analysis Night() => Build(
        Line(0, "Aria", "Fennix says, 'My leader is Aria.'"),
        Line(0, "Aria", "Corvin joined the raid."),
        Line(10, "Aria", "You slash a gnoll for 100 points of damage."),
        Line(11, "Aria", "You slash a gnoll for 250 points of damage. (Critical)"),
        Line(12, "Aria", "You slash a gnoll for 300 points of damage. (Lucky Critical)", "Borin"),
        Line(13, "Aria", "You slash a gnoll for 80 points of damage. (Flurry)"),
        Line(14, "Aria", "You kick a gnoll for 20 points of damage."),
        Line(15, "Aria", "You hit a gnoll for 500 points of fire damage by Fire Bolt. (Critical)"),
        Line(16, "Borin", "Aria hit a gnoll for 400 points of fire damage by Fire Bolt."),
        Line(17, "Aria", "A gnoll has taken 120 damage from your Plague."),
        Line(18, "Borin", "A gnoll has taken 120 damage from Plague by Aria."),
        Line(19, "Borin", "Borin has taken 30 damage by Bonechill."),
        Line(20, "Borin", "A gnoll is pierced by Aria's thorns for 15 points of non-melee damage."),
        Line(21, "Aria", "Fennix hits a gnoll for 40 points of damage."),
        Line(22, "Aria", "Fennix bites a gnoll for 60 points of damage. (Critical)"),
        Line(23, "Aria", "Aria`s warder claws a gnoll for 35 points of damage."),
        Line(24, "Borin", "A gnoll hits Borin for 90 points of damage."),
        Line(25, "Borin", "Corvin healed Borin for 400 (500) hit points by Light of Life. (Critical)"),
        Line(26, "Borin", "Corvin healed Borin over time for 50 hit points by Elixir."),
        Line(27, "Aria", "Corvin healed Aria for 70 hit points."),
        Line(30, "Aria", "A gnoll was slain by Aria!"),
        // Borin dies to Lilth: an hour later, so it's another fight.
        Line(3600, "Borin", "Lilth hits Borin for 999 points of damage."),
        Line(3601, "Borin", "Lilth hits Borin for 100 points of damage."),
        Line(3604, "Borin", "Corvin healed Borin for 300 hit points by Light of Life."),
        Line(3610, "Borin", "Lilth hits Borin for 700 points of damage. (Critical)"),
        Line(3611, "Borin", "A shadow hits Borin for 25 points of damage."),
        Line(3611, "Borin", "Borin was slain by Lilth!"),
        Line(3611, "Aria", "Lilth hits Borin for 5 points of damage."),
        Line(3612, "Aria", "Aria hits Lilth for 10 points of damage."));

    private static long[][] Rows(BreakdownFight fight, string actor) =>
        [.. fight.Damage.Where(r => fight.Names[r[1]] == actor)];

    private static long[] Ability(BreakdownFight fight, string actor, int kind, string ability) =>
        Rows(fight, actor).Single(r => r[3] == kind && fight.Names[r[4]] == ability);

    [TestMethod]
    public void MeleeSpellsAndShieldsAreRowsWithHitsCritsAndTheLargestHit()
    {
        var fight = Breakdowns.Build(Night())[0];
        // [mob, actor, target, kind, ability, amount, hits, crits, largest]: a lucky critical is a critical, a flurry isn't.
        CollectionAssert.AreEqual(new long[] { 730, 4, 2, 300 }, Ability(fight, "Aria", Breakdowns.Melee, "Slashes")[5..]);
        CollectionAssert.AreEqual(new long[] { 20, 1, 0, 20 }, Ability(fight, "Aria", Breakdowns.Melee, "Kicks")[5..]);
        // The spell as the log spelled it, however the observer saw it.
        CollectionAssert.AreEqual(new long[] { 900, 2, 1, 500 }, Ability(fight, "Aria", Breakdowns.Spell, "Fire Bolt")[5..]);
        CollectionAssert.AreEqual(new long[] { 15, 1, 0, 15 }, Ability(fight, "Aria", Breakdowns.DamageShield, "Thorns")[5..]);
        Assert.AreEqual("a gnoll", fight.Names[(int)Rows(fight, "Aria")[0][2]]);
    }

    [TestMethod]
    public void DamageOverTimeIsItsCastersAndUnnamedCastersAreBlank()
    {
        var fight = Breakdowns.Build(Night())[0];
        // "from your Plague" in Aria's log and "from Plague by Aria" in Borin's are the same ability.
        CollectionAssert.AreEqual(new long[] { 240, 2, 0, 120 }, Ability(fight, "Aria", Breakdowns.Dot, "Plague")[5..]);
        var bonechill = Ability(fight, "", Breakdowns.Dot, "Bonechill");
        Assert.AreEqual("Borin", fight.Names[bonechill[2]]);
        Assert.AreEqual(30, bonechill[5]);
    }

    [TestMethod]
    public void PetsKeepTheirOwnRowsAndSayWhoseTheyAre()
    {
        var fight = Breakdowns.Build(Night())[0];
        var pets = fight.Pets.Select(p => (fight.Names[p[0]], fight.Names[p[1]])).OrderBy(p => p.Item1).ToArray();
        // A "My leader is" line, or the name.
        CollectionAssert.AreEqual(new[] { ("Aria`s warder", "Aria"), ("Fennix", "Aria") }, pets);
        CollectionAssert.AreEqual(new long[] { 60, 1, 1, 60 }, Ability(fight, "Fennix", Breakdowns.Melee, "Bites")[5..]);
        CollectionAssert.AreEqual(new long[] { 35, 1, 0, 35 }, Ability(fight, "Aria`s warder", Breakdowns.Melee, "Claws")[5..]);
        Assert.IsFalse(Rows(fight, "Aria").Any(r => r[4] == Array.IndexOf(fight.Names, "Bites")));
    }

    [TestMethod]
    public void HealingIsBySpellWithCritsAndHealsThatNameNone()
    {
        var fight = Breakdowns.Build(Night())[0];
        long[] Spell(int kind, string? spell) => fight.Healing.Single(r => fight.Names[r[0]] == "Corvin" && r[1] == kind &&
            (spell == null ? r[2] < 0 : r[2] >= 0 && fight.Names[r[2]] == spell));
        // [amount, heals, crits, largest, overheal, heals with a known overheal]
        CollectionAssert.AreEqual(new long[] { 400, 1, 1, 400, 100, 1 }, Spell(Breakdowns.Heal, "Light of Life")[3..]);
        CollectionAssert.AreEqual(new long[] { 50, 1, 0, 50, 0, 0 }, Spell(Breakdowns.HealOverTime, "Elixir")[3..]);
        CollectionAssert.AreEqual(new long[] { 70, 1, 0, 70, 0, 0 }, Spell(Breakdowns.Heal, null)[3..]);
    }

    [TestMethod]
    public void OverhealCountsOnceHoweverManyLogsSawTheHealAndOnlyWhereALogGaveIt()
    {
        Capture Log(string who, params (int Second, string Action)[] lines) => new(new(who, null, who, "teek"),
            [.. lines.Select((l, i) => EqParser.Parse(Start.AddSeconds(l.Second), i + 1, who, l.Action)!)]);
        var aria = Log("Aria", (1, "You hit a giant for 501 points of damage."), (2, "You hit a giant for 502 points of damage."),
            (3, "You hit a giant for 503 points of damage."),
            (5, "Corvin healed Borin for 0 (4359) hit points by Lyssa's Crescendo Effect II."),
            (6, "Corvin healed Borin for 300 (500) hit points by Light of Life."),
            (7, "Corvin healed Borin for 200 hit points by Light of Life."));
        var borin = Log("Borin", (1, "Aria hits a giant for 501 points of damage."), (2, "Aria hits a giant for 502 points of damage."),
            (3, "Aria hits a giant for 503 points of damage."),
            (5, "Corvin healed you for 0 (4359) hit points by Lyssa's Crescendo Effect II."),
            (6, "Corvin healed you for 300 (500) hit points by Light of Life."),
            (7, "Corvin healed you for 200 hit points by Light of Life."));
        var merged = Merger.Merge([aria, borin], "Aria", Start, Start.AddMinutes(1), default).Events.ToList();
        Assert.IsTrue(merged.Where(e => e.Representative.Kind == EventKind.Heal).All(e => e.Witnesses.Count == 2));
        // The log the merge took a heal from has no number, another that saw it has: that one's counts.
        var elixir = new[] { ("Aria", "Corvin healed Borin for 50 hit points by Elixir."), ("Borin", "Corvin healed you for 50 (80) hit points by Elixir.") };
        merged.Add(new(Start.AddSeconds(8), [.. elixir.Select(w => new Witness(w.Item1, EqParser.Parse(Start.AddSeconds(8), 9, w.Item1, w.Item2)!))], false));
        var fight = Breakdowns.Build(Build([.. merged])).Single();
        long[] Spell(string spell) => fight.Healing.Single(r => fight.Names[r[2]] == spell)[3..];
        // A heal without the number has an unknown overheal: not counted, nor among the known ones.
        CollectionAssert.AreEqual(new long[] { 500, 2, 0, 300, 200, 1 }, Spell("Light of Life"));
        CollectionAssert.AreEqual(new long[] { 0, 1, 0, 0, 4359, 1 }, Spell("Lyssa's Crescendo Effect II"));
        CollectionAssert.AreEqual(new long[] { 50, 1, 0, 50, 30, 1 }, Spell("Elixir"));
    }

    [TestMethod]
    public void ActiveTimeJoinsWhatLandedAtMostFiveSecondsApartForEachMobAndHealer()
    {
        var fight = Breakdowns.Build(Build(
            Line(10, "Aria", "You slash a gnoll for 100 points of damage."),
            Line(10, "Aria", "You slash a gnoll for 120 points of damage."),
            Line(12, "Aria", "Corvin healed Aria for 70 hit points."),
            Line(13, "Aria", "You slash a gnoll for 100 points of damage."),
            Line(18, "Aria", "A gnoll has taken 120 damage from your Plague."),
            Line(18, "Aria", "Corvin healed Aria over time for 50 (90) hit points by Elixir."),
            Line(24, "Aria", "A gnoll has taken 120 damage from your Plague."),
            Line(30, "Aria", "A gnoll has taken 120 damage from your Plague."),
            Line(31, "Aria", "You slash a rat for 5 points of damage.")))[0];
        // Seconds after the fight's start (10), both ends counted: 10 to 18 is one stretch, 24 and 30 are 6 seconds apart.
        var gnoll = fight.ActiveDamage!.Where(r => fight.Names[r[1]] == "Aria").MinBy(r => r[2])!;
        CollectionAssert.AreEqual(new[] { 0, 8, 14, 14, 20, 20 }, gnoll[2..]);
        // Another mob has its own row, joined with the others' in the browser.
        Assert.AreEqual(2, fight.ActiveDamage!.Count(r => fight.Names[r[1]] == "Aria"));
        CollectionAssert.AreEqual(new[] { 2, 2, 8, 8 }, fight.ActiveHealing!.Single(r => fight.Names[r[0]] == "Corvin")[1..]);
        // Raid pages built before these were kept lack the fields, which is how the browser tells them apart.
        StringAssert.Contains(System.Text.Json.JsonSerializer.Serialize(fight, ViewJson.Default.BreakdownFight), "\"activeHealing\":[[");
    }

    [TestMethod]
    public void ADeathsRecapIsItsLastTenSecondsUpToTheDeathAndTheSlayersLastHit()
    {
        var fights = Breakdowns.Build(Night());
        var fight = fights[1];
        var death = fight.Deaths.Single();
        Assert.AreEqual(("Borin", "Lilth", 11), (fight.Names[death.Who], fight.Names[death.Killer], death.At));
        string Show(long[] e) => $"{e[0]} {(e[1] == 1 ? "heal" : "hit")} {fight.Names[e[2]]} " +
            $"{(e[4] < 0 ? "-" : fight.Names[e[4]])} {e[5]}{(e[6] == 1 ? " crit" : "")}";
        // 999 was eleven seconds before; the hit after the death line, in the same second, isn't part of it.
        CollectionAssert.AreEqual(new[]
        {
            "10 hit Lilth Hits 100", "7 heal Corvin Light of Life 300", "1 hit Lilth Hits 700 crit", "0 hit A shadow Hits 25"
        }, death.Events.Select(Show).ToArray());
        // The killing blow is the slayer's, though a shadow hit last.
        Assert.AreEqual("1 hit Lilth Hits 700 crit", Show(death.Blow!));
        // A mob's death has its killing blow but no list.
        var gnoll = fights[0].Deaths.Single();
        Assert.AreEqual("a gnoll", fights[0].Names[gnoll.Who]);
        Assert.AreEqual(0, gnoll.Events.Length);
        Assert.AreEqual("Aria", fights[0].Names[gnoll.Blow![2]]);
    }

    [TestMethod]
    public void AKillingBlowAnotherLogStampsASecondAfterTheDeathIsStillBeforeIt()
    {
        UnionEvent Seen(params (string Who, int Second, int Line, string Action)[] logs)
        {
            Witness[] witnesses = [.. logs.Select(l => new Witness(l.Who, EqParser.Parse(Start.AddSeconds(l.Second), l.Line, l.Who, l.Action)!))];
            return new(witnesses[0].Event.Time, witnesses, false);
        }
        // Aria's log stamps the death a second after Borin's, with the killing blow on the line before it.
        var fight = Breakdowns.Build(Build(
            Seen(("Aria", 4, 1, "Aria hits Lilth for 10 points of damage.")),
            Seen(("Borin", 5, 1, "Lilth hits Borin for 100 points of damage.")),
            Seen(("Borin", 11, 2, "Borin was slain by Lilth!"), ("Aria", 12, 3, "Borin was slain by Lilth!")),
            Seen(("Aria", 12, 2, "Lilth hits Borin for 2358 points of damage.")),
            Seen(("Aria", 12, 4, "Lilth hits Borin for 7 points of damage.")))).Single();
        var death = fight.Deaths.Single();
        string Show(long[] e) => $"{e[0]} {fight.Names[e[2]]} {e[5]}";
        Assert.AreEqual("0 Lilth 2358", Show(death.Blow!));
        CollectionAssert.AreEqual(new[] { "6 Lilth 100", "0 Lilth 2358" }, death.Events.Select(Show).ToArray());
    }

    [TestMethod]
    public void EveryActorsRowsAddUpToTheSummaryForAnyMobAndToTheFightsView()
    {
        var view = Night();
        var segments = RaidSegments.Build(view);
        var fights = Breakdowns.Build(view, segments);
        Assert.AreEqual(segments.Fights.Length, fights.Length);
        // By name in lower case: each view spells a name one way, not always the same one.
        static string Sums(IEnumerable<(string Name, long Amount)> rows) => string.Join(", ", rows
            .GroupBy(r => r.Name.ToLowerInvariant()).OrderBy(g => g.Key, StringComparer.Ordinal).Select(g => $"{g.Key} {g.Sum(r => r.Amount)}"));
        foreach (var (fight, segment) in fights.Zip(segments.Fights))
        {
            Assert.AreEqual(segment.Deaths.Length, fight.Deaths.Length);
            for (var m = 0; m < segment.Mobs.Length; m++)
            {
                var hits = segment.Mobs[m].Hits;
                var rows = fight.Damage.Where(r => r[0] == m).ToArray();
                // Done (actor) and taken (target).
                for (var side = 0; side < 2; side++)
                    Assert.AreEqual(Sums(hits.Select(h => (segments.Actors[h[side]], h[2]))),
                        Sums(rows.Select(r => (fight.Names[r[1 + side]], r[5]))));
            }
            Assert.AreEqual(Sums(segment.Healing.Select(h => (segments.Actors[h[0]], h[1]))),
                Sums(fight.Healing.Select(r => (fight.Names[r[0]], r[3]))));
            var period = view.Periods[fight.Number - 1];
            var detail = FightViews.Detail(view, period.Start, period.End).Metrics.ToDictionary(x => x.Key, x => x.Rows);
            Assert.AreEqual(Sums(detail["dealt"].Select(r => (r.Actor, r.Union))), Sums(fight.Damage.Select(r => (fight.Names[r[1]], r[5]))));
            Assert.AreEqual(Sums(detail["taken"].Select(r => (r.Actor, r.Union))), Sums(fight.Damage.Select(r => (fight.Names[r[2]], r[5]))));
            Assert.AreEqual(Sums(detail["healing"].Select(r => (r.Actor, r.Union))), Sums(fight.Healing.Select(r => (fight.Names[r[0]], r[3]))));
        }
    }
}
