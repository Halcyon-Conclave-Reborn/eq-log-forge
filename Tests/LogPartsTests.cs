using System.Globalization;
using System.IO.Compression;

namespace Forge.Tests;

// One character's log split across files: a log archiver's parts, copies, and where a file cuts a raid short.
[TestClass]
public sealed class LogPartsTests
{
    private readonly string folder = Directory.CreateTempSubdirectory("forge-parts-").FullName;
    private static readonly DateTime Start = new(2026, 12, 27, 19, 0, 0);
    private const string Hit = "You hit a giant for 505 points of damage.";
    private const string Join = "You have joined the raid.";
    private const string Welcome = "Welcome to EverQuest!";
    private const string Invite = "Bob invites you to join a raid.  Would you like to join?  If you have a mercenary, it will automatically be suspended.";

    [TestCleanup]
    public void Clean() => Directory.Delete(folder, true);

    private static string Line(DateTime from, int seconds, string action) =>
        from.AddSeconds(seconds).ToString("[ddd MMM dd HH:mm:ss yyyy] ", CultureInfo.InvariantCulture) + action;

    private static string[] Lines(DateTime from, IEnumerable<(int Seconds, string Action)> rows) =>
        [.. rows.Select(r => Line(from, r.Seconds, r.Action))];

    // Writes a log as EverQuest does (CRLF), gzipped when its name ends in .gz, in a zip when zip names the archive.
    private string Write(string name, string[] lines, string? zip = null)
    {
        var path = Path.Combine(folder, zip ?? name);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var text = LogReader.LegacyEncoding.GetBytes(string.Concat(lines.Select(l => l + "\r\n")));
        if (zip != null)
        {
            using var archive = ZipFile.Open(path, ZipArchiveMode.Create);
            using var entry = archive.CreateEntry(name).Open();
            entry.Write(text);
        }
        else if (name.EndsWith(".gz", StringComparison.OrdinalIgnoreCase))
        {
            using var gzip = new GZipStream(File.Create(path), CompressionLevel.Optimal);
            gzip.Write(text);
        }
        else File.WriteAllBytes(path, text);
        return path;
    }

    private LogSource Source(string name, string[] lines, string? zip = null) =>
        LogReader.Discover([Write(name, lines, zip)]).Single();

    private byte[] Zip(ClipPart part, string name) => File.ReadAllBytes(RaidClip.Save([part], Path.Combine(folder, name)).Path);

    // Thirty minutes of a raid, a crash, logging back in (where EQLogParser's log archiving moves the log away) and
    // being invited back, with the same hit twice in one second on each side of the login, and chat on both sides, so
    // each part reads as a raw log (BlockEvidence).
    private static (int, string)[] Raid() =>
    [
        (-1200, "You have entered Plane of Hate."), (-900, "Bob tells you, 'ready?'"), (-5, Invite), (0, Join), (10, Hit),
        (10, Hit), (20, "a giant says, 'You will all die, mortals!'"), (30, "Bob hits a giant for 77 points of damage."),
        (1800, Hit), (1800, Hit), (1895, "You are not currently assigned to an adventure."), (1898, "Autojoining channels..."),
        (1900, Welcome), (1902, "You have entered Plane of Hate."), (2100, Invite), (2105, "Bob tells you, 'wb'"),
        (2110, Join), (2120, Hit), (2120, Hit),
        (3600, "You hit a giant for 900 points of damage."), (4000, "Bob tells you, 'gg'")
    ];

    [TestMethod]
    public void ALogSplitAtALoginIsClippedAndFoundAsTheWholeLog()
    {
        var rows = Raid();
        var login = Array.FindIndex(rows, r => r.Item2 == Welcome) + 1;
        var whole = Source("eqlog_Aria_teek.txt", Lines(Start, rows));
        var current = Source(Path.Combine("split", "eqlog_Aria_teek.txt"), Lines(Start, rows[login..]));
        // EQLogParser's archive name, gzipped as it is by default.
        var archived = Source(Path.Combine("split", "eqlog_Aria_teek_202612271931_40123.txt.gz"), Lines(Start, rows[..login]));
        Assert.AreEqual(("Aria", "teek"), (archived.Character, archived.Server));
        Assert.AreEqual(LogParts.Key(whole), LogParts.Key(archived));

        var expected = RaidClip.Collect(whole, Start, Start.AddHours(1));
        foreach (var parts in new[] { new[] { current, archived }, [archived, current] })
        {
            var clip = RaidClip.Collect(parts, Start, Start.AddHours(1));
            Assert.AreEqual((expected.Kept, expected.Combat, expected.Scanned), (clip.Kept, clip.Combat, clip.Scanned));
            CollectionAssert.AreEqual(Zip(expected, "whole"), Zip(clip, "split"));
            CollectionAssert.AreEqual(parts, clip.Sources.ToArray());
        }
        StringAssert.Contains(LogReader.LegacyEncoding.GetString(expected.Text), $"{Line(Start, 10, Hit)}\r\n{Line(Start, 10, Hit)}\r\n");

        var sessions = SessionFinder.Find([current, archived], out var extent);
        CollectionAssert.AreEqual(SessionFinder.Find(whole).ToArray(), sessions.ToArray());
        Assert.AreEqual(new LogExtent(LogReader.Span(whole)!, false), extent);
    }

    [TestMethod]
    public void CopiesAndOverlappingPartsAddNoLines()
    {
        var rows = Raid();
        var whole = Source("eqlog_Aria_teek.txt", Lines(Start, rows));
        var expected = Zip(RaidClip.Collect(whole, Start, Start.AddHours(1)), "whole");
        // An older copy (in a zip), the same log again, and a part that starts before the older copy ends.
        var older = Source("eqlog_Aria_teek.txt", Lines(Start, rows[..10]), Path.Combine("old", "logs.zip"));
        var again = Source(Path.Combine("copy", "eqlog_Aria_teek.txt"), Lines(Start, rows));
        var rest = Source("eqlog_Aria_teek_202612271920_00000.txt", Lines(Start, rows[6..]));

        var clip = RaidClip.Collect([older, rest, whole, again], Start, Start.AddHours(1));

        CollectionAssert.AreEqual(expected, Zip(clip, "parts"));
        Assert.AreEqual(RaidClip.Collect(whole, Start, Start.AddHours(1)).Scanned, clip.Scanned);
        Assert.ThrowsExactly<ArgumentException>(() =>
            RaidClip.Collect([whole, Source("eqlog_Bob_teek.txt", Lines(Start, rows))], Start, Start.AddHours(1)));
    }

    [TestMethod]
    public void FilesAreOneLogWhenTheirNamesSayTheSameCharacterAndServer()
    {
        string[] lines = [Line(Start, 0, Hit)];
        var keys = new[]
        {
            Source("eqlog_Aria_teek.txt", lines), Source("eqlog_aria_TEEK_202612271931_40123.txt.gz", lines),
            Source("eqlog_Aria_teek_202612271931_40123.txt", lines, "archive.zip"), Source("eqlog_Aria_tunare.txt", lines),
            Source("eqlog_Bob_teek.txt", lines), LogReader.DiscoverForImport([Write("raid.txt", lines)]).Single()
        }.Select(LogParts.Key).ToArray();
        CollectionAssert.AreEqual(new[] { "aria|teek", "aria|teek", "aria|teek", "aria|tunare", "bob|teek", null }, keys);
    }

    [TestMethod]
    public void CopiesOfOneLogAreToldFromItsOtherParts()
    {
        // More than the 64 KB compared at each end.
        var rows = Enumerable.Range(0, 3000).Select(i => (i, $"You hit a giant for {i} points of damage.")).ToArray();
        var log = Source("eqlog_Aria_teek.txt", Lines(Start, rows));
        var same = Source(Path.Combine("b", "eqlog_Aria_teek.txt"), Lines(Start, rows));
        var older = Source(Path.Combine("c", "eqlog_Aria_teek.txt"), Lines(Start, rows[..2000]));
        var gzipped = Source("eqlog_Aria_teek_202612271931_40123.txt.gz", Lines(Start, rows[..2000]));
        var zipped = Source("eqlog_Aria_teek.txt", Lines(Start, rows), "logs.zip");
        var later = Source("eqlog_Aria_teek_202612280000_00000.txt", Lines(Start, rows[2000..]));
        // The same start, but written on after the two parted (another computer with a copy of the log).
        var parted = Source(Path.Combine("d", "eqlog_Aria_teek.txt"), Lines(Start, [.. rows[..2000], .. rows[2001..]]));
        var empty = Source(Path.Combine("e", "eqlog_Aria_teek.txt"), []);

        Assert.AreEqual(LogCopy.Same, LogParts.Compare(log, same));
        Assert.AreEqual(LogCopy.Contains, LogParts.Compare(log, older));
        Assert.AreEqual(LogCopy.Within, LogParts.Compare(older, log));
        Assert.AreEqual(LogCopy.Contains, LogParts.Compare(log, gzipped));
        Assert.AreEqual(LogCopy.Same, LogParts.Compare(zipped, log));
        Assert.AreEqual(LogCopy.Within, LogParts.Compare(gzipped, zipped));
        Assert.AreEqual(LogCopy.Different, LogParts.Compare(log, later));
        Assert.AreEqual(LogCopy.Different, LogParts.Compare(log, parted));
        Assert.AreEqual(LogCopy.Different, LogParts.Compare(log, empty));
    }

    // The raid page's raid ran 15:51 to 18:21; the raider's clock runs three hours ahead. rows: seconds after 18:51 on it.
    private static readonly DateTime PageStart = new(2026, 12, 30, 15, 51, 0);
    private static readonly DateTime Evening = PageStart.AddHours(3);

    private LogCut? Cut(string name, params (int Seconds, string Action)[] rows) => Cut([(name, rows)]);

    // A log in several files, rows in each.
    private LogCut? Cut(params (string Name, (int Seconds, string Action)[] Rows)[] files)
    {
        var sessions = SessionFinder.Find([.. files.Select(f => Source(f.Name, Lines(Evening, f.Rows)))], out var extent);
        var match = RaidWindowMatch.Find(sessions, PageStart, PageStart.AddMinutes(150), hours: -3);
        Assert.IsNotNull(match, files[0].Name);
        return LogCut.Find(match.Session, extent, Evening, Evening.AddMinutes(150));
    }

    // A hit every five minutes from `from` through `to`.
    private static (int, string)[] Fight(int from, int to) =>
        [.. Enumerable.Range(0, (to - from) / 300 + 1).Select(i => (from + i * 300, Hit))];

    // Camping out from `at`: thirty seconds counted down, then the game logs out.
    private static (int, string)[] Camp(int at) =>
    [
        (at, "It will take you about 30 seconds to prepare your camp."),
        .. Enumerable.Range(1, 5).Select(i => (at + i * 5, $"It will take about {30 - i * 5} more seconds to prepare your camp."))
    ];

    [TestMethod]
    public void ALogThatEndsOrBeginsInsideTheRaidIsCutThere()
    {
        // Ending at a relog half an hour in, as a log archiver leaves the file it moved away.
        Assert.AreEqual(new LogCut(null, Evening.AddSeconds(1798)),
            Cut("eqlog_Aria_teek.txt", [(0, Invite), (60, Join), .. Fight(120, 1790), (1798, Welcome)]));
        // Beginning 35 minutes in, at a zone change, still in the raid.
        Assert.AreEqual(new LogCut(Evening.AddSeconds(2100), null),
            Cut("eqlog_Aria_teek_1.txt", [(2100, "You have entered Plane of Hate."), .. Fight(2130, 8930)]));
        // Beginning at a login, invited back a few minutes later: the same raid, rejoined after a relog.
        Assert.AreEqual(new LogCut(Evening.AddSeconds(2100), null),
            Cut("eqlog_Aria_teek_2.txt", [(2100, Welcome), (2300, Invite), (2320, Join), .. Fight(2330, 8930)]));
        // Both, in a file that holds only the middle of the raid.
        Assert.AreEqual(new LogCut(Evening.AddSeconds(2100), Evening.AddSeconds(5430)),
            Cut("eqlog_Aria_teek_3.txt", [(2100, "You have entered Plane of Hate."), .. Fight(2130, 5430)]));
        // Camped half an hour in and logged straight back in, where a log archiver moves the file away.
        Assert.AreEqual(new LogCut(null, Evening.AddSeconds(1798)),
            Cut("eqlog_Aria_teek_4.txt", [(0, Invite), (60, Join), .. Fight(120, 1620), .. Camp(1700),
                (1790, "You are not currently assigned to an adventure."), (1798, Welcome)]));
        // Started camping, then went on fighting to where the file ends.
        Assert.AreEqual(new LogCut(null, Evening.AddSeconds(1790)),
            Cut("eqlog_Aria_teek_5.txt", [(0, Invite), (60, Join), .. Fight(120, 1620), .. Camp(1700)[..3],
                (1712, "You abandon your preparations to camp."), (1790, Hit)]));
        // Camped, then played on from another computer, whose file ends an hour early: the later file says how the log ends.
        Assert.AreEqual(new LogCut(null, Evening.AddSeconds(5430)),
            Cut(("eqlog_Aria_teek_6.txt", [(0, Invite), (60, Join), .. Fight(120, 1620), .. Camp(1700)]),
                (Path.Combine("other", "eqlog_Aria_teek_6.txt"),
                    [(1900, Welcome), (1950, Invite), (1960, Join), .. Fight(2130, 5430)])));
    }

    [TestMethod]
    public void JoiningLateOrLeavingEarlyIsNoCut()
    {
        // The whole raid.
        Assert.IsNull(Cut("eqlog_Aria_teek.txt", [(-60, Invite), (0, Join), .. Fight(120, 8930)]));
        // Left the raid an hour early, and logged off.
        Assert.IsNull(Cut("eqlog_Aria_teek_1.txt", [(0, Join), .. Fight(120, 5220), (5460, "You have left the raid."),
            (5500, "It will take you about 30 seconds to prepare your camp.")]));
        // Played on elsewhere after the raid ended for them.
        Assert.IsNull(Cut("eqlog_Aria_teek_2.txt", [(0, Join), .. Fight(120, 5220), (12000, "You have entered The Bazaar.")]));
        // Logged in and joined the raid well after it began, in a log that starts there.
        Assert.IsNull(Cut("eqlog_Aria_teek_3.txt", [(2100, Welcome), (3100, Invite), (3180, Join), .. Fight(3200, 8900)]));
        // A log that begins well before the raid.
        Assert.IsNull(Cut("eqlog_Aria_teek_4.txt", [(-7200, Hit), (2700, Invite), (2760, Join), .. Fight(2800, 8900)]));
        // Camped out an hour early without leaving the raid, which writes no leave line; a tell came in as it logged out.
        Assert.IsNull(Cut("eqlog_Aria_teek_5.txt",
            [(0, Join), .. Fight(120, 5220), .. Camp(5500), (5570, "Bob tells you, 'gn'")]));
        // The same after a relog half an hour in, where a log archiver moved the file away and started a new one.
        Assert.IsNull(Cut(("eqlog_Aria_teek_6.txt", [(0, Invite), (60, Join), .. Fight(120, 1620), (1798, Welcome)]),
            ("eqlog_Aria_teek_6_202612301921_04123.txt", [(1800, "You have entered Plane of Hate."), (1830, Invite),
                (1840, Join), .. Fight(1900, 5200), .. Camp(5500)])));
    }
}