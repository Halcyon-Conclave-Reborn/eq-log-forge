namespace Forge;

public sealed record Slice(DateTime Start, DateTime End, int Count, Dictionary<string, int> Seen);
public sealed record Difference(string Actor, long[] Seen, long Combined, long Missing, int Uncertain, long UncertainAmount,
    long LagAmount)
{
    // If every possible-lag pair were one event recorded late instead of two.
    public long AtLeast => Combined - LagAmount;
    // If every uncertain one-second match were really two separate events instead of one.
    public long UpTo => Combined + UncertainAmount;
}
public sealed record Period(DateTime Start, DateTime End, string Target, int Events);

public sealed class Analysis
{
    // A period's Target when nothing in it took damage.
    public const string NoTarget = "Activity";

    public Raid Raid { get; }
    public string[] Names { get; }
    public TimelineIndex Timeline { get; }
    public Slice[] Bins { get; }
    public int Combat { get; }
    public int Recovered { get; }
    public int Uncertain { get; }
    public int LeanMatches { get; }
    public int PossibleLag { get; }
    // The later row of each possible-lag pair: the copy that would go if the pair were one event recorded late.
    public IReadOnlySet<UnionEvent> LagCopies { get; }
    public int Observations { get; }
    public IReadOnlyList<Period> Periods { get; }
    public ObserverStatus[] Statuses { get; }

    public Analysis(Raid raid)
    {
        Raid = raid;
        Statuses = ObserverStatus.Collect(raid);
        Names = raid.Result.Alignments.Where(a => a.Offset.HasValue).Select(a => a.Character)
            .OrderByDescending(name => name == raid.Reference).ThenBy(name => name).ToArray();
        var events = raid.Result.Events;
        Timeline = new(raid, Names, Statuses);
        Bins = Timeline.Slices(raid.Start, raid.End, 90);
        Combat = Bins.Sum(b => b.Count);
        Recovered = Combat - Bins.Sum(b => b.Seen.GetValueOrDefault(raid.Reference));
        List<Period> periods = [];
        var targets = new Dictionary<string, long>(StringComparer.OrdinalIgnoreCase);
        DateTime begin = default, previous = default;
        int count = 0;
        // A raid event that resets sends the raid away, so a period ends there however soon the raid fights again.
        var resets = RaidResets.Times(raid);
        var reset = 0;
        void ClosePeriod()
        {
            if (count != 0)
                periods.Add(new(begin, previous, targets.Count > 0 ? targets.MaxBy(t => t.Value).Key : NoTarget, count));
            count = 0;
            targets.Clear();
        }
        foreach (var item in events)
        {
            Observations += item.Witnesses.Count;
            if (item.Uncertain) Uncertain++;
            if (item.LeanMatch) LeanMatches++;
            if (item.PossibleLag) PossibleLag++;
            var e = item.Representative;
            if (!e.IsCombat) continue;
            var crossed = false;
            for (; reset < resets.Length && resets[reset] < item.Time; reset++) crossed = true;
            if ((item.Time - previous).TotalSeconds > 45 || crossed) ClosePeriod();
            if (count++ == 0) begin = item.Time;
            previous = item.Time;
            if (e.Kind == EventKind.Damage) targets[e.Target] = targets.GetValueOrDefault(e.Target) + e.Amount;
        }
        ClosePeriod();
        Periods = periods;
        LagCopies = PairLag(events);
    }

    private static HashSet<UnionEvent> PairLag(IReadOnlyList<UnionEvent> events)
    {
        var copies = new HashSet<UnionEvent>(ReferenceEqualityComparer.Instance);
        var open = new Dictionary<string, List<UnionEvent>>(StringComparer.Ordinal);
        foreach (var row in events)
        {
            if (!row.PossibleLag) continue;
            var key = row.Representative.Signature;
            if (!open.TryGetValue(key, out var rows)) open[key] = rows = [];
            rows.RemoveAll(r => row.Time - r.Time > TimeSpan.FromSeconds(3));
            var match = rows.FirstOrDefault(r => row.Time - r.Time >= TimeSpan.FromSeconds(2) &&
                !r.Witnesses.Any(a => row.Witnesses.Any(b => a.Character == b.Character)));
            if (match == null) rows.Add(row);
            else
            {
                rows.Remove(match);
                copies.Add(row);
            }
        }
        return copies;
    }

    public IEnumerable<UnionEvent> Range(DateTime start, DateTime end)
    {
        var events = Raid.Result.Events;
        int low = 0, high = events.Count;
        while (low < high)
        {
            var mid = low + (high - low) / 2;
            if (events[mid].Time < start) low = mid + 1;
            else high = mid;
        }
        for (var i = low; i < events.Count && events[i].Time <= end; i++)
            yield return events[i];
    }

    public IEnumerable<UnionEvent> MetricEvents(DateTime start, DateTime end, EventKind kind,
        bool byTarget, string? actor = null)
    {
        foreach (var item in Range(start, end))
        {
            var e = item.Representative;
            if (e.Kind == kind && (actor == null ||
                (byTarget ? e.Target : e.Actor).Equals(actor, StringComparison.OrdinalIgnoreCase)))
                yield return item;
        }
    }

    public Difference[] Compare(DateTime start, DateTime end, EventKind kind, bool byTarget = false)
    {
        var indexes = Names.Select((name, index) => (name, index)).ToDictionary(v => v.name, v => v.index);
        var totals = new Dictionary<string, (long[] Seen, long Total, int Uncertain, long Doubt, long Lag)>(StringComparer.OrdinalIgnoreCase);
        foreach (var item in MetricEvents(start, end, kind, byTarget))
        {
            var e = item.Representative;
            var actor = byTarget ? e.Target : e.Actor;
            if (!totals.TryGetValue(actor, out var row)) row = (new long[Names.Length], 0, 0, 0, 0);
            foreach (var witness in item.Witnesses) row.Seen[indexes[witness.Character]] += e.Amount;
            totals[actor] = (row.Seen, row.Total + e.Amount, row.Uncertain + (item.Uncertain ? 1 : 0),
                row.Doubt + (item.Uncertain ? e.Amount : 0), row.Lag + (LagCopies.Contains(item) ? e.Amount : 0));
        }
        return totals.Select(p => new Difference(p.Key, p.Value.Seen, p.Value.Total,
            p.Value.Total - p.Value.Seen[0], p.Value.Uncertain, p.Value.Doubt, p.Value.Lag)).OrderByDescending(row => row.Missing)
            .ThenByDescending(row => row.Combined).ToArray();
    }
}
