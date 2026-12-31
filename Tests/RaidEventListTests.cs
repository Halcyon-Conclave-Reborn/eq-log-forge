namespace Forge.Tests;

[TestClass]
public sealed class RaidEventListTests
{
    private static readonly DateTime Start = new(2026, 12, 17, 16, 0, 0);
    private static int lines;

    private static UnionEvent Line(int second, string who, string action, string? alsoSeenBy = null)
    {
        var e = EqParser.Parse(Start.AddSeconds(second), Interlocked.Increment(ref lines), who, action) ?? throw new ArgumentException(action);
        return new(e.Time, alsoSeenBy == null ? [new(who, e)] : [new(who, e), new(alsoSeenBy, e)], false);
    }

    // A line of the kinds the reader makes from the game's own messages, built by hand.
    private static UnionEvent Made(int second, string who, EventKind kind, string actor, string target, long amount, string? spell,
        string text) =>
        new(Start.AddSeconds(second), [new(who, new(Start.AddSeconds(second), Interlocked.Increment(ref lines), kind, actor, target,
            amount, $"{kind}|{actor}|{target}|{spell}", text) { Spell = spell })], false);

    private static Analysis Night() => new(new Raid("teek", "Aria", Start, Start.AddHours(2), [],
        new([new("Aria", 0, 9, ""), new("Borin", 0, 9, "")], [.. new[]
        {
            Line(12, "Aria", "Fennix says, 'My leader is Aria.'"),
            Line(10, "Aria", "You slash a gnoll for 100 points of damage."),
            Line(11, "Aria", "You slash a gnoll for 250 points of damage. (Critical)", "Borin"),
            Line(12, "Borin", "Aria hit a gnoll for 400 points of fire damage by Fire Bolt."),
            Line(13, "Aria", "Fennix bites a gnoll for 60 points of damage."),
            Made(13, "Borin", EventKind.Ability, "Borin", "", 0, "Shield Topple Rk. III", "Borin activates Shield Topple Rk. III."),
            Made(14, "Borin", EventKind.Effect, "", "Borin", 1, "Stone Balm", "Borin is fortified by Stone Balm."),
            Made(14, "Borin", EventKind.Speech, "A gnoll", "Borin", 0, null, "A gnoll says, 'You will not evade me, Borin!'"),
            Made(15, "Borin", EventKind.Taunt, "Borin", "a gnoll", 0, null, "Borin failed to taunt a gnoll."),
            Line(16, "Borin", "A gnoll hits Borin for 90 points of damage."),
            Line(17, "Borin", "Corvin healed Borin for 400 (500) hit points by Light of Life."),
            Line(18, "Aria", "A gnoll was slain by Aria!"),
            Line(3600, "Borin", "Lilth hits Borin for 999 points of damage."),
            Line(3611, "Borin", "Borin was slain by Lilth!")
        }.OrderBy(e => e.Time)]),
        [new("Aria", Start, "You have entered The Grounds.", EventKind.Zone),
         new("Aria", Start.AddSeconds(12), "You have entered The Deep.", EventKind.Zone),
         new("Borin", Start.AddSeconds(12), "You have entered The Deep.", EventKind.Zone)]));

    private static string[] Texts(EventFight fight) => [.. Enumerable.Range(0, fight.At.Length).Select(i => RaidEventList.Line(
        fight.Lines[fight.Text[i]], fight.Actor[i] < 0 ? "" : fight.Names[fight.Actor[i]],
        fight.Target[i] < 0 ? "" : fight.Names[fight.Target[i]], fight.Amount[i].ToString(), fight.Spell[i] < 0 ? "" : fight.Names[fight.Spell[i]]))];

    [TestMethod]
    public void AFightsRowsAreTheMasterLogsLinesOverItsTime()
    {
        var view = Night();
        var folder = Path.Combine(Path.GetTempPath(), "events-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        try
        {
            var path = Path.Combine(folder, view.Raid.FileName);
            view.Raid.Export(path, false);
            var master = File.ReadAllLines(path).Select(l => (Time: DateTime.ParseExact(l[1..25], "ddd MMM dd HH:mm:ss yyyy",
                System.Globalization.CultureInfo.InvariantCulture), Text: l[27..])).ToArray();
            var fights = RaidEventList.Build(view);
            Assert.AreEqual(view.Periods.Count, fights.Length);
            foreach (var (fight, period) in fights.Zip(view.Periods))
            {
                var start = DateTime.Parse(fight.Start);
                CollectionAssert.AreEqual(master.Where(m => m.Time >= period.Start && m.Time <= period.End).Select(m => m.Text).ToArray(),
                    Texts(fight), $"fight {fight.Number}");
                CollectionAssert.AreEqual(master.Where(m => m.Time >= period.Start && m.Time <= period.End).Select(m => m.Time).ToArray(),
                    fight.At.Select(s => start.AddSeconds(s)).ToArray());
            }
            // The raid's move to The Deep is a line of the first fight, before that second's other lines.
            Assert.AreEqual("You have entered The Deep.", Texts(fights[0])[2]);
            Assert.AreEqual("zone", fights[0].Kinds[fights[0].Kind[2]]);
        }
        finally
        {
            Directory.Delete(folder, true);
        }
    }

    [TestMethod]
    public void RowsSayWhoDidWhatToWhomWithWhichSpellAndWhichLogsSawIt()
    {
        var fight = RaidEventList.Build(Night())[0];
        var texts = Texts(fight);
        int Row(string text) => Array.IndexOf(texts, text);
        string Kind(int row) => fight.Kinds[fight.Kind[row]];
        string? Name(int index) => index < 0 ? null : fight.Names[index];
        string[] Seen(int row) => [.. fight.Sets[fight.Seen[row]].Select(log => fight.Logs[log])];

        var crit = Row("Aria slashes a gnoll for 250 points of damage. (Critical)");
        Assert.AreEqual(("damage", "Aria", "a gnoll", 250L, (string?)null), (Kind(crit), Name(fight.Actor[crit]), Name(fight.Target[crit]),
            fight.Amount[crit], Name(fight.Spell[crit])));
        CollectionAssert.AreEqual(new[] { "Aria", "Borin" }, Seen(crit));
        var bolt = Row("Aria hit a gnoll for 400 points of fire damage by Fire Bolt.");
        Assert.AreEqual(("damage", "Fire Bolt"), (Kind(bolt), Name(fight.Spell[bolt])));
        CollectionAssert.AreEqual(new[] { "Borin" }, Seen(bolt));
        Assert.AreEqual("heal", Kind(Row("Corvin healed Borin for 400 (500) hit points by Light of Life.")));
        Assert.AreEqual("Light of Life", Name(fight.Spell[Row("Corvin healed Borin for 400 (500) hit points by Light of Life.")]));
        var topple = Row("Borin activates Shield Topple Rk. III.");
        Assert.AreEqual(("ability", "Borin", "Shield Topple Rk. III"), (Kind(topple), Name(fight.Actor[topple]), Name(fight.Spell[topple])));
        var balm = Row("Borin is fortified by Stone Balm.");
        Assert.AreEqual(("effect", null, "Borin", 1L), (Kind(balm), Name(fight.Actor[balm]), Name(fight.Target[balm]), fight.Amount[balm]));
        Assert.AreEqual("speech", Kind(Row("A gnoll says, 'You will not evade me, Borin!'")));
        var taunt = Row("Borin failed to taunt a gnoll.");
        Assert.AreEqual(("taunt", 0L), (Kind(taunt), fight.Amount[taunt]));
        Assert.AreEqual("death", Kind(Row("A gnoll was slain by Aria!")));
        Assert.AreEqual("other", Kind(Row("Fennix says, 'My leader is Aria.'")));
        // The pet is listed with its owner, so filtering on Aria can take in what Fennix did.
        CollectionAssert.AreEqual(new[] { "Fennix", "Aria" }, fight.Pets.Single().Select(i => fight.Names[i]).ToArray());
    }

    [TestMethod]
    public void LinesThatDifferOnlyInTheirPartsShareATemplate()
    {
        var fight = RaidEventList.Build(Night())[0];
        var slashes = Enumerable.Range(0, fight.At.Length).Where(i => Texts(fight)[i].StartsWith("Aria slashes")).Select(i => fight.Text[i]).ToArray();
        Assert.AreEqual(2, slashes.Length);
        // The critical's tag stays in its own template; the plain hit's amount and target are taken out.
        Assert.AreEqual("\u0001 slashes \u0002 for \u0003 points of damage.", fight.Lines[slashes[0]]);
        Assert.AreEqual("A gnoll hits \u0002 for \u0003 points of damage.",
            fight.Lines[fight.Text[Array.IndexOf(Texts(fight), "A gnoll hits Borin for 90 points of damage.")]]);
        // A line holding a mark of its own is kept whole.
        Assert.AreEqual("odd \u0001 line Aria", RaidEventList.Template("odd \u0001 line Aria", "Aria", "", "", ""));
    }
}
