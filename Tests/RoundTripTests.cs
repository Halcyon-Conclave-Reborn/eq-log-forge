using System.Text.Json;

namespace Forge.Tests;

[TestClass]
public sealed class RoundTripTests
{
    private readonly string folder = Directory.CreateTempSubdirectory("forge-case-").FullName;

    [TestCleanup]
    public void Cleanup()
    {
        foreach (var file in Directory.EnumerateFiles(folder)) File.Delete(file);
        Directory.Delete(folder);
    }

    [TestMethod]
    public void UnseenPullAppearsInCoverageAuditAndThirdPersonLog()
    {
        string Write(string name, params string[] lines)
        {
            var path = Path.Combine(folder, $"eqlog_{name}_teek.txt");
            File.WriteAllLines(path, lines.Select(line => "[Sun Dec 27 19:" + line));
            return path;
        }
        var first = Write("Aria", "00:01 2026] You hit a giant for 505 points of damage.",
            "00:02 2026] You hit a giant for 537 points of damage.",
            "00:03 2026] You hit a giant for 502 points of damage.",
            "00:04 2026] LOADING, PLEASE WAIT...",
            "00:08 2026] You tell the guild, 'private information'");
        var second = Write("Borin", "00:05 2026] Aria hits a giant for 505 points of damage.",
            "00:06 2026] Aria hits a giant for 537 points of damage.",
            "00:07 2026] Aria hits a giant for 502 points of damage.",
            "02:00 2026] You slash a bat for 33 points of damage.",
            "02:00 2026] You slash a bat for 33 points of damage.",
            "02:01 2026] The gods have healed YOU for 8000 points of damage.",
            "02:02 2026] You have slain a bat!",
            "02:05 2026] You slash a bat for 400 points of damage.");
        var raid = Raid.Build(LogReader.Discover([second, first]), "Aria", Sample.Start, Sample.Start.AddMinutes(2));
        var analysis = new Analysis(raid);
        Assert.AreEqual(2, analysis.Periods.Count);
        Assert.AreEqual(4, analysis.Recovered);
        Assert.AreEqual(7, analysis.Combat);
        var comparison = new EventComparison(analysis,
            analysis.MetricEvents(raid.Start, raid.End, EventKind.Damage, false, "Borin").ToArray(),
            "Aria", "Borin", raid.Start, raid.End);
        Assert.AreEqual(Sample.Start.AddSeconds(8), comparison.Overlap?.Last);
        Assert.AreEqual(Sample.Start.AddSeconds(1), comparison.Overlap?.First);
        Assert.AreEqual(2, comparison.Rows.Length);
        Assert.IsTrue(comparison.Rows.All(r => !r.InOverlap && r.Group == VisibilityGroup.Partial && r.SeenBy == "Borin only"));
        StringAssert.Contains(comparison.Rows[0].Context, "Aria: After file");
        Assert.AreEqual("no file", comparison.Rows[0].Marks[0]);
        Assert.AreEqual(66L, analysis.Compare(raid.Start, raid.End, EventKind.Damage).Single(r => r.Actor == "Borin").Missing);
        Assert.AreEqual(1, raid.Boundaries.Count);
        Assert.AreEqual(analysis.Combat, analysis.Bins.Sum(b => b.Count));
        var master = Path.Combine(folder, raid.FileName);
        raid.Export(master, true);
        var lines = File.ReadAllLines(master);
        // EverQuest writes Windows line endings, so the master log does too wherever Forge runs (browser, Linux).
        Assert.AreEqual(string.Join("\r\n", lines) + "\r\n", File.ReadAllText(master));
        Assert.AreEqual(7, lines.Length);
        Assert.AreEqual("[Sun Dec 27 19:01:56 2026] Borin slashes a bat for 33 points of damage.", lines[3]);
        Assert.AreEqual("[Sun Dec 27 19:01:58 2026] a bat was slain by Borin!", lines[^1]);
        var audit = File.ReadAllLines(Path.ChangeExtension(master, "audit.jsonl"));
        Assert.AreEqual(8, audit.Length);
        using var json = JsonDocument.Parse(audit[1]);
        Assert.AreEqual(2, json.RootElement.GetProperty("Seen").GetArrayLength());
        Assert.IsFalse(lines.Concat(audit).Any(s => s.Contains("private") || s.Contains("LOADING")));
        Assert.ThrowsExactly<IOException>(() => raid.Export(master, true));
        Assert.AreEqual(2, LogReader.Discover([folder]).Count);
    }

    [TestMethod]
    public void PetNamingItsLeaderIsWrittenOnceHoweverManyHeardIt()
    {
        string Write(string name, string self)
        {
            var path = Path.Combine(folder, $"eqlog_{name}_teek.txt");
            File.WriteAllLines(path, new[] { 505, 537, 502 }
                .Select((amount, i) => $"[Sun Dec 27 19:00:0{i + 1} 2026] {self} for {amount} points of damage.")
                .Append("[Sun Dec 27 19:00:04 2026] Fennix says, 'My leader is Aria.'"));
            return path;
        }
        var raid = Raid.Build(LogReader.Discover([Write("Aria", "You hit a giant"), Write("Borin", "Aria hits a giant")]),
            "Aria", Sample.Start, Sample.Start.AddMinutes(2));
        var master = Path.Combine(folder, raid.FileName);
        raid.Export(master, false);
        CollectionAssert.AreEqual(new[] { "[Sun Dec 27 19:00:04 2026] Fennix says, 'My leader is Aria.'" },
            File.ReadAllLines(master).Where(line => line.Contains("leader")).ToArray());
    }

    [TestMethod]
    public void APetsReportsNameItsOwnerEverywhereButNeverReachTheMasterLog()
    {
        string Write(string name, params string[] lines)
        {
            var path = Path.Combine(folder, $"eqlog_{name}_teek.txt");
            File.WriteAllLines(path, lines.Select(line => "[Sun Dec 27 19:00:" + line));
            return path;
        }
        var aria = Write("Aria", "01 2026] You hit a giant for 505 points of damage.",
            "02 2026] You hit a giant for 537 points of damage.",
            "03 2026] Fennix told you, 'Attacking a giant Master.'",
            "04 2026] Fennix hits a giant for 40 points of damage.",
            "05 2026] You hit a giant for 502 points of damage.",
            "06 2026] Fennix told you, 'Attacking a giant Master.'");
        var borin = Write("Borin", "01 2026] Aria hits a giant for 505 points of damage.",
            "02 2026] Aria hits a giant for 537 points of damage.",
            "04 2026] Fennix hits a giant for 40 points of damage.",
            "05 2026] Aria hits a giant for 502 points of damage.",
            "07 2026] You healed Fennix for 100 hit points by Mend.");
        var raid = Raid.Build(LogReader.Discover([aria, borin]), "Aria", Sample.Start, Sample.Start.AddMinutes(2));

        Assert.AreEqual(new PetOwner("Fennix", "Aria", 2), raid.PetOwners.Single());
        var side = RaidSide.Of(raid);
        Assert.IsTrue(side.Pet("Fennix"));
        Assert.AreEqual("Aria", Breakdowns.Owners(raid, side)("Fennix"));
        // A raider healed it, yet it's no raider.
        CollectionAssert.AreEqual(new[] { "Aria", "Borin" }, RaidRoster.Of(raid));
        var segments = RaidSegments.Build(new Analysis(raid));
        CollectionAssert.AreEqual(new[] { "Fennix Aria" }, segments.Pets.Select(p => $"{segments.Actors[p[0]]} {segments.Actors[p[1]]}").ToArray());
        var master = Path.Combine(folder, raid.FileName);
        raid.Export(master, false);
        Assert.IsFalse(File.ReadAllLines(master).Any(line => line.Contains("told")));
        Assert.HasCount(3, File.ReadAllLines(master).Where(line => line.Contains("Aria hits a giant")));
    }

    [TestMethod]
    public void PlayerRangeCoversUncertainMatchesAndPossibleLagCopies()
    {
        string Write(string name, params (int Seconds, int Amount)[] hits)
        {
            var path = Path.Combine(folder, $"eqlog_{name}_teek.txt");
            File.WriteAllLines(path, hits.Select(h => Sample.Start.AddSeconds(h.Seconds)
                .ToString("[ddd MMM dd HH:mm:ss yyyy] ", System.Globalization.CultureInfo.InvariantCulture) +
                $"Aria hits a giant for {h.Amount} points of damage."));
            return path;
        }
        // Calen records the 100 hit one second after Borin (counted once) and the 300 hit two seconds after (kept twice).
        var borin = Write("Borin", (1, 501), (2, 502), (3, 503), (4, 504), (10, 100), (20, 300));
        var calen = Write("Calen", (1, 501), (2, 502), (3, 503), (4, 504), (11, 100), (22, 300));
        var raid = Raid.Build(LogReader.Discover([borin, calen]), "Borin", Sample.Start, Sample.Start.AddMinutes(1));
        var view = new Analysis(raid);
        var aria = view.Compare(raid.Start, raid.End, EventKind.Damage).Single();
        Assert.AreEqual((2710L, 2410L, 2810L), (aria.Combined, aria.AtLeast, aria.UpTo));

        var note = CoverageNote.Create(view);
        StringAssert.Contains(note, "Built from 2 logs");
        StringAssert.Contains(note, $"Aria {2710:N0}, which could be {2410:N0}–{2810:N0}");
    }

    [TestMethod]
    public void SampleContainsAnEntirePeriodOutsideReferenceAndNoDuplicateWitness()
    {
        var raid = Sample.Build("Aria", Sample.Start, Sample.Start.AddMinutes(12));
        var view = new Analysis(raid);
        Assert.AreEqual(3, view.Periods.Count);
        var middle = view.Periods[1];
        Assert.IsTrue(view.Range(middle.Start, middle.End).All(e => e.Witnesses.All(w => w.Character != "Aria")));
        Assert.IsTrue(raid.Result.Events.All(e => e.Witnesses.DistinctBy(w => w.Character).Count() == e.Witnesses.Count));
        Assert.IsGreaterThan(0, view.Uncertain);
        Assert.AreEqual(view.Combat - view.Recovered, view.Bins.Sum(b => b.Seen.GetValueOrDefault("Aria")));
    }

    [TestMethod]
    public void DoNotCombineServers()
    {
        var log = new LogSource("unused", null, "Aria", "teek");
        Assert.ThrowsExactly<ArgumentException>(() =>
            Raid.Build([log, log with { Character = "Borin", Server = "other" }], "Aria", Sample.Start, Sample.Start.AddHours(2)));
    }

    [TestMethod]
    public void SplitAndCopiedFilesForOneCharacterBecomeOneObserver()
    {
        string Stamp(int seconds) => Sample.Start.AddSeconds(seconds)
            .ToString("[ddd MMM dd HH:mm:ss yyyy] ", System.Globalization.CultureInfo.InvariantCulture);
        string[] aria =
        [
            Stamp(-60) + "You have entered Plane of Hate.",
            Stamp(1) + "You hit a giant for 505 points of damage.",
            Stamp(2) + "You hit a giant for 537 points of damage.",
            Stamp(3) + "You slash a bat for 33 points of damage.",
            Stamp(3) + "You slash a bat for 33 points of damage.",
            Stamp(4) + "You hit a giant for 502 points of damage.",
            Stamp(5) + "You hit a giant for 610 points of damage.",
            Stamp(6) + "You hit a giant for 640 points of damage."
        ];
        string[] borin =
        [
            Stamp(-30) + "You have entered Plane of Hate.",
            Stamp(2) + "Aria hits a giant for 505 points of damage.",
            Stamp(3) + "Aria hits a giant for 537 points of damage.",
            Stamp(5) + "Aria hits a giant for 502 points of damage.",
            Stamp(6) + "Aria hits a giant for 610 points of damage.",
            Stamp(8) + "You crush a giant for 90 points of damage."
        ];
        string Write(string name, IEnumerable<string> lines)
        {
            var path = Path.Combine(folder, name);
            File.WriteAllLines(path, lines);
            return path;
        }
        var whole = Write("eqlog_Aria_teek.txt", aria);
        var first = Write("eqlog_Aria_teek_part1.txt", aria[..5]);
        var second = Write("eqlog_Aria_teek_part2.txt", aria[3..]);
        var other = Write("eqlog_Borin_teek.txt", borin);
        Raid Build(params string[] paths) =>
            Raid.Build(LogReader.Discover(paths), "Aria", Sample.Start, Sample.Start.AddMinutes(1));
        static string[] Lines(Raid raid) => raid.Result.Events.Select(e => $"{e.Time:HH:mm:ss} {e.Representative.Text}").ToArray();

        var baseline = Build(whole, other);
        var split = Build(first, second, other);
        var copied = Build(whole, first, second, other);

        Assert.AreEqual(2, split.Observers);
        Assert.AreEqual(3, split.Sources.Count);
        Assert.AreEqual(4, copied.Sources.Count);
        CollectionAssert.AreEqual(Lines(baseline), Lines(split));
        CollectionAssert.AreEqual(Lines(baseline), Lines(copied));
        Assert.AreEqual(2, baseline.Result.Events.Count(e => e.Representative.Text.Contains("33 points")));
        Assert.AreEqual(-1, split.Result.Alignments.Single(a => a.Character == "Borin").Offset);
        var origins = split.Result.Events.SelectMany(e => e.Witnesses).Where(w => w.Character == "Aria")
            .Select(w => w.Event.Origin).Distinct().Order().ToArray();
        CollectionAssert.AreEqual(new[] { "eqlog_Aria_teek_part1.txt", "eqlog_Aria_teek_part2.txt" }, origins);
        // Each half alone is a separate session; together they are one, starting at the zone-in before the first hit.
        var session = SessionFinder.Find(LogReader.Discover([first, second])).Single();
        Assert.AreEqual((Sample.Start.AddSeconds(-60), Sample.Start.AddSeconds(6)), (session.Start, session.End));

        var master = Path.Combine(folder, split.FileName);
        split.Export(master, false);
        var lines = File.ReadAllLines(master);
        Assert.AreEqual("[Sun Dec 27 19:00:00 2026] You have entered Plane of Hate.", lines[0]);
        Assert.AreEqual(1, lines.Count(l => l.Contains("You have entered")));
    }

    [TestMethod]
    public void MasterZoneFollowsMostObserversAndIgnoresBindReturns()
    {
        Boundary At(string who, int seconds, EventKind kind, string text = "") => new(who, Sample.Start.AddSeconds(seconds), text, kind);
        const string hate = "You have entered Plane of Hate.", fear = "You have entered Plane of Fear.";
        Boundary[] boundaries =
        [
            At("Aria", -600, EventKind.Zone, hate),
            At("Borin", -300, EventKind.Zone, hate),
            At("Aria", 300, EventKind.Release, "Returning to Bind Location. Please wait..."),
            At("Aria", 301, EventKind.Loading),
            At("Aria", 310, EventKind.Zone, "You have entered Guild Lobby."),
            At("Aria", 360, EventKind.Zone, "You have entered Guild Hall."),
            At("Aria", 420, EventKind.Zone, hate),
            At("Borin", 600, EventKind.Loading),
            At("Borin", 610, EventKind.Zone, fear),
            At("Calen", 660, EventKind.Zone, fear),
            At("Aria", 720, EventKind.Zone, fear)
        ];
        var raid = new Raid("teek", "Aria", Sample.Start, Sample.Start.AddHours(1), [], new([], []), boundaries);
        var zones = raid.Zones;
        Assert.AreEqual(2, zones.Count);
        Assert.AreEqual((Sample.Start, hate), (zones[0].Time, zones[0].Text));
        CollectionAssert.AreEqual(new[] { "Aria", "Borin" }, zones[0].Observers.ToArray());
        // Borin alone in Fear ties with Aria in Hate; Calen arriving decides it.
        Assert.AreEqual((Sample.Start.AddSeconds(660), fear), (zones[1].Time, zones[1].Text));
        CollectionAssert.AreEqual(new[] { "Borin", "Calen" }, zones[1].Observers.ToArray());
    }

    [TestMethod]
    public void AnEndedLogStopsVotingForTheMasterZone()
    {
        Boundary At(string who, int seconds, string text) => new(who, Sample.Start.AddSeconds(seconds), text, EventKind.Zone);
        FileSpan Span(int first, int last) => new(Sample.Start.AddSeconds(first), Sample.Start.AddSeconds(last));
        const string hate = "You have entered Plane of Hate.", fear = "You have entered Plane of Fear.";
        var raid = new Raid("teek", "Borin", Sample.Start, Sample.Start.AddHours(1), [], new([], []),
            [At("Calen", -900, hate), At("Aria", -60, hate), At("Borin", -30, hate), At("Borin", 100, fear)])
        {
            // Calen's log ended before the raid, and Aria's ends at +200 while she is still in Hate.
            FileSpans = new Dictionary<string, FileSpan>
            {
                ["Calen"] = Span(-1200, -600), ["Aria"] = Span(-1200, 200), ["Borin"] = Span(-1200, 7200)
            }
        };
        var zones = raid.Zones;
        Assert.AreEqual(2, zones.Count);
        Assert.AreEqual((Sample.Start, hate), (zones[0].Time, zones[0].Text));
        CollectionAssert.AreEqual(new[] { "Aria", "Borin" }, zones[0].Observers.ToArray());
        // Borin in Fear ties with Aria in Hate until the second after Aria's last line.
        Assert.AreEqual((Sample.Start.AddSeconds(201), fear), (zones[1].Time, zones[1].Text));
        CollectionAssert.AreEqual(new[] { "Borin" }, zones[1].Observers.ToArray());
    }

    [TestMethod]
    public void ACombinedObserversLogEndsWithItsLastFile()
    {
        string Stamp(int seconds) => Sample.Start.AddSeconds(seconds)
            .ToString("[ddd MMM dd HH:mm:ss yyyy] ", System.Globalization.CultureInfo.InvariantCulture);
        const string hate = "You have entered Plane of Hate.", fear = "You have entered Plane of Fear.";
        int[] hits = [505, 537, 502, 610];
        string[] aria = [Stamp(-60) + hate, .. hits.Select((h, i) => Stamp(i + 1) + $"You hit a giant for {h} points of damage."),
            Stamp(30) + "You hit a giant for 640 points of damage."];
        string[] borin = [Stamp(-30) + hate, .. hits.Select((h, i) => Stamp(i + 1) + $"Aria hits a giant for {h} points of damage."),
            Stamp(10) + "LOADING, PLEASE WAIT...", Stamp(20) + fear, Stamp(40) + "You crush a bat for 90 points of damage."];
        string Write(string name, IEnumerable<string> lines)
        {
            var path = Path.Combine(folder, name);
            File.WriteAllLines(path, lines);
            return path;
        }
        var other = Write("eqlog_Borin_teek.txt", borin);
        RaidZone[] Zones(params string[] paths) =>
            [.. Raid.Build(LogReader.Discover([.. paths, other]), "Aria", Sample.Start, Sample.Start.AddMinutes(1)).Zones];

        // Aria's log ends at +4, so Borin alone decides the zone when he enters Fear.
        var ended = Zones(Write("eqlog_Aria_teek.txt", aria[..5]));
        Assert.AreEqual(2, ended.Length);
        Assert.AreEqual((Sample.Start.AddSeconds(20), fear), (ended[1].Time, ended[1].Text));
        // With a second file running to +30, Aria still ties Borin in Hate until that file ends.
        var split = Zones(Write("eqlog_Aria_teek_part1.txt", aria[..5]), Write("eqlog_Aria_teek_part2.txt", aria[5..]));
        Assert.AreEqual(2, split.Length);
        Assert.AreEqual((Sample.Start.AddSeconds(31), fear), (split[1].Time, split[1].Text));
    }
}
