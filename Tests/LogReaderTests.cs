using System.IO.Compression;
using System.Text;

namespace Forge;

[TestClass]
public class LogReaderTests
{
    private readonly string folder = Path.GetFullPath($"reader-{Guid.NewGuid():N}");
    private static readonly DateTime Start = new(2026, 1, 5, 12, 0, 0);
    private const string Hit = "You hit a rat for 12 points of damage.";
    private const string Stamp = "[Mon Jan  5 12:00:00 2026] ";

    [TestInitialize]
    public void CreateFolder() => Directory.CreateDirectory(folder);

    [TestCleanup]
    public void RemoveFolder() => Directory.Delete(folder, recursive: true);

    [TestMethod]
    public void DiscoversTopLevelAndArchiveLogsWithoutExtracting()
    {
        var nested = Directory.CreateDirectory(Path.Combine(folder, "child")).FullName;
        File.WriteAllText(Path.Combine(nested, "eqlog_Bob_teek.txt"), "");
        File.WriteAllText(Path.Combine(folder, "eqlog_RaidMaster_teek.txt"), "");
        File.WriteAllText(Path.Combine(folder, "eqlog_Ada_teek_2026-01-05.LOG"), Stamp + Hit, Encoding.Unicode);
        var archive = Path.Combine(folder, "raid.zip");
        const string entry = "logs/eqlog_Bob_teek-20260105.txt";
        using (var zip = ZipFile.Open(archive, ZipArchiveMode.Create))
        {
            zip.CreateEntry("notes.txt");
            zip.CreateEntry("eqlog_Ada_teek.csv");
            zip.CreateEntry("eqlog_Raidmaster_teek.txt");
            using var writer = new StreamWriter(zip.CreateEntry(entry).Open(), Encoding.UTF8);
            writer.Write(Stamp + Hit);
        }

        var sources = LogReader.Discover([folder, archive]);
        Assert.AreEqual(2, sources.Count);
        Assert.AreEqual("Ada", sources.Single(s => s.Entry is null).Character);
        Assert.AreEqual(new LogSource(archive, entry, "Bob", "teek"), sources.Single(s => s.Entry != null));
        foreach (var source in sources)
            Assert.AreEqual(source.Character, LogReader.Read(source, Start, Start, default).Events.Single().Actor);
        Assert.IsFalse(Directory.Exists(Path.Combine(folder, "logs")));
    }

    [TestMethod]
    public void GzipKeepsExactInclusiveWindowAndOriginalLineNumbersDespiteMalformedRecords()
    {
        var path = Path.Combine(folder, "eqlog_Ada_teek.txt.gz");
        using (var writer = new StreamWriter(new GZipStream(File.Create(path), CompressionMode.Compress),
                   CodePagesEncodingProvider.Instance.GetEncoding(1252)!))
        {
            writer.WriteLine("[Mon Jan 05 11:59:59 2026] " + Hit);
            writer.WriteLine(Stamp + "You tell Bob, 'private café'");
            writer.WriteLine("[Mon Jan 05 12:00");
            writer.WriteLine(Stamp + new string('x', 80000) + Stamp + Hit);
            writer.WriteLine("[Mon Jan 05 12:00:01 2026] " + Hit);
            writer.WriteLine("[Mon Jan 05 12:00:02 2026] " + Hit);
            writer.Write(Stamp + Hit);
        }

        var source = LogReader.Discover([path]).Single();
        var events = LogReader.Read(source, Start, Start.AddSeconds(1), default).Events;
        Assert.AreEqual(2, events.Count);
        Assert.AreEqual(5, events[0].Line);
        Assert.AreEqual(7, events[1].Line);
        Assert.AreEqual(Start, events[1].Time);
    }

    [TestMethod]
    public void RenamedExcerptRequiresAssignmentAndPreservesSourceLinesAndFile()
    {
        var path = Path.Combine(folder, "Dec28_Raid.txt");
        var text = "partial first record\r\n" + Stamp + Hit;
        File.WriteAllText(path, text);
        File.WriteAllText(Path.Combine(folder, "notes.txt"), "not a combat log");
        File.WriteAllText(Path.Combine(folder, "eqlog_Raidmaster_teek.txt"), Stamp + Hit);
        var candidate = LogReader.DiscoverForImport([folder, path]).Single();
        Assert.IsTrue(candidate.NeedsIdentity);
        Assert.ThrowsExactly<ArgumentException>(() => Raid.Build([candidate], "", Start, Start));
        var source = candidate.Identify("  quillon ", " Teek ");
        Assert.IsTrue(source.SameFile(candidate));
        Assert.AreEqual("Dec28_Raid.txt", source.Label);
        var raid = Raid.Build([source], "Quillon", Start, Start);
        Assert.AreEqual("teek", raid.Server);
        var observation = raid.Result.Events.Single().Representative;
        Assert.AreEqual("Quillon", observation.Actor);
        Assert.AreEqual(2, observation.Line);
        Assert.AreEqual(text, File.ReadAllText(path));
    }

    [TestMethod]
    public void RenamedArchiveMembersStayDistinctAndStandardNamesStillLoadAutomatically()
    {
        var archive = Path.Combine(folder, "raid.zip");
        using (var zip = ZipFile.Open(archive, ZipArchiveMode.Create))
        {
            foreach (var name in new[] { "one/raid.txt", "two/raid.txt", "eqlog_Ada_teek.txt", "readme.txt" })
            {
                using var writer = new StreamWriter(zip.CreateEntry(name).Open());
                writer.WriteLine(name == "readme.txt" ? "Not a log." : Stamp + Hit);
            }
        }
        var sources = LogReader.DiscoverForImport([archive]);
        Assert.AreEqual(3, sources.Count);
        Assert.AreEqual("Ada", sources.Single(s => !s.NeedsIdentity).Character);
        Assert.IsFalse(sources[0].SameFile(sources[1]));
        Assert.AreEqual("Bob", LogReader.Read(sources[0].Identify("Bob", "teek"), Start, Start, default)
            .Events.Single().Actor);
        Assert.AreEqual(1, LogReader.Discover([archive]).Count);
    }

    [TestMethod]
    [DataRow("", "teek")]
    [DataRow("Raidmaster", "teek")]
    [DataRow("Ada Doe", "teek")]
    [DataRow("Ada", "")]
    [DataRow("Ada", "..\\teek")]
    public void RejectInvalidManualIdentity(string character, string server)
    {
        var log = new LogSource("excerpt.txt", null, "", "");
        Assert.ThrowsExactly<ArgumentException>(() => log.Identify(character, server));
    }

    [TestMethod]
    public void CancellationPrecedesOpeningFile()
    {
        var source = new LogSource(Path.Combine(folder, "missing.log"), null, "Ada", "teek");
        Assert.ThrowsExactly<OperationCanceledException>(() =>
            LogReader.Read(source, Start, Start, new CancellationToken(canceled: true)));
    }

    [TestMethod]
    public void SpanIsTheEarliestAndLatestStampEvenOutOfOrder()
    {
        var path = Path.Combine(folder, "excerpt.txt");
        File.WriteAllLines(path,
            ["[Mon Jan 05 12:00:05 2026] " + Hit, Stamp + Hit, "not a log line", "[Mon Jan 05 12:00:03 2026] " + Hit]);
        var source = new LogSource(path, null, "", "");
        Assert.AreEqual(new FileSpan(Start, Start.AddSeconds(5)), LogReader.Span(source));
        File.WriteAllText(path, "no stamps");
        Assert.IsNull(LogReader.Span(source));
    }

    [TestMethod]
    public void LastStampReadsOnlyTheTailOfAPlainLog()
    {
        var path = Path.Combine(folder, "eqlog_Ada_teek.txt");
        var early = "[Mon Jan 05 23:59:59 2026] " + Hit + "\r\n";
        var filler = string.Concat(Enumerable.Repeat(Stamp + Hit + "\r\n", 3000));
        File.WriteAllText(path, early + filler + "[Mon Jan 05 12:00:09 2026] " + Hit + "\r\n[Mon Jan 05 12:00", Encoding.Latin1);
        Assert.IsTrue(new FileInfo(path).Length > 65536);
        Assert.AreEqual(Start.AddSeconds(9), LogReader.LastStamp(new LogSource(path, null, "Ada", "teek")));

        File.WriteAllText(path, "no stamps");
        Assert.IsNull(LogReader.LastStamp(new LogSource(path, null, "Ada", "teek")));
        Assert.IsNull(LogReader.LastStamp(new LogSource(Path.Combine(folder, "raid.zip"), "eqlog_Ada_teek.txt", "Ada", "teek")));
        Assert.IsNull(LogReader.LastStamp(new LogSource(Path.Combine(folder, "eqlog_Ada_teek.txt.gz"), null, "Ada", "teek")));
    }

    [TestMethod]
    [DataRow(437, true)]
    [DataRow(4 * 60_000 + 250, true)]
    [DataRow(6 * 60_000 + 250, false)]
    [DataRow(-563, false)]
    [DataRow(0, false)]
    [DataRow(2000, false)]
    public void WrittenHereWhenLastWrittenJustAfterTheLastLine(int milliseconds, bool expected)
    {
        var path = Path.Combine(folder, "eqlog_Ada_teek.txt");
        File.WriteAllText(path, Stamp + Hit + "\r\n[Mon Jan 05 12:00:09 2026] " + Hit + "\r\n");
        var source = new LogSource(path, null, "Ada", "teek");
        Assert.AreEqual(expected, LogReader.WrittenHere(source, Start.AddSeconds(9).AddMilliseconds(milliseconds)));
    }
}
