namespace Forge;

public sealed record DifferenceBucket(DateTime Start, DateTime End, int Count, long Amount);

// Side is "Missed by X" (Lane = X's position in the selection), "Seen by all" (Lane -1) or "Other logs only" (Lane -2).
public sealed record ContextSummary(string Side, int Lane, string Context, int Count, long Amount, double? Share,
    DifferenceBucket[] Buckets, EventDifference[] Rows)
{
    public const int Shared = -1, Elsewhere = -2;
}

public sealed record DifferenceSummary(DateTime Start, DateTime End, ContextSummary[] Contexts, long Peak)
{
    // An event two observers missed appears under each of them; shares are within each Side.
    // A shared time grid and amount scale keep the bars comparable across contexts.
    public static DifferenceSummary Create(IEnumerable<EventDifference> events, IReadOnlyList<string> observers,
        DateTime start, DateTime end, int maxBins = 72)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(maxBins);
        if (end < start) throw new ArgumentOutOfRangeException(nameof(end));
        var width = (int)(end - start).TotalSeconds / maxBins + 1;
        var lanes = observers.Select((name, index) => (name, index)).ToDictionary(p => p.name, p => p.index);
        IEnumerable<(string Side, int Lane, string Context, EventDifference Row)> Expand(EventDifference e) => e.Group switch
        {
            VisibilityGroup.All => [(observers.Count == 2 ? "Both" : "Seen by all", ContextSummary.Shared, "Shared observation", e)],
            VisibilityGroup.Neither => [("Other logs only", ContextSummary.Elsewhere, "Not in the selected logs", e)],
            _ => e.Missed.Select(s => ($"Missed by {s.Observer}", lanes[s.Observer], s.Reason, e))
        };
        var entries = events.Where(e => e.Time >= start && e.Time <= end).SelectMany(Expand)
            .GroupBy(x => (x.Side, x.Lane, x.Context)).ToArray();
        var totals = entries.GroupBy(g => g.Key.Side)
            .ToDictionary(side => side.Key, side => side.Sum(g => g.Sum(x => x.Row.Amount)));
        long peak = 0;
        var contexts = new List<ContextSummary>();
        foreach (var group in entries)
        {
            var (side, lane, context) = group.Key;
            var buckets = new List<DifferenceBucket>();
            foreach (var bin in group.GroupBy(x => (int)(x.Row.Time - start).TotalSeconds / width).OrderBy(g => g.Key))
            {
                var first = start.AddSeconds(bin.Key * width);
                var last = first.AddSeconds(Math.Min(width - 1, (end - first).TotalSeconds));
                var amount = bin.Sum(x => x.Row.Amount);
                buckets.Add(new(first, last, bin.Count(), amount));
                peak = Math.Max(peak, amount);
            }
            long sum = buckets.Sum(b => b.Amount);
            contexts.Add(new(side, lane, context, group.Count(), sum, totals[side] > 0 ? (double)sum / totals[side] : null,
                buckets.ToArray(), group.Select(x => x.Row).ToArray()));
        }
        return new(start, end, contexts.OrderBy(c => c.Lane >= 0 ? c.Lane : int.MaxValue - 2 - c.Lane)
            .ThenByDescending(c => c.Amount).ToArray(), peak);
    }
}
