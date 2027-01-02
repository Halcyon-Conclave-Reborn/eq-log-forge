using System.Text.Json;

namespace Forge.Tests;

[TestClass]
public sealed class RaidSupportTests
{
    private static readonly DateTime Start = new(2026, 12, 17, 16, 0, 0);
    private static readonly DateTime End = Start.AddHours(2);
    private static int lines;

    // Made up: a talisman on the target's group adding a proc, a song on the singer's group adding one (its landings never
    // show), a crit buff on the target's group, another that may cover it, and a crit song on the singer's group.
    private static readonly SupportSpells Spells = new([
        new("Talisman of Claws Rk. II", SupportSpells.TargetGroup, 30, "", ["Claw Bite II"]),
        new("Chorus of Embers Rk. II", SupportSpells.CasterGroup, 18, "", ["Ember Strike II"]),
        new("Hunter's Focus", SupportSpells.TargetGroup, 48, "cC", []),
        new("Eagle Eye", SupportSpells.TargetGroup, 600, "", []),
        new("Tranquil Blessings", SupportSpells.Mass, null, "", []),
        new("Made Up Song", SupportSpells.CasterGroup, 18, "cC", [])
    ]);

    private static readonly string[] Raiders = ["Cleo", "Dara", "Eno", "Fay", "Gus", "Hal", "Ivy", "Jax", "Kip", "Lux"];

    private static UnionEvent Line(int second, string action)
    {
        var e = EqParser.Parse(Start.AddSeconds(second), Interlocked.Increment(ref lines), "Aria", action) ??
            throw new ArgumentException(action);
        return new(e.Time, [new("Aria", e)], false);
    }

    private static UnionEvent[] Lands(int second, string spell, params string[] targets) =>
    [
        .. targets.Select(target =>
        {
            var e = new Observation(Start.AddSeconds(second), Interlocked.Increment(ref lines), EventKind.Effect, "", target, 1,
                $"EFFECT||{target}|1|{spell}".ToUpperInvariant(), $"{target} feels {spell}.") { Spell = spell };
            return new UnionEvent(e.Time, [new("Aria", e)], false);
        })
    ];

    private static UnionEvent Proc(int second, string who, string proc, int amount = 1100) =>
        Line(second, $"{who} hit a gnoll for {amount} points of magic damage by {proc}.");

    // Someone slashing the gnoll every few seconds, which makes the fight.
    private static IEnumerable<UnionEvent> Fight(int from, int to, string who = "Kip") =>
        Enumerable.Range(0, (to - from) / 5 + 1).Select(i => Line(from + i * 5, $"{who} slashes a gnoll for 100 points of damage."));

    private static Raid Raid(IEnumerable<UnionEvent> events, params Boundary[] more) =>
        new("teek", "Aria", Start, End, [],
            new([new("Aria", 0, 9, ""), new("Borin", 0, 9, "")],
                [.. Raiders.Select(r => Line(0, $"{r} joined the raid.")).Concat(events).OrderBy(e => e.Time)]),
            [.. more.Prepend(new("Aria", Start, "You have entered The Grounds.", EventKind.Zone)).OrderBy(b => b.Time)]);

    // Groups as a raid dump gave them all raid: each array one group, numbered from 1.
    private static GroupTimeline Groups(params string[][] groups) =>
        new([.. groups.SelectMany((members, g) => members.Select(m => new GroupStint(m, g + 1, Start, End, RaidGroups.FromDump)))],
            [.. groups.Select((_, g) => (g + 1, Start, g + 1))], new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) { ["Cleo"] = "Bard" },
            []);

    private static SupportFight[] Build(IEnumerable<UnionEvent> events, GroupTimeline groups) =>
        RaidSupport.Build(new Analysis(Raid(events)), groups, Spells);

    private static string Name(SupportFight fight, int index) => index < 0 ? "?" : fight.Names[index];

    // Each gift as "buffer spell receiver proc/procs".
    private static string[] Gifts(SupportFight fight) =>
        [.. fight.Gifts.Select(g => $"{Name(fight, g.Buffer)} {Name(fight, g.Spell)} {Name(fight, g.Receiver)} {g.Proc}/{g.Procs}")];

    [TestMethod]
    public void ProcsGoToWhoeverGaveTheHolderTheBuffAndABuffersOwnStayTheirs()
    {
        var fights = Build([
            .. Fight(590, 700),
            Line(600, "Cleo begins casting Talisman of Claws Rk. II."),
            .. Lands(602, "Talisman of Claws Rk. II", "Cleo", "Dara", "Eno"),
            Line(603, "Wuffo says, 'My leader is Eno.'"),
            Proc(610, "Dara", "Claw Bite II"),
            Proc(611, "Cleo", "Claw Bite II"),
            Proc(612, "Wuffo", "Claw Bite II", 500),
            // Past its 30 seconds the buff may have run on (focus effects lengthen many), and Cleo is the only one who cast it.
            Proc(650, "Eno", "Claw Bite II", 900)
        ], Groups(["Cleo", "Dara", "Eno"], ["Fay", "Gus"]));
        var fight = fights.Single();
        CollectionAssert.AreEqual(new[] { "Cleo Talisman of Claws Dara 1100/1", "Cleo Talisman of Claws Eno 1400/2" }, Gifts(fight));
        Assert.AreEqual("Talisman of Claws Rk. II", Name(fight, fight.Gifts[0].Cast));
        Assert.IsNull(fight.Gifts[0].Estimate);
        var cast = fight.Casts.Single();
        Assert.AreEqual("Cleo Talisman of Claws 10 0 Dara,Eno",
            $"{Name(fight, cast[0])} {Name(fight, cast[1])} {cast[3]} {cast[4]} {string.Join(",", cast[5..].Select(i => Name(fight, i)))}");
        // All the talisman adds is its proc, counted exactly.
        CollectionAssert.AreEqual(new[] { "Talisman of Claws" }, fight.ProcsOnly!.Select(i => Name(fight, i)).ToArray());
    }

    [TestMethod]
    public void ASongWhoseLandingsNeverShowReachesItsSingersGroupAndEachProcGoesToTheSingerInTheHoldersGroup()
    {
        var fights = Build([
            .. Fight(590, 700),
            Line(600, "Cleo begins singing Chorus of Embers Rk. II."),
            Line(601, "Hal begins singing Chorus of Embers Rk. II."),
            Proc(610, "Dara", "Ember Strike II"),
            Proc(611, "Fay", "Ember Strike II", 700),
            Proc(612, "Hal", "Ember Strike II"),
            // No one in Kip's group sang it.
            Proc(613, "Kip", "Ember Strike II", 300)
        ], Groups(["Cleo", "Dara", "Eno"], ["Fay", "Gus", "Hal"], ["Kip"]));
        var fight = fights.Single();
        CollectionAssert.AreEqual(new[] { "Cleo Chorus of Embers Dara 1100/1", "Hal Chorus of Embers Fay 700/1", "? Chorus of Embers Kip 300/1" },
            Gifts(fight));
        var reached = fight.Casts.ToDictionary(c => Name(fight, c[0]), c => (c[4], string.Join(",", c[5..].Select(i => Name(fight, i)))));
        Assert.AreEqual((RaidSupport.ByGroup, "Dara,Eno"), reached["Cleo"]);
        Assert.AreEqual((RaidSupport.ByGroup, "Fay,Gus"), reached["Hal"]);
    }

    [TestMethod]
    public void LandingsOnMoreThanAGroupAtOnceWereSeveralCastsAndTheOnesNoSeenCasterShareAGroupWithGoToNoOne()
    {
        var fights = Build([
            .. Fight(590, 700),
            // Gus cast it too, out of every log's range.
            Line(600, "Cleo begins casting Talisman of Claws Rk. II."),
            .. Lands(602, "Talisman of Claws Rk. II", "Cleo", "Dara", "Eno", "Fay", "Gus", "Hal", "Ivy", "Jax"),
            Proc(610, "Dara", "Claw Bite II"),
            Proc(611, "Hal", "Claw Bite II")
        ], Groups(["Cleo", "Dara", "Eno", "Fay"], ["Gus", "Hal", "Ivy", "Jax"]));
        var fight = fights.Single();
        CollectionAssert.AreEqual(new[] { "Cleo Talisman of Claws Dara 1100/1", "? Talisman of Claws Hal 1100/1" }, Gifts(fight));
        var cast = fight.Casts.Single();
        Assert.AreEqual("Dara,Eno,Fay", string.Join(",", cast[5..].Select(i => Name(fight, i))));
    }

    [TestMethod]
    public void ProcsLongAfterTheCastsShowTheBuffRanLongerThanListed()
    {
        var fights = Build([
            .. Fight(590, 700),
            Line(600, "Cleo begins casting Talisman of Claws Rk. II."),
            .. Lands(602, "Talisman of Claws Rk. II", "Cleo", "Dara", "Eno"),
            // Up to 50 seconds after its cast, so it lasted about that long, not 30: one 80 seconds after is still its.
            .. Enumerable.Range(0, 24).Select(i => Proc(604 + i * 2, "Dara", "Claw Bite II")),
            Proc(680, "Dara", "Claw Bite II")
        ], Groups(["Cleo", "Dara", "Eno"]));
        CollectionAssert.AreEqual(new[] { "Cleo Talisman of Claws Dara 27500/25" }, Gifts(fights.Single()));
    }

    [TestMethod]
    public void ACastAfterTranquilBlessingsReachesEveryoneNearby()
    {
        var fights = Build([
            .. Fight(590, 700),
            Line(598, "Cleo begins casting Tranquil Blessings."),
            Line(600, "Cleo begins casting Talisman of Claws Rk. II."),
            .. Lands(602, "Talisman of Claws Rk. II", "Cleo", "Dara", "Eno", "Fay", "Gus", "Hal", "Ivy", "Jax"),
            Proc(611, "Hal", "Claw Bite II")
        ], Groups(["Cleo", "Dara", "Eno", "Fay"], ["Gus", "Hal", "Ivy", "Jax"]));
        var fight = fights.Single();
        CollectionAssert.AreEqual(new[] { "Cleo Talisman of Claws Hal 1100/1" }, Gifts(fight));
        var cast = fight.Casts.Single();
        Assert.AreEqual(RaidSupport.ByMass, cast[4]);
        Assert.AreEqual(7, cast.Length - 5);
    }

    [TestMethod]
    public void ACritBuffsGainComparesEachReceiversSameAttackWithItAndInTheMinutesAroundIt()
    {
        var events = new List<UnionEvent>();
        // Without it: 20 plain slashes and 5 crits of 2000 in the two minutes before.
        for (var i = 0; i < 25; i++)
            events.Add(Line(580 + i * 4, i % 5 == 0 ? "Dara slashes a gnoll for 2000 points of damage. (Critical)" : "Dara slashes a gnoll for 1000 points of damage."));
        events.Add(Line(699, "Cleo begins casting Hunter's Focus."));
        events.AddRange(Lands(700, "Hunter's Focus", "Cleo", "Dara"));
        // With it: half of 20 slashes crit, for 3000.
        for (var i = 0; i < 20; i++)
            events.Add(Line(701 + i * 2, i % 2 == 0 ? "Dara slashes a gnoll for 3000 points of damage. (Critical)" : "Dara slashes a gnoll for 1000 points of damage."));
        var fights = Build(events, Groups(["Cleo", "Dara"]));
        var fight = fights.Single();
        var gift = fight.Gifts.Single();
        Assert.AreEqual("Cleo Hunter's Focus Dara 0/0", Gifts(fight).Single());
        var estimate = gift.Estimate!;
        // A crit buff has something to estimate.
        Assert.IsNull(fight.ProcsOnly);
        // More crits: 20 swings x (0.5 - 0.2) x (2000 - 1000); bigger crits: 10 x (3000 - 2000). The error is the crit rate's.
        Assert.AreEqual((16000L, 6000L, 10000L, 0L), (estimate.Gain, estimate.MoreCrits, estimate.BiggerCrits, estimate.BiggerHits));
        Assert.AreEqual(2750L, estimate.Error);
        Assert.AreEqual((20, 10, 30000L, 10000L, 25, 5), (estimate.Swings, estimate.Crits, estimate.CritDamage, estimate.HitDamage,
            estimate.Without, estimate.CritsWithout));
        // The fight's groups and players, with their damage.
        var dara = fight.Players.Single(p => Name(fight, p.Name) == "Dara");
        Assert.AreEqual((1, 70000L, 0), (dara.Group, dara.Damage, dara.Deaths));
        Assert.AreEqual("Bard", fight.Players.Single(p => Name(fight, p.Name) == "Cleo").Class);
        var group = fight.Groups.Single();
        Assert.AreEqual((1, RaidGroups.FromDump, "Dara,Cleo"), (group.Number, group.Source, string.Join(",", group.Members.Select(m => Name(fight, m)))));
        var json = JsonSerializer.Serialize(fight, SupportJson.Default.SupportFight);
        StringAssert.Contains(json, "\"biggerCrits\":10000");
        Assert.AreEqual(json, JsonSerializer.Serialize(JsonSerializer.Deserialize(json, SupportJson.Default.SupportFight)!, SupportJson.Default.SupportFight));
    }

    [TestMethod]
    public void TooFewSwingsWithoutTheBuffMakeNoEstimate()
    {
        var events = new List<UnionEvent>();
        for (var i = 0; i < 4; i++) events.Add(Line(680 + i * 4, "Dara slashes a gnoll for 1000 points of damage."));
        events.Add(Line(699, "Cleo begins casting Hunter's Focus."));
        events.AddRange(Lands(700, "Hunter's Focus", "Cleo", "Dara"));
        for (var i = 0; i < 20; i++)
            events.Add(Line(701 + i * 2, i % 2 == 0 ? "Dara slashes a gnoll for 3000 points of damage. (Critical)" : "Dara slashes a gnoll for 1000 points of damage."));
        var fight = Build(events, Groups(["Cleo", "Dara"])).Single();
        Assert.AreEqual(0, fight.Gifts.Length);
        Assert.AreEqual(1, fight.Casts.Length);
    }

    [TestMethod]
    public void SwingsWithoutTheBuffInAnotherFightDontCount()
    {
        var events = new List<UnionEvent>();
        // An earlier fight, within two minutes of the landing: 25 slashes, 5 of them crits.
        for (var i = 0; i < 25; i++)
            events.Add(Line(620 + i * 3, i % 5 == 0 ? "Dara slashes a gnoll for 2000 points of damage. (Critical)" : "Dara slashes a gnoll for 1000 points of damage."));
        // Nearly a minute without combat, then the buff and the next fight, all of it with the buff.
        events.Add(Line(739, "Cleo begins casting Hunter's Focus."));
        events.AddRange(Lands(740, "Hunter's Focus", "Cleo", "Dara"));
        for (var i = 0; i < 20; i++)
            events.Add(Line(741 + i * 2, i % 2 == 0 ? "Dara slashes a gnoll for 3000 points of damage. (Critical)" : "Dara slashes a gnoll for 1000 points of damage."));
        var fights = Build(events, Groups(["Cleo", "Dara"]));
        Assert.AreEqual(2, fights.Length);
        Assert.AreEqual(0, fights.Sum(f => f.Gifts.Length));
        Assert.AreEqual(1, fights[1].Casts.Length);
    }

    // Each aura as "caster invoke from to end seconds", then its receivers as "receiver seconds/confirmed".
    private static string Aura(SupportFight fight, SupportAura aura) =>
        $"{Name(fight, aura.Caster)} {Name(fight, aura.Spell)} {aura.From} {aura.To?.ToString() ?? "-"} {aura.End} {aura.Seconds}: " +
        string.Join(", ", aura.Reach.Select(r => $"{Name(fight, r.Receiver)} {r.Seconds}/{r.Confirmed}"));

    [TestMethod]
    public void AnAuraReachesItsCastersGroupWhileNeitherIsDeadOrElsewhereAndEndsWithItsCastersDeath()
    {
        Boundary Zone(int second, string who, string zone) => new(who, Start.AddSeconds(second), $"You have entered {zone}.", EventKind.Zone);
        var fight = RaidSupport.Build(new Analysis(Raid([
            .. Fight(590, 900),
            Line(600, "Cleo begins casting Frostfell Aura Rk. II."),
            Proc(620, "Dara", "Frostfell Strike II"),
            // Cleo's own proc line isn't a receiver's.
            Proc(630, "Cleo", "Frostfell Strike II"),
            Line(700, "Eno has been slain by a gnoll!"),
            Line(750, "Eno slashes a gnoll for 100 points of damage."),
            Line(800, "Cleo has been slain by a gnoll!"),
            // After the aura came down.
            Proc(810, "Dara", "Frostfell Strike II")
        ], Zone(650, "Dara", "Guild Lobby"), Zone(700, "Dara", "The Grounds"))),
            Groups(["Cleo", "Dara", "Eno"], ["Fay"]), Spells).Single();
        Assert.AreEqual("Cleo Frostfell Aura 10 210 1 200: Dara 150/1, Eno 150/0", Aura(fight, fight.Auras!.Single()));
        Assert.AreEqual(RaidSupport.AuraDied, fight.Auras![0].End);
        Assert.AreEqual("Frostfell Aura Rk. II", Name(fight, fight.Auras[0].Cast));
        Assert.IsNull(fight.Auras[0].Pets);
        Assert.IsTrue(fight.Auras[0].Short);
    }

    [TestMethod]
    public void MostAurasLastThroughTheirCastersZoningButAShortTermOneComesDownThen()
    {
        var fight = RaidSupport.Build(new Analysis(Raid([
            .. Fight(590, 900),
            Line(600, "Cleo begins casting Frostfell Aura Rk. II."),
            Line(605, "Cleo begins casting Aura of the Pious Rk. II."),
            Line(800, "Cleo has been slain by a gnoll!")
        ], new Boundary("Cleo", Start.AddSeconds(700), "LOADING, PLEASE WAIT...", EventKind.Loading),
            new Boundary("Cleo", Start.AddSeconds(705), "You have entered The Grounds.", EventKind.Zone))),
            Groups(["Cleo", "Dara"]), Spells).Single();
        var ends = fight.Auras!.ToDictionary(a => Name(fight, a.Spell), a => $"{a.To?.ToString() ?? "-"} {a.End} {a.Short}");
        Assert.AreEqual($"110 {RaidSupport.AuraZoned} True", ends["Frostfell Aura"]);
        Assert.AreEqual($"210 {RaidSupport.AuraDied} ", ends["Aura of the Pious"]);
    }

    [TestMethod]
    public void AShortTermAuraWhoseCastersOwnLogHasEndedComesDownWhenTheRaidMoves()
    {
        Boundary Zone(int second, string zone) => new("Aria", Start.AddSeconds(second), $"You have entered {zone}.", EventKind.Zone);
        var raid = Raid([
            .. Fight(590, 900),
            Line(600, "Cleo begins casting Frostfell Aura Rk. II."),
            Line(605, "Cleo begins casting Aura of the Pious Rk. II.")
        ], Zone(620, "The Force of Eternity"), Zone(700, "At World's End")) with
        {
            // Cleo's own log has no zone line when the raid first moves, so she stayed; it ends before the second move.
            FileSpans = new Dictionary<string, FileSpan>(StringComparer.OrdinalIgnoreCase) { ["Cleo"] = new(Start, Start.AddSeconds(650)) }
        };
        var auras = RaidSupport.Build(new Analysis(raid), Groups(["Cleo", "Dara"]), Spells)
            .SelectMany(f => f.Auras!.Select(a => (Spell: Name(f, a.Spell),
                End: a.To is { } to ? DateTime.Parse(f.Start, System.Globalization.CultureInfo.InvariantCulture).AddSeconds(to) : (DateTime?)null, How: a.End)))
            .GroupBy(a => a.Spell).ToDictionary(g => g.Key, g => g.Last());
        Assert.AreEqual(((DateTime?)Start.AddSeconds(700), RaidSupport.AuraRaidMoved), (auras["Frostfell Aura"].End, auras["Frostfell Aura"].How));
        Assert.AreEqual(((DateTime?)null, RaidSupport.AuraEndNotSeen), (auras["Aura of the Pious"].End, auras["Aura of the Pious"].How));
    }

    [TestMethod]
    public void ARaidMoveEndsOnlyTheShortTermAurasInvokedBeforeItsFirstLogArrivedThere()
    {
        Boundary Zone(int second, string who, string zone) => new(who, Start.AddSeconds(second), $"You have entered {zone}.", EventKind.Zone);
        var raid = Raid([
            .. Fight(590, 900),
            Line(610, "Dara begins casting Mana Reiteration Aura Rk. II."),
            // Cleo went ahead with Aria and invoked hers there, before most logs (the raid's zone) arrived; Borin only looked in
            // before Dara's.
            Line(620, "Cleo begins casting Frostfell Aura Rk. II.")
        ], Zone(0, "Borin", "The Grounds"), Zone(605, "Borin", "The Force of Eternity"), Zone(608, "Borin", "The Grounds"),
            Zone(615, "Aria", "The Force of Eternity"), Zone(645, "Borin", "The Force of Eternity"),
            Zone(700, "Aria", "At World's End"), Zone(705, "Borin", "At World's End"));
        var auras = RaidSupport.Build(new Analysis(raid), Groups(["Cleo", "Dara", "Eno"]), Spells)
            .SelectMany(f => f.Auras!.Select(a => (Spell: Name(f, a.Spell),
                End: a.To is { } to ? DateTime.Parse(f.Start, System.Globalization.CultureInfo.InvariantCulture).AddSeconds(to) : (DateTime?)null, How: a.End)))
            .GroupBy(a => a.Spell).ToDictionary(g => g.Key, g => g.Last());
        Assert.AreEqual(((DateTime?)Start.AddSeconds(645), RaidSupport.AuraRaidMoved), (auras["Mana Reiteration Aura"].End, auras["Mana Reiteration Aura"].How));
        Assert.AreEqual(((DateTime?)Start.AddSeconds(705), RaidSupport.AuraRaidMoved), (auras["Frostfell Aura"].End, auras["Frostfell Aura"].How));
    }

    [TestMethod]
    public void AnInterruptedInvokePutsNoAuraUpASecondPressIsTheSameAuraAndTheNextInvokeEndsIt()
    {
        var fight = Build([
            .. Fight(590, 900),
            Line(600, "Cleo begins casting Frostfell Aura Rk. II."),
            Line(602, "Cleo's Frostfell Aura Rk. II spell is interrupted."),
            Line(620, "Cleo begins casting Frostfell Aura Rk. II."),
            Line(623, "Cleo begins casting Frostfell Aura Rk. II."),
            Line(800, "Cleo begins casting Frostfell Aura Rk. II.")
        ], Groups(["Cleo", "Dara"])).Single();
        CollectionAssert.AreEqual(new[] { "Cleo Frostfell Aura 30 210 3 180: Dara 180/0", "Cleo Frostfell Aura 210 - 0 100: Dara 100/0" },
            fight.Auras!.Select(a => Aura(fight, a)).ToArray());
    }

    [TestMethod]
    public void AnAuraFadingInItsCastersOwnLogComesDown()
    {
        var raid = Raid([.. Fight(590, 900), Line(600, "Cleo begins casting Frostfell Aura Rk. II.")]) with
        {
            OwnEffects =
            [
                // The aura it replaced.
                new("Cleo", Start.AddSeconds(601), "Frostfell Aura Effect II", 0, "The chill fades."),
                new("Cleo", Start.AddSeconds(700), "Frostfell Aura Effect II", 0, "The chill fades.")
            ]
        };
        var fight = RaidSupport.Build(new Analysis(raid), Groups(["Cleo", "Dara"]), Spells).Single();
        Assert.AreEqual("Cleo Frostfell Aura 10 110 2 100: Dara 100/0", Aura(fight, fight.Auras!.Single()));
    }

    // What buffs do for these tests: Hunter's Focus's crit chance and crit damage, Eagle Eye's (in the same stacking group
    // when group is set), and every comparison answered as given.
    private static SupportStacking Effects(StackAnswer answer, int group = 0)
    {
        BuffSpell Buff(int id, string name) =>
            new(id, name, 0, BonusBucket.Spell, [new(1, 169, 10, 0, 0, 0)], group > 0 ? [new(group, 1, 0)] : [], []);
        return new(new SpellEffects([Buff(1, "Hunter's Focus"), Buff(2, "Eagle Eye")]),
            _ => [BuffComponent.CritChance, BuffComponent.CritDamage], (_, _, _) => answer);
    }

    private static readonly StackAnswer Sure = new(StackVerdict.Covered, StackConfidence.Sure, "Made up");

    // Dara's slashes: 25 in the two minutes before Hunter's Focus lands on her at 700, 5 of them crits of 2000; then 20 with
    // it, half of them crits of 3000. Other lines as given.
    private static SupportFight Focus(SupportStacking stacking, params UnionEvent[] more)
    {
        var events = new List<UnionEvent>(more);
        for (var i = 0; i < 25; i++)
            events.Add(Line(580 + i * 4, i % 5 == 0 ? "Dara slashes a gnoll for 2000 points of damage. (Critical)" : "Dara slashes a gnoll for 1000 points of damage."));
        events.Add(Line(699, "Cleo begins casting Hunter's Focus."));
        events.AddRange(Lands(700, "Hunter's Focus", "Cleo", "Dara"));
        for (var i = 0; i < 20; i++)
            events.Add(Line(701 + i * 2, i % 2 == 0 ? "Dara slashes a gnoll for 3000 points of damage. (Critical)" : "Dara slashes a gnoll for 1000 points of damage."));
        return RaidSupport.Build(new Analysis(Raid(events)), Groups(["Cleo", "Dara"]), Spells, stacking).Single();
    }

    [TestMethod]
    public void ABlockedApplicationReachesNoOneAndIsCountedApartWithWhatBlockedIt()
    {
        var raid = Raid([
            .. Fight(590, 800),
            Line(600, "Cleo begins casting Talisman of Claws Rk. II."),
            .. Lands(602, "Talisman of Claws Rk. II", "Cleo", "Dara", "Eno"),
            Proc(610, "Dara", "Claw Bite II"),
            Proc(611, "Eno", "Claw Bite II"),
            // Her next application on Dara took hold.
            Line(700, "Cleo begins casting Talisman of Claws Rk. II."),
            .. Lands(702, "Talisman of Claws Rk. II", "Cleo", "Dara", "Eno"),
            Proc(710, "Dara", "Claw Bite II")
        ]) with
        {
            BlockedBuffs =
            [
                // Dara's landing at 602 was someone else's, out of every log's range.
                new(Start.AddSeconds(602), "Cleo", "Talisman of Claws Rk. II", "Dara", "Arcane Distillect Effect"),
                new(Start.AddSeconds(705), "Cleo", "Talisman of Claws Rk. II", "", "")
            ],
            BlockRecorders = ["Cleo"]
        };
        var fight = RaidSupport.Build(new Analysis(raid), Groups(["Cleo", "Dara", "Eno"]), Spells).Single();
        CollectionAssert.AreEqual(new[]
            {
                "Cleo Talisman of Claws ? 0/0", "Cleo Talisman of Claws Dara 1100/1", "Cleo Talisman of Claws Eno 1100/1",
                "? Talisman of Claws Dara 1100/1"
            },
            Gifts(fight));
        Assert.AreEqual((1, "-1 1"), (fight.Gifts[0].Blocked, string.Join(" ", fight.Gifts[0].BlockedBy!.Single())));
        Assert.AreEqual(1, fight.Gifts[1].Blocked);
        Assert.AreEqual("Arcane Distillect Effect 1", $"{Name(fight, fight.Gifts[1].BlockedBy![0][0])} {fight.Gifts[1].BlockedBy![0][1]}");
        Assert.IsNull(fight.Gifts[2].Blocked);
        CollectionAssert.AreEqual(new[] { "Eno", "Dara,Eno" },
            fight.Casts.Select(c => string.Join(",", c[5..].Select(i => Name(fight, i)))).ToArray());
        Assert.AreEqual("Cleo", Name(fight, fight.Recorded!.Single()));
    }

    [TestMethod]
    public void BlocksOfABuffTheTabDoesntListCountUnderTheirCasterOnlyWhereTheirOwnLogKeepsBlocks()
    {
        var raid = Raid([
            .. Fight(590, 800),
            Line(600, "Cleo begins casting Talisman of Claws Rk. II."),
            .. Lands(602, "Talisman of Claws Rk. II", "Cleo", "Dara", "Eno")
        ]) with
        {
            BlockedBuffs =
            [
                // Before the fight (a buff not in the game's spell files lasts the raid through), in it, and after it.
                new(Start.AddSeconds(500), "Cleo", "Made Up Ward Rk. III", "Dara", "Better Made Up Ward"),
                new(Start.AddSeconds(610), "Cleo", "Made Up Ward Rk. III", "Dara", "Better Made Up Ward"),
                new(Start.AddSeconds(620), "Cleo", "Made Up Ward Rk. III", "Eno", "Better Made Up Ward"),
                new(Start.AddSeconds(630), "Cleo", "Made Up Ward Rk. III", "", ""),
                new(Start.AddSeconds(900), "Cleo", "Made Up Ward Rk. III", "Dara", "Better Made Up Ward"),
                // A listed group buff's block counts with it, not here; Dara's log isn't one that keeps blocks.
                new(Start.AddSeconds(640), "Cleo", "Talisman of Claws Rk. II", "Eno", "Arcane Distillect Effect"),
                new(Start.AddSeconds(650), "Dara", "Made Up Ward Rk. III", "Eno", "Better Made Up Ward")
            ],
            BlockRecorders = ["Cleo"]
        };
        var fight = RaidSupport.Build(new Analysis(raid), Groups(["Cleo", "Dara", "Eno"]), Spells).Single();
        CollectionAssert.AreEqual(new[]
            {
                "Cleo Made Up Ward Rk. III Better Made Up Ward Dara 2", "Cleo Made Up Ward Rk. III - - 1",
                "Cleo Made Up Ward Rk. III Better Made Up Ward Eno 1"
            },
            fight.OtherBlocks!.Select(r => string.Join(" ", r[..4].Select(i => i < 0 ? "-" : Name(fight, i))) + $" {r[4]}").ToArray());
        var gift = fight.Gifts.Single(g => g.Blocked is not null);
        Assert.AreEqual(("Eno", 1), (Name(fight, gift.Receiver), gift.Blocked));
    }

    [TestMethod]
    public void AFightPartOfWhichOnlyAnOlderClipOfTheCastersCoversHasTheirBlocksNotRecorded()
    {
        var raid = Raid([
            // The first fight, part of it only in Cleo's older clip: not recorded there.
            .. Fight(590, 700),
            Line(600, "Cleo begins casting Talisman of Claws Rk. II."),
            .. Lands(602, "Talisman of Claws Rk. II", "Cleo", "Dara", "Eno"),
            // The second, her raw log all through it and from her cast before the pull: recorded.
            .. Fight(800, 900),
            Line(780, "Cleo begins casting Talisman of Claws Rk. II."),
            .. Lands(782, "Talisman of Claws Rk. II", "Cleo", "Dara", "Eno"),
            // The third, her log all through the fight but only the older clip between her cast and the pull.
            .. Fight(1000, 1100),
            Line(985, "Cleo begins casting Talisman of Claws Rk. II."),
            .. Lands(987, "Talisman of Claws Rk. II", "Cleo", "Dara", "Eno")
        ]) with
        {
            BlockedBuffs =
            [
                new(Start.AddSeconds(610), "Cleo", "Talisman of Claws Rk. II", "Dara", "Arcane Distillect Effect"),
                new(Start.AddSeconds(650), "Cleo", "Made Up Ward Rk. III", "Eno", "Better Made Up Ward"),
                new(Start.AddSeconds(850), "Cleo", "Talisman of Claws Rk. II", "Eno", "Arcane Distillect Effect"),
                new(Start.AddSeconds(860), "Cleo", "Made Up Ward Rk. III", "Dara", "Better Made Up Ward"),
                new(Start.AddSeconds(1010), "Cleo", "Talisman of Claws Rk. II", "Dara", "Arcane Distillect Effect")
            ],
            BlockRecorders = ["Cleo"],
            BlocksNotRecorded = new Dictionary<string, IReadOnlyList<FileSpan>>(StringComparer.OrdinalIgnoreCase)
            {
                ["Cleo"] = [new(Start.AddSeconds(640), Start.AddSeconds(645)), new(Start.AddSeconds(760), Start.AddSeconds(765)),
                    new(Start.AddSeconds(990), Start.AddSeconds(992))]
            }
        };
        var fights = RaidSupport.Build(new Analysis(raid), Groups(["Cleo", "Dara", "Eno"]), Spells);
        Assert.AreEqual(3, fights.Length);
        string Blocks(SupportFight f) =>
            $"{string.Join(",", f.Recorded!.Select(i => Name(f, i)))}|{f.Gifts.Sum(g => g.Blocked ?? 0)}|{f.OtherBlocks?.Sum(r => r[4]) ?? 0}";
        CollectionAssert.AreEqual(new[] { "|0|0", "Cleo|1|1", "|0|0" }, fights.Select(Blocks).ToArray());
    }

    [TestMethod]
    public void SwingsWhileSomethingElseTheReceiverHeldCoveredTheBuffCountOnNeitherSideAndUnknownNeverCovers()
    {
        // Eagle Eye lands on Dara halfway through her swings with Hunter's Focus: the last 10 of them count on neither side.
        var covered = Focus(Effects(Sure), Lands(720, "Eagle Eye", "Dara"));
        var estimate = covered.Gifts.Single().Estimate!;
        Assert.AreEqual((8000L, 3000L, 5000L, 10, 5), (estimate.Gain, estimate.MoreCrits, estimate.BiggerCrits, estimate.Swings, estimate.Crits));
        var gift = covered.Gifts.Single();
        Assert.IsNull(gift.Covered);
        CollectionAssert.AreEqual(new[] { "Eagle Eye critChance sure 19 Made up", "Eagle Eye critDamage sure 19 Made up" },
            gift.Coverage!.Select(c => $"{Name(covered, c.By)} {c.Component} {c.Confidence} {c.Seconds} {Name(covered, c.Source)}").ToArray());
        Assert.AreEqual(39, gift.Held);
        // Not known to cover: as if it weren't there.
        var unknown = Focus(Effects(new(StackVerdict.Unknown, StackConfidence.None, "")), Lands(720, "Eagle Eye", "Dara")).Gifts.Single();
        Assert.AreEqual((16000L, 20), (unknown.Estimate!.Gain, unknown.Estimate.Swings));
        Assert.IsNull(unknown.Coverage);
    }

    [TestMethod]
    public void ABuffCoveredInEveryEffectTheWholeTimeHasNoEstimateButWhatCoveredIt()
    {
        // Fay held both too, but isn't in the fight (no group, no lines in it): nothing for her.
        var fight = Focus(Effects(new(StackVerdict.Covered, StackConfidence.Likely, "Made up")),
            [.. Lands(650, "Eagle Eye", "Dara", "Fay"), .. Lands(700, "Hunter's Focus", "Fay")]);
        var gift = fight.Gifts.Single();
        Assert.AreEqual("Cleo Hunter's Focus Dara 0/0", Gifts(fight).Single());
        Assert.IsNull(gift.Estimate);
        Assert.AreEqual(("likely", 39), (gift.Covered, gift.Held));
        Assert.IsTrue(gift.Coverage!.All(c => c.Seconds == 39 && c.Confidence == "likely"));
    }

    [TestMethod]
    public void AHoldEndsAtItsReceiversDeathOrALandingOfABuffInItsStackingGroupAndAfterADeathSwingsCountForNoBuff()
    {
        // Hunter's Focus would run on past her last swing; it ends at her death at 720, and her swings after it count on
        // neither side: dying took off every buff, so they aren't "without" it either.
        var died = Focus(Effects(Sure), Line(720, "Dara has been slain by a gnoll!")).Gifts.Single().Estimate!;
        Assert.AreEqual((10, 25), (died.Swings, died.Without));
        var overwritten = Focus(Effects(Sure, group: 7), Lands(720, "Eagle Eye", "Dara")).Gifts.Single().Estimate!;
        Assert.AreEqual(10, overwritten.Swings);
        // Landing on her again at 725, it counts again: her last swing, after Eagle Eye took its place at 731, is without it.
        var again = Focus(Effects(new(StackVerdict.Unknown, StackConfidence.None, ""), group: 7),
            [Line(720, "Dara has been slain by a gnoll!"), Line(724, "Cleo begins casting Hunter's Focus."),
            .. Lands(725, "Hunter's Focus", "Dara"), .. Lands(731, "Eagle Eye", "Dara")]).Gifts.Single().Estimate!;
        Assert.AreEqual((14, 26), (again.Swings, again.Without));
    }

    [TestMethod]
    public void ASongSungWhileItsReceiverIsDeadGivesThemNothingAndAfterTheyreBackTheirSwingsCountForNoBuffUntilOneReachesThem()
    {
        var events = new List<UnionEvent>(Fight(630, 760));
        // Dara's slashes before her death at 700, every third a crit; Cleo sings at 705 while she's dead, and again at 730.
        for (var i = 0; i < 30; i++)
            events.Add(Line(640 + i * 2, i % 3 == 0 ? "Dara slashes a gnoll for 2000 points of damage. (Critical)" : "Dara slashes a gnoll for 1000 points of damage."));
        events.Add(Line(700, "Dara has been slain by a gnoll!"));
        events.Add(Line(705, "Cleo begins singing Made Up Song."));
        // Back at 712 (her own slash): these count on neither side, no song having reached her since.
        for (var i = 0; i < 5; i++) events.Add(Line(712 + i * 4, "Dara slashes a gnoll for 1000 points of damage."));
        events.Add(Line(730, "Cleo begins singing Made Up Song."));
        for (var i = 0; i < 12; i++)
            events.Add(Line(731 + i, i % 2 == 0 ? "Dara slashes a gnoll for 3000 points of damage. (Critical)" : "Dara slashes a gnoll for 1000 points of damage."));
        var fight = Build(events, Groups(["Cleo", "Dara"])).Single();
        CollectionAssert.AreEqual(new[] { "", "Dara" }, fight.Casts.Select(c => string.Join(",", c[5..].Select(i => Name(fight, i)))).ToArray());
        var estimate = fight.Gifts.Single().Estimate!;
        Assert.AreEqual((12, 30), (estimate.Swings, estimate.Without));
    }

    [TestMethod]
    public void ABlockOnAPetCountsOnThePetNeverItsOwnerAndOnlyOneOnTheCasterHerselfIsDropped()
    {
        var raid = Raid([
            .. Fight(590, 700),
            Line(600, "Cleo begins casting Talisman of Claws Rk. II."),
            .. Lands(602, "Talisman of Claws Rk. II", "Cleo", "Dara")
        ]) with
        {
            BlockedBuffs =
            [
                new(Start.AddSeconds(602), "Cleo", "Talisman of Claws Rk. II", "Cleo`s warder", "Arcane Distillect Effect"),
                new(Start.AddSeconds(602), "Cleo", "Talisman of Claws Rk. II", "Dara`s warder", "Arcane Distillect Effect"),
                new(Start.AddSeconds(602), "Cleo", "Talisman of Claws Rk. II", "Cleo", "Arcane Distillect Effect")
            ],
            BlockRecorders = ["Cleo"]
        };
        var fight = RaidSupport.Build(new Analysis(raid), Groups(["Cleo", "Dara"]), Spells).Single();
        CollectionAssert.AreEqual(new[] { "Cleo`s warder 1", "Dara`s warder 1" },
            fight.Gifts.Where(g => g.Blocked is not null).Select(g => $"{Name(fight, g.Receiver)} {g.Blocked}").ToArray());
    }

    [TestMethod]
    public void TheRaidsOverviewHasTheDumpNotesTheDumpsAndEveryonesGroups()
    {
        var raid = Raid([Line(600, "Outputfile Complete: RaidRoster_teek-20261217-171000.txt"), .. Fight(590, 700)]);
        var dump = RaidDumps.Make(string.Join("\n", "1\tCleo\t125\tBard\tGroup Leader\t\t\tYes\t", "1\tDara\t125\tRogue\t\t\t\tYes\t",
            "2\tEno\t125\tCleric\t\t\t\tYes\t", "2\tFay\t125\tWarrior\t\t\t\tYes\t"), "RaidRoster_teek-20261217-171000.txt", null,
            RaidDumps.FromName, null);
        var overview = RaidSupport.Overview(raid, RaidGroups.Build(raid, RaidDumps.Place(raid, [dump], null), Spells));
        Assert.AreEqual(("2026-12-17 16:00:00", 7201), (overview.Start, overview.Seconds));
        // The note pins the dump its maker's clock called 17:10:00 to the raid's 16:10:00.
        Assert.AreEqual(new SupportNote(600, "Aria", "RaidRoster_teek-20261217-171000.txt"), overview.Notes.Single());
        var shown = overview.Dumps.Single();
        Assert.AreEqual((dump.Id, "2026-12-17 17:10:00", 600, "log", "Aria", 4, 2, 4), (shown.Id, shown.Made, shown.At, shown.How,
            shown.Dumper, shown.Raiders, shown.Groups, shown.Matched));
        Assert.IsNull(shown.Problem);
        // Before it, nothing placed them: the dump's groups are taken back to the raid's start, as an estimate.
        CollectionAssert.AreEquivalent(new[]
            {
                "Cleo 1 0-600 2", "Dara 1 0-600 2", "Eno 2 0-600 2", "Fay 2 0-600 2",
                "Cleo 1 600-7200 0", "Dara 1 600-7200 0", "Eno 2 600-7200 0", "Fay 2 600-7200 0"
            },
            overview.Stints.Select(s => $"{overview.Names[s[0]]} {overview.Numbers.First(n => n[0] == s[1])[2]} {s[2]}-{s[3]} {s[4]}").ToArray());
        Assert.AreEqual("Rogue", overview.Classes["dara"]);
        StringAssert.Contains(JsonSerializer.Serialize(overview, SupportJson.Default.SupportRaid), "\"notes\":[{\"at\":600,\"dumper\":\"Aria\"");
    }
}
