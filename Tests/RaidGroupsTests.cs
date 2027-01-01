namespace Forge.Tests;

[TestClass]
public sealed class RaidGroupsTests
{
    private static readonly DateTime Start = new(2026, 12, 17, 16, 0, 0);
    private static readonly DateTime End = Start.AddHours(2);
    private static int lines;

    private static readonly SupportSpells Spells = new([
        new("Chorus of Embers", SupportSpells.CasterGroup, 18, "a", []),
        new("Hunter's Focus", SupportSpells.TargetGroup, 48, "cC", []),
        new("Word of Mending", SupportSpells.CasterGroup, null, "", []),
        new("Elixir of Dawn", SupportSpells.CasterGroup, 18, "", []),
        new("Tranquil Blessings", SupportSpells.Mass, null, "", [])
    ]);

    private static Observation Parse(int second, string who, string action) =>
        EqParser.Parse(Start.AddSeconds(second), Interlocked.Increment(ref lines), who, action) ?? throw new ArgumentException(action);

    // A line each of these logs saw, worded as it saw it.
    private static UnionEvent Seen(int second, params (string Log, string Line)[] seen) =>
        new(Start.AddSeconds(second), [.. seen.Select(s => new Witness(s.Log, Parse(second, s.Log, s.Line)))], false);

    private static UnionEvent Line(int second, string action) => Seen(second, ("Aria", action));

    private static UnionEvent[] Lands(int second, string spell, params string[] targets) =>
    [
        .. targets.Select(target =>
        {
            var e = new Observation(Start.AddSeconds(second), Interlocked.Increment(ref lines), EventKind.Effect, "", target, 1,
                $"EFFECT||{target}|1|{spell}".ToUpperInvariant(), $"{target} feels {spell}.") { Spell = spell };
            return new UnionEvent(e.Time, [new("Aria", e)], false);
        })
    ];

    private static UnionEvent[] Heals(int second, string healer, string spell, params string[] targets) =>
        [.. targets.Select(t => Line(second, $"{healer} healed {t} for 500 hit points by {spell}."))];

    // A heal over time's tick on each of these.
    private static UnionEvent[] Ticks(int second, string healer, string spell, params string[] targets) =>
        [.. targets.Select(t => Line(second, $"{healer} healed {t} over time for 500 hit points by {spell}."))];

    // Everyone in these tests joined the raid as it began, unless a test says otherwise.
    private static readonly string[] Raiders = ["Cleo", "Dara", "Eno", "Fay", "Gus", "Hal", "Ivy", "Jax", "Kip", "Lux"];

    private static Raid Raid(IEnumerable<UnionEvent> events, OwnEffect[]? own = null) =>
        new("teek", "Aria", Start, End, [],
            new([new("Aria", 0, 9, ""), new("Borin", 0, 9, "")],
                [.. Raiders.Select(r => Line(0, $"{r} joined the raid.")).Concat(events).OrderBy(e => e.Time)]),
            [new("Aria", Start, "You have entered The Grounds.", EventKind.Zone)]) { OwnEffects = own ?? [] };

    private static GroupTimeline Build(IEnumerable<UnionEvent> events, params PlacedDump[] dumps) =>
        RaidGroups.Build(Raid(events), dumps, Spells);

    // Each stint as "who group start end source", the groups lettered in the order they were made, times in seconds.
    private static string[] Show(GroupTimeline groups)
    {
        var letters = groups.Stints.Select(s => s.Group).Distinct().Order().Select((g, i) => (g, (char)('A' + i))).ToDictionary();
        return
        [
            .. groups.Stints.OrderBy(s => s.Player).ThenBy(s => s.Start)
                .Select(s => $"{s.Player} {letters[s.Group]} {(s.Start - Start).TotalSeconds} {(s.End - Start).TotalSeconds} {s.Source}")
        ];
    }

    private static void Expect(GroupTimeline groups, params string[] stints) =>
        Assert.AreEqual(string.Join("\n", stints), string.Join("\n", Show(groups)));

    private const int Over = 7200;
    private const string I = RaidGroups.Inferred, M = RaidGroups.FromMessages, D = RaidGroups.FromDump;

    [TestMethod]
    public void TheOthersOneCastReachesAreAGroupSinceTheyJoinedTheRaidAndMissedLandingsEndNothing()
    {
        var groups = Build([
            Line(600, "Cleo begins casting Chorus of Embers."),
            .. Lands(603, "Chorus of Embers", "Cleo", "Dara", "Eno"),
            .. Lands(604, "Chorus of Embers", "Fay"),
            // Later only two are near enough, and Fay has died: neither says Fay left.
            Line(800, "Fay died."),
            Line(897, "Cleo begins casting Chorus of Embers."),
            .. Lands(900, "Chorus of Embers", "Cleo", "Dara", "Eno"),
            // A group buffed just before it joined the raid.
            Line(990, "Gus begins casting Hunter's Focus."),
            .. Lands(991, "Hunter's Focus", "Gus", "Ned", "Ora"),
            Line(1000, "Ned joined the raid."),
            Line(1000, "Ora joined the raid.")
        ]);
        // A caster gets their own group spell wherever they are, so neither Cleo nor Gus is placed.
        Expect(groups, $"Dara A 0 {Over} {I}", $"Eno A 0 {Over} {I}", $"Fay A 0 {Over} {I}", $"Ned B 1000 {Over} {I}",
            $"Ora B 1000 {Over} {I}");
        Assert.AreEqual(groups.At("Dara", Start.AddSeconds(10))!.Group, groups.At("Fay", Start.AddSeconds(7000))!.Group);
        Assert.IsNull(groups.At("Cleo", Start.AddSeconds(700)));
    }

    [TestMethod]
    public void MassCastsCastsReachingMoreThanSixAndLandingsNoOneCasterExplainsSayNothing()
    {
        var groups = Build([
            // Cleo's next group spell after Tranquil Blessings reaches everyone nearby.
            Line(100, "Cleo begins casting Tranquil Blessings."),
            Line(110, "Cleo begins casting Chorus of Embers."),
            .. Lands(113, "Chorus of Embers", "Cleo", "Dara", "Eno"),
            // Seven players and the caster.
            Line(300, "Gus begins casting Hunter's Focus."),
            .. Lands(301, "Hunter's Focus", "Gus", "Cleo", "Dara", "Eno", "Fay", "Hal", "Ivy", "Jax"),
            // Two rangers at once: whose landing is whose can't be told.
            Line(500, "Gus begins casting Hunter's Focus."),
            Line(501, "Kip begins casting Hunter's Focus."),
            .. Lands(502, "Hunter's Focus", "Cleo", "Dara", "Hal"),
            // No one's cast.
            .. Lands(700, "Chorus of Embers", "Dara", "Eno", "Fay"),
            // A heal over time whose ticks reach eight in all, four at a time.
            Line(900, "Fay begins casting Elixir of Dawn."),
            .. Ticks(906, "Fay", "Elixir of Dawn", "Cleo", "Dara", "Eno", "Gus"),
            .. Ticks(912, "Fay", "Elixir of Dawn", "Hal", "Ivy", "Jax", "Kip")
        ]);
        Expect(groups);
    }

    [TestMethod]
    public void CastersAndHealersAreNotPlacedByTheirSpellsTicksAddUpAndPetsAreTheirOwners()
    {
        var groups = Build([
            // Gus's Hunter's Focus reaches Cleo's group (her warder for her), and Gus wherever he is.
            Line(200, "Gus begins casting Hunter's Focus."),
            .. Lands(201, "Hunter's Focus", "Gus", "Dara", "Cleo`s warder"),
            // Fay's group heal: its healer may be in another group.
            .. Heals(400, "Fay", "Word of Mending", "Hal", "Ivy"),
            // Each tick reaches two of one group.
            Line(600, "Kip begins casting Elixir of Dawn."),
            .. Ticks(606, "Kip", "Elixir of Dawn", "Eno", "Jax"),
            .. Ticks(612, "Kip", "Elixir of Dawn", "Jax", "Lux")
        ]);
        Expect(groups, $"Cleo A 0 {Over} {I}", $"Dara A 0 {Over} {I}", $"Eno C 0 {Over} {I}", $"Hal B 0 {Over} {I}",
            $"Ivy B 0 {Over} {I}", $"Jax C 0 {Over} {I}", $"Lux C 0 {Over} {I}");
    }

    [TestMethod]
    public void AMoveNeedsTwoCastsWithinTenMinutesAndAFullGroupPushesOutWhoWasSeenLeastRecently()
    {
        var groups = Build([
            Line(100, "Cleo begins casting Chorus of Embers."),
            .. Lands(101, "Chorus of Embers", "Cleo", "Dara", "Eno", "Fay", "Gus", "Hal"),
            .. Heals(130, "Ivy", "Word of Mending", "Jax", "Kip"),
            // Jax once with Cleo's group: not enough to move.
            Line(300, "Cleo begins casting Chorus of Embers."),
            .. Lands(301, "Chorus of Embers", "Cleo", "Dara", "Jax"),
            Line(500, "Cleo begins casting Chorus of Embers."),
            .. Lands(501, "Chorus of Embers", "Cleo", "Eno", "Hal"),
            // Again more than ten minutes later, and once more five minutes after that: moves, from the first of those two.
            Line(1000, "Cleo begins casting Chorus of Embers."),
            .. Lands(1001, "Chorus of Embers", "Cleo", "Dara", "Eno", "Jax"),
            Line(1300, "Cleo begins casting Chorus of Embers."),
            .. Lands(1301, "Chorus of Embers", "Cleo", "Dara", "Eno", "Fay", "Jax"),
            // Kip twice in the full group: Gus, seen least recently, is pushed out.
            Line(1600, "Cleo begins casting Chorus of Embers."),
            .. Lands(1601, "Chorus of Embers", "Cleo", "Dara", "Fay", "Kip"),
            Line(1800, "Cleo begins casting Chorus of Embers."),
            .. Lands(1801, "Chorus of Embers", "Cleo", "Dara", "Fay", "Kip")
        ]);
        Expect(groups, $"Dara A 0 {Over} {I}", $"Eno A 0 {Over} {I}", $"Fay A 0 {Over} {I}", $"Gus A 0 1601 {I}",
            $"Hal A 0 {Over} {I}", $"Jax B 0 1001 {I}", $"Jax A 1001 {Over} {I}", $"Kip B 0 1601 {I}", $"Kip A 1601 {Over} {I}");
    }

    [TestMethod]
    public void PlayersOfTwoGroupsShownTogetherTwiceFormAnotherAndAGroupShownInPartsIsStillOne()
    {
        var groups = Build([
            Line(10, "Cleo begins casting Chorus of Embers."),
            .. Lands(11, "Chorus of Embers", "Cleo", "Dara", "Eno"),
            .. Heals(60, "Ivy", "Word of Mending", "Fay", "Gus"),
            // Dara and Fay, of two groups, twice with Hal.
            Line(1000, "Jax begins casting Hunter's Focus."),
            .. Lands(1001, "Hunter's Focus", "Jax", "Dara", "Fay", "Hal"),
            .. Heals(1010, "Kip", "Word of Mending", "Dara", "Fay", "Hal"),
            // Their group in two parts: Lux, shown with one of them, is in it.
            Line(1500, "Cleo begins casting Chorus of Embers."),
            .. Lands(1501, "Chorus of Embers", "Cleo", "Dara", "Fay"),
            .. Heals(1510, "Ivy", "Word of Mending", "Hal", "Lux")
        ]);
        Expect(groups, $"Dara A 0 1001 {I}", $"Dara C 1001 {Over} {I}", $"Eno A 0 {Over} {I}", $"Fay B 0 1001 {I}",
            $"Fay C 1001 {Over} {I}", $"Gus B 0 {Over} {I}", $"Hal C 0 {Over} {I}", $"Lux C 0 {Over} {I}");
    }

    [TestMethod]
    public void GroupMessagesChangeTheirSeersGroupsExactlyAndCastsDontOverruleThem()
    {
        var groups = Build([
            // Before Aria's messages placed her, casts say nothing of her group.
            .. Heals(50, "Ivy", "Word of Mending", "Aria", "Jax", "Kip"),
            Seen(100, ("Aria", "You have joined the group.")),
            Seen(110, ("Aria", "Borin has joined the group."), ("Borin", "You have joined the group.")),
            // A mercenary takes a place; a leader changes nothing.
            Seen(200, ("Aria", "A hired Pyrilen has joined the group."), ("Borin", "A hired Pyrilen has joined the group.")),
            Seen(300, ("Aria", "Cleo has joined the group."), ("Borin", "Cleo has joined the group.")),
            Seen(350, ("Aria", "Cleo is now the leader of your group."), ("Borin", "Cleo is now the leader of your group.")),
            Seen(400, ("Aria", "Borin has left the group."), ("Borin", "You have been removed from the group.")),
            // Borin alone sees joining another, and his log ends: Eno and Fay turn out to be in it, since before.
            Seen(500, ("Borin", "You have joined the group.")),
            Line(600, "Dara begins casting Chorus of Embers."),
            .. Lands(601, "Chorus of Embers", "Dara", "Borin", "Eno", "Fay"),
            // Aria's messages show every change of her group: Max, who joined the raid since, isn't in it however casts show
            // him; Cleo doesn't leave it for Eno's; and Jax, shown in it, was in it by the time Aria joined.
            Line(700, "Max joined the raid."),
            Line(800, "Hal begins casting Chorus of Embers."),
            .. Lands(801, "Chorus of Embers", "Hal", "Aria", "Cleo", "Max"),
            .. Heals(810, "Ivy", "Word of Mending", "Aria", "Cleo", "Max"),
            Line(900, "Kip begins casting Hunter's Focus."),
            .. Lands(901, "Hunter's Focus", "Kip", "Cleo", "Eno", "Fay"),
            .. Heals(910, "Hal", "Word of Mending", "Cleo", "Eno", "Fay"),
            Line(1000, "Lux begins casting Chorus of Embers."),
            .. Lands(1001, "Chorus of Embers", "Lux", "Aria", "Cleo", "Jax"),
            .. Heals(1010, "Ivy", "Word of Mending", "Aria", "Cleo", "Jax"),
            Line(1500, "Cleo has left the raid.")
        ]);
        Expect(groups, $"Aria A 100 {Over} {M}", $"Borin A 110 400 {M}", $"Borin C 500 {Over} {M}", $"Cleo A 300 1500 {M}",
            $"Eno C 0 {Over} {I}", $"Fay C 0 {Over} {I}", $"Jax B 0 100 {I}", $"Jax A 100 {Over} {I}", $"Kip B 0 {Over} {I}");
    }

    [TestMethod]
    public void RaidDumpsPlaceEveryoneExactlyAndGroupsKeepTheirLabels()
    {
        var dump = new RaidDump("d1", "RaidRoster_teek-20261217-163000.txt", Start.AddMinutes(30), null, RaidDumps.FromName,
        [
            new(3, "Cleo", 125, "Bard", "Group Leader"), new(3, "Dara", 125, "Cleric", ""), new(3, "Fay", 125, "Ranger", ""),
            new(5, "Eno", 125, "Shaman", ""), new(5, "Gus", 125, "Warrior", "Raid Leader"), new(0, "Hal", 125, "Druid", "")
        ]);
        var wrong = new RaidDump("d2", null, Start.AddMinutes(40), null, RaidDumps.FromAsked, [new(1, "Hal", 125, "Druid", "")]);
        var groups = Build([
            Line(100, "Cleo begins casting Chorus of Embers."),
            .. Lands(101, "Chorus of Embers", "Cleo", "Dara", "Eno")
        ], new(dump, Start.AddMinutes(30), "log", "Aria", 6, null), new(wrong, Start.AddMinutes(40), "clock", null, 1, "Not this raid's."));
        // Before the dump, where it put them is an estimate; group 0 is no group.
        Expect(groups, $"Cleo A 0 1800 {I}", $"Cleo A 1800 {Over} {D}", $"Dara A 0 1800 {I}", $"Dara A 1800 {Over} {D}",
            $"Eno A 0 1800 {I}", $"Eno B 1800 {Over} {D}", $"Fay A 0 1800 {I}", $"Fay A 1800 {Over} {D}",
            $"Gus B 0 1800 {I}", $"Gus B 1800 {Over} {D}");
        var cleo = groups.At("Cleo", Start.AddSeconds(50))!.Group;
        var eno = groups.At("Eno", Start.AddSeconds(5000))!.Group;
        Assert.AreEqual((3, 5), (groups.Number(cleo, Start), groups.Number(eno, End)));
        Assert.AreEqual("Shaman", groups.Classes["eno"]);
        Assert.IsFalse(groups.Classes.ContainsKey("Ivy"));
    }

    [TestMethod]
    public void WhoeverARaidDumpLeavesOutOfItsGroupsJoinsOneOnlyAfterIt()
    {
        var dump = new RaidDump("d1", "RaidRoster_teek-20261217-163000.txt", Start.AddMinutes(30), null, RaidDumps.FromName,
            [new(3, "Cleo", 125, "Bard", ""), new(3, "Dara", 125, "Cleric", ""), new(0, "Hal", 125, "Druid", "")]);
        var groups = Build([
            // A cast just before the dump, read after it: Ivy and Jax, whom it doesn't list, were out of the raid then.
            Line(1790, "Lux begins casting Chorus of Embers."),
            .. Lands(1791, "Chorus of Embers", "Ivy", "Jax"),
            Line(2000, "Lux begins casting Chorus of Embers."),
            .. Lands(2001, "Chorus of Embers", "Hal", "Kip")
        ], new PlacedDump(dump, Start.AddMinutes(30), "log", "Aria", 3, null));
        Expect(groups, $"Cleo A 0 1800 {I}", $"Cleo A 1800 {Over} {D}", $"Dara A 0 1800 {I}", $"Dara A 1800 {Over} {D}",
            $"Hal B 1801 {Over} {I}", $"Kip B 1801 {Over} {I}");
    }

    [TestMethod]
    public void AFightsGroupIsWhereEachPlayerSpentMostOfItKnownAsWeaklyAsItsLeastCertainPart()
    {
        var groups = new GroupTimeline(
        [
            new("Cleo", 1, Start, Start.AddSeconds(100), I), new("Cleo", 2, Start.AddSeconds(100), End, D),
            new("Dara", 1, Start, Start.AddSeconds(60), M), new("Dara", 1, Start.AddSeconds(60), End, I),
            new("Eno", 3, Start.AddSeconds(500), End, D)
        ], [], new Dictionary<string, string>(), []);
        var main = groups.Main(Start.AddSeconds(50), Start.AddSeconds(300));
        Assert.AreEqual((2, 200, D), main["cleo"]);
        Assert.AreEqual((1, 250, I), main["Dara"]);
        Assert.IsFalse(main.ContainsKey("Eno"));
    }
}