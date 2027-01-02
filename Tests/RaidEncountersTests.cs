using System.Text.Json;

namespace Forge.Tests;

[TestClass]
public sealed class RaidEncountersTests
{
    private static readonly DateTime Start = new(2026, 12, 17, 16, 0, 0);

    private static UnionEvent Line(int second, string who, string action)
    {
        var e = EqParser.Parse(Start.AddSeconds(second), 0, who, action) ?? throw new ArgumentException(action);
        return new(e.Time, [new(who, e)], false);
    }

    // A hit every ten seconds from first through last, so it's one period.
    private static IEnumerable<UnionEvent> Fight(string who, string target, int first, int last) =>
        Enumerable.Range(0, (last - first) / 10 + 1).Select(i => Line(first + i * 10, who, $"{who} slashes {target} for 100 points of damage."));

    private static Boundary Zone(string who, int second, string zone) =>
        new(who, Start.AddSeconds(second), $"You have entered {zone}.", EventKind.Zone);

    private static Analysis Build(IEnumerable<UnionEvent> events, params Boundary[] zones) =>
        new(new Raid("teek", "Aria", Start, Start.AddHours(2), [],
            new([new("Aria", 0, 9, ""), new("Borin", 0, 9, "")], [.. events.OrderBy(e => e.Time)]), zones));

    [TestMethod]
    public void FindsEachBossKilledAndWhereLeavingOutTrashRaidersAndStrayPulls()
    {
        var view = Build([
            .. Fight("Aria", "a rotdog pup", 100, 190),
            Line(250, "Borin", "Cyke joined the raid."),
            .. Fight("Borin", "Cyke", 260, 340),
            .. Fight("Aria", "Lurker", 400, 420),
            .. Fight("Aria", "Anagorn", 600, 800), .. Fight("Borin", "Anagorn", 605, 795),
            Line(800, "Borin", "Anagorn was slain by Borin!"),
            // The first hit lands before the zone line: it's the zone at the kill that counts.
            .. Fight("Aria", "Thornbustle", 1600, 1700), Line(1700, "Aria", "Thornbustle was slain by Aria!")],
            Zone("Aria", 0, "House of Thule - First Floor"), Zone("Borin", 0, "House of Thule - First Floor"),
            Zone("Aria", 1605, "The Roots of Evil"));

        var found = RaidEncounters.Find(view);
        CollectionAssert.AreEqual(new[] { "Anagorn", "Thornbustle" }, found.Select(e => e.Name).ToArray());
        var anagorn = found[0];
        Assert.AreEqual(("House of Thule - First Floor", 1, Start.AddSeconds(800)), (anagorn.Zone, anagorn.Attempts, anagorn.Killed));
        Assert.AreEqual((Start.AddSeconds(600), Start.AddSeconds(800)), (anagorn.Start, anagorn.End));
        Assert.AreEqual("The Roots of Evil", found[1].Zone);
        // Each raid instance is its raid, so the page is named after the raids, not every boss in them.
        CollectionAssert.AreEqual(new[] { "Tick Tock", "The Roots of Evil" }, found.Select(e => e.Raid).ToArray());
        Assert.AreEqual("Thu Dec 17 · Tick Tock, The Roots of Evil", RaidEncounters.Title(Start, found));
    }

    [TestMethod]
    public void OnlyAWipeEndsAnAttemptAtABossNotAFewDeathsALeaveOrARaiderZoning()
    {
        var view = Build([
            Line(0, "Aria", "Corvin joined the raid."), Line(0, "Aria", "Dorn joined the raid."), Line(0, "Aria", "Eldra joined the raid."),
            // Three of the four in it died: a wipe.
            .. Fight("Aria", "Lilth", 0, 200),
            Line(198, "Aria", "Corvin was slain by Lilth!"), Line(199, "Aria", "Dorn was slain by Lilth!"),
            Line(200, "Aria", "Eldra was slain by Lilth!"),
            // Two of four died and the raid fought on, she left and came back, a raider zoned out and back: one attempt.
            .. Fight("Aria", "Lilth", 300, 1100), .. Fight("Borin", "Lilth", 300, 580),
            Line(500, "Aria", "Corvin was slain by Lilth!"), Line(510, "Aria", "Dorn was slain by Lilth!"),
            // Three of five died, but so did she: a kill always wins.
            .. Fight("Aria", "Lilth", 1300, 1800), .. Fight("Borin", "Lilth", 1300, 1800),
            Line(1790, "Aria", "Corvin was slain by Lilth!"), Line(1795, "Aria", "Dorn was slain by Lilth!"),
            Line(1797, "Aria", "Eldra was slain by Lilth!"),
            Line(1800, "Aria", "Lilth was slain by Borin!"),
            // Fought for three minutes and never killed: an encounter, though the title names only kills.
            .. Fight("Aria", "Vyskudra", 2000, 2180),
            // Pulled again after it died: another encounter.
            .. Fight("Aria", "Lilth", 2300, 2400), Line(2400, "Aria", "Lilth was slain by Aria!")],
            Zone("Aria", 0, "House of Thule - Second Floor"), Zone("Borin", 0, "House of Thule - Second Floor"),
            Zone("Borin", 600, "The Grounds"), Zone("Borin", 1250, "House of Thule - Second Floor"));

        var fights = RaidEncounters.Fights(view);
        CollectionAssert.AreEqual(new[] { "4 3 True", "4 2 False", "5 3 False" },
            fights.Take(3).Select(f => $"{f.Players} {f.Died} {f.Wipe}").ToArray());
        var found = RaidEncounters.Find(view);
        CollectionAssert.AreEqual(new[] { "Lilth", "Vyskudra", "Lilth" }, found.Select(e => e.Name).ToArray());
        var lilth = found[0];
        Assert.AreEqual((2, Start.AddSeconds(1800), "House of Thule - Second Floor"), (lilth.Attempts, lilth.Killed, lilth.Zone));
        Assert.AreEqual((Start, Start.AddSeconds(1800)), (lilth.Start, lilth.End));
        CollectionAssert.AreEqual(new[] { "1 Wipe", "2 ", "2 Killed" }, lilth.Pulls.Select(p => $"{p.Attempt} {p.Ended}").ToArray());
        // In the raid instance everything is in attempts: the wipe, then each kill (the boss never killed ends none).
        var instance = RaidEncounters.Instances(view).Single();
        Assert.AreEqual("Guardian of the House", instance.Raid);
        CollectionAssert.AreEqual(new[] { "0: Wipe", "1 2: Killed Lilth", "3 4: Killed Lilth" },
            instance.Attempts.Select(a => $"{string.Join(" ", a.Fights)}: {a.Outcome} {string.Join(",", a.Killed)}".Trim()).ToArray());
        Assert.IsNull(found[1].Killed);
        Assert.AreEqual(1, found[2].Attempts);
        Assert.AreEqual("Thu Dec 17 · Guardian of the House", RaidEncounters.Title(Start, found));
    }

    [TestMethod]
    public void AFightThatBeganOnTheRunBackInIsWhereMostOfItWas()
    {
        // Ported out and running back: the first hits land outside, the rest of the fight in the raid's instance.
        var view = Build([.. Fight("Aria", "a moss snake", 0, 60), .. Fight("Aria", "Lilth", 70, 600)],
            Zone("Aria", 0, "The Grounds"), Zone("Borin", 0, "The Grounds"),
            Zone("Aria", 40, "House of Thule - Second Floor"), Zone("Borin", 45, "House of Thule - Second Floor"));

        var fight = RaidEncounters.Fights(view).Single();
        Assert.AreEqual(("House of Thule - Second Floor", "Guardian of the House"), (fight.Zone, fight.Raid));
        Assert.AreEqual("Guardian of the House", RaidEncounters.Instances(view).Single().Raid);
    }

    [TestMethod]
    public void AResetSeenByEveryLogIsOneReset()
    {
        Boundary Reset(string who, int second) =>
            new(who, Start.AddSeconds(second), "As Miragul loses interest in you, the scene before you fades.", EventKind.Reset);
        var raid = new Raid("teek", "Aria", Start, Start.AddHours(2), [],
            new([new("Aria", 0, 9, ""), new("Borin", 0, 9, "")], []),
            [Reset("Aria", 100), Reset("Borin", 101), Reset("Borin", 429), Reset("Aria", 430)]);
        CollectionAssert.AreEqual(new[] { Start.AddSeconds(100), Start.AddSeconds(429) }, RaidResets.Times(raid));
    }

    [TestMethod]
    public void ARaidTaskNamesTheFightsInItButAGroupMissionNeverDoes()
    {
        Boundary Task(string who, int second, string text) => new(who, Start.AddSeconds(second), text, EventKind.Task);
        var view = Build([
            .. Fight("Aria", "Vyskudra", 100, 300), Line(300, "Aria", "Vyskudra was slain by Aria!"),
            .. Fight("Borin", "Xibobtik", 500, 700), Line(700, "Borin", "Xibobtik was slain by Borin!"),
            .. Fight("Borin", "Daeneryss", 900, 1100), Line(1100, "Borin", "Daeneryss was slain by Borin!")],
            // Still in a group mission all night: never a raid.
            Task("Aria", 0, "You have been assigned the task 'Hippity Hoppity Kill'."),
            Task("Borin", 400, "You have been assigned the task 'The Spirit Fades'."),
            Task("Borin", 800, "You have been removed from the shared task 'The Spirit Fades'."));

        var found = RaidEncounters.Find(view);
        // The named ones fought outside the raid are trash.
        CollectionAssert.AreEqual(new[] { null, "The Spirit Fades", null }, RaidEncounters.Fights(view).Select(f => f.Raid).ToArray());
        CollectionAssert.AreEqual(new[] { "Xibobtik The Spirit Fades" }, found.Select(e => $"{e.Name} {e.Raid}").ToArray());
        Assert.AreEqual("Thu Dec 17 · The Spirit Fades", RaidEncounters.Title(Start, found));
    }

    [TestMethod]
    public void OutsideItsInstanceARaidsTaskMakesNoFightPartOfIt()
    {
        Boundary Task(string who, int second) =>
            new(who, Start.AddSeconds(second), "You have been assigned the task 'Guardian of the House'.", EventKind.Task);
        var view = Build([
            // The task taken, the raid kills what stands near its giver, a named one too, then goes in.
            .. Fight("Aria", "a moss snake", 100, 200), Line(200, "Aria", "A moss snake was slain by Aria!"),
            .. Fight("Aria", "Fearsniffer", 300, 500), Line(500, "Aria", "Fearsniffer was slain by Aria!"),
            .. Fight("Aria", "Lilth", 700, 900), .. Fight("Borin", "Lilth", 700, 900), Line(900, "Borin", "Lilth was slain by Borin!")],
            Zone("Aria", 0, "House of Thule, Upper Floors"), Zone("Borin", 0, "House of Thule, Upper Floors"),
            Task("Aria", 50), Task("Borin", 50),
            Zone("Aria", 600, "House of Thule - Second Floor"), Zone("Borin", 610, "House of Thule - Second Floor"));

        CollectionAssert.AreEqual(new[] { null, null, "Guardian of the House" }, RaidEncounters.Fights(view).Select(f => f.Raid).ToArray());
        var found = RaidEncounters.Find(view);
        // The named one killed outside is trash like the rest.
        CollectionAssert.AreEqual(new[] { "Lilth Guardian of the House" }, found.Select(e => $"{e.Name} {e.Raid}").ToArray());
        CollectionAssert.AreEqual(new[] { 2 }, RaidEncounters.Instances(view).Single().Attempts.Single().Fights.ToArray());
        Assert.AreEqual("Thu Dec 17 · Guardian of the House", RaidEncounters.Title(Start, found));
    }

    [TestMethod]
    public void ARaidWhoseInstanceHasTheOpenZonesNameIsKnownByItsTask()
    {
        var view = Build([
            .. Fight("Aria", "a shade", 100, 200), Line(200, "Aria", "A shade was slain by Aria!"),
            .. Fight("Borin", "Xibobtik", 500, 700), Line(700, "Borin", "Xibobtik was slain by Borin!")],
            Zone("Aria", 0, "Darklight Caverns"), Zone("Borin", 0, "Darklight Caverns"),
            new("Aria", Start.AddSeconds(50), "You have been assigned the task 'The Spirit Fades'.", EventKind.Task));

        CollectionAssert.AreEqual(new[] { "The Spirit Fades", "The Spirit Fades" }, RaidEncounters.Fights(view).Select(f => f.Raid).ToArray());
        Assert.AreEqual("The Spirit Fades", RaidEncounters.Find(view).Single().Raid);
    }

    [TestMethod]
    public void ARaidWithNoBossFoundIsOneEncounterNamedAfterIt()
    {
        var view = Build([
            // Waves in a raid instance the raid wiped on, then gave up on, and trash outside one.
            Line(100, "Aria", "Corvin joined the raid."), Line(100, "Aria", "Dorn joined the raid."),
            .. Fight("Aria", "a voracious tentacle terror", 100, 400), .. Fight("Borin", "a voracious tentacle terror", 600, 800),
            Line(398, "Aria", "Corvin was slain by a voracious tentacle terror!"),
            Line(399, "Aria", "Dorn was slain by a voracious tentacle terror!"),
            Line(400, "Aria", "Aria was slain by a voracious tentacle terror!"),
            .. Fight("Aria", "a rotdog pup", 1000, 1300)],
            Zone("Aria", 0, "The Well: Terror in the Dark"), Zone("Borin", 0, "The Well: Terror in the Dark"),
            Zone("Aria", 900, "The Grounds"), Zone("Borin", 900, "The Grounds"));

        var terror = RaidEncounters.Find(view).Single();
        CollectionAssert.AreEqual(new[] { RaidOutcome.Wipe, RaidOutcome.Stopped },
            RaidEncounters.Instances(view).Single().Attempts.Select(a => a.Outcome).ToArray());
        Assert.AreEqual(("Terror in the Dark", "Terror in the Dark", "The Well: Terror in the Dark", 2, (DateTime?)null),
            (terror.Name, terror.Raid, terror.Zone, terror.Attempts, terror.Killed));
        Assert.AreEqual((Start.AddSeconds(100), Start.AddSeconds(800)), (terror.Start, terror.End));
        Assert.AreEqual("Thu Dec 17 · Terror in the Dark", RaidEncounters.Title(Start, [terror]));
    }

    [TestMethod]
    public void TheViewListsEachBossWithTheNameItSuggestsAndTheNoteSaysWhatDied()
    {
        var view = Build([
            .. Fight("Aria", "Lilth", 0, 200),
            .. Fight("Aria", "Lilth", 300, 600), Line(600, "Aria", "Lilth was slain by Borin!"),
            .. Fight("Borin", "Vyskudra", 900, 1080),
            .. Fight("Aria", "Thornbustle", 1300, 1500), Line(1500, "Aria", "Thornbustle was slain by Aria!")],
            Zone("Aria", 0, "House of Thule - Second Floor"), Zone("Borin", 0, "House of Thule - Second Floor"),
            Zone("Aria", 1250, "The Roots of Evil"), Zone("Borin", 1250, "The Roots of Evil"));

        var encounters = RaidViews.Encounters(view);
        Assert.AreEqual("Thu Dec 17 · Guardian of the House, The Roots of Evil", encounters.Title);
        Assert.AreEqual("Guardian of the House, The Roots of Evil", encounters.Fought);
        var lilth = encounters.Encounters[0];
        Assert.AreEqual(new RaidEncounterRow("Lilth", "Guardian of the House", "House of Thule - Second Floor", "2026-12-17 16:00:00",
            "2026-12-17 16:10:00", 1, "2026-12-17 16:10:00", lilth.Events), lilth);
        CollectionAssert.AreEqual(new[] { "Lilth", "Vyskudra", "Thornbustle" }, encounters.Encounters.Select(e => e.Name).ToArray());
        Assert.IsNull(encounters.Encounters[1].Killed);

        var json = JsonSerializer.Serialize(encounters, ViewJson.Default.RaidEncounterView);
        StringAssert.Contains(json, "\"fought\":\"Guardian of the House, The Roots of Evil\"");
        Assert.AreEqual("", RaidViews.Encounters(Start, []).Fought);

        var note = CoverageNote.Create(view).Split(Environment.NewLine);
        Assert.AreEqual("Raids: Guardian of the House, The Roots of Evil. Killed: Lilth, Thornbustle. Not killed: Vyskudra.", note[1]);
        // Nothing fought, no line.
        Assert.IsFalse(CoverageNote.Create(Build(Fight("Aria", "a rotdog pup", 100, 190))).Contains("Killed"));
    }

    [TestMethod]
    [DataRow("Sunrise Village, 12 Lantern Way, Palatial Guild Hall", "Guild Hall")]
    [DataRow("Sunrise Village, 7 Lantern Way, modest guild hall", "Guild Hall")]
    [DataRow("Sunrise Village, 104 Market Street, Three Room House", "Three Room House")]
    [DataRow("Sunrise Village, 105B Guild Way, Aureate Chalet Three Room", "Aureate Chalet Three Room")]
    [DataRow("Sunrise Village", "Sunrise Village")]
    [DataRow("Temple of Vorn, Upper Floors", "Temple of Vorn, Upper Floors")]
    [DataRow("The Well: Terror in the Dark", "The Well: Terror in the Dark")]
    public void AHouseOrGuildHallShowsAsItsBuildingNotItsAddress(string zone, string shown)
    {
        Assert.AreEqual(shown, ZoneNames.Short(zone));
        var note = CoverageNote.Create(Build(Fight("Aria", "a rotdog pup", 100, 190), Zone("Aria", 0, zone), Zone("Borin", 0, zone)));
        StringAssert.Contains(note.Split(Environment.NewLine)[0], $" · mostly {shown}");
    }

    [TestMethod]
    public void ARaiderTheRaidHealedIsNoBossAndANamedNpcWithABacktickIsNoPet()
    {
        var view = Build([
            Line(0, "Aria", "Corvin joined the raid."),
            // A raider a boss charmed: the raid fought him for minutes, but a player healed him.
            .. Fight("Aria", "Grelk", 0, 200), Line(100, "Borin", "Borin healed Grelk for 500 hit points by Remedy."),
            // A nuke "healing" its target for a few hit points proves nothing.
            .. Fight("Aria", "Vyskudra", 400, 600), Line(450, "Aria", "Aria healed Vyskudra for 3 hit points by Wildmana Barrage."),
            Line(600, "Aria", "Vyskudra was slain by Aria!"),
            // Named after someone who isn't a player and not called a pet: a boss's part. After a player: a pet.
            .. Fight("Aria", "Vexmora`s Broken Echo", 800, 1000), Line(1000, "Aria", "Vexmora`s Broken Echo was slain by Aria!"),
            .. Fight("Borin", "Corvin`s Flame", 1200, 1400), Line(1400, "Borin", "Corvin`s Flame was slain by Borin!")],
            Zone("Aria", 0, "House of Thule - Second Floor"), Zone("Borin", 0, "House of Thule - Second Floor"));

        CollectionAssert.AreEqual(new[] { "Vyskudra", "Vexmora`s Broken Echo" }, RaidEncounters.Find(view).Select(e => e.Name).ToArray());
        var side = RaidSide.Of(view.Raid);
        Assert.IsTrue(side.Players.Contains("Grelk"));
        Assert.IsFalse(side.Ours("Vyskudra"));
        Assert.AreEqual((false, true, true), (side.Pet("Vexmora`s Broken Echo"), side.Pet("Corvin`s Flame"), side.Pet("Ossilith`s warder")));
    }

    [TestMethod]
    public void OnlyASummonedPetsNameIsTakenAtItsWordNeverAMobACharmLandedOnOrAnotherRaiderHit()
    {
        UnionEvent Both(int second, string aria, string borin) =>
            new(Start.AddSeconds(second), [.. Line(second, "Aria", aria).Witnesses, .. Line(second, "Borin", borin).Witnesses], false);
        var raid = Build([
            Line(0, "Aria", "Corvin joined the raid."),
            Line(0, "Aria", "Dorn joined the raid."),
            Line(0, "Aria", "Orlen joined the raid."),
            // Summoned pets: Fennix, hit by Corvin while a boss had him charmed; Wuffo, hit by Dorn, who fought Aria then too,
            // and by Borin, its leader, trading its hit points for his.
            Line(10, "Borin", "Corvin has been charmed."),
            Line(12, "Borin", "Corvin hits Fennix for 50 points of damage."),
            Line(14, "Borin", "Dorn hits Wuffo for 50 points of damage."),
            Line(15, "Borin", "Dorn hits Aria for 50 points of damage."),
            Line(16, "Aria", "Orlen`s warder says, 'My leader is Orlen.'"),
            Line(17, "Aria", "Borin hit Wuffo for 2103 points of unresistable damage by Spectral Symbiosis."),
            // The raiders' Commanding Voice, a group buff, charms no one as the mobs' spell of that name does, and the mobs'
            // Deception, a shimmer, no one as the raiders' does.
            Both(18, "Borin's eyes gleam.", "The battle cry fills you with courage."),
            Line(19, "Aria", "Fennix's form shimmers."),
            // Named mobs Aria charmed: Grimfeather, which Borin healed, then hit when the charm broke; Sparky, charmed in
            // front of the raid; Kizzle, whose charm wore off; and Tunare`s Shrieker, which no summoned pet is called.
            Line(20, "Borin", "Borin healed Grimfeather for 500 hit points by Remedy."),
            Line(25, "Borin", "Borin hits Grimfeather for 300 points of damage."),
            Line(30, "Aria", "Sparky has been charmed."),
            Line(31, "Aria", "Sparky says, 'My leader is Aria.'")]).Raid with
        {
            PetOwners = [new("Fennix", "Aria", 2), new("Grimfeather", "Aria", 4), new("Kizzle", "Aria", 1),
                new("Tunare`s Shrieker", "Aria", 1), new("Wuffo", "Borin", 1)],
            OwnEffects = [new("Aria", Start.AddSeconds(50), "Allure Rk. II", 0, "Your Allure Rk. II spell has worn off of Kizzle.")
                { Target = "Kizzle" }]
        };

        var side = RaidSide.Of(raid);
        CollectionAssert.AreEqual(new[] { true, true, true },
            new[] { "Fennix", "Wuffo", "Orlen`s warder" }.Select(side.Pet).ToArray());
        CollectionAssert.AreEqual(new[] { false, false, false, false },
            new[] { "Grimfeather", "Sparky", "Kizzle", "Tunare`s Shrieker" }.Select(side.Ours).ToArray());
    }

    [TestMethod]
    public void RaidNamesKnowEachExpansionsRaidsByTheirZoneOrTask()
    {
        Assert.AreEqual("Terror in the Dark", RaidNames.Find("The Well: Terror in the Dark"));
        Assert.AreEqual("Fippy's Revenge", RaidNames.Find("Brell's Rest - Fippy's Revenge"));
        Assert.AreEqual("Tick Tock", RaidNames.Find("house of thule - first floor"));
        Assert.AreEqual("Shei Vinitras", RaidNames.Find("Shei Vinitras"));
        Assert.AreEqual("Lord Nagafen", RaidNames.Find("Lord Nagafen"));
        Assert.IsNull(RaidNames.Find("Hippity Hoppity Kill"));
        Assert.IsNull(RaidNames.Find("The Feerrott"));
    }

    [TestMethod]
    public void TitleNamesTheRaidsFoughtElseTheZonesWithinTheServersLimit()
    {
        RaidEncounter Boss(string name, bool killed, string raid) =>
            new(name, null, Start, Start, 1, killed ? Start : null, 1) { Raid = raid };
        Assert.AreEqual("Raid on Thu Dec 17", RaidEncounters.Title(Start, []));
        // No raid's boss fought: where the raid fought names the night, not a named mob it killed there.
        Assert.AreEqual("Thu Dec 17 · The Grounds, Darklight Caverns",
            RaidEncounters.Title(Start, [], ["The Grounds", "Darklight Caverns"]));
        Assert.AreEqual("Thu Dec 17 · Terror in the Dark",
            RaidEncounters.Title(Start, [Boss("Terror in the Dark", false, "Terror in the Dark")], ["The Grounds"]));
        var many = Enumerable.Range(1, 9).Select(i => Boss($"Boss {i}", true, $"The Nightmare Clock {i}")).ToArray();
        var title = RaidEncounters.Title(Start, many);
        Assert.IsTrue(title.Length <= RaidEncounters.MaxTitle, title);
        StringAssert.StartsWith(title, "Thu Dec 17 · The Nightmare Clock 1, The Nightmare Clock 2");
        StringAssert.EndsWith(title, " + 7 more");
    }
}
