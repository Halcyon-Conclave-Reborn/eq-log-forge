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

    // maxHours: the furthest shift tried (0 for a log known to be on the window's own clock).
    public static WindowMatch? Find(IReadOnlyCollection<LogSession> sessions, DateTime start, DateTime end,
        int maxHours = MaxHours)
    {
        if (end < start) throw new ArgumentException("The raid ends before it starts.");
        return Best(sessions.Where(s => s.LikelyRaid), start, end, maxHours)
            ?? Best(sessions.Where(s => !s.LikelyRaid), start, end, maxHours);
    }

    // How one stretch of time (from, to on one clock) lines up with a window (start, end on another), by the rule above:
    // the closest whole-hour shift, or null when none overlaps enough. The raid server matches raid pages with it too.
    public static WindowShift? Line(DateTime from, DateTime to, DateTime start, DateTime end, int maxHours = MaxHours)
    {
        WindowShift? best = null;
        for (var hours = -maxHours; hours <= maxHours; hours++)
        {
            var (a, b) = (from.AddHours(hours), to.AddHours(hours));
            var overlap = (b < end ? b : end) - (a > start ? a : start);
            var shorter = TimeSpan.FromTicks(Math.Min((b - a).Ticks, (end - start).Ticks));
            if (overlap < TimeSpan.Zero || overlap * 2 < shorter) continue;
            var startGap = (a - start).Duration();
            var endGap = (b - end).Duration();
            var cost = startGap + endGap + ShiftCost(hours);
            if (best != null && (cost, Math.Abs(hours)).CompareTo((best.Cost, Math.Abs(best.Hours))) >= 0) continue;
            var fit = (startGap <= Edge, endGap <= Edge) switch
            {
                (true, true) => WindowFit.Whole,
                (true, false) => WindowFit.Start,
                (false, true) => WindowFit.End,
                _ => WindowFit.Part
            };
            best = new(hours, fit, overlap, cost);
        }
        return best;
    }

    private static WindowMatch? Best(IEnumerable<LogSession> sessions, DateTime start, DateTime end, int maxHours)
    {
        WindowMatch? best = null;
        var bestRank = (Cost: TimeSpan.MaxValue, Hours: int.MaxValue);
        foreach (var session in sessions)
        {
            if (Line(session.Start, session.End, start, end, maxHours) is not { } line) continue;
            var rank = (line.Cost, Hours: Math.Abs(line.Hours));
            if (rank.CompareTo(bestRank) >= 0) continue;
            (best, bestRank) = (new(session, line.Hours, line.Fit, line.Overlap), rank);
        }
        return best;
    }
}

// Hours: what to add to the first clock to read the second's. Cost: how far apart they still are, plus the shift's cost.
public sealed record WindowShift(int Hours, WindowFit Fit, TimeSpan Overlap, TimeSpan Cost);
