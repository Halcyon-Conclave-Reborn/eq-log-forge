namespace Forge.Tests;

[TestClass]
public sealed class DeathTimelinesTests
{
    private static readonly DateTime Start = new(2026, 12, 17, 16, 0, 0);
    private static int lines;

    private static UnionEvent Line(int second, string who, string action, string? alsoSeenBy = null)
    {
        var e = EqParser.Parse(Start.AddSeconds(second), Interlocked.Increment(ref lines), who, action) ?? throw new ArgumentException(action);
        return new(e.Time, alsoSeenBy == null ? [new(who, e)] : [new(who, e), new(alsoSeenBy, e)], false);
    }

    // Effects and speech: the reader's Spell is a family ("A / B" when several share the message) and speech's Text is the
    // line as written (SpellMessages.cs, MobSpeech.cs).
    private static UnionEvent Made(int second, EventKind kind, string actor, string target, long amount = 0,
        string? spell = null, string text = "")
    {
        var e = new Observation(Start.AddSeconds(second), Interlocked.Increment(ref lines), kind, actor, target, amount,
            $"{kind}|{actor}|{target}||{amount}|{spell}".ToUpperInvariant(), text) { Spell = spell };
        return new(e.Time, [new("Borin", e)], false);
    }

    private static Analysis Build(params UnionEvent[] events) => Build([], events);

    private static Analysis Build(OwnEffect[] own, params UnionEvent[] events) =>
        new(new Raid("teek", "Aria", Start, Start.AddHours(2), [],
            new([new("Aria", 0, 9, ""), new("Borin", 0, 9, "")], [.. events.OrderBy(e => e.Time)]),
            [new("Aria", Start, "You have entered The Grounds.", EventKind.Zone)]) { OwnEffects = own });

    private static readonly SpellBook Book = new([new("Shield of Words", 60, true), new("Curse of Ash", 30, false),
        new("Sour Brew", 60, false), new("Sour Mist", 60, false), new("Battle Leap", null, false)]);

    private static UnionEvent[] WipeEvents() =>
    [
        Line(0, "Aria", "Corvin joined the raid."),
        Line(0, "Aria", "You slash Lilth for 100 points of damage."),
        // Lilth's pull: 51 seconds before Borin dies, so in his minute.
        Line(5, "Borin", "Lilth hits Borin for 11 points of damage."),
        Line(40, "Borin", "Lilth hits Borin for 300 points of damage."),
        Line(41, "Borin", "Lilth tries to hit Borin, but Borin parries!"),
        Line(42, "Borin", "Corvin healed Borin for 400 (500) hit points by Light of Life. (Critical)"),
        // Landed nothing (Borin was full): left out.
        Line(42, "Borin", "Corvin healed Borin for 0 (500) hit points by Light of Life."),
        Line(43, "Borin", "You begin casting Shield of Words."),
        Made(44, EventKind.Effect, "Corvin", "Borin", 1, "Shield of Words"),
        Made(45, EventKind.Effect, "Lilth", "Borin", 1, "Curse of Ash"),
        Line(46, "Aria", "Borin activates Fortitude."),
        Line(47, "Aria", "Borin failed to taunt Lilth."),
        Line(48, "Aria", "Borin's Shield of Words spell is interrupted."),
        Made(49, EventKind.Speech, "Lilth", "Borin", 0, null, "Lilth says, 'Borin, you are next!'"),
        Made(50, EventKind.Speech, "Lilth", "", 0, null, "Lilth shouts, 'The ash rises.'"),
        Line(51, "Aria", "Borin has been knocked unconscious!"),
        Line(51, "Aria", "Lilth activates Ash Storm."),
        Line(52, "Aria", "Corvin was slain by Lilth!"),
        Line(55, "Borin", "Lilth hits Borin for 700 points of damage. (Critical)"),
        Line(56, "Borin", "A shadow hits Borin for 25 points of damage."),
        Line(56, "Borin", "Borin was slain by Lilth!"),
        // The same second, but after the death in Borin's log: not part of it.
        Line(56, "Borin", "Corvin healed Borin for 50 hit points."),
        Line(57, "Aria", "Aria hits Lilth for 10 points of damage."),
    ];

    private static Analysis Wipe() => Build(WipeEvents());

    private static (DeathFight Fight, DeathTimeline Death) Borin()
    {
        var fight = DeathTimelines.Build(Wipe(), Book).Single();
        return (fight, fight.Deaths.Single(d => fight.Names[d.Who] == "Borin"));
    }

    private static string Describe(DeathFight fight, long[] row) =>
        $"{row[0]} {row[1]} {(row[2] < 0 ? "-" : fight.Names[row[2]])} {(row[3] < 0 ? "-" : fight.Names[row[3]])} " +
        $"{(row[4] < 0 ? "-" : fight.Names[row[4]])} {row[5]} {row[6]}";

    [TestMethod]
    public void ATimelineIsEverythingThatHappenedToTheVictimInTheLastMinuteOldestFirst()
    {
        var (fight, death) = Borin();
        Assert.AreEqual(56, death.At);
        Assert.AreEqual("Lilth", fight.Names[death.Killer]);
        Assert.IsTrue(death.Ours);
        Assert.AreEqual(string.Join("\n", new[]
        {
            "51 0 Lilth - Hits 11 0",
            "16 0 Lilth - Hits 300 0",
            "15 2 Lilth - Hit 0 1",
            "14 1 Corvin - Light of Life 400 1",
            "13 3 Borin - Shield of Words 0 1",
            "12 5 Corvin - Shield of Words 1 1",
            "11 5 Lilth - Curse of Ash 1 2",
            "10 4 Borin - Fortitude 0 0",
            "9 7 Borin Lilth - 0 0",
            "8 6 Borin - Shield of Words 0 0",
            "7 9 Lilth Borin Lilth says, 'Borin, you are next!' 0 0",
            "6 9 Lilth - Lilth shouts, 'The ash rises.' 0 0",
            "5 8 - Borin - 1 0",
            "5 4 Lilth - Ash Storm 0 0",
            "4 10 Lilth Corvin - 0 0",
            "1 0 Lilth - Hits 700 1",
            "0 0 A shadow - Hits 25 0",
        }), string.Join("\n", death.Rows.Select(r => Describe(fight, r))));
        // The slayer's last hit, not the shadow's.
        Assert.AreEqual(15, death.Blow);
        Assert.AreEqual(0, death.Dropped);
        Assert.AreEqual(25, death.Taken[0]);
        Assert.AreEqual(700, death.Taken[1]);
        Assert.AreEqual(300, death.Taken[16]);
        Assert.AreEqual(11, death.Taken[51]);
        Assert.AreEqual(400, death.Healed.Sum());
    }

    [TestMethod]
    public void AMobsDeathAndAnotherRaidersKeepTheirPlaceInTheFightsOrder()
    {
        var fight = DeathTimelines.Build(Wipe(), Book).Single();
        CollectionAssert.AreEqual(new[] { "Corvin", "Borin" }, fight.Deaths.Select(d => fight.Names[d.Who]).ToArray());
        var segment = RaidSegments.Build(Wipe()).Fights.Single();
        CollectionAssert.AreEqual(segment.Deaths.Select(d => (int)d[3]).ToArray(), fight.Deaths.Select(d => d.Mob).ToArray());
        CollectionAssert.AreEqual(segment.Deaths.Select(d => (int)d[0]).ToArray(), fight.Deaths.Select(d => d.At).ToArray());
    }

    [TestMethod]
    public void ALongTimelineKeepsItsLatestRowsButCountsAllDamage()
    {
        var events = new List<UnionEvent> { Line(0, "Aria", "Corvin joined the raid.") };
        for (var i = 0; i < DeathTimelines.MaxRows + 50; i++)
            events.Add(Line(1 + i * 50 / (DeathTimelines.MaxRows + 50), "Borin", "Lilth hits Borin for 2 points of damage."));
        events.Add(Line(55, "Borin", "Lilth hits Borin for 9 points of damage."));
        events.Add(Line(55, "Borin", "Borin was slain by Lilth!"));
        var fight = DeathTimelines.Build(Build([.. events]), Book).Single();
        var death = fight.Deaths.Single();
        Assert.AreEqual(DeathTimelines.MaxRows, death.Rows.Length);
        Assert.AreEqual(51, death.Dropped);
        Assert.AreEqual(2L * (DeathTimelines.MaxRows + 50) + 9, death.Taken.Sum());
        Assert.AreEqual(9, death.Rows[death.Blow][5]);
        Assert.AreEqual(death.Rows.Length - 1, death.Blow);
    }

    [TestMethod]
    public void TheVictimsOwnLogAddsItsLandingsAndWearOffsToTheirSecondsOnly()
    {
        OwnEffect Own(string who, int second, string? spell, long amount, string text) => new(who, Start.AddSeconds(second), spell, amount, text);
        var analysis = Build(
        [
            Own("Borin", -10, "Shield of Words", 0, "The shield of words fades."),
            Own("Borin", 30, "Quiet Calm", 1, "A quiet calm settles over you."),
            Own("Borin", 44, "Shield of Words", 0, "The shield of words fades."),
            // Borin's Shield of Words wearing off Corvin is his line, not an effect on him.
            new("Borin", Start.AddSeconds(48), "Shield of Words", 0, "Your Shield of Words spell has worn off of Corvin.") { Target = "Corvin" },
            Own("Borin", 50, null, 0, "Your skin stops tingling."),
            Own("Corvin", 46, "Shield of Words", 0, "The shield of words fades."),
            Own("Borin", 57, "Shield of Words", 0, "The shield of words fades."),
        ], WipeEvents());
        var fight = DeathTimelines.Build(analysis, Book).Single();
        var borin = fight.Deaths.Single(d => fight.Names[d.Who] == "Borin");
        var rows = borin.Rows.Select(r => Describe(fight, r)).ToList();
        // Within the minute and up to the death; after what everyone saw in the same second. A message too many spells share
        // keeps its line as written (Line).
        CollectionAssert.AreEqual(new[] { "26 11 - - Quiet Calm 1 0", "12 11 - - Shield of Words 0 1", "6 11 - - Your skin stops tingling. 0 3" },
            rows.Where(r => r.Split(' ')[1] == "11").ToArray());
        Assert.AreEqual(rows.IndexOf("12 5 Corvin - Shield of Words 1 1") + 1, rows.IndexOf("12 11 - - Shield of Words 0 1"));
        Assert.AreEqual("1 0 Lilth - Hits 700 1", rows[borin.Blow]);
        var corvin = fight.Deaths.Single(d => fight.Names[d.Who] == "Corvin");
        CollectionAssert.AreEqual(new[] { "6 11 - - Shield of Words 0 1" },
            corvin.Rows.Where(r => r[1] == DeathTimelines.Own).Select(r => Describe(fight, r)).ToArray());
        // Without the victim's log, none.
        Assert.IsFalse(Borin().Death.Rows.Any(r => r[1] == DeathTimelines.Own));
    }

    [TestMethod]
    public void ALandingThatNamesNoSpellKeepsItsLine()
    {
        var fight = DeathTimelines.Build(Build(
            Line(0, "Aria", "Corvin joined the raid."),
            Made(50, EventKind.Effect, "", "Borin", 1, null, "Borin shimmers."),
            Line(55, "Borin", "Borin was slain by Lilth!")), Book).Single();
        Assert.AreEqual("5 5 - - Borin shimmers. 1 3", Describe(fight, fight.Deaths.Single().Rows.Single()));
    }

    // The summary's "Beneficial spells used" reads Detail: Buff only for what the spell data says helps, and for a label
    // naming several only when they all agree.
    [TestMethod]
    [DataRow("Shield of Words", DeathTimelines.Buff)]
    [DataRow("Battle Leap", DeathTimelines.Debuff)]
    [DataRow("Fortitude", DeathTimelines.Unknown)]
    [DataRow("Sour Brew / Sour Mist", DeathTimelines.Debuff)]
    [DataRow("Shield of Words / Curse of Ash", DeathTimelines.Unknown)]
    [DataRow("Shield of Words / Fortitude", DeathTimelines.Unknown)]
    public void ASpellIsABuffOnlyWhenTheSpellBookSaysSo(string spell, int kind) =>
        Assert.AreEqual(kind, DeathTimelines.Kind(Book, spell));

    [TestMethod]
    public void TheVictimsCastsAndAbilitiesCarryWhetherTheyHelp()
    {
        var fight = DeathTimelines.Build(Build(
            Line(0, "Aria", "Corvin joined the raid."),
            Line(50, "Aria", "Borin activates Battle Leap."),
            Line(51, "Borin", "You begin casting Shield of Words Rk. II."),
            Line(52, "Aria", "Borin activates Fortitude."),
            Line(55, "Borin", "Borin was slain by Lilth!")), Book).Single();
        CollectionAssert.AreEqual(new[] { "5 4 Borin - Battle Leap 0 2", "4 3 Borin - Shield of Words Rk. II 0 1", "3 4 Borin - Fortitude 0 0" },
            fight.Deaths.Single().Rows.Select(r => Describe(fight, r)).ToArray());
    }

    [TestMethod]
    public void TheJsonIsCompactAndCamelCase()
    {
        var json = System.Text.Json.JsonSerializer.Serialize(Borin().Fight, DeathJson.Default.DeathFight);
        StringAssert.Contains(json, "\"deaths\":[{\"at\":52,");
        StringAssert.Contains(json, "\"dropped\":0,\"taken\":[25,700,");
    }
}
