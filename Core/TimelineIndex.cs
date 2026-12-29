using System.Text;

namespace Forge;

public sealed record CoverageGap(DateTime Start, DateTime End, int Missed, string? ReportingZone)
{
    public bool DifferentZone => ReportingZone != null;
    public string Label => $"{Missed:N0} {(Missed == 1 ? "event" : "events")} missed" +
        (DifferentZone ? " · Different zone" : "");
}

public sealed class TimelineIndex
{
    private readonly DateTime origin;
    private readonly int[] total;
    private readonly Dictionary<string, int[]> seen;
    private readonly Dictionary<string, ObserverStatus[]> statuses;
    private readonly Dictionary<string, Dictionary<string, Breakdown>> actors = new(StringComparer.OrdinalIgnoreCase);

    // Sorted seconds are a sparse index: a lower bound is the prefix count, including
    // repeated hits in one second, without a full day of counters per actor/type/log.
    private sealed class Breakdown
    {
        public readonly List<int> All = [];
        public readonly Dictionary<string, List<int>> Seen = new(StringComparer.OrdinalIgnoreCase);

        public int Missing(string name, int from, int until)
        {
            int Count(List<int> times) => Before(times, until) - Before(times, from);
            return Count(All) - (Seen.TryGetValue(name, out var times) ? Count(times) : 0);
        }

        private static int Before(List<int> times, int second)
        {
            int low = 0, high = times.Count;
            while (low < high)
            {
                int mid = low + (high - low) / 2;
                if (times[mid] < second) low = mid + 1;
                else high = mid;
            }
            return low;
        }
    }

    internal TimelineIndex(Raid raid, string[] names, ObserverStatus[] rows)
    {
        origin = raid.Start;
        total = new int[(int)(raid.End - origin).TotalSeconds + 2];
        seen = names.ToDictionary(n => n, _ => new int[total.Length], StringComparer.OrdinalIgnoreCase);
        statuses = rows.GroupBy(r => r.Character, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.ToArray(), StringComparer.OrdinalIgnoreCase);
        foreach (var item in raid.Result.Events)
        {
            var e = item.Representative;
            if (!e.IsCombat) continue;
            int second = (int)(item.Time - origin).TotalSeconds;
            total[second + 1]++;
            var actor = e.Actor.Length == 0 ? "Unknown actor" : e.Actor;
            if (!actors.TryGetValue(actor, out var types)) actors[actor] = types = [];
            var type = CombatType(e);
            if (!types.TryGetValue(type, out var group)) types[type] = group = new();
            group.All.Add(second);
            foreach (var witness in item.Witnesses)
            {
                if (!seen.TryGetValue(witness.Character, out var counts)) continue;
                counts[second + 1]++;
                if (!group.Seen.TryGetValue(witness.Character, out var times))
                    group.Seen[witness.Character] = times = [];
                times.Add(second);
            }
        }
        foreach (var counts in seen.Values.Append(total))
            for (int i = 1; i < counts.Length; i++) counts[i] += counts[i - 1];
    }

    private static string CombatType(Observation e)
    {
        if (e.Kind != EventKind.Damage) return e.Kind.ToString();
        // EqParser signatures use kind|actor|target|type|amount|spell.
        Span<Range> fields = stackalloc Range[5];
        var signature = e.Signature.AsSpan();
        if (signature.Split(fields, '|') < 5) return "Damage";
        var type = signature[fields[3]];
        if (type.StartsWith("DIRECT:")) return "Spell";
        if (type is "DOT") return "Spell (DoT)";
        if (type.StartsWith("SHIELD:") || type is "REVERSE SHIELD") return "Damage shield";
        if (type is "NON-MELEE") return "Non-melee";
        return "Melee";
    }

    private int Offset(DateTime time, int extra = 0) =>
        (int)Math.Clamp((time - origin).TotalSeconds + extra, 0, total.Length - 1);

    public Slice[] Slices(DateTime start, DateTime end, int maxBins)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(maxBins);
        if (end < start) return [];
        int seconds = (int)(end - start).TotalSeconds + 1;
        int width = (seconds - 1) / maxBins + 1;
        var bins = new Slice[(seconds - 1) / width + 1];
        int from = Offset(start);
        for (int i = 0; i < bins.Length; i++)
        {
            var last = start.AddSeconds(Math.Min(seconds, (i + 1) * width) - 1);
            int until = Offset(last, 1);
            var counts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            foreach (var (name, prefix) in seen)
            {
                int count = prefix[until] - prefix[from];
                if (count > 0) counts[name] = count;
            }
            bins[i] = new(start.AddSeconds(i * width), last, total[until] - total[from], counts);
            from = until;
        }
        return bins;
    }

    public IEnumerable<CoverageGap> Gaps(string name, IReadOnlyList<Slice> bins)
    {
        for (int i = 0; i < bins.Count;)
        {
            var first = bins[i].Start;
            int missed = 0;
            while (i < bins.Count && bins[i].Count > 0 && bins[i].Seen.GetValueOrDefault(name) == 0)
                missed += bins[i++].Count;
            if (missed == 0)
            {
                i++;
                continue;
            }
            var last = bins[i - 1].End;
            yield return new(first, last, missed, OtherCombatZone(name, first, last));
        }
    }

    private string? ZoneDuring(string name, DateTime start, DateTime end)
    {
        string? zone = null;
        foreach (var row in statuses.GetValueOrDefault(name) ?? [])
        {
            if (row.Start > end) break;
            if (row.Status is not ("Loading" or "Zone entry")) continue;
            if (row.Start > start) return null;
            const string entered = "You have entered ";
            zone = row.Status == "Zone entry" && row.Evidence.StartsWith(entered, StringComparison.OrdinalIgnoreCase)
                ? row.Evidence[entered.Length..].TrimEnd('.') : null;
        }
        return zone;
    }

    // Only use a stable, recorded zone for every participant who reported combat during the gap.
    private string? OtherCombatZone(string name, DateTime start, DateTime end)
    {
        if (ZoneDuring(name, start, end) is not { Length: > 0 } zone) return null;
        int from = Offset(start), until = Offset(end, 1);
        string? reportingZone = null;
        foreach (var (other, prefix) in seen)
        {
            if (prefix[until] == prefix[from]) continue;
            if (ZoneDuring(other, start, end) is not { Length: > 0 } peer ||
                zone.Equals(peer, StringComparison.OrdinalIgnoreCase) ||
                reportingZone != null && !reportingZone.Equals(peer, StringComparison.OrdinalIgnoreCase)) return null;
            reportingZone = peer;
        }
        return reportingZone;
    }

    public string Describe(string name, DateTime start, DateTime end)
    {
        var text = new StringBuilder($"{name}  {start:HH:mm:ss}–{end:HH:mm:ss}");
        int from = Offset(start), until = Offset(end, 1);
        int count = total[until] - total[from];
        if (count <= 0) text.AppendLine().Append("No combat events");
        else if (!seen.TryGetValue(name, out var prefix)) text.AppendLine().Append("No aligned log");
        else if (seen.Count == 1) text.AppendLine().Append($"{count:N0} combat events recorded · single log");
        else
        {
            int observed = prefix[until] - prefix[from];
            text.AppendLine().Append($"Seen {observed} of {count} ({100.0 * observed / count:0.#}%) · Missing {count - observed}");
            if (observed < count) AppendMissing(text, name, from, until);
            if (observed == 0 && OtherCombatZone(name, start, end) is { } otherZone)
                text.AppendLine().Append($"Different zone · Combat reported in {otherZone}");
        }
        var rows = statuses.GetValueOrDefault(name) ?? [];
        text.AppendLine().Append("Zone: ").Append(ZoneDuring(name, end, end) ?? "unknown");
        foreach (var row in rows)
        {
            if (row.Start > end) break;
            if (row.Last >= start)
                text.AppendLine().Append($"{row.Start:HH:mm:ss} {row.Status}: {row.Evidence}");
        }
        return text.ToString();
    }

    private void AppendMissing(StringBuilder text, string name, int from, int until)
    {
        Dictionary<string, int> byActor = [], byType = [];
        foreach (var (actor, types) in actors)
        {
            foreach (var (type, group) in types)
            {
                int missing = group.Missing(name, from, until);
                if (missing == 0) continue;
                byActor[actor] = byActor.GetValueOrDefault(actor) + missing;
                byType[type] = byType.GetValueOrDefault(type) + missing;
            }
        }
        static string Summary(Dictionary<string, int> counts, int limit) => string.Join(", ",
            counts.OrderByDescending(p => p.Value).Take(limit).Select(p => $"{p.Key} {p.Value}"));
        text.AppendLine().Append("Missing by actor: ").Append(Summary(byActor, 4));
        if (byActor.Count > 4) text.Append($" +{byActor.Count - 4} more");
        text.AppendLine().Append("Missing by type: ").Append(Summary(byType, byType.Count));
    }
}
