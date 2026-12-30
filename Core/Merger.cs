namespace Forge;

public static class Merger
{
    private const int MaxOffset = 24 * 60 * 60;
    private const int MinimumEvidence = 3;
    private sealed record Edge(int From, int To, int Correction, int Evidence);

    public static Reconstruction Merge(IReadOnlyList<Capture> logs, string reference, DateTime start,
        DateTime end, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (start > end) throw new ArgumentException("End precedes start.", nameof(end));
        var sources = logs.OrderByDescending(c => c.Source.Character.Equals(reference, StringComparison.OrdinalIgnoreCase))
            .ThenBy(c => c.Source.Character, StringComparer.OrdinalIgnoreCase).ToArray();
        if (sources.Length == 0 || !sources[0].Source.Character.Equals(reference, StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Reference character not found.", nameof(reference));

        var alignments = Align(sources, start, end, token);
        var events = Union(sources, alignments, start, end, token);
        return new Reconstruction(alignments, events) { Leans = LearnLean(events, alignments, token) };
    }

    private const int MinimumLean = 20;

    // PC clocks differ by a fraction of a second and EQ stamps whole seconds, so one log often records a shared hit
    // a second after another. When nearly every one-second match between two logs leans the same way, a match in
    // that direction is ordinary timing. Matches against it, or between logs without a learned lean, stay uncertain.
    private static List<ClockLean> LearnLean(List<UnionEvent> events, Alignment[] alignments, CancellationToken token)
    {
        var shifts = alignments.Where(a => a.Offset.HasValue).ToDictionary(a => a.Character, a => a.Offset!.Value);
        var counts = new Dictionary<(string Early, string Late), int>();
        var sides = new (string[] Early, string[] Late)?[events.Count];
        for (var i = 0; i < events.Count; i++)
        {
            token.ThrowIfCancellationRequested();
            if (!events[i].Uncertain) continue;
            var seconds = events[i].Witnesses.GroupBy(w => w.Event.Time.AddSeconds(shifts[w.Character]))
                .OrderBy(g => g.Key).ToArray();
            if (seconds.Length != 2 || seconds[1].Key - seconds[0].Key != TimeSpan.FromSeconds(1)) continue;
            var early = seconds[0].Select(w => w.Character).Distinct().ToArray();
            var late = seconds[1].Select(w => w.Character).Distinct().ToArray();
            if (early.Intersect(late).Any()) continue;
            sides[i] = (early, late);
            foreach (var e in early)
                foreach (var l in late)
                    counts[(e, l)] = counts.GetValueOrDefault((e, l)) + 1;
        }
        var leans = counts.Keys.Select(k => string.CompareOrdinal(k.Early, k.Late) < 0 ? k : (k.Late, k.Early)).Distinct()
            .Select(pair =>
            {
                int later = counts.GetValueOrDefault(pair), earlier = counts.GetValueOrDefault((pair.Item2, pair.Item1));
                var lean = later >= earlier
                    ? new ClockLean(pair.Item1, pair.Item2, later, earlier)
                    : new ClockLean(pair.Item2, pair.Item1, earlier, later);
                return lean with { Learned = lean.Agree >= MinimumLean && 20L * lean.Against <= lean.Agree + lean.Against };
            })
            .OrderByDescending(l => l.Early == alignments[0].Character || l.Late == alignments[0].Character)
            .ThenByDescending(l => l.Agree).ToList();
        var learned = leans.Where(l => l.Learned).Select(l => (l.Early, l.Late)).ToHashSet();
        for (var i = 0; i < events.Count; i++)
            if (sides[i] is ({ } early, { } late) && early.All(e => late.All(l => learned.Contains((e, l)))))
                events[i] = events[i] with { Uncertain = false, LeanMatch = true };
        return leans;
    }

    private static Alignment[] Align(Capture[] sources, DateTime start, DateTime end, CancellationToken token)
    {
        var result = new Alignment[sources.Length];
        result[0] = new(sources[0].Source.Character, 0, 0, "Reference clock");
        if (sources.Length == 1) return result;

        var anchors = sources.Select(c => Anchors(c, token)).ToArray();
        var offsets = sources.Select(_ => new List<int>()).ToArray();
        var conflicts = new bool[sources.Length];
        var frontier = new PriorityQueue<Edge, (int, int, int)>();
        void Offer(int index)
        {
            // A newly synchronized observer can vouch for peers only during the actual raid.
            var shift = result[index].Offset!.Value;
            var first = start.Ticks / TimeSpan.TicksPerSecond - shift;
            var last = end.Ticks / TimeSpan.TicksPerSecond - shift;
            for (var j = 0; j < sources.Length; j++)
            {
                if (result[j] != null) continue;
                var e = Estimate(index, j, anchors, first, last, token, out bool conflicting);
                if (e == null)
                {
                    conflicts[j] |= conflicting;
                    continue;
                }
                if (Math.Abs(shift + e.Correction) > MaxOffset) continue;
                offsets[j].Add(shift + e.Correction);
                frontier.Enqueue(e, (-e.Evidence, e.From, e.To));
            }
        }
        Offer(0);
        while (frontier.TryDequeue(out var edge, out _))
        {
            token.ThrowIfCancellationRequested();
            if (result[edge.To] is not null) continue;
            var offset = result[edge.From].Offset!.Value + edge.Correction;
            if (Math.Abs(offset) > MaxOffset) continue;
            var name = sources[edge.To].Source.Character;
            if (conflicts[edge.To] || offsets[edge.To].Any(estimate => Math.Abs(estimate - offset) > 1))
            {
                result[edge.To] = new(name, null, 0, "Conflicting clock paths");
                continue;
            }
            result[edge.To] = new(name, offset, edge.Evidence, $"Aligned via {result[edge.From].Character}");
            Offer(edge.To);
        }
        for (int i = 1; i < result.Length; i++)
            result[i] ??= new(sources[i].Source.Character, null, 0, conflicts[i]
                ? "Conflicting or changing clock offsets"
                : "Insufficient reliable overlap with reference clock within 24 hours");
        return result;
    }

    private static Dictionary<string, long> Anchors(Capture source, CancellationToken token)
    {
        var unique = new Dictionary<string, long>(StringComparer.Ordinal);
        foreach (var e in source.Events)
        {
            token.ThrowIfCancellationRequested();
            if (e.Kind is not (EventKind.Damage or EventKind.Heal) || e.Signature.Length == 0) continue;
            if (!unique.TryAdd(e.Signature, e.Time.Ticks / TimeSpan.TicksPerSecond))
                unique[e.Signature] = -1;
        }
        return unique;
    }

    private readonly record struct Vote(int Count, long First, long Last)
    {
        public Vote Add(long second) => Count == 0
            ? new(1, second, second)
            : new(Count + 1, Math.Min(First, second), Math.Max(Last, second));
    }

    private static Edge? Estimate(int i, int j, Dictionary<string, long>[] anchors,
        long first, long last, CancellationToken token, out bool conflicting)
    {
        conflicting = false;
        var votes = new Dictionary<long, Vote>();
        int total = 0;
        foreach (var (signature, left) in anchors[i])
        {
            token.ThrowIfCancellationRequested();
            if (left < first || left > last || !anchors[j].TryGetValue(signature, out var right) || right < 0) continue;
            total++;
            long delta = left - right;
            votes[delta] = votes.GetValueOrDefault(delta).Add(left);
        }
        if (total < MinimumEvidence) return null;

        // The centre must itself be observed; two separate peaks must not invent a midpoint.
        long best = 0;
        int support = 0, peak = 0;
        foreach (var (delta, vote) in votes)
        {
            token.ThrowIfCancellationRequested();
            int nearby = vote.Count + votes.GetValueOrDefault(delta - 1).Count + votes.GetValueOrDefault(delta + 1).Count;
            if (vote.Count > peak || vote.Count == peak && (nearby > support || nearby == support && delta < best))
                (best, support, peak) = (delta, nearby, vote.Count);
        }
        // Even signatures unique within each capture can coincide across unrelated
        // fights. A scattered minority is not evidence of a second clock regime.
        if (support < MinimumEvidence || 3L * support < 2L * total)
        {
            conflicting = support >= MinimumEvidence && votes.Any(pair =>
                Math.Abs(pair.Key - best) > 1 && pair.Value.Count >= MinimumEvidence &&
                pair.Value.First != pair.Value.Last);
            return null;
        }
        var main = votes[best];
        long firstLeft = main.First, firstRight = firstLeft - best;
        bool spansLeft = false, spansRight = false;
        foreach (var (delta, vote) in votes)
        {
            token.ThrowIfCancellationRequested();
            if (Math.Abs(delta - best) > 1)
            {
                bool separatePeriod = vote.Last < main.First || vote.First > main.Last;
                if (vote.Count >= MinimumEvidence && vote.First != vote.Last &&
                    (separatePeriod || 10L * vote.Count >= support))
                {
                    conflicting = true;
                    return null;
                }
                continue;
            }
            spansLeft |= vote.First != firstLeft || vote.Last != firstLeft;
            spansRight |= vote.First - delta != firstRight || vote.Last - delta != firstRight;
        }
        return spansLeft && spansRight && Math.Abs(best) <= 2 * MaxOffset
            ? new Edge(i, j, (int)best, support) : null;
    }

    private sealed class Row(DateTime time)
    {
        public DateTime Time { get; } = time;
        public List<Witness> Witnesses { get; } = [];
        public bool Uncertain { get; set; }
    }

    private static List<UnionEvent> Union(Capture[] sources, Alignment[] alignments,
        DateTime start, DateTime end, CancellationToken token)
    {
        var seconds = new SortedDictionary<DateTime, List<Witness>>();
        for (int i = 0; i < sources.Length; i++)
        {
            if (alignments[i].Offset is not int correction) continue;
            foreach (var e in sources[i].Events)
            {
                token.ThrowIfCancellationRequested();
                if (!e.Exportable) continue;
                var ticks = e.Time.Ticks + correction * TimeSpan.TicksPerSecond;
                if (ticks < start.Ticks || ticks > end.Ticks) continue;
                var time = new DateTime(ticks, e.Time.Kind);
                if (!seconds.TryGetValue(time, out var bucket)) seconds.Add(time, bucket = []);
                bucket.Add(new(alignments[i].Character, e));
            }
        }

        var output = new List<UnionEvent>();
        var pending = new LinkedList<Row>();
        Dictionary<string, List<LinkedListNode<Row>>> previous = [];
        void Flush()
        {
            foreach (var row in pending)
                if (row.Witnesses.Count != 0) output.Add(new(row.Time, row.Witnesses, row.Uncertain));
        }
        foreach (var (time, bucket) in seconds)
        {
            token.ThrowIfCancellationRequested();
            var current = new Dictionary<string, List<LinkedListNode<Row>>>(StringComparer.Ordinal);
            var rows = new LinkedList<Row>();
            var counts = new Dictionary<string, int>(StringComparer.Ordinal);
            string? character = null;
            LinkedListNode<Row>? unplaced = null;
            // The nth observation by each source claims the nth slot, preserving multiplicity.
            foreach (var witness in bucket)
            {
                token.ThrowIfCancellationRequested();
                if (character != witness.Character)
                {
                    character = witness.Character;
                    counts.Clear();
                    unplaced = null;
                }
                var key = witness.Event.Signature;
                if (!current.TryGetValue(key, out var slots)) current.Add(key, slots = []);
                int index = counts.GetValueOrDefault(key);
                counts[key] = index + 1;
                if (index == slots.Count)
                {
                    var node = rows.AddLast(new Row(time));
                    slots.Add(node);
                    unplaced ??= node;
                }
                else
                {
                    // Insert peer-only lines before the next common line, without
                    // changing relative order already established by earlier sources.
                    while (unplaced is not null)
                    {
                        var node = unplaced;
                        unplaced = node.Next;
                        rows.Remove(node);
                        rows.AddBefore(slots[index], node);
                    }
                }
                slots[index].Value.Witnesses.Add(witness);
            }
            if (pending.First is not null && time - pending.First.Value.Time == TimeSpan.FromSeconds(1))
                foreach (var (key, slots) in current)
                    if (previous.TryGetValue(key, out var prior))
                        Pair(prior, slots, alignments[0].Character, token);
            Flush();
            pending = rows;
            previous = current;
        }
        Flush();
        FlagDelayedCopies(output, token);
        RepairCrossedRepeats(output, alignments[0].Character, token);
        FoldLootEchoes(output, token);
        return output;
    }

    // Every log in range writes each loot line once, and the game repeats one only when it happens again, so within a
    // few seconds a loot line happened as many times as the log that saw it most often recorded it. A slow log can
    // stamp its copy two seconds late, past one-second pairing; such a copy joins a row that lacks that log.
    private static void FoldLootEchoes(List<UnionEvent> events, CancellationToken token)
    {
        var window = TimeSpan.FromSeconds(3);
        var clusters = new Dictionary<string, List<int>>(StringComparer.Ordinal);
        HashSet<int> remove = [];
        void Fold(List<int> cluster)
        {
            if (cluster.Count < 2) return;
            var most = cluster.SelectMany(i => events[i].Witnesses.Select(w => w.Character).Distinct())
                .CountBy(name => name).Max(p => p.Value);
            if (cluster.Count <= most) return;
            var keep = cluster.OrderByDescending(i => events[i].Witnesses.Count).ThenBy(i => i).Take(most).Order().ToArray();
            var witnesses = keep.ToDictionary(i => i, i => events[i].Witnesses.ToList());
            foreach (var extra in cluster.Except(keep))
            {
                foreach (var witness in events[extra].Witnesses)
                {
                    var home = keep.Where(i => witnesses[i].All(w => w.Character != witness.Character))
                        .OrderBy(i => Math.Abs((events[i].Time - events[extra].Time).Ticks)).ThenBy(i => i).FirstOrDefault(-1);
                    if (home >= 0) witnesses[home].Add(witness);
                }
                remove.Add(extra);
            }
            foreach (var i in keep)
                if (witnesses[i].Count != events[i].Witnesses.Count)
                    events[i] = events[i] with { Witnesses = witnesses[i] };
        }
        for (int i = 0; i < events.Count; i++)
        {
            token.ThrowIfCancellationRequested();
            var e = events[i].Representative;
            if (e.Kind != EventKind.Loot) continue;
            if (clusters.TryGetValue(e.Signature, out var cluster) && events[i].Time - events[cluster[^1]].Time <= window)
            {
                cluster.Add(i);
                continue;
            }
            if (cluster != null) Fold(cluster);
            clusters[e.Signature] = [i];
        }
        foreach (var cluster in clusters.Values) Fold(cluster);
        if (remove.Count == 0) return;
        int index = 0;
        events.RemoveAll(_ => remove.Contains(index++));
    }

    // A sees X,Y,X at t,t+1,t+1 and B sees X,Y,X at t+1,t+1,t+2. Matching X at
    // t+1 first crosses the order of Y. Only re-pair when both logs prove that ordering.
    // A and B are groups: with three or more logs, several observers can share each clock.
    private static void RepairCrossedRepeats(List<UnionEvent> events, string reference, CancellationToken token)
    {
        var candidates = new Dictionary<string, List<int>>();
        for (int i = 0; i < events.Count; i++)
        {
            token.ThrowIfCancellationRequested();
            var row = events[i];
            if (!row.PossibleLag) continue;
            var key = row.Representative.Signature;
            if (!candidates.TryGetValue(key, out var indexes)) candidates[key] = indexes = [];
            indexes.Add(i);
        }
        HashSet<int> remove = [];
        foreach (var indexes in candidates.Values)
            for (int j = 1; j < indexes.Count; j++)
            {
                token.ThrowIfCancellationRequested();
                int left = indexes[j - 1], right = indexes[j];
                var early = events[left];
                var late = events[right];
                if (remove.Contains(left) || early.Uncertain || late.Time - early.Time != TimeSpan.FromSeconds(2)) continue;
                var a = early.Witnesses;
                var b = late.Witnesses;
                if (a.Any(x => b.Any(y => x.Character == y.Character))) continue;
                int middle = -1;
                for (int k = left + 1; k < right; k++)
                {
                    var item = events[k];
                    if (item.Representative.Signature != early.Representative.Signature) continue;
                    if (middle >= 0 || item.Uncertain || item.Witnesses.Count != a.Count + b.Count ||
                        item.Time != early.Time.AddSeconds(1))
                    {
                        middle = -1;
                        break;
                    }
                    middle = k;
                }
                if (middle < 0) continue;
                var center = events[middle];
                var a2 = a.Select(w => center.Witnesses.FirstOrDefault(c => c.Character == w.Character)).ToArray();
                var b1 = b.Select(w => center.Witnesses.FirstOrDefault(c => c.Character == w.Character)).ToArray();
                if (a2.Contains(null) || b1.Contains(null)) continue;
                var verified = false;
                for (int k = left + 1; k < right && !verified; k++)
                {
                    var item = events[k];
                    var e = item.Representative;
                    var x = a[0].Event;
                    if (item.Uncertain || e.Kind != x.Kind || e.Amount == x.Amount ||
                        !e.Actor.Equals(x.Actor, StringComparison.OrdinalIgnoreCase) ||
                        !e.Target.Equals(x.Target, StringComparison.OrdinalIgnoreCase)) continue;
                    bool Between(Witness first, Witness second) => item.Witnesses.Any(w =>
                        w.Character == first.Character && first.Event.Line < w.Event.Line && w.Event.Line < second.Event.Line);
                    verified = a.Select((w, i) => Between(w, a2[i]!)).All(ok => ok) &&
                        b.Select((w, i) => Between(b1[i]!, w)).All(ok => ok);
                }
                if (!verified) continue;
                Witness[] Lead(IEnumerable<Witness?> witnesses) =>
                    witnesses.OfType<Witness>().OrderByDescending(w => w.Character == reference).ToArray();
                if (b.Any(w => w.Character == reference))
                {
                    events[middle] = new(center.Time, Lead(b1.Concat(a)), true);
                    events[right] = new(late.Time, Lead(b.Concat(a2)), true);
                    remove.Add(left);
                }
                else
                {
                    events[left] = new(early.Time, Lead(a.Concat(b1)), true);
                    events[middle] = new(center.Time, Lead(a2.Concat(b)), true);
                    remove.Add(right);
                }
            }
        if (remove.Count == 0) return;
        int index = 0;
        events.RemoveAll(_ => remove.Contains(index++));
    }

    // Two or three seconds is also a legitimate repeat. Keep both rows and let the reviewer see the evidence.
    private static void FlagDelayedCopies(List<UnionEvent> events, CancellationToken token)
    {
        var recent = new Dictionary<string, List<UnionEvent>>();
        int oldest = 0;
        foreach (var row in events)
        {
            token.ThrowIfCancellationRequested();
            while (row.Time - events[oldest].Time > TimeSpan.FromSeconds(3))
            {
                var old = events[oldest++];
                if (recent.TryGetValue(old.Representative.Signature, out var rows))
                {
                    rows.Remove(old);
                    if (rows.Count == 0) recent.Remove(old.Representative.Signature);
                }
            }
            if (row.Representative.Kind is not (EventKind.Damage or EventKind.Heal)) continue;
            var key = row.Representative.Signature;
            if (!recent.TryGetValue(key, out var prior)) recent[key] = prior = [];
            foreach (var other in prior)
            {
                if (row.Time - other.Time < TimeSpan.FromSeconds(2)) break;
                if (other.Witnesses.Any(a => row.Witnesses.Any(b => a.Character == b.Character))) continue;
                row.PossibleLag = other.PossibleLag = true;
            }
            prior.Add(row);
        }
    }

    private static void Pair(List<LinkedListNode<Row>> prior, List<LinkedListNode<Row>> current,
        string reference, CancellationToken token)
    {
        // Later slots have subsets of earlier witness sets. Try the smallest available
        // prior set first; if it overlaps, no larger set can match this current slot.
        int index = prior.Count - 1;
        foreach (var node in current)
        {
            token.ThrowIfCancellationRequested();
            while (index >= 0 && prior[index].Value.Uncertain) index--;
            if (index < 0) break;
            var next = node.Value;
            var last = prior[index].Value;
            if (last.Witnesses.Any(a => next.Witnesses.Any(b => a.Character == b.Character))) continue;
            index--;
            last.Uncertain = next.Uncertain = true;
            var (keep, drop) = next.Witnesses[0].Character == reference ? (next, last) : (last, next);
            keep.Witnesses.AddRange(drop.Witnesses);
            drop.Witnesses.Clear();
        }
    }
}
