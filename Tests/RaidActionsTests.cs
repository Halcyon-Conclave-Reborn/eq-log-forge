namespace Forge.Tests;

[TestClass]
public sealed class RaidActionsTests
{
    private static readonly DateTime Start = new(2026, 12, 17, 16, 0, 0);
    private static int lines;

    private static UnionEvent Line(int second, string who, string action)
    {
        var e = EqParser.Parse(Start.AddSeconds(second), Interlocked.Increment(ref lines), who, action) ?? throw new ArgumentException(action);
        return new(e.Time, [new(who, e)], false);
    }

    // The kinds the reader and spells helpers will make from real logs, constructed directly.
    private static UnionEvent Made(int second, EventKind kind, string actor, string target, string? spell, long amount = 0)
    {
        var e = new Observation(Start.AddSeconds(second), Interlocked.Increment(ref lines), kind, actor, target, amount,
            $"{kind}|{actor}|{target}|{amount}|{spell}".ToUpperInvariant(), $"{actor} {kind} {target} {spell}") { Spell = spell };
        return new(e.Time, [new("Aria", e)], false);
    }

    private static UnionEvent Lands(int second, string target, string spell, string caster = "") =>
        Made(second, EventKind.Effect, caster, target, spell, 1);

    private static Analysis Build(params UnionEvent[] events) => Build([], events);

    // own: what only a log's owner saw (Raid.OwnEffects), never in the master log.
    private static Analysis Build(OwnEffect[] own, params UnionEvent[] events) =>
        new(new Raid("teek", "Aria", Start, Start.AddHours(2), [],
            new([new("Aria", 0, 9, ""), new("Borin", 0, 9, "")], [.. events.OrderBy(e => e.Time)]),
            [new("Aria", Start, "You have entered The Grounds.", EventKind.Zone)]) { OwnEffects = [.. own.OrderBy(e => e.Time)] });

    private static OwnEffect Own(int second, string character, string? spell, bool landed) =>
        new(character, Start.AddSeconds(second), spell, landed ? 1 : 0, landed ? "You feel it." : "It wears off.");

    private static readonly SpellBook Book = new([
        new("Brell's Stone Balm", 60, true), new("Shield Topple", 24, false), new("Venom Bite", 30, false),
        new("Spirit Ward", 30, true)
    ]);

    private static string[] Show(ActionFight fight, int[][] rows, params int[] names) =>
        [.. rows.Select(r => string.Join(" ", r.Select((v, i) => names.Contains(i) && v >= 0 ? fight.Names[v] : v.ToString())))];

    [TestMethod]
    public void SpellsBegunAndAbilitiesActivatedAreUsesWithTheirTimesAndInterruptsApart()
    {
        var fight = RaidActions.Build(Build(
            Line(0, "Aria", "Corvin joined the raid."),
            Line(10, "Aria", "You slash a gnoll for 100 points of damage."),
            Line(11, "Aria", "You begin casting Light of Life."),
            Line(12, "Borin", "Corvin begins casting Light of Life."),
            Made(13, EventKind.Ability, "Borin", "", "Shield Topple Rk. III"),
            Made(14, EventKind.Interrupt, "Corvin", "", "Light of Life"),
            Line(15, "Aria", "A gnoll begins casting Venom Bite."),
            Made(16, EventKind.Ability, "Borin", "", "Shield Topple Rk. II"),
            Line(20, "Aria", "A gnoll was slain by Aria!")), Book).Single();
        Assert.AreEqual(("2026-12-17 16:00:10", 11), (fight.Start, fight.Seconds));
        CollectionAssert.AreEqual(new[]
        {
            "1 Aria Light of Life 0", "2 Corvin Light of Life 0", "3 Borin Shield Topple Rk. III 1", "5 a gnoll Venom Bite 0",
            "6 Borin Shield Topple Rk. II 1"
        }, Show(fight, fight.Uses, 1, 2));
        CollectionAssert.AreEqual(new[] { "4 Corvin Light of Life" }, Show(fight, fight.Interrupts, 1, 2));
        CollectionAssert.AreEqual(new[] { "10 a gnoll" }, Show(fight, fight.Deaths, 1));
        // Ranks share their family, which the book knows; Light of Life it doesn't.
        var spells = fight.Spells.ToDictionary(s => fight.Names[s[0]], s => $"{fight.Names[s[1]]} {s[2]} {s[3]}");
        Assert.AreEqual("Shield Topple 24 0", spells["Shield Topple Rk. III"]);
        Assert.AreEqual("Shield Topple 24 0", spells["Shield Topple Rk. II"]);
        Assert.AreEqual("Shield Topple 24 0", spells["Shield Topple"]);
        Assert.AreEqual("Light of Life -1 -1", spells["Light of Life"]);
        // The raid's players; the gnoll is a mob.
        CollectionAssert.AreEquivalent(new[] { "Aria", "Borin", "Corvin" }, fight.Raid.Select(i => fight.Names[i]).ToArray());
        // Who fought: the slash's two sides; casting alone isn't fighting.
        CollectionAssert.AreEquivalent(new[] { "Aria", "a gnoll" }, fight.Fought.Select(i => fight.Names[i]).ToArray());
    }

    [TestMethod]
    public void ALandingLastsUntilItsDurationTheNextLandingAWearOffOrADeath()
    {
        var fights = RaidActions.Build(Build(
            // Brell's Stone Balm landed before the fight, 50 seconds before it starts: 10 seconds of it are left.
            Lands(0, "Borin", "Brell's Stone Balm", "Corvin"),
            Line(50, "Aria", "You slash a gnoll for 100 points of damage."),
            // Venom Bite: refreshed at 60 (ends the first), wears off at 70, lands again and runs its 30 seconds.
            Lands(55, "a gnoll", "Venom Bite"),
            Lands(60, "a gnoll", "Venom Bite Rk. II"),
            Made(70, EventKind.Effect, "", "a gnoll", "Venom Bite Rk. II", 0),
            Lands(75, "a gnoll", "Venom Bite"),
            // Shield Topple on Aria, who dies 5 seconds later.
            Lands(80, "Aria", "Shield Topple"),
            Line(85, "Aria", "You have been slain by a gnoll!"),
            // Unknown to the book: the landing only.
            Lands(90, "Borin", "Mystery Ward"),
            // Lands near the end: the estimate stops at the fight's end.
            Lands(110, "Borin", "Brell's Stone Balm"),
            Line(120, "Aria", "You slash a gnoll for 100 points of damage.")), Book);
        var fight = fights.Single();
        Assert.AreEqual(71, fight.Seconds);
        CollectionAssert.AreEqual(new[]
        {
            "-50 Borin Brell's Stone Balm Corvin 10",
            "5 a gnoll Venom Bite -1 10",
            "10 a gnoll Venom Bite Rk. II -1 20",
            "25 a gnoll Venom Bite -1 55",
            "30 Aria Shield Topple -1 35",
            "40 Borin Mystery Ward -1 -1",
            "60 Borin Brell's Stone Balm -1 71"
        }, Show(fight, fight.Effects, 1, 2, 3));
        CollectionAssert.AreEqual(new[] { "20 a gnoll Venom Bite Rk. II" }, Show(fight, fight.Fades, 1, 2));
        var balm = fight.Spells.Single(s => fight.Names[s[0]] == "Brell's Stone Balm");
        CollectionAssert.AreEqual(new[] { 60, 1 }, balm[2..]);
    }

    [TestMethod]
    public void ALandingThatEndedBeforeTheFightIsNotCarriedIn()
    {
        var fight = RaidActions.Build(Build(
            Lands(0, "Borin", "Venom Bite"),
            Lands(1, "Borin", "Mystery Ward"),
            Line(40, "Aria", "You slash a gnoll for 100 points of damage.")), Book).Single();
        Assert.AreEqual(0, fight.Effects.Length);
    }

    [TestMethod]
    public void AnOwnersWearOffEndsALandingAndTheirOwnLandingsCountButNeverAsMasterLogLines()
    {
        var fight = RaidActions.Build(Build([
                // Borin's own log: Brell's Stone Balm wears off 20 seconds in; then a landing only he saw, which lasts.
                Own(70, "Borin", "Brell's Stone Balm", false),
                Own(80, "Borin", "Brell's Stone Balm", true),
                // A wear-off at the same second as the next landing comes first: the new landing runs on.
                Own(100, "Aria", "Venom Bite", false),
                // Too many spells share the message: no spell, nothing to show.
                Own(105, "Aria", null, true),
                // Aria's Venom Bite wearing off a gnoll is her line, not an effect on her.
                new("Aria", Start.AddSeconds(95), "Venom Bite", 0, "Your Venom Bite spell has worn off of a gnoll.") { Target = "a gnoll" }
            ],
            Line(50, "Aria", "You slash a gnoll for 100 points of damage."),
            Lands(50, "Borin", "Brell's Stone Balm", "Corvin"),
            Line(51, "Borin", "Corvin begins casting Light of Life."),
            Lands(90, "Aria", "Venom Bite"),
            Lands(100, "Aria", "Venom Bite"),
            Line(75, "Aria", "You slash a gnoll for 100 points of damage."),
            Line(100, "Aria", "You slash a gnoll for 100 points of damage."),
            Line(120, "Aria", "You slash a gnoll for 100 points of damage.")), Book).Single();
        CollectionAssert.AreEqual(new[]
        {
            "0 Borin Brell's Stone Balm Corvin 20",
            "30 Borin Brell's Stone Balm -1 71",
            "40 Aria Venom Bite -1 50",
            "50 Aria Venom Bite -1 71"
        }, Show(fight, fight.Effects, 1, 2, 3));
        CollectionAssert.AreEqual(new[] { "20 Borin Brell's Stone Balm", "50 Aria Venom Bite" }, Show(fight, fight.Fades, 1, 2));
        // Spells begun are still exactly the master log's cast lines: owners' effects add none.
        CollectionAssert.AreEqual(new[] { "1 Corvin Light of Life 0" }, Show(fight, fight.Uses, 1, 2));
    }

    [TestMethod]
    public void AMessageSeveralSpellsShareMatchesEitherAndIsKnownByWhatTheyAgreeOn()
    {
        var fight = RaidActions.Build(Build([
                // Aria's log: Venom Bite wears off; the landing could have been either spell, so it ends.
                Own(70, "Aria", "Venom Bite", false)
            ],
            Line(50, "Aria", "You slash a gnoll for 100 points of damage."),
            Lands(60, "Aria", "Venom Bite / Spirit Ward"),
            // Both last 24 or 30 seconds and both harm: a debuff of unknown length.
            Lands(65, "a gnoll", "Shield Topple / Venom Bite"),
            Made(66, EventKind.Ability, "Borin", "", "Shield Topple / Venom Bite"),
            Made(67, EventKind.Interrupt, "Borin", "", null),
            Line(75, "Aria", "You slash a gnoll for 100 points of damage."),
            Line(100, "Aria", "You slash a gnoll for 100 points of damage."),
            Line(120, "Aria", "You slash a gnoll for 100 points of damage.")), Book).Single();
        CollectionAssert.AreEqual(new[] { "10 Aria Venom Bite / Spirit Ward -1 20", "15 a gnoll Shield Topple / Venom Bite -1 -1" },
            Show(fight, fight.Effects, 1, 2, 3));
        var spells = fight.Spells.ToDictionary(s => fight.Names[s[0]], s => $"{fight.Names[s[1]]} {s[2]} {s[3]}");
        // The same length, one a buff and one a debuff: 30 seconds, side unknown.
        Assert.AreEqual("Venom Bite / Spirit Ward 30 -1", spells["Venom Bite / Spirit Ward"]);
        Assert.AreEqual("Shield Topple / Venom Bite -1 0", spells["Shield Topple / Venom Bite"]);
        CollectionAssert.AreEqual(new[] { "16 Borin Shield Topple / Venom Bite 1" }, Show(fight, fight.Uses, 1, 2));
        CollectionAssert.AreEqual(new[] { "17 Borin -1" }, Show(fight, fight.Interrupts, 1, 2));
    }
}
