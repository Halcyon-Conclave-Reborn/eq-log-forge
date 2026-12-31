using System.Globalization;

namespace Forge.Tests;

[TestClass]
public sealed class RaidWindowMatchTests
{
    // The raid page's window, on its reference character's clock.
    private static readonly DateTime Start = new(2026, 3, 12, 20, 0, 0);
    private static readonly DateTime End = new(2026, 3, 12, 23, 0, 0);

    private static LogSession Raid(int day, string from, string to) => Session(day, from, to, true);

    private static LogSession Session(int day, string from, string to, bool raid = false)
    {
        var date = new DateTime(2026, 3, day);
        var start = date + TimeSpan.Parse(from, CultureInfo.InvariantCulture);
        var end = date + TimeSpan.Parse(to, CultureInfo.InvariantCulture);
        return new(start, end < start ? end.AddDays(1) : end, raid, raid, 0, false);
    }

    [TestMethod]
    public void PicksTheSameNightOnTheSameClock()
    {
        var tonight = Raid(12, "20:02", "22:55");
        var match = RaidWindowMatch.Find([Raid(13, "20:00", "23:00"), tonight, Raid(11, "20:00", "23:00")], Start, End);
        Assert.AreEqual(tonight, match?.Session);
        Assert.AreEqual(0, match!.Hours);
        Assert.AreEqual(WindowFit.Whole, match.Fit);
    }

    [TestMethod]
    public void ReadsAnotherTimeZoneAsWholeHours()
    {
        // Logged on the west coast: the same raid three hours earlier by that computer's clock.
        var west = RaidWindowMatch.Find([Raid(12, "17:05", "19:58")], Start, End);
        Assert.AreEqual(3, west?.Hours);
        Assert.AreEqual(WindowFit.Whole, west!.Fit);
        // Logged in Europe, across midnight.
        var europe = RaidWindowMatch.Find([Raid(13, "01:59", "04:50")], Start, End);
        Assert.AreEqual(-6, europe?.Hours);
        Assert.AreEqual(WindowFit.Whole, europe!.Fit);
        // A log known to be on the window's own clock lines up only as it is.
        Assert.IsNull(RaidWindowMatch.Find([Raid(12, "17:05", "19:58")], Start, End, maxHours: 0));
        Assert.AreEqual(0, RaidWindowMatch.Find([Raid(12, "17:05", "19:58"), Raid(12, "20:30", "22:40")], Start, End,
            maxHours: 0)?.Hours);
    }

    [TestMethod]
    public void TellsLateJoinersFromEarlyLeaversAndPartStays()
    {
        Assert.AreEqual(WindowFit.End, RaidWindowMatch.Find([Raid(12, "21:10", "23:01")], Start, End)?.Fit);
        Assert.AreEqual(WindowFit.Start, RaidWindowMatch.Find([Raid(12, "19:58", "21:30")], Start, End)?.Fit);
        var part = RaidWindowMatch.Find([Raid(12, "21:00", "22:00")], Start, End);
        Assert.AreEqual(WindowFit.Part, part?.Fit);
        Assert.AreEqual(0, part!.Hours);
        Assert.AreEqual(TimeSpan.FromHours(1), part.Overlap);
    }

    [TestMethod]
    public void PrefersTheClosestEndsCountingEachHourOfShift()
    {
        // A west coast raider who also raided later that evening: the whole raid three hours off beats most of the later one.
        var raid = Raid(12, "17:10", "19:55");
        Assert.AreEqual(raid, RaidWindowMatch.Find([Raid(12, "20:45", "22:15"), raid], Start, End)?.Session);
        // Two raids in one evening both line up, one of them three hours off: the raider's own clock wins.
        var second = Raid(12, "20:00", "23:00");
        var both = RaidWindowMatch.Find([Raid(12, "17:00", "19:55"), second], Start, End);
        Assert.AreEqual(second, both?.Session);
        Assert.AreEqual(0, both!.Hours);
    }

    [TestMethod]
    public void TonightsRaidJoinedLateBeatsAnAfternoonRaidThatOnlyLinesUpFromFarAway()
    {
        // Joined tonight's raid two hours late; an afternoon raid of the same length lines up exactly five or six hours on.
        var tonight = Raid(12, "22:00", "23:00");
        Assert.AreEqual(tonight, RaidWindowMatch.Find([Raid(12, "15:00", "18:00"), tonight], Start, End)?.Session);
        Assert.AreEqual(tonight, RaidWindowMatch.Find([Raid(12, "14:00", "17:00"), tonight], Start, End)?.Session);
        // Left tonight's raid two hours early, with an evening raid five hours later.
        var early = Raid(12, "20:00", "21:00");
        Assert.AreEqual(early, RaidWindowMatch.Find([early, Raid(13, "01:00", "04:00")], Start, End)?.Session);
    }

    [TestMethod]
    public void TriesCombatOnlyWhenNoRaidFits()
    {
        var raid = Raid(12, "21:00", "23:00");
        Assert.AreEqual(raid, RaidWindowMatch.Find([Session(12, "20:00", "23:00"), raid], Start, End)?.Session);
        var combat = Session(12, "20:05", "22:40");
        Assert.AreEqual(combat, RaidWindowMatch.Find([Raid(5, "20:00", "23:00"), combat], Start, End)?.Session);
    }

    [TestMethod]
    public void FindsNothingFarFromTheWindow()
    {
        // The nights before and after are more than twelve hours off.
        Assert.IsNull(RaidWindowMatch.Find([Raid(11, "20:00", "23:00"), Raid(13, "20:00", "23:00")], Start, End));
        // Twelve hours later it overlaps the window's first 20 minutes, less than half of itself.
        Assert.IsNull(RaidWindowMatch.Find([Raid(12, "07:20", "08:20")], Start, End));
        Assert.IsNotNull(RaidWindowMatch.Find([Raid(12, "07:30", "08:30")], Start, End));
        Assert.IsNull(RaidWindowMatch.Find([], Start, End));
    }
}
