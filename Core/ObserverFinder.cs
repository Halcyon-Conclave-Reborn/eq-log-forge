namespace Forge;

public sealed record ObserverHint(string Character, int Matches, int Peers);

public static class ObserverFinder
{
    private const string Self = "You";
    private const int MaxKeys = 10000;
    private const int MinimumMatches = 5;
    private readonly record struct Key(EventKind Kind, bool AsActor, string Other, string Attack);
    private readonly record struct Signal(Key Key, string Name);

    public static Dictionary<LogSource, ObserverHint> Suggest(IReadOnlyList<LogSource> unknown,
        IReadOnlyList<LogSource> known, CancellationToken token = default)
    {
        Dictionary<LogSource, ObserverHint> hints = [];
        if (unknown.Count == 0 || known.Count + unknown.Count < 2) return hints;
        var inputs = unknown.Concat(known).Distinct().ToArray();
        var signatures = new Dictionary<LogSource, Dictionary<Key, long>>();
        var needed = new HashSet<Key>();
        long first = long.MaxValue, last = long.MinValue;
        foreach (var source in unknown)
        {
            var own = new Dictionary<Key, long>();
            LogReader.Scan(source, token, (time, line, action) =>
            {
                if (!action.Contains("you", StringComparison.OrdinalIgnoreCase) ||
                    Parse(source, time, line, action) is not { } e) return;
                bool actor = e.Actor == Self;
                if (actor == (e.Target == Self)) return;
                var key = Signature(e, actor);
                long second = time.Ticks / TimeSpan.TicksPerSecond;
                if (own.ContainsKey(key)) own[key] = -1;
                else if (own.Count < MaxKeys)
                {
                    own.Add(key, second);
                    first = Math.Min(first, second);
                    last = Math.Max(last, second);
                }
            });
            signatures[source] = own;
            needed.UnionWith(own.Where(p => p.Value >= 0).Select(p => p.Key));
        }
        if (needed.Count < MinimumMatches) return hints;

        var proposals = unknown.ToDictionary(s => s, _ => new List<ObserverHint>());
        foreach (var peer in inputs)
        {
            if (unknown.All(s => s.SameFile(peer))) continue;
            var seen = new Dictionary<Signal, long>();
            LogReader.Scan(peer, token, (time, line, action) =>
            {
                long second = time.Ticks / TimeSpan.TicksPerSecond;
                if (second < first - 86400 || second > last + 86400 ||
                    Parse(peer, time, line, action) is not { } e) return;
                Record(e, true, second);
                Record(e, false, second);
            });
            foreach (var source in unknown)
            {
                if (source.SameFile(peer)) continue;
                var match = Vote(signatures[source], seen, token);
                if (match != null) proposals[source].Add(match);
            }

            void Record(Observation e, bool actor, long second)
            {
                var name = actor ? e.Actor : e.Target;
                if (name.Length is < 1 or > 24 || name == Self || !name.All(char.IsAsciiLetter)) return;
                var key = Signature(e, actor);
                if (!needed.Contains(key)) return;
                var signal = new Signal(key, name.ToUpperInvariant());
                if (!seen.TryAdd(signal, second)) seen[signal] = -1;
            }
        }
        foreach (var (source, votes) in proposals)
        {
            if (votes.Count == 0 || votes.Any(v => v.Character != votes[0].Character)) continue;
            // Peers may have seen the same attacks; never add their counts together.
            hints[source] = new(votes[0].Character, votes.Max(v => v.Matches), votes.Count);
        }
        return hints;
    }

    private static Observation? Parse(LogSource source, DateTime time, int line, ReadOnlySpan<char> action)
    {
        if (!action.Contains(" damage", StringComparison.Ordinal) && !action.Contains(" healed ", StringComparison.Ordinal))
            return null;
        var e = EqParser.Parse(time, line, source.NeedsIdentity ? Self : source.Character, action.ToString());
        return e is { Amount: > 0, Kind: EventKind.Damage or EventKind.Heal } ? e : null;
    }

    private static Key Signature(Observation e, bool actor)
    {
        // Ignore only the unknown name. Retain direction, opponent, amount, damage type and spell.
        int offset = e.Signature.IndexOf('|', e.Signature.IndexOf('|') + 1);
        offset = e.Signature.IndexOf('|', offset + 1);
        return new(e.Kind, actor, (actor ? e.Target : e.Actor).ToUpperInvariant(), e.Signature[(offset + 1)..]);
    }

    private static ObserverHint? Vote(Dictionary<Key, long> own, Dictionary<Signal, long> peer, CancellationToken token)
    {
        var votes = new Dictionary<(string Name, long Shift), (int Count, HashSet<long> Seconds)>();
        foreach (var (signal, time) in peer)
        {
            token.ThrowIfCancellationRequested();
            if (time < 0 || !own.TryGetValue(signal.Key, out var local) || local < 0) continue;
            long shift = time - local;
            if (Math.Abs(shift) > 86400) continue;
            for (var i = shift - 1; i <= shift + 1; i++)
            {
                var bin = (signal.Name, i);
                if (!votes.TryGetValue(bin, out var vote)) vote = (0, []);
                vote.Seconds.Add(local);
                votes[bin] = (vote.Count + 1, vote.Seconds);
            }
        }
        var ranked = votes.Where(p => p.Value.Seconds.Count >= 3)
            .GroupBy(p => p.Key.Name).Select(g => (Name: g.Key, Count: g.Max(p => p.Value.Count)))
            .OrderByDescending(p => p.Count).Take(2).ToArray();
        if (ranked.Length == 0 || ranked[0].Count < MinimumMatches ||
            ranked.Length == 2 && ranked[1].Count * 2 >= ranked[0].Count) return null;
        var winner = ranked[0];
        return new(winner.Name[..1] + winner.Name[1..].ToLowerInvariant(), winner.Count, 1);
    }
}
