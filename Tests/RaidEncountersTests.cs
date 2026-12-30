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
    public void WipesBeforeTheKillAreAttemptsAtOneBossAndARaiderReleasingDoesNotMoveIt()
    {
        var view = Build([
            .. Fight("Aria", "Lilth", 0, 200),
            .. Fight("Aria", "Lilth", 300, 1100), .. Fight("Borin", "Lilth", 300, 580),
            .. Fight("Aria", "Lilth", 1300, 1800), .. Fight("Borin", "Lilth", 1300, 1800),
            Line(1800, "Aria", "Lilth was slain by Borin!"),
            // Fought for three minutes and never killed: an encounter, though the title names only kills.
            .. Fight("Aria", "Vyskudra", 2000, 2180),
            // Pulled again after it died: another encounter.
            .. Fight("Aria", "Lilth", 2300, 2400), Line(2400, "Aria", "Lilth was slain by Aria!")],
            Zone("Aria", 0, "House of Thule - Second Floor"), Zone("Borin", 0, "House of Thule - Second Floor"),
            Zone("Borin", 600, "The Grounds"), Zone("Borin", 1250, "House of Thule - Second Floor"));

        var found = RaidEncounters.Find(view);
        CollectionAssert.AreEqual(new[] { "Lilth", "Vyskudra", "Lilth" }, found.Select(e => e.Name).ToArray());
        var lilth = found[0];
        Assert.AreEqual((3, Start.AddSeconds(1800), "House of Thule - Second Floor"), (lilth.Attempts, lilth.Killed, lilth.Zone));
        Assert.AreEqual((Start, Start.AddSeconds(1800)), (lilth.Start, lilth.End));
        Assert.IsNull(found[1].Killed);
        Assert.AreEqual(1, found[2].Attempts);
        Assert.AreEqual("Thu Dec 17 · Guardian of the House", RaidEncounters.Title(Start, found));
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
        CollectionAssert.AreEqual(new[] { null, "The Spirit Fades", null }, found.Select(e => e.Raid).ToArray());
        Assert.AreEqual("Thu Dec 17 · The Spirit Fades", RaidEncounters.Title(Start, found));
    }

    [TestMethod]
    public void ARaidWithNoBossFoundIsOneEncounterNamedAfterIt()
    {
        var view = Build([
            // Waves in a raid instance the raid wiped on, and trash outside one.
            .. Fight("Aria", "a voracious tentacle terror", 100, 400), .. Fight("Borin", "a voracious tentacle terror", 600, 800),
            .. Fight("Aria", "a rotdog pup", 1000, 1300)],
            Zone("Aria", 0, "The Well: Terror in the Dark"), Zone("Borin", 0, "The Well: Terror in the Dark"),
            Zone("Aria", 900, "The Grounds"), Zone("Borin", 900, "The Grounds"));

        var terror = RaidEncounters.Find(view).Single();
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
            "2026-12-17 16:10:00", 2, "2026-12-17 16:10:00", lilth.Events), lilth);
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
    public void TitleFitsTheServersLimitAndFallsBackWhenNothingWasKilled()
    {
        RaidEncounter Boss(string name, bool killed) => new(name, null, Start, Start, 1, killed ? Start : null, 1);
        Assert.AreEqual("Raid on Thu Dec 17", RaidEncounters.Title(Start, []));
        Assert.AreEqual("Thu Dec 17 · Vyskudra", RaidEncounters.Title(Start, [Boss("Vyskudra", false)]));
        // A raid the raid wiped on names the night over a named mob killed on the way in.
        Assert.AreEqual("Thu Dec 17 · Terror in the Dark",
            RaidEncounters.Title(Start, [Boss("Fearsniffer", true), Boss("Terror in the Dark", false) with { Raid = "Terror in the Dark" }]));
        var many = Enumerable.Range(1, 9).Select(i => Boss($"The Nightmare Clock {i}", true)).ToArray();
        var title = RaidEncounters.Title(Start, many);
        Assert.IsTrue(title.Length <= RaidEncounters.MaxTitle, title);
        StringAssert.StartsWith(title, "Thu Dec 17 · The Nightmare Clock 1, The Nightmare Clock 2");
        StringAssert.EndsWith(title, " + 7 more");
    }
}
