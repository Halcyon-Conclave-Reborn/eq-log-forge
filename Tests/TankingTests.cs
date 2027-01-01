namespace Forge.Tests;

[TestClass]
public sealed class TankingTests
{
    private static readonly DateTime Start = new(2026, 12, 17, 16, 0, 0);
    private static int lines;

    private static UnionEvent Line(int second, string action, string who = "Aria")
    {
        var e = EqParser.Parse(Start.AddSeconds(second), Interlocked.Increment(ref lines), who, action) ?? throw new ArgumentException(action);
        return new(e.Time, [new(who, e)], false);
    }

    // A spell's landing as SpellMessages makes it: the whole line, on its subject, with no caster named.
    private static UnionEvent Lands(int second, string target, string text)
    {
        var e = new Observation(Start.AddSeconds(second), Interlocked.Increment(ref lines), EventKind.Effect, "", target, 1,
            $"EFFECT||{target}|LANDED|1|".ToUpperInvariant(), text) { Spell = "Some Spell" };
        return new(e.Time, [new("Aria", e)], false);
    }

    private static Analysis Build(params UnionEvent[] events) =>
        new(new Raid("teek", "Aria", Start, Start.AddHours(2), [],
            new([new("Aria", 0, 9, ""), new("Borin", 0, 9, "")], [.. events.OrderBy(e => e.Time)]),
            [new("Aria", Start, "You have entered The Grounds.", EventKind.Zone)]));

    private static IEnumerable<UnionEvent> Joined(params string[] players) =>
        players.Select(p => Line(-60, $"{p} joined the raid."));

    private static IEnumerable<UnionEvent> Tanked(int from, int to, string mob = "A gnoll", string tank = "Borin") =>
        Enumerable.Range(from, to - from + 1).Select(s => Line(s, $"{mob} hits {tank} for 1000 points of damage."));

    private static string Name(TankingFight fight, long index) => index >= 0 ? fight.Names[index] : "-";

    [TestMethod]
    public void EverySwingsOutcomeIsCountedAndTheMainTankLeavesRampagesAndRipostesAside()
    {
        var fight = Tanking.Build(Build([
            .. Joined("Corvin"),
            Line(0, "A gnoll hits Borin for 500 points of damage."),
            Line(1, "A gnoll hits Borin for 700 points of damage."),
            Line(2, "A gnoll tries to hit Borin, but misses!"),
            Line(3, "A gnoll tries to hit Borin, but Borin parries!"),
            Line(4, "A gnoll tries to hit Borin, but Borin ripostes!"),
            Line(5, "A gnoll tries to hit Borin, but Borin blocks!"),
            Line(6, "A gnoll tries to hit Borin, but Borin blocks with his shield!"),
            Line(7, "A gnoll tries to hit Borin, but Borin dodges!"),
            Line(8, "A gnoll tries to hit Borin, but Borin's magical skin absorbs the blow!"),
            Line(9, "A gnoll tries to hit Borin, but Borin is INVULNERABLE!"),
            // More swings at Corvin, but none at the gnoll's target: its rampages and its riposte of Corvin's slash.
            .. Enumerable.Range(10, 9).Select(s => Line(s, "A gnoll hits Corvin for 300 points of damage. (Rampage)")),
            Line(19, "A gnoll tries to hit Corvin, but misses! (Wild Rampage)"),
            Line(20, "Corvin slashes a gnoll for 50 points of damage."),
            Line(20, "A gnoll hits Corvin for 200 points of damage. (Riposte)"),
            Line(25, "A gnoll was slain by Borin!"),
        ])).Single();
        string Row(long[] r) => $"{Name(fight, r[1])} {Name(fight, r[2])} {r[3]} {r[4]} {r[5]} {r[6]}";
        CollectionAssert.AreEqual(new[]
        {
            $"a gnoll Borin {Tanking.Hit} 2 1200 700", $"a gnoll Borin {Tanking.Miss} 1 0 0", $"a gnoll Borin {Tanking.Parry} 1 0 0",
            $"a gnoll Borin {Tanking.Riposte} 1 0 0", $"a gnoll Borin {Tanking.Block} 1 0 0", $"a gnoll Borin {Tanking.ShieldBlock} 1 0 0",
            $"a gnoll Borin {Tanking.Dodge} 1 0 0", $"a gnoll Borin {Tanking.Absorb} 1 0 0", $"a gnoll Borin {Tanking.Invulnerable} 1 0 0",
            $"a gnoll Corvin {Tanking.Hit} 10 2900 300", $"a gnoll Corvin {Tanking.Miss} 1 0 0"
        }, fight.Swings.OrderBy(r => Name(fight, r[2])).ThenBy(r => r[3]).Select(Row).ToArray());
        var mob = fight.Mobs.Single();
        Assert.AreEqual("a gnoll Borin 10 10 0", $"{Name(fight, mob[0])} {Name(fight, mob[1])} {mob[2]} {mob[3]} {mob[4]}");
        Assert.AreEqual("Borin", Name(fight, fight.Tanks[0][0]));
        Assert.AreEqual(0, fight.Pulls.Length);
    }

    [TestMethod]
    public void AnAggroPullIsAMobsHitsOnAnotherThanItsTankApartFromRampagesFlurriesAndAreaSeconds()
    {
        var fight = Tanking.Build(Build([
            .. Joined("Corvin", "Dara"),
            .. Tanked(0, 40),
            Line(1, "Corvin begins casting Fire Bolt."),
            Line(2, "Corvin slashes a gnoll for 50 points of damage."),
            Line(3, "A gnoll hits Corvin for 100 points of damage."),
            Line(4, "A gnoll tries to hit Corvin, but Corvin dodges!"),
            Line(5, "A gnoll hits Corvin for 150 points of damage."),
            Line(12, "A gnoll hits Corvin for 400 points of damage. (Flurry)"),
            Line(13, "A gnoll hits Corvin for 400 points of damage. (Rampage)"),
            // One second's hits on three of the raid are an area attack.
            Line(16, "A gnoll hits Corvin for 100 points of damage."),
            Line(16, "A gnoll hits Dara for 100 points of damage."),
            Line(16, "A gnoll hits Aria for 100 points of damage."),
            Line(20, "A gnoll hits Corvin for 120 points of damage."),
            Line(27, "Corvin has been slain by a gnoll!"),
            Line(41, "A gnoll was slain by Borin!"),
        ])).Single();
        string Pull(long[] p) => $"{p[0]}-{p[1]} {Name(fight, p[2])} {Name(fight, p[3])} {p[4]} {p[5]} {p[6]} {p[7]} {p[8]} {p[9]}";
        // 3-5 took both hits and the dodge; 20 is after a gap, and Corvin died 7 seconds later.
        CollectionAssert.AreEqual(new[] { "3-5 a gnoll Corvin 2 3 250 -1 -1 2", "20-20 a gnoll Corvin 1 1 120 0 27 2" },
            fight.Pulls.Select(Pull).ToArray());
        var early = fight.Early.Single();
        Assert.AreEqual("27 Corvin a gnoll 0 0 2 2 3", $"{early.At} {Name(fight, early.Who)} {Name(fight, early.Killer)} {early.Death} " +
            $"{early.Pull} {early.FirstDamage} {early.FirstOn} {early.Hits}");
        Assert.AreEqual("1 Fire Bolt 0", string.Join(";", early.Uses.Select(u => $"{u[0]} {Name(fight, u[1])} {u[2]}")));
    }

    [TestMethod]
    public void ADeathSoonAfterItsKillerCameInIsEarlyLateInAFight()
    {
        var fight = Tanking.Build(Build([
            .. Joined("Corvin"),
            .. Tanked(0, 130),
            Line(100, "Corvin slashes a gnoll for 50 points of damage."),
            Line(104, "Corvin activates Bloodlust Aura."),
            Line(105, "A gnoll shaman hits Borin for 100 points of damage."),
            Line(106, "Corvin slashes a gnoll shaman for 50 points of damage."),
            Line(107, "A gnoll shaman hits Borin for 100 points of damage."),
            Line(108, "A gnoll shaman hits Corvin for 800 points of damage."),
            Line(112, "Corvin has been slain by a gnoll shaman!"),
            Line(131, "A gnoll was slain by Borin!"),
        ])).Single();
        var early = fight.Early.Single();
        Assert.AreEqual("112 Corvin a gnoll shaman 105 100 106 1", $"{early.At} {Name(fight, early.Who)} {Name(fight, early.Killer)} " +
            $"{early.Pull} {early.FirstDamage} {early.FirstOn} {early.Hits}");
        Assert.AreEqual("104 Bloodlust Aura 0", string.Join(";", early.Uses.Select(u => $"{u[0]} {Name(fight, u[1])} {u[2]}")));
    }

    [TestMethod]
    public void ADamageShieldFiringOnTheMobThatHitItsWearerIsNoFirstHitOnIt()
    {
        var fight = Tanking.Build(Build([
            .. Joined("Dara"),
            .. Tanked(0, 40),
            // Dara's thorns fire as the gnoll hits her, before Borin's first aggro ability; she first bashes it after.
            Line(5, "A gnoll hits Dara for 900 points of damage."),
            Line(5, "A gnoll is pierced by Dara's thorns for 50 points of non-melee damage."),
            Line(6, "A gnoll hits Dara for 900 points of damage."),
            Line(6, "A gnoll is pierced by Dara's thorns for 50 points of non-melee damage."),
            Line(7, "Borin begins casting Warlord's Fury I."),
            Line(8, "Dara bashes a gnoll for 20 points of damage."),
            Line(10, "Dara has been slain by a gnoll!"),
            Line(41, "A gnoll was slain by Borin!"),
        ])).Single();
        Assert.AreEqual(7, fight.Mobs.Single()[5]);
        var pull = fight.Pulls.Single();
        Assert.AreEqual("5-6 Dara 2 10 8", $"{pull[0]}-{pull[1]} {Name(fight, pull[3])} {pull[4]} {pull[8]} {pull[9]}");
        var early = fight.Early.Single();
        Assert.AreEqual("10 Dara 0 8 8 2", $"{early.At} {Name(fight, early.Who)} {early.Pull} {early.FirstDamage} {early.FirstOn} {early.Hits}");
    }

    [TestMethod]
    public void AggroUsesAreStartsAndLandingsNoStartExplainsWithEachClassesKeys()
    {
        var fight = Tanking.Build(Build([
            .. Joined("Dara", "Eska"),
            .. Tanked(0, 40),
            Line(0, "Borin slashes a gnoll for 100 points of damage."),
            Line(1, "You begin casting Warlord's Fury I.", "Borin"),
            Line(2, "Borin activates Bazu Roar Rk. II."),
            Line(3, "Borin begins casting Rage of Rallos Zek I."),
            Lands(5, "Borin", "Borin is fueled by the Rage of Rallos Zek."),
            Lands(30, "Borin", "Borin is fueled by the Rage of Rallos Zek."),
            // A mob's spell of the same name isn't the warriors'.
            Lands(31, "Borin", "Borin is smashed by the rage of Rallos Zek."),
            Line(6, "Borin failed to taunt a gnoll."),
            Line(7, "A gnoll is focused on attacking Borin due to an improved taunt."),
            Line(8, "Dara begins casting Terror of Rerekalen Rk. II."),
            Line(9, "Dara begins casting Ageless Enmity I."),
            Line(10, "Dara begins casting Fire Bolt."),
            Line(12, "Eska failed to taunt a gnoll."),
            Line(41, "A gnoll was slain by Borin!"),
        ])).Single();
        string Use(int[] a) => $"{a[0]} {Name(fight, a[1])} {Name(fight, a[2])} {Name(fight, a[3])} {a[4]}";
        CollectionAssert.AreEqual(new[]
        {
            $"1 Borin Warlord's Fury I Warlord's Fury {Tanking.Cast}", $"2 Borin Bazu Roar Rk. II - {Tanking.Ability}",
            $"3 Borin Rage of Rallos Zek I Rage of Rallos Zek {Tanking.Cast}", $"8 Dara Terror of Rerekalen Rk. II Terror spells {Tanking.Cast}",
            $"9 Dara Ageless Enmity I - {Tanking.Cast}", $"30 Borin Rage of Rallos Zek Rage of Rallos Zek {Tanking.Landing}"
        }, fight.Aggro.Select(Use).ToArray());
        CollectionAssert.AreEqual(new[] { "6 Borin a gnoll 0", "7 Borin a gnoll 1", "12 Eska a gnoll 0" },
            fight.Taunts.Select(t => $"{t[0]} {Name(fight, t[1])} {Name(fight, t[2])} {t[3]}").ToArray());
        // The gnoll's tank, then Dara: a shadow knight by the Terror spell (Ageless Enmity is every tank class's), and Eska, who
        // only taunted.
        CollectionAssert.AreEqual(new[] { $"Borin {AggroAbilities.Warrior}", $"Dara {AggroAbilities.ShadowKnight}", "Eska -1" },
            fight.Tanks.Select(t => $"{Name(fight, t[0])} {t[1]}").ToArray());
        Assert.AreEqual(1, fight.Mobs.Single()[5]);
        CollectionAssert.IsSubsetOf(new[] { $"{AggroAbilities.Warrior} Rage of Rallos Zek", $"{AggroAbilities.Warrior} Warlord's Fury",
            $"{AggroAbilities.ShadowKnight} Terror spells" }, fight.Keys.Select(k => $"{k[0]} {Name(fight, k[1])}").ToArray());
    }

    [TestMethod]
    public void EveryAggroEntryIsFoundByItsRanksAndItsLandingOnlyOnItsUser()
    {
        foreach (var entry in AggroAbilities.All)
        {
            Assert.AreEqual(entry.Name, AggroAbilities.Find($"{entry.Name} Rk. III", entry.Class)?.Name, entry.Name);
            Assert.AreEqual(entry.Class, AggroAbilities.Find(entry.Name, entry.Class)?.Class, entry.Name);
            if (entry.Landing is { } landing)
            {
                CollectionAssert.Contains(AggroAbilities.Landed($"Borin{landing}", "Borin"), entry, entry.Name);
                Assert.AreEqual(0, AggroAbilities.Landed($"Corvin{landing}", "Borin").Length, entry.Name);
            }
        }
        Assert.IsNull(AggroAbilities.Find("Fire Bolt"));
    }
}
