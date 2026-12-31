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

    // The kinds today's parser doesn't emit yet, as the contract in Models.cs describes them.
    private static UnionEvent Made(int second, EventKind kind, string actor, string target, long amount = 0,
        string? spell = null, string text = "")
    {
        var e = new Observation(Start.AddSeconds(second), Interlocked.Increment(ref lines), kind, actor, target, amount,
            $"{kind}|{actor}|{target}||{amount}|{spell}".ToUpperInvariant(), text) { Spell = spell };
        return new(e.Time, [new("Borin", e)], false);
    }

    private static Analysis Build(params UnionEvent[] events) =>
        new(new Raid("teek", "Aria", Start, Start.AddHours(2), [],
            new([new("Aria", 0, 9, ""), new("Borin", 0, 9, "")], [.. events.OrderBy(e => e.Time)]),
            [new("Aria", Start, "You have entered The Grounds.", EventKind.Zone)]));

    private static readonly SpellBook Book = new([new("Shield of Words", 60, true), new("Curse of Ash", 30, false)]);

    private static Analysis Wipe() => Build(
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
        Made(46, EventKind.Ability, "Borin", "", 0, "Fortitude"),
        Made(47, EventKind.Taunt, "Borin", "Lilth", 0),
        Made(48, EventKind.Interrupt, "Borin", "", 0, "Shield of Words"),
        Made(49, EventKind.Speech, "Lilth", "Borin", 0, null, "Borin, you are next!"),
        Made(50, EventKind.Speech, "Lilth", "", 0, null, "The ash rises."),
        Made(51, EventKind.Unconscious, "", "Borin", 1),
        Made(51, EventKind.Ability, "Lilth", "", 0, "Ash Storm"),
        Line(52, "Aria", "Corvin was slain by Lilth!"),
        Line(55, "Borin", "Lilth hits Borin for 700 points of damage. (Critical)"),
        Line(56, "Borin", "A shadow hits Borin for 25 points of damage."),
        Line(56, "Borin", "Borin was slain by Lilth!"),
        // The same second, but after the death in Borin's log: not part of it.
        Line(56, "Borin", "Corvin healed Borin for 50 hit points."),
        Line(57, "Aria", "Aria hits Lilth for 10 points of damage."));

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
            "7 9 Lilth Borin Borin, you are next! 0 0",
            "6 9 Lilth - The ash rises. 0 0",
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
    public void TheJsonIsCompactAndCamelCase()
    {
        var json = System.Text.Json.JsonSerializer.Serialize(Borin().Fight, DeathJson.Default.DeathFight);
        StringAssert.Contains(json, "\"deaths\":[{\"at\":52,");
        StringAssert.Contains(json, "\"dropped\":0,\"taken\":[25,700,");
    }
}
