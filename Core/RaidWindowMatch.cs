namespace Forge;

// How a raider's session lines up with a raid page's window.
public enum WindowFit
{
    Whole,  // both ends within Edge of the window's
    Start,  // started with the raid, left before it ended
    End,    // joined late, stayed to the end
    Part    // neither end lines up, but most of one overlaps the other
}

// Session: the raider's own, on their clock. Hours: what to add to their clock to read the raid page's.
public sealed record WindowMatch(LogSession Session, int Hours, WindowFit Fit, TimeSpan Overlap);

// Finds which of a raider's sessions is the raid a shared raid page is about. The page's window is on its reference
// character's clock, and a raider in another time zone logs the same moments whole hours earlier or later, so each
// session is tried at every whole-hour shift up to MaxHours. A session must overlap the window by at least half of the
// shorter of the two. The closest wins: the distance between the start times plus between the end times, plus a cost
// for the shift: HourCost for each hour up to ZoneHours (the spread of US time zones, where nearly every raider is),
// and FarHourCost for each hour beyond, so a raid that only lines up from a far-off clock doesn't beat tonight's raid
// joined late or left early. A raider's own clock still wins between two raids that both line up, and a stretch inside
// the window isn't moved an hour just to line up one end. Ties go to the smaller shift.
// Likely raids come first: plain combat sessions are tried only when no raid fits.
public static class RaidWindowMatch
{
    public const int MaxHours = 12;
    public const int ZoneHours = 3;
    public static readonly TimeSpan HourCost = TimeSpan.FromMinutes(15);
    public static readonly TimeSpan FarHourCost = TimeSpan.FromMinutes(60);
    // How close an end has to be to count as lined up, for Fit.
    public static readonly TimeSpan Edge = TimeSpan.FromMinutes(20);

    private static TimeSpan ShiftCost(int hours)
    {
        var size = Math.Abs(hours);
        return HourCost * Math.Min(size, ZoneHours) + FarHourCost * Math.Max(0, size - ZoneHours);
    }

    public static WindowMatch? Find(IReadOnlyCollection<LogSession> sessions, DateTime start, DateTime end)
    {
        if (end < start) throw new ArgumentException("The raid ends before it starts.");
        return Best(sessions.Where(s => s.LikelyRaid), start, end) ?? Best(sessions.Where(s => !s.LikelyRaid), start, end);
    }

    private static WindowMatch? Best(IEnumerable<LogSession> sessions, DateTime start, DateTime end)
    {
        WindowMatch? best = null;
        var bestRank = (Cost: TimeSpan.MaxValue, Hours: int.MaxValue);
        foreach (var session in sessions)
            for (var hours = -MaxHours; hours <= MaxHours; hours++)
            {
                var from = session.Start.AddHours(hours);
                var to = session.End.AddHours(hours);
                var overlap = (to < end ? to : end) - (from > start ? from : start);
                var shorter = TimeSpan.FromTicks(Math.Min((to - from).Ticks, (end - start).Ticks));
                if (overlap < TimeSpan.Zero || overlap * 2 < shorter) continue;
                var startGap = (from - start).Duration();
                var endGap = (to - end).Duration();
                var rank = (Cost: startGap + endGap + ShiftCost(hours), Hours: Math.Abs(hours));
                if (rank.CompareTo(bestRank) >= 0) continue;
                var fit = (startGap <= Edge, endGap <= Edge) switch
                {
                    (true, true) => WindowFit.Whole,
                    (true, false) => WindowFit.Start,
                    (false, true) => WindowFit.End,
                    _ => WindowFit.Part
                };
                (best, bestRank) = (new(session, hours, fit, overlap), rank);
            }
        return best;
    }
}
