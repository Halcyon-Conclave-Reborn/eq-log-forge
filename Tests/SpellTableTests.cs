namespace Forge;

// Made-up spells: the tests don't depend on the game's files.
[TestClass]
public class SpellTableTests
{
    private static readonly DateTime T = new(2030, 1, 1, 20, 0, 0);
    private static readonly SpellTable table = SpellTable.Load(new MemoryStream(SpellTable.Build(
    [
        new(1, "Glimmering Ward", 60, true, 3, "You are wrapped in a glimmering ward.", " is wrapped in a glimmering ward.", "The glimmering ward fades."),
        new(2, "Glimmering Ward Rk. II", 540, true, 3, "You are wrapped in a glimmering ward.", " is wrapped in a glimmering ward.", "The glimmering ward fades."),
        new(3, "Crackling Hex", null, false, 2, "Your skin crackles with sparks.", "'s skin crackles with sparks.", null),
        new(4, "Sour Brew", 60, false, 1, "You feel sour.", " is soured.", "You feel sweet again."),
        new(5, "Sour Mist", 60, false, 1, "You feel sour.", " is soured.", "You feel sweet again."),
        new(6, "Mending Tide I", null, true, 4, null, " is washed by a mending tide.", null),
        new(7, "Mending Tide II", null, true, 4, null, " is washed by a mending tide.", null),
        new(8, "Test Glow", null, true, 0, null, " gleams faintly.", null),
        new(9, "Plain Glow A", null, true, 0, null, " shimmers.", null), new(10, "Plain Glow B", null, true, 0, null, " shimmers.", null),
        new(11, "Plain Glow C", null, true, 0, null, " shimmers.", null), new(12, "Plain Glow D", null, true, 0, null, " shimmers.", null),
        new(13, "Quiet Calm", 30, true, 2, "A quiet calm settles over you.", null, "The quiet calm lifts."),
        new(14, "Silent Strike", null, false, 0, null, null, null) { PlayerSpell = true },
        new(15, "Hidden Hum", null, false, 0, null, null, null),
        new(16, "Spring Draught", 60, true, 2, "You feel replenished.", " is refreshed.", null),
        new(17, "River Draught", 60, true, 2, "You feel replenished.", " is renewed.", null),
        // A class's spell and an NPC's of the same name, each with its own cast time.
        new(18, "Frost Lance Rk. II", null, false, 2, null, null, null) { PlayerSpell = true, CastMilliseconds = 1500 },
        new(19, "Frost Lance", null, false, 5, null, null, null) { CastMilliseconds = 4750 },
    ])));

    [TestMethod]
    public void BuildKeepsNamesDurationsAndBenefit()
    {
        Assert.AreEqual(new SpellInfo("Glimmering Ward", 540, true) { Id = 1, CastMilliseconds = 3000 }, table.Book.Find("Glimmering Ward Rk. II"));
        Assert.AreEqual(new SpellInfo("Sour Brew", 60, false) { Id = 4, CastMilliseconds = 1000 }, table.Book.Find("Sour Brew"));
        Assert.AreEqual("Mending Tide", table.Book.Find("Mending Tide II")?.Name);
        Assert.AreEqual("Silent Strike", table.Book.Find("Silent Strike")?.Name);
        Assert.IsNull(table.Book.Find("Test Glow"));
        Assert.IsNull(table.Book.Find("Hidden Hum"));
    }

    // To the millisecond, for the Abilities tab's damage and healing per cast second (RaidRoles); the class's own version's
    // over another of the same name. Instant is 0.
    [TestMethod]
    public void KeepsTheCastTimeToTheMillisecond()
    {
        Assert.AreEqual(1500, table.Book.Find("Frost Lance")?.CastMilliseconds);
        Assert.AreEqual(1500, table.Book.Find("Frost Lance Rk. III")?.CastMilliseconds);
        Assert.AreEqual(0, table.Book.Find("Silent Strike")?.CastMilliseconds);
        Assert.AreEqual(4000, table.Book.Find("Mending Tide VII")?.CastMilliseconds);
    }

    [TestMethod]
    [DataRow("The Clockwork Warden is wrapped in a glimmering ward.", "The Clockwork Warden", "Glimmering Ward")]
    [DataRow("Brynna's skin crackles with sparks.", "Brynna", "Crackling Hex")]
    [DataRow("a frost bat is soured.", "a frost bat", "Sour Brew / Sour Mist")]
    [DataRow("Tamsin is washed by a mending tide.", "Tamsin", "Mending Tide")]
    [DataRow("Fennix`s warder shimmers.", "Fennix`s warder", null)]
    public void ReadsLandings(string line, string target, string? spell)
    {
        var e = table.Landing(T, 1, "Aria", line);
        Assert.IsNotNull(e);
        Assert.AreEqual(EventKind.Effect, e.Kind);
        Assert.AreEqual("", e.Actor);
        Assert.AreEqual(target, e.Target);
        Assert.AreEqual(spell, e.Spell);
        Assert.AreEqual(1, e.Amount);
        Assert.AreEqual(line, e.Text);
    }

    [TestMethod]
    [DataRow("You is soured.")]
    [DataRow("Brynna says, it is soured.")]
    [DataRow("Brynna is soured")]
    [DataRow("Brynna is soured again.")]
    [DataRow("Brynna is very soured.")]
    [DataRow("Brynna 42 is soured.")]
    [DataRow("Brynna gleams faintly.")]
    [DataRow("is soured.")]
    [DataRow("Your Hidden Hum spell has worn off of Tamsin.")]
    [DataRow("Your pet's Sour Brew spell has worn off.")]
    [DataRow("Your Sour Brew spell has worn off of Tamsin")]
    [DataRow("Your Sour Brew spell has worn off of Brynna 42.")]
    [DataRow("Your Sour Brew spell has worn off of you.")]
    [DataRow("Your spell has worn off of Tamsin.")]
    public void IgnoresAnythingElse(string line) => Assert.IsNull(table.Landing(T, 1, "Aria", line));

    // Only the caster sees it: theirs alone, never the master log's.
    [TestMethod]
    [DataRow("Your Glimmering Ward Rk. II spell has worn off of Tamsin.", "Tamsin", "Glimmering Ward")]
    [DataRow("Your Sour Brew spell has worn off of a frost bat.", "a frost bat", "Sour Brew")]
    [DataRow("Your Mending Tide II spell has worn off of Fennix`s warder.", "Fennix`s warder", "Mending Tide")]
    public void ReadsTheCastersLineWhenTheirSpellWearsOffSomeone(string line, string target, string spell)
    {
        var e = table.Landing(T, 1, "Aria", line);
        Assert.IsNotNull(e);
        Assert.AreEqual((EventKind.Effect, "Aria", target, spell, 0L, line), (e.Kind, e.Actor, e.Target, e.Spell, e.Amount, e.Text));
        Assert.IsTrue(e.Local);
        Assert.IsFalse(e.Exportable);
    }

    [TestMethod]
    public void NamesTheCasterWithoutChangingTheSignature()
    {
        var seen = table.Landing(T.AddSeconds(3), 2, "Aria", "Tamsin is wrapped in a glimmering ward.")!;
        var events = new List<Observation>
        {
            Cast("Brynna", "Glimmering Ward Rk. II", T),
            seen,
            Cast("Orlen", "Sour Mist", T.AddSeconds(10)),
            table.Landing(T.AddSeconds(11), 4, "Aria", "a bat is soured.")!,
            table.Landing(T.AddSeconds(30), 5, "Aria", "a rat is soured.")!,
        };
        table.AttributeCasters(events);
        Assert.AreEqual(("Brynna", "Glimmering Ward"), (events[1].Actor, events[1].Spell));
        Assert.AreEqual(seen.Signature, events[1].Signature);
        Assert.AreEqual(("Orlen", "Sour Mist"), (events[3].Actor, events[3].Spell));
        Assert.AreEqual(("", "Sour Brew / Sour Mist"), (events[4].Actor, events[4].Spell));
    }

    [TestMethod]
    public void LeavesTheCasterOutWhenTwoCouldHaveCastIt()
    {
        var events = new List<Observation>
        {
            Cast("Brynna", "Sour Brew", T),
            Cast("Orlen", "Sour Mist", T),
            table.Landing(T.AddSeconds(1), 3, "Aria", "a bat is soured.")!,
        };
        table.AttributeCasters(events);
        Assert.AreEqual("", events[2].Actor);
    }

    [TestMethod]
    [DataRow("You are wrapped in a glimmering ward.", "Aria is wrapped in a glimmering ward.", "Glimmering Ward")]
    [DataRow("You feel sour.", "Aria is soured.", "Sour Brew / Sour Mist")]
    [DataRow("Your skin crackles with sparks.", "Aria's skin crackles with sparks.", "Crackling Hex")]
    public void WritesTheOwnersLandingAsOthersSawIt(string line, string seen, string spell)
    {
        var own = table.Landing(T, 1, "Aria", line)!;
        var other = table.Landing(T, 1, "Brynna", seen)!;
        Assert.AreEqual(("Aria", spell, seen, 1L), (own.Target, own.Spell, own.Text, own.Amount));
        Assert.AreEqual(other.Signature, own.Signature);
        Assert.IsTrue(own.Exportable);
    }

    [TestMethod]
    [DataRow("A quiet calm settles over you.", "Quiet Calm", 1)]
    [DataRow("The quiet calm lifts.", "Quiet Calm", 0)]
    [DataRow("You feel sweet again.", "Sour Brew / Sour Mist", 0)]
    [DataRow("The glimmering ward fades.", "Glimmering Ward", 0)]
    public void KeepsWhatOnlyTheOwnerSawOutOfTheMasterLog(string line, string spell, int amount)
    {
        var e = table.Landing(T, 1, "Aria", line)!;
        Assert.AreEqual(("Aria", spell, (long)amount, line), (e.Target, e.Spell, e.Amount, e.Text));
        Assert.IsTrue(e.Local);
        Assert.IsFalse(e.Exportable);
    }

    [TestMethod]
    public void NamesTheCasterOfTheOwnersLandingButNotOfAWearOff()
    {
        var events = new List<Observation>
        {
            Cast("Brynna", "Quiet Calm", T),
            table.Landing(T.AddSeconds(2), 2, "Aria", "A quiet calm settles over you.")!,
            table.Landing(T.AddSeconds(3), 3, "Aria", "The quiet calm lifts.")!,
        };
        table.AttributeCasters(events);
        Assert.AreEqual("Brynna", events[1].Actor);
        Assert.AreEqual("", events[2].Actor);
    }

    [TestMethod]
    public void NamesASharedMessageFromTheCastBeforeIt()
    {
        var events = new List<Observation>
        {
            Cast("Orlen", "Plain Glow C", T),
            table.Landing(T.AddSeconds(1), 2, "Aria", "Fennix`s warder shimmers.")!,
            Cast("Brynna", "Plain Glow A", T.AddSeconds(30)),
            Cast("Tamsin", "Plain Glow B", T.AddSeconds(30)),
            table.Landing(T.AddSeconds(30), 5, "Aria", "a bat shimmers.")!,
            table.Landing(T.AddSeconds(60), 6, "Aria", "a rat shimmers.")!,
        };
        var signature = events[1].Signature;
        table.AttributeCasters(events);
        Assert.AreEqual(("Orlen", "Plain Glow C", signature), (events[1].Actor, events[1].Spell, events[1].Signature));
        Assert.AreEqual(("", null), (events[4].Actor, events[4].Spell));
        Assert.AreEqual(("", null), (events[5].Actor, events[5].Spell));
    }

    [TestMethod]
    public void JoinsTheOwnersLandingToTheLineAnotherObserverWrote()
    {
        var own = table.Landing(T, 1, "Aria", "You feel replenished.")!;
        var later = table.Landing(T.AddSeconds(40), 2, "Aria", "You feel replenished.")!;
        Assert.IsTrue(own.Local);
        var seen = table.Landing(T.AddSeconds(1), 1, "Brynna", "Aria is renewed.")!;
        var unrelated = table.Landing(T.AddSeconds(40), 2, "Brynna", "Aria is soured.")!;
        Capture Log(string name, params Observation[] events) => new(new($"{name}.txt", null, name, "teek"), events);
        var result = new Reconstruction(
            [new("Aria", 0, 10, ""), new("Brynna", 0, 10, "")],
            [new(seen.Time, [new("Brynna", seen)], false), new(unrelated.Time, [new("Brynna", unrelated)], false)]);
        var (merged, ownEffects) = Raid.GetOwnEffects([Log("Aria", own, later), Log("Brynna", seen, unrelated)],
            result, T.AddMinutes(-1), T.AddMinutes(1), table);
        CollectionAssert.AreEqual(new[] { "Brynna", "Aria" }, merged.Events[0].Witnesses.Select(w => w.Character).ToArray());
        Assert.AreEqual("Aria is renewed.", merged.Events[0].Representative.Text);
        Assert.AreEqual(1, merged.Events[1].Witnesses.Count);
        Assert.AreEqual(1, ownEffects.Length);
        Assert.AreEqual((T.AddSeconds(40), "River Draught / Spring Draught"), (ownEffects[0].Time, ownEffects[0].Spell));
    }

    [TestMethod]
    public void AnOwnEffectNamesWhomTheCastersSpellWoreOffAndNoOneWhenItWasTheOwners()
    {
        var gone = table.Landing(T, 1, "Aria", "You feel sweet again.")!;
        var worn = table.Landing(T.AddSeconds(5), 2, "Aria", "Your Sour Brew spell has worn off of a frost bat.")!;
        var result = new Reconstruction([new("Aria", 0, 10, "")], []);
        var (_, own) = Raid.GetOwnEffects([new(new("Aria.txt", null, "Aria", "teek"), [gone, worn])], result,
            T.AddMinutes(-1), T.AddMinutes(1), table);
        CollectionAssert.AreEqual(new[] { "Aria  Sour Brew / Sour Mist 0", "Aria a frost bat Sour Brew 0" },
            own.Select(o => $"{o.Character} {o.Target} {o.Spell} {o.Amount}").ToArray());
    }

    private static Observation Cast(string actor, string spell, DateTime time) =>
        new(time, 1, EventKind.Cast, actor, "", 0, $"CAST|{actor}|{spell}", $"{actor} begins casting {spell}.") { Spell = spell };
}
