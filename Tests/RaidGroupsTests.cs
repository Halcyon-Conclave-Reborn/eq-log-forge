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

    // Everyone in these tests joined the raid as it began.
    private static readonly string[] Raiders = ["Cleo", "Dara", "Eno", "Fay", "Gus", "Hal", "Ivy", "Jax", "Kip"];

    private static Raid Raid(IEnumerable<UnionEvent> events, OwnEffect[]? own = null) =>
        new("teek", "Aria", Start, End, [],
            new([new("Aria", 0, 9, ""), new("Borin", 0, 9, "")],
                [.. Raiders.Select(r => Line(0, $"{r} joined the raid.")).Concat(events).OrderBy(e => e.Time)]),
            [new("Aria", Start, "You have entered The Grounds.", EventKind.Zone)]) { OwnEffects = own ?? [] };

    private static GroupTimeline Build(IEnumerable<UnionEvent> events, params PlacedDump[] dumps) =>
        RaidGroups.Build(Raid(events), dumps, Spells);

    // Each stint as "who group start end source", the group as a letter in order of appearance and times in seconds.
    private static string[] Show(GroupTimeline groups)
    {
        var letters = new Dictionary<int, char>();
        return
        [
            .. groups.Stints.OrderBy(s => s.Player).ThenBy(s => s.Start).Select(s =>
            {
                if (!letters.TryGetValue(s.Group, out var letter)) letters[s.Group] = letter = (char)('A' + letters.Count);
                return $"{s.Player} {letter} {(s.Start - Start).TotalSeconds} {(s.End - Start).TotalSeconds} {s.Source}";
            })
        ];
    }

    private const int Over = 7200;
    private const string I = RaidGroups.Inferred, M = RaidGroups.FromMessages, D = RaidGroups.FromDump;

    [TestMethod]
    public void PlayersOneCastReachesAreAGroupSinceTheRaidBeganAndMissedLandingsEndNothing()
    {
        var groups = Build([
            Line(600, "Cleo begins casting Chorus of Embers."),
            .. Lands(603, "Chorus of Embers", "Cleo", "Dara", "Eno"),
            .. Lands(604, "Chorus of Embers", "Fay"),
            // Later only two are near enough; Fay dies. Neither says anyone left.
            Line(800, "Fay died."),
            .. Lands(900, "Chorus of Embers", "Dara", "Eno")
        ]);
        CollectionAssert.AreEqual(new[]
        {
            $"Cleo A 0 {Over} {I}", $"Dara A 0 {Over} {I}", $"Eno A 0 {Over} {I}", $"Fay A 0 {Over} {I}"
        }, Show(groups));
        Assert.AreEqual(groups.At("Cleo", Start.AddSeconds(10))!.Group, groups.At("Fay", Start.AddSeconds(7000))!.Group);
        Assert.IsNull(groups.At("Gus", Start.AddSeconds(10)));
    }

    [TestMethod]
    public void MassCastsTwoCastersAndCastsReachingMoreThanSixSayNothing()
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
            .. Lands(502, "Hunter's Focus", "Cleo", "Dara", "Hal")
        ]);
        CollectionAssert.AreEqual(Array.Empty<string>(), Show(groups));
    }

    [TestMethod]
    public void ATargetGroupSpellsCasterAndAGroupHealsHealerAreTakenRightAndPetsAreTheirOwners()
    {
        var groups = Build([
            // Gus's Hunter's Focus reaches Cleo's group, and Gus, who is in another.
            Line(200, "Gus begins casting Hunter's Focus."),
            .. Lands(201, "Hunter's Focus", "Gus", "Cleo", "Dara", "Cleo`s warder"),
            // Fay's group heal: Fay's own group.
            .. Heals(400, "Fay", "Word of Mending", "Hal", "Ivy")
        ]);
        CollectionAssert.AreEqual(new[]
        {
            $"Cleo A 0 {Over} {I}", $"Dara A 0 {Over} {I}", $"Fay B 0 {Over} {I}", $"Hal B 0 {Over} {I}", $"Ivy B 0 {Over} {I}"
        }, Show(groups));
    }

    [TestMethod]
    public void AMoveNeedsTwoCastsAndAFullGroupPushesOutWhoWasSeenLeastRecently()
    {
        var groups = Build([
            Line(100, "Cleo begins casting Chorus of Embers."),
            .. Lands(101, "Chorus of Embers", "Cleo", "Dara", "Eno", "Fay", "Gus"),
            .. Heals(120, "Hal", "Word of Mending", "Ivy", "Jax"),
            // Jax once with Cleo's group: not enough to move.
            Line(300, "Cleo begins casting Chorus of Embers."),
            .. Lands(301, "Chorus of Embers", "Cleo", "Dara", "Jax"),
            // Ivy twice: moves, from the first, into its last place.
            Line(1000, "Cleo begins casting Chorus of Embers."),
            .. Lands(1001, "Chorus of Embers", "Cleo", "Dara", "Ivy"),
            Line(1300, "Cleo begins casting Chorus of Embers."),
            .. Lands(1301, "Chorus of Embers", "Cleo", "Dara", "Eno", "Fay", "Ivy"),
            // Kip twice in the full group: Gus, seen least recently, is pushed out.
            Line(1600, "Cleo begins casting Chorus of Embers."),
            .. Lands(1601, "Chorus of Embers", "Cleo", "Dara", "Kip"),
            Line(1900, "Cleo begins casting Chorus of Embers."),
            .. Lands(1901, "Chorus of Embers", "Cleo", "Dara", "Kip")
        ]);
        CollectionAssert.AreEqual(new[]
        {
            $"Cleo A 0 {Over} {I}", $"Dara A 0 {Over} {I}", $"Eno A 0 {Over} {I}", $"Fay A 0 {Over} {I}", $"Gus A 0 1601 {I}",
            $"Hal B 0 {Over} {I}", $"Ivy B 0 1001 {I}", $"Ivy A 1001 {Over} {I}", $"Jax B 0 {Over} {I}", $"Kip A 1601 {Over} {I}"
        }, Show(groups));
    }

    [TestMethod]
    public void GroupMessagesChangeTheirSeersGroupsExactly()
    {
        var groups = Build([
            Seen(100, ("Aria", "You have joined the group.")),
            Seen(110, ("Aria", "Borin has joined the group."), ("Borin", "You have joined the group.")),
            // A mercenary takes a place; a leader changes nothing.
            Seen(200, ("Aria", "A hired Pyrilen has joined the group."), ("Borin", "A hired Pyrilen has joined the group.")),
            Seen(300, ("Aria", "Cleo has joined the group."), ("Borin", "Cleo has joined the group.")),
            Seen(350, ("Aria", "Cleo is now the leader of your group."), ("Borin", "Cleo is now the leader of your group.")),
            Seen(400, ("Aria", "Borin has left the group."), ("Borin", "You have been removed from the group.")),
            // Borin alone sees joining another: Dara and Eno turn out to be in it.
            Seen(500, ("Borin", "You have joined the group.")),
            Line(600, "Dara begins casting Chorus of Embers."),
            .. Lands(601, "Chorus of Embers", "Borin", "Dara", "Eno"),
            Seen(700, ("Aria", "Cleo has left the raid."))
        ]);
        CollectionAssert.AreEqual(new[]
        {
            $"Aria A 100 {Over} {M}", $"Borin A 110 400 {M}", $"Borin B 500 {Over} {M}", $"Cleo A 300 700 {M}",
            $"Dara B 0 {Over} {I}", $"Eno B 0 {Over} {I}"
        }, Show(groups));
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
            .. Lands(101, "Chorus of Embers", "Cleo", "Dara", "Eno"),
            .. Heals(200, "Hal", "Word of Mending", "Ivy")
        ], new(dump, Start.AddMinutes(30), "log", "Aria", 6, null), new(wrong, Start.AddMinutes(40), "clock", null, 1, "Not this raid's."));
        CollectionAssert.AreEqual(new[]
        {
            $"Cleo A 0 1800 {I}", $"Cleo A 1800 {Over} {D}", $"Dara A 0 1800 {I}", $"Dara A 1800 {Over} {D}",
            $"Eno A 0 1800 {I}", $"Eno B 1800 {Over} {D}", $"Fay A 0 1800 {I}", $"Fay A 1800 {Over} {D}",
            $"Gus B 0 1800 {I}", $"Gus B 1800 {Over} {D}", $"Hal C 0 1800 {I}", $"Ivy C 0 1800 {I}"
        }, Show(groups));
        var cleo = groups.At("Cleo", Start.AddSeconds(50))!.Group;
        var eno = groups.At("Eno", Start.AddSeconds(5000))!.Group;
        Assert.AreEqual((3, 5), (groups.Number(cleo, Start), groups.Number(eno, End)));
        Assert.AreEqual("Shaman", groups.Classes["eno"]);
        Assert.IsFalse(groups.Classes.ContainsKey("Ivy"));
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
