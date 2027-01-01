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
// Pieces: the raider's sessions that make up Session, oldest first. More than one when they logged out or disconnected
// mid-raid and came back: Session then runs from the first one's start to the last one's end. Known: Hours came from
// both clocks' time zones rather than from lining the times up.
public sealed record WindowMatch(LogSession Session, int Hours, WindowFit Fit, TimeSpan Overlap)
{
    public IReadOnlyList<LogSession> Pieces { get; init; } = [Session];
    public bool Known { get; init; }
}

// Finds which of a raider's sessions is the raid a shared raid page is about. The page's window is on its reference
// character's clock, and a raider in another time zone logs the same moments whole hours earlier or later, so each
// whole-hour shift up to MaxHours is tried (or only the one known from both time zones). A session must overlap the
// window by at least half of the shorter of the two. A raider who logged out or disconnected mid-raid has it in
// several sessions: at each shift, the sessions that overlap that much are pieces of the raid, so a raid before or
// after it, mostly outside the window, isn't. The game writes no leave line when a player logs out or disconnects, so
// a piece the raider left (or that ended with the raid disbanding) is a raid of its own, as is one more than
// SessionFinder.LongBreak before the next. Each raid's pieces count as one stretch, from the first's start to the
// last's end. The closest shift and stretch win: the distance between the start times plus between the end times, plus
// a cost for the shift: HourCost for each hour up to ZoneHours (the spread of US time zones, where nearly every raider
// is), and FarHourCost for each hour beyond, so a raid that only lines up from a far-off clock doesn't beat tonight's
// raid joined late or left early. A raider's own clock still wins between two raids that both line up, and a stretch
// inside the window isn't moved an hour just to line up one end. Ties go to the smaller shift.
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

    // maxHours: the furthest shift tried (0 for a log known to be on the window's own clock). hours: the shift, when both
    // clocks' time zones are known; then no other is tried.
    public static WindowMatch? Find(IReadOnlyCollection<LogSession> sessions, DateTime start, DateTime end,
        int maxHours = MaxHours, int? hours = null)
    {
        if (end < start) throw new ArgumentException("The raid ends before it starts.");
        int[] shifts = hours is int known ? [known] : [.. Enumerable.Range(-maxHours, 2 * maxHours + 1)];
        return Best(sessions.Where(s => s.LikelyRaid), start, end, shifts, hours.HasValue)
            ?? Best(sessions.Where(s => !s.LikelyRaid), start, end, shifts, hours.HasValue);
    }

    // How one stretch of time (from, to on one clock) lines up with a window (start, end on another), by the rule above:
    // the closest whole-hour shift, or null when none overlaps enough. The raid server matches raid pages with it too.
    public static WindowShift? Line(DateTime from, DateTime to, DateTime start, DateTime end, int maxHours = MaxHours)
    {
        WindowShift? best = null;
        for (var hours = -maxHours; hours <= maxHours; hours++)
        {
            var (a, b) = (from.AddHours(hours), to.AddHours(hours));
            if (Overlap(a, b, start, end) is not { } overlap) continue;
            var startGap = (a - start).Duration();
            var endGap = (b - end).Duration();
            var cost = startGap + endGap + ShiftCost(hours);
            if (best != null && (cost, Math.Abs(hours)).CompareTo((best.Cost, Math.Abs(best.Hours))) >= 0) continue;
            best = new(hours, Fit(startGap, endGap), overlap, cost);
        }
        return best;
    }

    // How long a stretch overlaps the window, when that's at least half of the shorter of the two; else null.
    private static TimeSpan? Overlap(DateTime from, DateTime to, DateTime start, DateTime end)
    {
        var overlap = (to < end ? to : end) - (from > start ? from : start);
        var shorter = TimeSpan.FromTicks(Math.Min((to - from).Ticks, (end - start).Ticks));
        return overlap < TimeSpan.Zero || overlap * 2 < shorter ? null : overlap;
    }

    private static WindowFit Fit(TimeSpan startGap, TimeSpan endGap) => (startGap <= Edge, endGap <= Edge) switch
    {
        (true, true) => WindowFit.Whole,
        (true, false) => WindowFit.Start,
        (false, true) => WindowFit.End,
        _ => WindowFit.Part
    };

    private static WindowMatch? Best(IEnumerable<LogSession> sessions, DateTime start, DateTime end, int[] shifts,
        bool known)
    {
        var candidates = sessions.OrderBy(s => s.Start).ToArray();
        WindowMatch? best = null;
        var bestRank = (Cost: TimeSpan.MaxValue, Hours: int.MaxValue);
        foreach (var hours in shifts)
        {
            var inside = candidates.Where(s => Overlap(s.Start.AddHours(hours), s.End.AddHours(hours), start, end) != null);
            foreach (var pieces in Raids(inside))
            {
                var (from, to) = (pieces[0].Start.AddHours(hours), pieces.Max(p => p.End).AddHours(hours));
                var startGap = (from - start).Duration();
                var endGap = (to - end).Duration();
                var rank = (Cost: startGap + endGap + ShiftCost(hours), Hours: Math.Abs(hours));
                if (rank.CompareTo(bestRank) >= 0) continue;
                var overlap = (to < end ? to : end) - (from > start ? from : start);
                best = new(Whole(pieces), hours, Fit(startGap, endGap), overlap) { Pieces = pieces, Known = known };
                bestRank = rank;
            }
        }
        return best;
    }

    // Sessions (oldest first) grouped into raids: the next session continues a raid only when the raid's last piece
    // ended without the raider leaving and the next began within SessionFinder.LongBreak of it.
    private static IEnumerable<LogSession[]> Raids(IEnumerable<LogSession> sessions)
    {
        List<LogSession> raid = [];
        foreach (var session in sessions)
        {
            if (raid.Count > 0)
            {
                var last = raid.MaxBy(p => p.End)!;
                if (last.Left || session.Start - last.End > SessionFinder.LongBreak)
                {
                    yield return [.. raid];
                    raid = [];
                }
            }
            raid.Add(session);
        }
        if (raid.Count > 0) yield return [.. raid];
    }

    // A raid in pieces as one session: joined as the first piece was, ended as the last one did, each later piece a rejoin.
    private static LogSession Whole(LogSession[] pieces) => pieces.Length == 1 ? pieces[0]
        : new(pieces[0].Start, pieces.Max(p => p.End), pieces[0].Joined, pieces[^1].Left,
            pieces.Sum(p => p.Rejoins) + pieces.Length - 1, pieces.Any(p => p.RaidSignals)) { InvitedAt = pieces[0].InvitedAt };
}

// Hours: what to add to the first clock to read the second's. Cost: how far apart they still are, plus the shift's cost.
public sealed record WindowShift(int Hours, WindowFit Fit, TimeSpan Overlap, TimeSpan Cost);
