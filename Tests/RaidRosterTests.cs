namespace Forge.Tests;

[TestClass]
public sealed class RaidRosterTests
{
    private static readonly DateTime Start = new(2026, 12, 27, 20, 0, 0);

    private static UnionEvent Line(int second, string who, string action)
    {
        var e = EqParser.Parse(Start.AddSeconds(second), 0, who, action) ?? throw new ArgumentException(action);
        return new(e.Time, [new(who, e)], false);
    }

    private static Raid Build(params UnionEvent[] events) =>
        new("teek", "Aria", Start, Start.AddHours(3), [],
            new([new("Aria", 0, 9, ""), new("Borin", 0, 9, "")], [.. events.OrderBy(e => e.Time)]), []);

    private static string[] Names(string prefix, int count) =>
        [.. Enumerable.Range(0, count).Select(i => prefix + (char)('a' + i / 26) + (char)('a' + i % 26))];

    [TestMethod]
    public void TheRosterIsThePeopleNotTheirPetsOrWhatTheyFought()
    {
        var roster = RaidRoster.Of(Build(
            Line(1, "Aria", "Cyke joined the raid."),
            Line(2, "Aria", "Dorn has left the raid."),
            Line(3, "Borin", "Aria healed you over time for 10 hit points by Regen."),
            // Healed by a raider, by a raider's pet: raiders too, and those they heal.
            Line(4, "Aria", "Ellis healed Fenwick for 500 hit points by Light."),
            Line(5, "Aria", "Cyke healed Ellis for 500 hit points by Light."),
            Line(6, "Aria", "Cyke`s warder healed Gaven for 100 hit points by Mend."),
            // A pet answering /pet leader, though a raider heals it; a mob healing a mob; a mob a raider hits.
            Line(7, "Aria", "Zuvoltik says, 'My leader is Cyke.'"),
            Line(8, "Aria", "Cyke healed Zuvoltik for 100 hit points by Mend."),
            Line(9, "Aria", "Lurker healed Snaggle for 900 hit points by Renew."),
            Line(10, "Aria", "Borin slashes Lilth for 100 points of damage."),
            Line(11, "Aria", "Cyke healed Lilth for 100 hit points by Mend.")));

        CollectionAssert.AreEqual(new[] { "Aria", "Borin", "Cyke", "Dorn", "Ellis", "Fenwick", "Gaven" }, roster);
    }

    [TestMethod]
    public void TheSameRaidSharesEnoughPeopleAndASplitRaidDoesNot()
    {
        var page = Names("Raider", 40);
        // A raider's log rarely sees everyone: half the raid is enough.
        Assert.IsTrue(RaidRoster.Compare(page.Take(20), page).Same);
        Assert.IsTrue(RaidRoster.Compare(page[..18].Concat(Names("Other", 6)), page).Same);
        // A box crew of five is too few to tell one raid from another.
        Assert.IsFalse(RaidRoster.Compare(page.Take(5), page).Same);
        // The other half of a split raid: a few shared officers, most people different.
        var split = page[..4].Concat(Names("Split", 30)).ToArray();
        var overlap = RaidRoster.Compare(split, page);
        Assert.AreEqual((4, 34, 40), (overlap.Shared, overlap.Mine, overlap.Theirs));
        Assert.IsFalse(overlap.Same);
    }

    [TestMethod]
    public void NamesMatchWhateverTheirCaseAndNonNamesDoNotCount()
    {
        var overlap = RaidRoster.Compare(["ARIA", "borin", "a rotdog", "Cyke`s pet", "You"], ["Aria", "Borin", "Raidmaster"]);
        Assert.AreEqual((2, 2, 2), (overlap.Shared, overlap.Mine, overlap.Theirs));
    }
}
