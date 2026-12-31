using System.Globalization;
using System.IO.Compression;

namespace Forge.Tests;

[TestClass]
public sealed class SessionFinderTests
{
    private readonly string folder = Directory.CreateTempSubdirectory("forge-session-").FullName;
    private static readonly DateTime Start = new(2026, 12, 26, 23, 55, 0);
    private const string Hit = "You slash a bat for 15 points of damage.";
    private const string Join = "You have joined the raid.";
    private const string Invite = "Bob invites you to join a raid.  Would you like to join?  If you have a mercenary, it will automatically be suspended.";

    [TestCleanup]
    public void Clean()
    {
        foreach (var path in Directory.EnumerateFiles(folder)) File.Delete(path);
        Directory.Delete(folder);
    }

    private LogSource Write(params (int Seconds, string Action)[] rows) => WriteAs("eqlog_Aria_teek.txt", rows);

    private LogSource WriteAs(string name, params (int Seconds, string Action)[] rows) => WriteFrom(Start, name, rows);

    private LogSource WriteFrom(DateTime from, string name, params (int Seconds, string Action)[] rows)
    {
        var path = Path.Combine(folder, name);
        File.WriteAllLines(path, rows.Select(r => from.AddSeconds(r.Seconds)
            .ToString("[ddd MMM dd HH:mm:ss yyyy] ", CultureInfo.InvariantCulture) + r.Action));
        return LogReader.Discover([path]).Single();
    }

    [TestMethod]
    public void RaidStartsInLastKnownZoneWithoutImportingEarlierCombatOrAreaNotices()
    {
        var log = Write((-60, "You have entered Guild Lobby."), (-30, "LOADING, PLEASE WAIT..."),
            (-24, "You have entered Miragul's Nightmare."), (-10, Hit), (-6, "You have entered a safe area."),
            (-5, "You have entered an area where Bind Affinity is allowed."), (-3, Invite), (0, Join),
            (2, Hit), (4, "LOADING, PLEASE WAIT..."), (5, Hit), (8, "You have entered House of Thule."));
        var raid = Raid.Build([log], "Aria", Start, Start.AddSeconds(10));
        var view = new Analysis(raid);
        Assert.AreEqual(Start.AddSeconds(-24), raid.Boundaries[0].Time);
        Assert.AreEqual(2, view.Combat);
        Assert.IsTrue(raid.Result.Events.All(e => e.Time >= Start));
        StringAssert.Contains(view.Timeline.Describe("Aria", Start, Start), "Zone: Miragul's Nightmare");
        StringAssert.Contains(view.Timeline.Describe("Aria", Start.AddSeconds(5), Start.AddSeconds(5)), "Zone: unknown");
        StringAssert.Contains(view.Timeline.Describe("Aria", Start.AddSeconds(9), Start.AddSeconds(9)), "Zone: House of Thule");
    }

    [TestMethod]
    public void LoadingBeforeWindowInvalidatesEarlierZone()
    {
        var log = Write((-10, "You have entered Guild Lobby."), (-1, "LOADING, PLEASE WAIT..."), (1, Hit));
        var raid = Raid.Build([log], "Aria", Start, Start.AddMinutes(1));
        Assert.IsEmpty(raid.Boundaries);
        StringAssert.Contains(new Analysis(raid).Timeline.Describe("Aria", Start, Start), "Zone: unknown");
    }

    [TestMethod]
    public void EachObserverUsesTheirOwnAlignedStartAndZone()
    {
        const string next = "Aria hits a bat for 33 points of damage.";
        const string third = "Aria hits a bat for 44 points of damage.";
        var primary = Write((-5, "You have entered The Great Divide."), (1, Hit), (2, next), (3, third));
        var peerPath = Path.Combine(folder, "eqlog_Borin_teek.txt");
        File.WriteAllLines(peerPath, new[] { "You have entered Guild Lobby.", "You have entered The Bazaar.",
            "Aria slashes a bat for 15 points of damage.", next, third, "You have entered The Great Divide." }
            .Select((action, i) => Start.AddSeconds(i < 2 ? i + 2 : i + 3)
                .ToString("[ddd MMM dd HH:mm:ss yyyy] ", CultureInfo.InvariantCulture) + action));
        var raid = Raid.Build([primary, LogReader.Discover([peerPath]).Single()], "Aria", Start, Start.AddSeconds(6));
        var timeline = new Analysis(raid).Timeline;
        StringAssert.Contains(timeline.Describe("Aria", Start, Start), "Zone: The Great Divide");
        StringAssert.Contains(timeline.Describe("Borin", Start, Start), "Zone: The Bazaar");
        StringAssert.Contains(timeline.Describe("Borin", Start.AddSeconds(4), Start.AddSeconds(4)), "Zone: The Great Divide");
    }

    [TestMethod]
    public void ReinviteAcrossMidnightKeepsEarlierDeathAndExactBoundaries()
    {
        var log = Write((-3, Invite), (0, Join), (1, Hit), (55, "Bob has left the raid."),
            (60, "You have been slain by a bat!"), (100, "Your raid was disbanded."),
            (390, Invite), (395, Join), (400, Hit), (450, "You were removed from the raid."), (460, Hit));
        var sessions = SessionFinder.Find(log);
        Assert.AreEqual(2, sessions.Count);
        var raid = sessions.Single(s => s.LikelyRaid);
        Assert.AreEqual(Start.AddSeconds(-3), raid.InvitedAt);
        Assert.AreEqual(Start, raid.Start);
        Assert.AreEqual(Start.AddSeconds(450), raid.End);
        Assert.AreEqual(1, raid.Rejoins);
        Assert.IsTrue(raid.Joined && raid.Left);
        var result = Raid.Build([log], "Aria", raid.Start, raid.End);
        var analysis = new Analysis(result);
        Assert.AreEqual(3, analysis.Combat);
        Assert.AreEqual(Start.AddSeconds(60), analysis.Statuses.Single(s => s.Status == "Death").Start);
        Assert.AreEqual(30L, analysis.Compare(raid.Start, raid.End, EventKind.Damage).Single().Combined);
        Assert.IsFalse(analysis.Timeline.Describe("Aria", raid.Start, raid.End).Contains("100%"));
        Assert.ThrowsExactly<InvalidOperationException>(() => result.Export(Path.Combine(folder, result.FileName), false));
    }

    [TestMethod]
    public void SeparateRaidsAndCombatDaysRemainSelectableInAnArchive()
    {
        var log = Write((0, Join), (3, Hit), (10, "You have left the raid."), (611, Join),
            (617, Hit), (700, "Your raid was disbanded."), (87000, "You gained raid experience!"),
            (87001, Hit), (174000, Invite), (174002, "Bob tells you, 'You have joined the raid.'"), (174003, Hit));
        var zipPath = Path.Combine(folder, "raid.zip");
        using (var zip = ZipFile.Open(zipPath, ZipArchiveMode.Create))
            zip.CreateEntryFromFile(log.Path, log.Label);
        var sessions = SessionFinder.Find(LogReader.Discover([zipPath]).Single());
        Assert.AreEqual(4, sessions.Count);
        Assert.IsFalse(sessions[0].LikelyRaid);
        Assert.AreEqual("Likely raid", sessions[1].Kind);
        Assert.AreEqual(Start.AddSeconds(611), sessions[2].Start);
        Assert.AreEqual(Start.AddSeconds(10), sessions[3].End);
        var single = Raid.Build([log], "Aria", sessions[0].Start, sessions[0].End);
        Assert.AreEqual(1, single.Result.Events.Count);
    }

    [TestMethod]
    public void ExtraFilesForOneCharacterKeepItsJoinAndLeaveBoundaries()
    {
        // Solo kills end five minutes before the join, fighting resumes five minutes after leaving, and a later
        // join comes in the same second as a solo kill.
        (int, string)[] rows = [(0, Hit), (300, Hit), (600, Join), (610, Hit), (900, "You have left the raid."), (1200, Hit),
            (1560, Hit), (1560, Join), (1570, Hit)];
        var whole = WriteAs("eqlog_Aria_teek.txt", rows);
        var copy = WriteAs("eqlog_Aria_teek_copy.txt", rows);
        var expected = SessionFinder.Find(whole);
        Assert.AreEqual(4, expected.Count);
        CollectionAssert.AreEqual(expected.ToArray(), SessionFinder.Find([whole, copy]).ToArray());

        // A raid cut into two files with no join or leave at the cut is still one session.
        var first = WriteAs("eqlog_Aria_teek_part1.txt", rows[2..4]);
        var second = WriteAs("eqlog_Aria_teek_part2.txt", (700, Hit), (900, "You have left the raid."));
        var raid = SessionFinder.Find([first, second]).Single();
        Assert.IsTrue(raid.Joined && raid.Left);
        Assert.AreEqual((Start.AddSeconds(600), Start.AddSeconds(900)), (raid.Start, raid.End));

        // A rejoin in the second part continues the raid the first part joined.
        var opened = WriteAs("eqlog_Aria_teek_early.txt", (0, Join), (10, Hit), (230, Hit));
        var rejoined = WriteAs("eqlog_Aria_teek_late.txt", (250, "Bob has left the raid."), (450, Join), (460, Hit));
        var continued = SessionFinder.Find([opened, rejoined]).Single();
        Assert.AreEqual((Start, Start.AddSeconds(460), 1), (continued.Start, continued.End, continued.Rejoins));
    }

    [TestMethod]
    public void RepeatedJoinWithoutLeaveAndRosterChangesDoNotFragmentAnActiveRaid()
    {
        var log = Write((0, "You formed a raid."), (0, "Aria joined the raid."), (10, Hit),
            (100, "The raid leader has unlocked the raid."), (110, "Bob joined the raid."), (230, Hit),
            (250, "Bob has left the raid."), (450, Join), (460, Hit), (465, "LOADING, PLEASE WAIT..."));
        var raid = SessionFinder.Find(log).Single();
        Assert.AreEqual(1, raid.Rejoins);
        Assert.IsFalse(raid.Left);
        Assert.AreEqual(Start.AddSeconds(465), raid.End);
    }

    [TestMethod]
    public void ChestLootAfterTheLastFightBelongsToTheRaid()
    {
        var log = Write((0, Join), (10, Hit), (200, "Bob rolled a 812 on Ring of the Bat."),
            (220, "--You have looted a Ring of the Bat from an ornate chest .--"),
            (240, "Bob tells the raid, 'Al rolled a 5 on Sword.'"),
            (300, "**A Magic Die is rolled by Bob. It could have been any number from 0 to 100, but this time it turned up a 7."),
            (560, "--Bob has looted a Gem from an ornate chest .--"));
        Assert.AreEqual(Start.AddSeconds(220), SessionFinder.Find(log).Single().End);
    }

    private static readonly DateTime Evening = new(2026, 12, 30, 18, 51, 0);
    private const string Welcome = "Welcome to EverQuest!";

    // Thirty minutes of a raid Bob invited Aria to, then logging out (EverQuest writes no leave line for that), back in
    // `minutes` later and invited by `inviter`, and raiding until 21:21. after: more lines, in seconds after rejoining.
    private static (int, string)[] Relogged(int minutes, string inviter = "Bob", params (int, string)[] after)
    {
        var back = 1800 + minutes * 60;
        return [(0, Invite), (2, Join), (10, Hit), (900, "Carl tells the raid, 'Pulling.'"), (1800, Hit),
            (back - 40, Welcome), (back - 20, $"{inviter} invites you to join a raid.  Would you like to join?"),
            (back, Join), (back + 30, Hit), .. after.Select(a => (back + a.Item1, a.Item2)), (Math.Max(9000, back + 600), Hit)];
    }

    [TestMethod]
    public void RelogIntoTheSameRaidContinuesIt()
    {
        foreach (var minutes in new[] { 20, 60, 95 })
        {
            var raid = SessionFinder.Find(WriteFrom(Evening, $"eqlog_Aria_teek_{minutes}.txt", Relogged(minutes))).Single();
            Assert.AreEqual((Evening.AddSeconds(2), Evening.AddSeconds(9000), 1), (raid.Start, raid.End, raid.Rejoins));
            Assert.AreEqual(Evening, raid.InvitedAt);
            Assert.IsTrue(raid.Joined && !raid.Left);
        }
        // Invited back by someone else, but someone from before the relog leads the raid, talks in raid chat or joins it.
        foreach (var (line, i) in new[] { "Bob is now the leader of your raid.", "Carl tells the raid, 'Welcome back.'",
            "Carl joined the raid." }.Select((line, i) => (line, i)))
        {
            var log = WriteFrom(Evening, $"eqlog_Aria_teek_back{i}.txt", Relogged(20, "Dee", (60, line)));
            Assert.AreEqual(1, SessionFinder.Find(log).Single().Rejoins, line);
        }

        // The same log in two files, cut at the relog.
        var rows = Relogged(60);
        var cut = Array.FindIndex(rows, r => r.Item2 == Welcome);
        var first = WriteFrom(Evening, "eqlog_Aria_teek_part1.txt", rows[..cut]);
        var second = WriteFrom(Evening, "eqlog_Aria_teek_part2.txt", rows[cut..]);
        CollectionAssert.AreEqual(SessionFinder.Find(WriteFrom(Evening, "eqlog_Aria_teek.txt", rows)).ToArray(),
            SessionFinder.Find([first, second]).ToArray());
        Assert.AreEqual(1, SessionFinder.Find([second, first]).Count);
    }

    [TestMethod]
    public void RelogIntoAnotherRaidOrMuchLaterStaysSeparate()
    {
        // Invited by someone the first raid never named, and nobody from it in sight: another raid.
        Assert.AreEqual(2, SessionFinder.Find(WriteFrom(Evening, "eqlog_Aria_teek_other.txt", Relogged(20, "Dee"))).Count);
        // Back more than two hours later.
        Assert.AreEqual(2, SessionFinder.Find(WriteFrom(Evening, "eqlog_Aria_teek_late.txt", Relogged(125))).Count);
        // Logged in a quarter of an hour before joining: not a relog straight back into the raid.
        var rows = Relogged(60);
        var login = Array.FindIndex(rows, r => r.Item2 == Welcome);
        rows[login] = (rows[login].Item1 - 900, Welcome);
        Assert.AreEqual(2, SessionFinder.Find(WriteFrom(Evening, "eqlog_Aria_teek_idle.txt", rows)).Count);
        // The next day: a raid left at 23:30, and one joined at 00:10.
        var sessions = SessionFinder.Find(WriteFrom(Evening.Date.AddHours(23), "eqlog_Aria_teek_night.txt", Relogged(40)));
        Assert.AreEqual(2, sessions.Count);
        Assert.AreEqual(Evening.Date.AddDays(1).AddMinutes(10), sessions[0].Start);
    }
}
