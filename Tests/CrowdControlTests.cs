namespace Forge.Tests;

[TestClass]
public sealed class CrowdControlTests
{
    private static readonly DateTime Start = new(2026, 12, 17, 20, 0, 0);
    private static int lines;

    // Made up: Dazzle is an enchanter's AE mez, Hush a bard's lullaby, Sway a numbered line ("Sway II") named by its base.
    private static readonly MezSpells Mez = new(string.Join("\r\n",
        "# made up",
        "spell\tDazzle\t4\t54\t gazes happily into space.",
        "spell\tHush\t3\t18\t falls unconscious.",
        "spell\tSway\t3\t30\t sways gently.",
        "message\t gazes happily into space.\t54",
        "message\t falls unconscious.\t18",
        ""));

    private const string Gazes = " gazes happily into space.";

    private static UnionEvent Line(int second, string action, string who = "Aria")
    {
        var e = EqParser.Parse(Start.AddSeconds(second), Interlocked.Increment(ref lines), who, action) ?? throw new ArgumentException(action);
        return new(e.Time, [new(who, e)], false);
    }

    // A landing others saw ("a gnoll gazes happily into space."), with the caster and spell a log that saw the cast named.
    private static UnionEvent Lands(int second, string mob, string message, string caster = "", string? spell = null)
    {
        var e = new Observation(Start.AddSeconds(second), Interlocked.Increment(ref lines), EventKind.Effect, caster, mob, 1,
            $"EFFECT||{mob}|{message}|1|".ToUpperInvariant(), mob + message) { Spell = spell };
        return new(e.Time, [new("Aria", e)], false);
    }

    private static Analysis Build(params UnionEvent[] events) =>
        new(new Raid("teek", "Aria", Start, Start.AddHours(2), [],
            new([new("Aria", 0, 9, ""), new("Borin", 0, 9, "")], [.. events.OrderBy(e => e.Time)]),
            [new("Aria", Start, "You have entered The Grounds.", EventKind.Zone)]));

    private static string Name(CcFight fight, int index) => index < 0 ? "-" : fight.Names[index];

    [TestMethod]
    public void MezSpellsKnowRanksBasesSharedMessagesAndDurations()
    {
        Assert.AreEqual((3, 2), (Mez.SpellCount, Mez.MessageCount));
        Assert.IsTrue(Mez.IsMez("Dazzle Rk. III"));
        Assert.IsTrue(Mez.IsMez("Sway II"));
        Assert.IsTrue(Mez.IsMez("Dazzle / Hush"));
        Assert.IsFalse(Mez.IsMez("Dazzle / Blinding Flash"));
        Assert.IsFalse(Mez.IsMez(null));
        Assert.IsTrue(Mez.IsMezMessage(Gazes));
        Assert.IsFalse(Mez.IsMezMessage(" sways gently."));
        Assert.AreEqual(18, Mez.Seconds("Hush", Gazes));
        Assert.AreEqual(54, Mez.Seconds(null, Gazes));
        Assert.AreEqual(54, Mez.Seconds("Blinding Flash", Gazes));
        Assert.IsNull(Mez.Seconds(null, " is blinded."));
        Assert.IsTrue(Mez.Lands("Dazzle Rk. II", Gazes));
        Assert.IsFalse(Mez.Lands("Hush", Gazes));
        Assert.AreEqual((4, 0), (Mez.CastSeconds("Dazzle Rk. II"), Mez.CastSeconds("Blinding Flash")));
        // The game's own, from the spell files: an AE mez and its message, but not a one-tick blind.
        Assert.IsTrue(MezSpells.Game.IsMez("Ensorcelling Wave Rk. III"));
        Assert.IsTrue(MezSpells.Game.IsMezMessage(Gazes));
        Assert.IsFalse(MezSpells.Game.IsMezMessage(" is momentarily blinded."));
    }

    [TestMethod]
    public void AnAeBreakIsOneBreakerWakingSeveralMobsAtOnceAndAPetBreaksInItsOwnName()
    {
        var fight = CrowdControl.Build(Build(
            Line(0, "Wuffo says, 'My leader is Borin.'"),
            Line(10, "Borin hits a gnoll for 100 points of damage."),
            Line(12, "A gnoll has been awakened by Dara."),
            Line(12, "A gnoll has been awakened by Dara."),
            Line(14, "A gnoll pup has been awakened by Dara."),
            // More than two seconds after the first of them: a break of its own.
            Line(15, "A gnoll has been awakened by Dara."),
            // A raider a mob mezzed isn't crowd control.
            Line(16, "Borin has been awakened by a gnoll."),
            Line(20, "A gnoll has been awakened by Wuffo."),
            Line(21, "A gnoll has been awakened."),
            Line(30, "Borin hits a gnoll for 100 points of damage.")), Mez).Single();

        Assert.AreEqual((1, "2026-12-17 20:00:10", 21), (fight.Number, fight.Start, fight.Seconds));
        CollectionAssert.AreEqual(new[]
        {
            "2 a gnoll Dara 0", "2 a gnoll Dara 0", "4 A gnoll pup Dara 0", "5 a gnoll Dara -1", "10 a gnoll Wuffo -1", "11 a gnoll - -1"
        }, fight.Breaks.Select(b => $"{b.At} {Name(fight, b.Mob)} {Name(fight, b.By)} {b.Group}").ToArray());
        Assert.AreEqual("Dara 2 4 3", string.Join(";", fight.Groups.Select(g => $"{Name(fight, g.By)} {g.At} {g.Until} {g.Mobs}")));
        CollectionAssert.AreEqual(new[] { "Dara 2 1 4", "Wuffo 1 0 1" },
            fight.Players.Select(p => $"{Name(fight, p.Name)} {p.Breaks} {p.Ae} {p.Woken}").ToArray());
        Assert.AreEqual("Wuffo Borin", string.Join(";", fight.Pets.Select(p => $"{Name(fight, p[0])} {Name(fight, p[1])}")));
        Assert.AreEqual(0, fight.Landings.Length);
    }

    [TestMethod]
    public void MezzesNameTheirCasterAndEndBrokenRefreshedOrWornOff()
    {
        var fight = CrowdControl.Build(Build(
            Lands(-100, "a bat", Gazes),
            Line(5, "Kiz begins casting Dazzle Rk. II."),
            // Two gnolls mezzed before the pull, a third by a caster the log saw.
            Lands(8, "a gnoll", Gazes),
            Lands(8, "a gnoll", Gazes),
            Lands(9, "a gnoll", Gazes, "Lyra", "Dazzle"),
            Line(10, "Borin hits a gnoll for 100 points of damage."),
            // A break ends the oldest; the woken gnoll is mezzed again, then another's mez is refreshed.
            Line(20, "A gnoll has been awakened by Dara."),
            Lands(22, "a gnoll", Gazes, "Kiz", "Dazzle"),
            Line(30, "Sola begins casting Hush."),
            Line(32, "A gnoll pup falls unconscious."),
            // Raiders aren't crowd control, nor is a message that isn't a mez's.
            Lands(35, "Borin", Gazes, "Kiz", "Dazzle"),
            Lands(36, "a gnoll", " is blinded."),
            Line(40, "Borin hits a gnoll for 100 points of damage."),
            Line(40, "A gnoll pup has been awakened by Dara."),
            Lands(50, "a gnoll", Gazes, "Kiz", "Dazzle"),
            Line(70, "Borin hits a gnoll for 100 points of damage."),
            // Two casters at once: the landing's caster is unknown.
            Line(80, "Kiz begins casting Dazzle."),
            Line(81, "Lyra begins casting Dazzle."),
            Lands(84, "a bat", Gazes),
            Line(100, "Borin hits a gnoll for 100 points of damage.")), Mez).Single();

        Assert.AreEqual("2026-12-17 20:00:10", fight.Start);
        CollectionAssert.AreEqual(new[]
        {
            "-2 a gnoll Dazzle Kiz 12 broken Dara",
            "-2 a gnoll Dazzle Kiz 42 remezzed -",
            "-1 a gnoll Dazzle Lyra 54 wore off -",
            "12 a gnoll Dazzle Kiz 54 wore off -",
            "22 A gnoll pup Hush Sola 8 broken Dara",
            "40 a gnoll Dazzle Kiz 54 wore off -",
            "74 a bat - - 54 wore off -"
        }, fight.Landings.Select(l => $"{l.At} {Name(fight, l.Mob)} {Name(fight, l.Spell)} {Name(fight, l.Caster)} {l.Held} {l.End} {Name(fight, l.By)}").ToArray());
        Assert.AreEqual(" falls unconscious.", fight.Names[fight.Landings[4].Message]);
        CollectionAssert.AreEqual(new[] { "Kiz 4 1 1 2 0 12", "Lyra 1 0 0 1 0 0", "Sola 1 1 0 0 0 8", "- 1 0 0 1 0 0" },
            fight.Casters.Select(c => $"{Name(fight, c.Name)} {c.Landed} {c.Broken} {c.Remezzed} {c.WoreOff} {c.Open} {c.Held}").ToArray());
        Assert.AreEqual(2, fight.Breaks.Length);
    }

    [TestMethod]
    public void WhatComesJustBeforeAPullOrJustAfterAFightIsPartOfItAndTheRestOfNone()
    {
        var fights = CrowdControl.Build(Build(
            Line(0, "A gnoll has been awakened by Dara."),
            Line(100, "Borin hits a gnoll for 100 points of damage."),
            Line(110, "Borin hits a gnoll for 100 points of damage."),
            Line(130, "A gnoll has been awakened by Dara."),
            Line(150, "A gnoll has been awakened by Cal."),
            Line(200, "Borin hits a bat for 100 points of damage.")), Mez);

        // 100 seconds before the first fight is too early; 20 after its end is its aftermath; 40 after it but 50 before
        // the next is the next one's pull.
        Assert.AreEqual(2, fights.Length);
        Assert.AreEqual("30 Dara", string.Join(";", fights[0].Breaks.Select(b => $"{b.At} {Name(fights[0], b.By)}")));
        Assert.AreEqual("-50 Cal", string.Join(";", fights[1].Breaks.Select(b => $"{b.At} {Name(fights[1], b.By)}")));
    }
}
