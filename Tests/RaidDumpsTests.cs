namespace Forge.Tests;

[TestClass]
public sealed class RaidDumpsTests
{
    private static readonly DateTime Start = new(2026, 12, 17, 16, 0, 0);

    private static string Row(string group, string name, string level = "125", string type = "Cleric", string rank = "",
        string flag = "Yes") => $"{group}\t{name}\t{level}\t{type}\t{rank}\t\t\t{flag}\t";

    [TestMethod]
    public void ARaidDumpsRowsAreRead()
    {
        var rows = RaidDumps.Read(string.Join("\r\n",
            Row("1", "aria", rank: "Group Leader"), Row("1", "Borin", "124", "shadow knight", "Raid Leader"),
            Row("0", "Cleo", "90", "Bard", flag: "No"), "") + "\r\n");
        CollectionAssert.AreEqual(new RaidDumpRow[]
        {
            new(1, "Aria", 125, "Cleric", "Group Leader"), new(1, "Borin", 124, "Shadow Knight", "Raid Leader"),
            new(0, "Cleo", 90, "Bard", "")
        }, rows);
    }

    [TestMethod]
    [DataRow("1\tAria\t125\tCleric\t\t\t\tYes", "nine tab-separated")]
    [DataRow("1\tAria\t125\tCleric\t\t\t\tYes\tsecret", "nine tab-separated")]
    [DataRow("13\tAria\t125\tCleric\t\t\t\tYes\t", "group number")]
    [DataRow("-1\tAria\t125\tCleric\t\t\t\tYes\t", "group number")]
    [DataRow("1\tAr1a\t125\tCleric\t\t\t\tYes\t", "character name")]
    [DataRow("1\tAria Borin\t125\tCleric\t\t\t\tYes\t", "character name")]
    [DataRow("1\tAria\t0\tCleric\t\t\t\tYes\t", "no level")]
    [DataRow("1\tAria\t125\tPirate\t\t\t\tYes\t", "EverQuest class")]
    [DataRow("1\tAria\t125\tCleric\tLeader #1\t\t\tYes\t", "unknown rank")]
    [DataRow("1\tAria\t125\tCleric\t\thttp://x\t\tYes\t", "isn't a raid dump row")]
    [DataRow("1\tAria\t125\tCleric\t\t\t\tYes\t\n1\taria\t125\tCleric\t\t\t\tYes\t", "listed twice")]
    [DataRow("", "no raid dump rows")]
    public void AnythingElseIsRefusedSayingWhy(string text, string why)
    {
        var error = Assert.ThrowsExactly<FormatException>(() => RaidDumps.Read(text));
        StringAssert.Contains(error.Message, why);
    }

    [TestMethod]
    public void GroupsOfMoreThanSixAndHugeFilesAreRefused()
    {
        var seven = string.Join("\n", "ABCDEFG".Select(c => Row("2", "Bob" + char.ToLowerInvariant(c))));
        StringAssert.Contains(Assert.ThrowsExactly<FormatException>(() => RaidDumps.Read(seven)).Message, "more than 6");
        var many = string.Join("\n", Enumerable.Range(0, 73).Select(i => Row("0", "Bob" + new string((char)('a' + i / 26), 1) + (char)('a' + i % 26))));
        StringAssert.Contains(Assert.ThrowsExactly<FormatException>(() => RaidDumps.Read(many)).Message, "at most 72");
        Assert.ThrowsExactly<FormatException>(() => RaidDumps.Read(new string('x', RaidDumps.MaxBytes + 1)));
    }

    [TestMethod]
    public void TheGamesFileNameGivesTheServerAndWhenTheDumpWasMade()
    {
        Assert.AreEqual(("teek", new DateTime(2026, 12, 30, 16, 3, 29)), RaidDumps.FileName("RaidRoster_teek-20261230-160329.txt"));
        Assert.AreEqual(("teek", new DateTime(2026, 12, 30, 16, 3, 29)), RaidDumps.FileName(@"C:\EQ\RaidRoster_Teek-20261230-160329 (1).txt"));
        Assert.AreEqual("RaidRoster_teek-20261230-160329.txt", RaidDumps.GameName("RaidRoster_Teek-20261230-160329 (1).txt"));
        Assert.IsNull(RaidDumps.FileName("roster.txt"));
        Assert.IsNull(RaidDumps.FileName("RaidRoster_teek-20261330-160329.txt"));
        Assert.IsNull(RaidDumps.GameName(null));
    }

    private static Raid Raid(params string[] lines) =>
        new("teek", "Aria", Start, Start.AddHours(2), [],
            new([new("Aria", 0, 9, "")],
            [
                .. new[] { "Borin", "Cleo", "Dara" }.Select(n => Line(0, $"{n} joined the raid.")),
                .. lines.Select((l, i) => Line(60 * (i + 1), l))
            ]),
            [new("Aria", Start, "You have entered The Grounds.", EventKind.Zone)]);

    private static UnionEvent Line(int second, string action)
    {
        var e = EqParser.Parse(Start.AddSeconds(second), second + 1, "Aria", action) ?? throw new ArgumentException(action);
        return new(e.Time, [new("Aria", e)], false);
    }

    private static readonly RaidDumpRow[] Ours = [new(1, "Aria", 125, "Cleric", ""), new(1, "Borin", 125, "Bard", ""), new(2, "Cleo", 125, "Rogue", "")];

    [TestMethod]
    public void ADumpIsPlacedByItsLogNoteElseItsTimeZoneElseTheRaidsClock()
    {
        // Aria's note at 16:01:00 on the raid's clock names a dump her own clock made at 17:00:58.
        var raid = Raid("Outputfile Complete: RaidRoster_teek-20261217-170058.txt");
        var placed = RaidDumps.Place(raid,
        [
            new("noted", "RaidRoster_teek-20261217-170058 (2).txt", new(2026, 12, 17, 17, 0, 58), -300, RaidDumps.FromName, Ours),
            new("zoned", null, new(2026, 12, 17, 17, 30, 0), -300, RaidDumps.FromAsked, Ours),
            new("clocked", null, new(2026, 12, 17, 16, 40, 0), null, RaidDumps.FromModified, Ours),
            new("late", null, new(2026, 12, 17, 20, 0, 1), null, RaidDumps.FromAsked, Ours),
            new("strangers", null, new(2026, 12, 17, 16, 50, 0), null, RaidDumps.FromAsked,
                [new(1, "Aria", 125, "Cleric", ""), new(1, "Xan", 125, "Bard", ""), new(2, "Yul", 125, "Rogue", "")])
        ], -360);
        var shown = placed.Select(p => $"{p.Dump.Id} {p.Time:HH:mm:ss} {p.How} {p.Dumper} {p.Matched} {p.Problem is not null}").ToArray();
        CollectionAssert.AreEqual(new[]
        {
            "noted 16:01:00 log Aria 3 False", "zoned 16:30:00 zone  3 False", "clocked 16:40:00 clock  3 False",
            "strangers 16:50:00 clock  1 True", "late 20:00:01 clock  3 True"
        }, shown);
        StringAssert.Contains(placed.Single(p => p.Dump.Id == "strangers").Problem, "Only 1 of its 3");
        StringAssert.Contains(placed.Single(p => p.Dump.Id == "late").Problem, "outside the raid");
    }

    [TestMethod]
    public void ARenamedDumpIsPinnedByANoteWithinSecondsOfItsTime()
    {
        var raid = Raid("Outputfile Complete: RaidRoster_teek-20261217-170058.txt");
        var placed = RaidDumps.Place(raid,
            [new("renamed", "roster.txt", new(2026, 12, 17, 17, 1, 1), null, RaidDumps.FromModified, Ours)], null).Single();
        Assert.AreEqual(("log", Start.AddMinutes(1)), (placed.How, placed.Time));
        var far = RaidDumps.Place(raid,
            [new("renamed", "roster.txt", new(2026, 12, 17, 17, 1, 30), null, RaidDumps.FromModified, Ours)], null).Single();
        Assert.AreEqual("clock", far.How);
    }

    [TestMethod]
    public void ADumpFromAnotherServerIsntUsed()
    {
        var placed = RaidDumps.Place(Raid(), [new("other", "RaidRoster_bertox-20261217-163000.txt", Start.AddMinutes(30), null,
            RaidDumps.FromName, Ours)], null).Single();
        StringAssert.Contains(placed.Problem, "from the bertox server");
    }

    [TestMethod]
    public void AnAddedDumpTakesItsTimeFromItsNameElseTheTimeGivenAndTheSameDumpHasTheSameId()
    {
        var text = string.Join("\n", Row("1", "Aria"), Row("1", "Borin", type: "Bard"), Row("2", "Cleo", type: "Rogue"));
        var named = RaidDumps.Make(text, "RaidRoster_Teek-20261217-170058 (1).txt", null, RaidDumps.FromName, -300);
        Assert.AreEqual(("RaidRoster_teek-20261217-170058.txt", new DateTime(2026, 12, 17, 17, 0, 58), -300, 3),
            (named.FileName, named.Stamp, named.UtcOffset, named.Rows.Length));
        Assert.AreEqual(22, named.Id.Length);
        Assert.AreEqual(named.Id, RaidDumps.Make(text.Replace("\n", "\r\n"), "RaidRoster_teek-20261217-170058.txt", null,
            RaidDumps.FromName, null).Id);
        var renamed = RaidDumps.Make(text, "roster.txt", new DateTime(2026, 12, 17, 17, 0, 58, 700), RaidDumps.FromModified, null);
        Assert.IsNull(renamed.FileName);
        Assert.AreEqual((new DateTime(2026, 12, 17, 17, 0, 58), named.Id), (renamed.Stamp, renamed.Id));
        Assert.AreNotEqual(named.Id, RaidDumps.Make(text.Replace("Cleo", "Dara"), "roster.txt", new DateTime(2026, 12, 17, 17, 0, 58),
            RaidDumps.FromAsked, null).Id);
        Assert.AreNotEqual(named.Id, RaidDumps.Make(text, null, new DateTime(2026, 12, 17, 17, 0, 59), RaidDumps.FromAsked, null).Id);
        StringAssert.Contains(Assert.ThrowsExactly<FormatException>(() => RaidDumps.Make(text, "roster.txt", null, RaidDumps.FromName, null))
            .Message, "doesn't say when");
        StringAssert.Contains(Assert.ThrowsExactly<FormatException>(() => RaidDumps.Make(text, null, null, RaidDumps.FromAsked, null))
            .Message, "When was");
        Assert.ThrowsExactly<FormatException>(() => RaidDumps.Make(text, null, Start, "guessed", null));
        Assert.ThrowsExactly<FormatException>(() => RaidDumps.Make(text, null, Start, RaidDumps.FromAsked, 15 * 60));
    }
}
