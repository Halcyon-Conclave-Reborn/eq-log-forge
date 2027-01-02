using System.Globalization;

namespace Forge.Tests;

// The caster's own "spell did not take hold" lines: parsed, kept in clips, and in Raid.BlockedBuffs, never in the master log.
[TestClass]
public sealed class BlockedBuffsTests
{
    private readonly string folder = Directory.CreateTempSubdirectory("forge-blocks-").FullName;
    private static readonly DateTime Start = new(2026, 12, 27, 19, 0, 0);
    private const string Mammoth = "Mammoth's Force Rk. III";

    [TestCleanup]
    public void Clean() => Directory.Delete(folder, true);

    private static string Line(int seconds, string action) =>
        Start.AddSeconds(seconds).ToString("[ddd MMM dd HH:mm:ss yyyy] ", CultureInfo.InvariantCulture) + action;

    private LogSource Write(string name, params string[] lines)
    {
        var path = Path.Combine(folder, name);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllLines(path, lines);
        return LogReader.Discover([path]).Single();
    }

    [TestMethod]
    [DataRow("Your Mammoth's Force Rk. III spell did not take hold on Nova. (Blocked by Arcane Distillect Effect.)",
        "Mammoth's Force Rk. III", "Nova", "Arcane Distillect Effect")]
    // The caster's own line names no one: a group spell's for the caster, or a self-only spell's.
    [DataRow("Your Shield of Dreams Rk. II spell did not take hold. (Blocked by Exigent Focusing.)",
        "Shield of Dreams Rk. II", "Aria", "Exigent Focusing")]
    [DataRow("Your Heart of Skyfire II spell did not take hold.", "Heart of Skyfire II", "Aria", "")]
    // A pet is itself, never its owner.
    [DataRow("Your Theft of Essence VI spell did not take hold on Aria`s warder. (Blocked by Auspice of the Hunter XII.)",
        "Theft of Essence VI", "Aria`s warder", "Auspice of the Hunter XII")]
    [DataRow("Your Malosinise spell did not take hold on a gnoll. (Blocked by Malosinatia Rk. II.)", "Malosinise", "a gnoll",
        "Malosinatia Rk. II")]
    public void ACastersBlockedSpellIsItsOwnLocalEvent(string action, string spell, string target, string by)
    {
        var e = EqParser.Parse(Start, 1, "Aria", action);

        Assert.IsNotNull(e);
        Assert.AreEqual((EventKind.Blocked, "Aria", target, spell, by), (e.Kind, e.Actor, e.Target, e.Spell, e.BlockedBy));
        Assert.IsTrue(e.Local);
        Assert.IsFalse(e.Exportable);
    }

    [TestMethod]
    [DataRow("Bob's Mammoth's Force spell did not take hold on Nova.")]
    [DataRow("Bob tells you, 'Your Mammoth's Force spell did not take hold on Nova.'")]
    [DataRow("Your Mammoth's Force spell did not take hold on Nova. secret")]
    public void OnlyTheGamesOwnLineIsABlock(string action) =>
        Assert.AreNotEqual(EventKind.Blocked, EqParser.Parse(Start, 1, "Aria", action)?.Kind);

    // Aria's clock is the reference; Borin's runs 3 s ahead and Calen's log holds nothing but combat. Aria and Borin chat.
    [TestMethod]
    public void BlocksReachTheRaidOnTheReferenceClockButNeverTheMasterLogOrStatus()
    {
        int[] hits = [505, 537, 502, 611];
        var aria = Write("eqlog_Aria_teek.txt", [.. hits.Select((h, i) => Line(i + 1, $"You hit a giant for {h} points of damage.")),
            Line(6, "Bob tells you, 'one'"), Line(7, "Bob tells you, 'two'"), Line(8, "Bob tells you, 'three'")]);
        var borin = Write("eqlog_Borin_teek.txt",
        [
            Line(-600, $"Your {Mammoth} spell did not take hold on Nova. (Blocked by Arcane Distillect Effect.)"),
            .. hits.Select((h, i) => Line(i + 4, $"Aria hits a giant for {h} points of damage.")),
            Line(13, $"Your {Mammoth} spell did not take hold on Nova. (Blocked by Arcane Distillect Effect.)"),
            Line(13, $"Your {Mammoth} spell did not take hold. (Blocked by Form of the Hunter.)"),
            Line(400, $"Your {Mammoth} spell did not take hold on Nova. (Blocked by Arcane Distillect Effect.)"),
            Line(20, "Aria tells you, 'one'"), Line(21, "Aria tells you, 'two'"), Line(22, "Aria tells you, 'three'")
        ]);
        var calen = Write("eqlog_Calen_teek.txt", [.. hits.Select((h, i) => Line(i + 1, $"Aria hits a giant for {h} points of damage."))]);

        var raid = Raid.Build([aria, borin, calen], "Aria", Start, Start.AddMinutes(2));

        CollectionAssert.AreEqual(new[]
        {
            new BlockedBuff(Start.AddSeconds(10), "Borin", Mammoth, "Nova", "Arcane Distillect Effect"),
            new BlockedBuff(Start.AddSeconds(10), "Borin", Mammoth, "Borin", "Form of the Hunter")
        }, raid.BlockedBuffs.Select(b => b with { Text = "" }).ToArray());
        Assert.AreEqual($"Your {Mammoth} spell did not take hold on Nova. (Blocked by Arcane Distillect Effect.)",
            raid.BlockedBuffs[0].Text);
        // A raw log keeps them whether or not it has one; a log of nothing but combat can't tell, so it's "not recorded".
        Assert.IsTrue(raid.RecordsBlocks("Aria") && raid.RecordsBlocks("borin"));
        Assert.IsTrue(raid.RecordsBlocks("borin", Start, Start.AddMinutes(2)));
        Assert.IsFalse(raid.RecordsBlocks("Calen"));
        Assert.IsFalse(raid.RecordsBlocks("Calen", Start, Start.AddMinutes(2)));
        Assert.IsEmpty(raid.BlocksNotRecorded);
        Assert.IsEmpty(raid.Boundaries);
        var master = Path.Combine(folder, raid.FileName);
        raid.Export(master, false);
        Assert.IsFalse(File.ReadAllLines(master).Any(line => line.Contains("take hold")));
    }

    [TestMethod]
    public void AClipKeepsBlocksAndSaysSoAndAnOlderClipIsNotRecorded()
    {
        string block = Line(5, $"Your {Mammoth} spell did not take hold on Nova. (Blocked by Arcane Distillect Effect.)");
        string[] combat = [Line(0, "You have joined the raid."), Line(2, "You hit a giant for 505 points of damage."), block,
            Line(9, "You hit a giant for 537 points of damage.")];
        string[] chat =
            [Line(3, "Bob tells you, 'secret'"), Line(4, "Bob tells you, 'more'"), Line(6, "Bob tells you, 'bye'")];
        var raw = Write("eqlog_Aria_teek.txt", [.. combat.Concat(chat).OrderBy(l => l[..26])]);

        var part = RaidClip.Collect(raw, Start, Start.AddMinutes(1));

        Assert.IsTrue(part.KeepsBlocks);
        CollectionAssert.AreEqual(new[] { RaidClip.Header }.Concat(combat).ToArray(),
            LogReader.LegacyEncoding.GetString(part.Text).Split("\r\n", StringSplitOptions.RemoveEmptyEntries));
        // The server's filter keeps a new clip as it is, header and all, though it has no block and no chat.
        var clean = Write(Path.Combine("new", "eqlog_Aria_teek.txt"), [RaidClip.Header, .. combat.Where(l => l != block)]);
        var filtered = RaidClip.Filter(clean, "a.txt");
        Assert.IsTrue(filtered.KeepsBlocks);
        StringAssert.StartsWith(LogReader.LegacyEncoding.GetString(filtered.Text), RaidClip.Header + "\r\n");
        Assert.IsTrue(Raid.Build([clean], "Aria", Start, Start.AddMinutes(1)).RecordsBlocks("Aria"));
        // A clip made before has no header and no blocks: not recorded, never 0, and filtering it adds no header.
        var older = Write(Path.Combine("old", "eqlog_Aria_teek.txt"), [.. combat.Where(l => l != block)]);
        var refiltered = RaidClip.Filter(older, "a.txt");
        Assert.IsFalse(refiltered.KeepsBlocks);
        Assert.IsFalse(LogReader.LegacyEncoding.GetString(refiltered.Text).Contains(RaidClip.Header));
        var raid = Raid.Build([older], "Aria", Start, Start.AddMinutes(1));
        Assert.IsFalse(raid.RecordsBlocks("Aria"));
        Assert.IsEmpty(raid.BlockedBuffs);
        // A later version's header counts too; an unknown line first does not.
        Assert.IsTrue(RaidClip.IsHeader("EQ Log Forge clip, version 3"));
        Assert.IsFalse(RaidClip.IsHeader("EQ Log Forge clip, version 1"));
    }

    [TestMethod]
    public void OneLogInSeveralFilesIsJudgedAsTheWholeLog()
    {
        // Neither file alone has enough lines a clip would leave out to tell; together they do.
        var first = Write("eqlog_Aria_teek.txt", Line(0, "You have joined the raid."), Line(1, "Bob tells you, 'a'"),
            Line(2, "Bob tells you, 'b'"), Line(4, "You hit a giant for 505 points of damage."));
        var later = Write(Path.Combine("later", "eqlog_Aria_teek.txt"), Line(30, "You hit a giant for 537 points of damage."),
            Line(31, "Bob tells you, 'c'"), Line(32, "You hit a giant for 502 points of damage."));

        Assert.IsFalse(RaidClip.Collect(first, Start, Start.AddMinutes(1)).KeepsBlocks);
        Assert.IsFalse(RaidClip.Collect(later, Start, Start.AddMinutes(1)).KeepsBlocks);
        Assert.IsTrue(RaidClip.Collect([first, later], Start, Start.AddMinutes(1)).KeepsBlocks);
        Assert.IsFalse(Raid.Build([first], "Aria", Start, Start.AddMinutes(1)).RecordsBlocks("Aria"));
        var raid = Raid.Build([first, later], "Aria", Start, Start.AddMinutes(1));
        Assert.IsTrue(raid.RecordsBlocks("Aria") && raid.RecordsBlocks("Aria", Start, Start.AddMinutes(1)));
        Assert.IsEmpty(raid.BlocksNotRecorded);
    }

    // Aria's raw log is the reference; Borin's clock runs 3 s ahead. Borin sent an older clip of the raid's first two
    // minutes and, of its tenth minute on, a newer clip or the raw log: each file is judged on its own, so the older
    // clip's minutes are not recorded, and the rest is.
    [TestMethod]
    public void AnOlderClipBesideANewerClipOrARawLogIsNotRecordedForItsOwnTimes()
    {
        string[] bob = [Line(300, "Bob tells you, 'a'"), Line(301, "Bob tells you, 'b'"), Line(302, "Bob tells you, 'c'")];
        var aria = Write("eqlog_Aria_teek.txt", [Line(1, "You hit a giant for 505 points of damage."),
            Line(2, "You hit a giant for 537 points of damage."), Line(3, "You hit a giant for 502 points of damage."),
            Line(601, "You hit a giant for 700 points of damage."), Line(602, "You hit a giant for 711 points of damage."),
            Line(603, "You hit a giant for 722 points of damage."), .. bob]);
        var older = Write(Path.Combine("old", "eqlog_Borin_teek.txt"), Line(4, "Aria hits a giant for 505 points of damage."),
            Line(5, "Aria hits a giant for 537 points of damage."), Line(6, "Aria hits a giant for 502 points of damage."),
            Line(60, "You hit a giant for 10 points of damage."), Line(120, "You hit a giant for 11 points of damage."));
        string[] later = [Line(604, "Aria hits a giant for 700 points of damage."),
            Line(605, "Aria hits a giant for 711 points of damage."), Line(606, "Aria hits a giant for 722 points of damage."),
            Line(610, $"Your {Mammoth} spell did not take hold on Nova. (Blocked by Arcane Distillect Effect.)")];
        var newer = Write(Path.Combine("new", "eqlog_Borin_teek.txt"), [RaidClip.Header, .. later]);
        var raw = Write("eqlog_Borin_teek.txt", [.. later, Line(611, "Aria tells you, 'a'"), Line(612, "Aria tells you, 'b'"),
            Line(613, "Aria tells you, 'c'")]);

        foreach (var rest in new[] { newer, raw })
        {
            var raid = Raid.Build([aria, older, rest], "Aria", Start, Start.AddMinutes(15));

            Assert.IsTrue(raid.RecordsBlocks("borin"));
            Assert.HasCount(1, raid.BlockedBuffs);
            CollectionAssert.AreEqual(new[] { new FileSpan(Start.AddSeconds(1), Start.AddSeconds(117)) },
                raid.BlocksNotRecorded["borin"].ToArray());
            Assert.IsFalse(raid.RecordsBlocks("Borin", Start, Start.AddMinutes(1)));
            Assert.IsFalse(raid.RecordsBlocks("Borin", Start.AddSeconds(117), Start.AddMinutes(15)));
            Assert.IsTrue(raid.RecordsBlocks("Borin", Start.AddSeconds(118), Start.AddMinutes(15)));
            Assert.IsTrue(raid.RecordsBlocks("Aria", Start, Start.AddMinutes(15)));
        }
        // The older clip of the raw log's own times adds nothing it doesn't keep.
        var copy = Write(Path.Combine("copy", "eqlog_Borin_teek.txt"), later);
        var whole = Raid.Build([aria, copy, raw], "Aria", Start, Start.AddMinutes(15));
        Assert.IsTrue(whole.RecordsBlocks("Borin", Start, Start.AddMinutes(15)));
        Assert.IsEmpty(whole.BlocksNotRecorded);
    }

    // A clip of an older clip and a raw log of other times would have blocks for only the raw log's: it says it keeps
    // none, and the server's filter doesn't add the header for the block it holds. With the raw log it came from, it does.
    [TestMethod]
    public void AClipOfAnOlderClipAndARawLogSaysItKeepsBlocksOnlyWhenTheRawLogCoversIt()
    {
        string block = Line(610, $"Your {Mammoth} spell did not take hold on Nova. (Blocked by Arcane Distillect Effect.)");
        string[] fighting =
            [Line(1, "You hit a giant for 505 points of damage."), Line(30, "You hit a giant for 537 points of damage.")];
        string[] rest = [Line(600, "You hit a giant for 700 points of damage."), block];
        var older = Write(Path.Combine("old", "eqlog_Aria_teek.txt"), fighting);
        var raw = Write("eqlog_Aria_teek.txt", [.. rest, Line(611, "Bob tells you, 'a'"), Line(612, "Bob tells you, 'b'"),
            Line(613, "Bob tells you, 'c'")]);

        var part = RaidClip.Collect([older, raw], Start, Start.AddMinutes(15));

        Assert.IsFalse(part.KeepsBlocks);
        var text = LogReader.LegacyEncoding.GetString(part.Text);
        CollectionAssert.AreEqual(fighting.Concat(rest).ToArray(), text.Split("\r\n", StringSplitOptions.RemoveEmptyEntries));
        var sent = Path.Combine(folder, "sent", "eqlog_Aria_teek.txt");
        Directory.CreateDirectory(Path.GetDirectoryName(sent)!);
        File.WriteAllBytes(sent, part.Text);
        var filtered = RaidClip.Filter(LogReader.Discover([sent]).Single(), "a.txt");
        Assert.IsFalse(filtered.KeepsBlocks);
        Assert.IsFalse(LogReader.LegacyEncoding.GetString(filtered.Text).Contains(RaidClip.Header));
        var raid = Raid.Build(LogReader.Discover([sent]), "Aria", Start, Start.AddMinutes(15));
        Assert.IsFalse(raid.RecordsBlocks("Aria"));
        Assert.HasCount(1, raid.BlockedBuffs);

        var source = Write(Path.Combine("source", "eqlog_Aria_teek.txt"), [.. fighting, Line(31, "Bob tells you, 'hi'"),
            Line(32, "Bob tells you, 'ho'"), Line(33, "Bob tells you, 'hey'"), .. rest]);
        var both = RaidClip.Collect([older, source], Start, Start.AddMinutes(15));
        Assert.IsTrue(both.KeepsBlocks);
        StringAssert.StartsWith(LogReader.LegacyEncoding.GetString(both.Text), RaidClip.Header + "\r\n");
    }

    [TestMethod]
    public void ABlockVetoesOnlyItsOwnApplication()
    {
        var blocks = new BuffBlocks(
        [
            new(Start.AddSeconds(10), "Borin", Mammoth, "Nova", "Arcane Distillect Effect"),
            new(Start.AddSeconds(10), "Borin", Mammoth, "", ""),
            new(Start.AddSeconds(40), "Calen", Mammoth, "Fennix", "Form of the Hunter")
        ]);
        DateTime cast = Start.AddSeconds(7), landed = Start.AddSeconds(8);

        Assert.AreEqual("Nova", blocks.Veto("Borin", Mammoth, "nova", cast, landed)?.Target);
        // Not another receiver, rank, caster or cast; a block tied to no one vetoes nothing.
        Assert.IsNull(blocks.Veto("Borin", Mammoth, "Fennix", cast, landed));
        Assert.IsNull(blocks.Veto("Borin", "Mammoth's Force Rk. II", "Nova", cast, landed));
        Assert.IsNull(blocks.Veto("Calen", Mammoth, "Nova", cast, landed));
        Assert.IsNull(blocks.Veto("Borin", Mammoth, "Nova", Start, Start.AddSeconds(6)));
        Assert.IsNull(blocks.Veto("Borin", Mammoth, "", cast, landed));
        // It is counted, though.
        Assert.HasCount(2, blocks.Between("Borin", Mammoth, cast, landed));
    }
}
