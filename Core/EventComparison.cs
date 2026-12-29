namespace Forge;

public enum VisibilityGroup { Partial, All, Neither }

// One selected observer's view of one event. Reason says what that observer's own log shows at that moment.
public sealed record Sighting(string Observer, bool Seen, bool InFile, string Reason)
{
    public string Mark => Seen ? "✓" : !InFile ? "no file" : Reason switch
    {
        EventComparison.NoMatch => "✗",
        "Death to next action" => "✗ dead",
        "Control loss" => "✗ control",
        "Charm" => "✗ charmed",
        _ => $"✗ {Reason.ToLowerInvariant()}"
    };
}

public sealed class EventDifference
{
    public EventDifference(UnionEvent item, IReadOnlyList<Sighting> sightings, bool inOverlap)
    {
        Item = item;
        Sightings = sightings;
        InOverlap = inOverlap;
        Seen = sightings.Where(s => s.Seen).Select(s => s.Observer).ToArray();
        Missed = sightings.Where(s => !s.Seen).ToArray();
        Marks = sightings.Select(s => s.Mark).ToArray();
        Group = Seen.Length == sightings.Count ? VisibilityGroup.All : Seen.Length == 0 ? VisibilityGroup.Neither : VisibilityGroup.Partial;
        SeenBy = Group switch
        {
            VisibilityGroup.All => sightings.Count == 2 ? "Both" : $"All {sightings.Count}",
            VisibilityGroup.Neither => "Other logs",
            _ => Seen.Length == 1 ? $"{Seen[0]} only" : string.Join(" + ", Seen)
        };
        Context = Group == VisibilityGroup.All ? "" : string.Join("  ·  ", Missed.Select(s => $"{s.Observer}: {s.Reason}"));
    }

    public UnionEvent Item { get; }
    public IReadOnlyList<Sighting> Sightings { get; }
    public bool InOverlap { get; }
    public string[] Seen { get; }
    public Sighting[] Missed { get; }
    // One mark per selected observer, in selection order, for per-observer columns.
    public string[] Marks { get; }
    public VisibilityGroup Group { get; }
    public string SeenBy { get; }
    public string Context { get; }
    public long Amount => Item.Representative.Amount;
    public DateTime Time => Item.Time;
    public string Action => Item.Representative.Text;
    public string Match => string.Join(" · ", new[]
    {
        Item.Uncertain ? "±1s match" : null,
        Item.LeanMatch ? "1s clock lean" : null,
        Item.PossibleLag ? "Possible lag" : null
    }.OfType<string>());
}

public sealed record ObserverTotal(string Observer, int Seen, long SeenAmount, int Missed, long MissedAmount,
    int OutsideFile, long OutsideAmount);

// Compares any two or more aligned observers on the same union events.
public sealed class EventComparison
{
    public const string NoMatch = "No matching event";
    public IReadOnlyList<string> Observers { get; }
    // Where every selected file has timestamps. A file span can still contain gaps.
    public FileSpan? Overlap { get; }
    public EventDifference[] Rows { get; }

    public EventComparison(Analysis view, IReadOnlyList<UnionEvent> events, string left, string right,
        DateTime start, DateTime end) : this(view, events, [left, right], start, end)
    {
    }

    public EventComparison(Analysis view, IReadOnlyList<UnionEvent> events, IReadOnlyList<string> observers,
        DateTime start, DateTime end)
    {
        if (observers.Count < 2 || observers.Distinct(StringComparer.OrdinalIgnoreCase).Count() != observers.Count)
            throw new ArgumentException("Choose at least two different observers.", nameof(observers));
        Observers = observers;
        var spans = view.Raid.FileSpans;
        if (observers.All(spans.ContainsKey))
        {
            var first = observers.Select(o => spans[o].First).Append(start).Max();
            var last = observers.Select(o => spans[o].Last).Append(end).Min();
            if (first <= last) Overlap = new(first, last);
        }
        var statuses = observers.ToDictionary(o => o, o => view.Statuses.Where(s => s.Character == o).ToArray());
        Rows = events.Select(item => new EventDifference(item, observers.Select(o =>
            item.Witnesses.Any(w => w.Character == o) ? new Sighting(o, true, true, "") : Missing(o, item.Time)).ToArray(),
            Overlap?.Contains(item.Time) == true)).ToArray();

        Sighting Missing(string name, DateTime time)
        {
            if (spans.TryGetValue(name, out var span))
            {
                if (time < span.First) return new(name, false, false, "Before file");
                if (time > span.Last) return new(name, false, false, "After file");
            }
            var own = statuses[name];
            var lastZone = own.LastOrDefault(s => s.Start <= time && s.Status is "Loading" or "Zone entry");
            if (lastZone?.Status == "Loading") return new(name, false, true, "Loading");
            var status = own.LastOrDefault(s => s.Start <= time && s.Last >= time && s.Status is not ("Loading" or "Zone entry"));
            return new(name, false, true, status == null ? NoMatch :
                status.Status == "Death" ? "Death to next action" : status.Status);
        }
    }

    public static ObserverTotal[] Totals(IReadOnlyList<string> observers, IEnumerable<EventDifference> rows)
    {
        var totals = observers.Select(o => new long[6]).ToArray();
        // Events that only unselected logs saw are reported separately, not as misses.
        foreach (var row in rows.Where(r => r.Group != VisibilityGroup.Neither))
            for (var i = 0; i < observers.Count; i++)
            {
                var sighting = row.Sightings[i];
                var slot = sighting.Seen ? 0 : sighting.InFile ? 2 : 4;
                totals[i][slot]++;
                totals[i][slot + 1] += row.Amount;
            }
        return observers.Select((o, i) => new ObserverTotal(o, (int)totals[i][0], totals[i][1], (int)totals[i][2],
            totals[i][3], (int)totals[i][4], totals[i][5])).ToArray();
    }
}
