namespace Forge.Tests;

[TestClass]
public sealed class RaidRolesTests
{
    private static readonly DateTime Start = new(2026, 12, 17, 16, 0, 0);
    private static int lines;

    private static UnionEvent Line(int second, string who, string action)
    {
        var e = EqParser.Parse(Start.AddSeconds(second), Interlocked.Increment(ref lines), who, action) ?? throw new ArgumentException(action);
        return new(e.Time, [new(who, e)], false);
    }

    private static Analysis Build(params UnionEvent[] events) =>
        new(new Raid("teek", "Aria", Start, Start.AddHours(2), [],
            new([new("Aria", 0, 9, ""), new("Borin", 0, 9, "")], [.. events.OrderBy(e => e.Time)]),
            [new("Aria", Start, "You have entered The Grounds.", EventKind.Zone)]));

    private static readonly SpellBook Book = new([
        new("Fire Bolt", null, false) { CastMilliseconds = 2500 }, new("Light of Life", null, true) { CastMilliseconds = 3750 },
        new("Shield Topple", 24, false) { CastMilliseconds = 0 }, new("Venom Bite", 30, false) { CastMilliseconds = 1000 }
    ]);

    private static Analysis Night() => Build(
        Line(0, "Aria", "Corvin joined the raid."),
        Line(10, "Aria", "You slash a gnoll for 100 points of damage."),
        Line(11, "Aria", "You begin casting Fire Bolt Rk. II."),
        Line(12, "Borin", "Corvin begins casting Light of Life."),
        Line(13, "Borin", "Aria begins casting Fire Bolt Rk. III."),
        Line(14, "Aria", "Borin activates Shield Topple Rk. III."),
        Line(15, "Aria", "Corvin begins casting Mystery Hymn."),
        Line(16, "Aria", "A gnoll begins casting Venom Bite."),
        Line(17, "Borin", "Corvin healed Borin for 400 (500) hit points by Light of Life. (Critical)"),
        Line(18, "Borin", "Corvin healed Borin over time for 50 hit points by Elixir."),
        Line(19, "Aria", "Corvin healed Aria for 70 hit points."),
        Line(20, "Aria", "Corvin healed you for 300 (900) hit points by Light of Life."),
        Line(21, "Aria", "A gnoll healed a gnoll for 900 hit points."),
        Line(30, "Aria", "A gnoll was slain by Aria!"));

    [TestMethod]
    public void CastTimesOfWhatTheRaidUsedWithRanksAsOne()
    {
        var view = Night();
        var fight = RaidRoles.Build(view, Book).Single();
        var actions = RaidActions.Build(view, Book).Single();
        Assert.AreEqual((actions.Number, actions.Start, actions.Seconds), (fight.Number, fight.Start, fight.Seconds));
        // Instant is 0; a spell the book doesn't know is -1; the gnoll's Venom Bite isn't the raid's.
        CollectionAssert.AreEqual(new[] { "Fire Bolt 2500", "Light of Life 3750", "Shield Topple 0", "Mystery Hymn -1" },
            fight.Casts.Select(c => $"{fight.Names[c[0]]} {c[1]}").ToArray());
        // The raid's side of the fight, told from the gnoll it fought.
        CollectionAssert.AreEquivalent(new[] { "Aria", "Borin", "Corvin" }, fight.Raid.Select(i => fight.Names[i]).ToArray());
    }

    [TestMethod]
    public void HealsByHealerAndTargetAddUpToTheBreakdownsHealing()
    {
        var view = Night();
        var fight = RaidRoles.Build(view, Book).Single();
        // Overheal only over the heals whose line said what they could have healed; the gnoll's heal isn't the raid's.
        CollectionAssert.AreEqual(new[] { "Corvin Borin 450 2 100 1", "Corvin Aria 370 2 600 1" },
            fight.Heals.Select(h => $"{fight.Names[h[0]]} {fight.Names[h[1]]} {h[2]} {h[3]} {h[4]} {h[5]}").ToArray());
        var breakdown = Breakdowns.Build(view).Single();
        var rows = breakdown.Healing.Where(r => breakdown.Names[r[0]] == "Corvin").ToArray();
        Assert.AreEqual((rows.Sum(r => r[3]), rows.Sum(r => r[4]), rows.Sum(r => r[7]), rows.Sum(r => r[8])),
            (fight.Heals.Sum(h => h[2]), fight.Heals.Sum(h => h[3]), fight.Heals.Sum(h => h[4]), fight.Heals.Sum(h => h[5])));
    }
}
