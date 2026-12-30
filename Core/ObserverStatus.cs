namespace Forge;

public sealed record ObserverStatus(string Character, string Status, DateTime Start, DateTime? Recovery,
    string Evidence, int? Seen, int? Missed)
{
    public DateTime Last => Recovery?.AddSeconds(-1) ?? Start;
    public string Until => Recovery?.ToString("HH:mm:ss") ?? "—";

    internal static ObserverStatus[] Collect(Raid raid)
    {
        var names = raid.Result.Alignments.Where(a => a.Offset.HasValue)
            .ToDictionary(a => a.Character, a => a.Character, StringComparer.OrdinalIgnoreCase);
        List<ObserverStatus> rows = [];
        var markers = raid.Boundaries.Where(m => m.Kind is not (EventKind.Release or EventKind.Task or EventKind.Reset)).ToList();
        var departures = new Dictionary<string, Boundary>(StringComparer.OrdinalIgnoreCase);
        var signals = raid.Boundaries.Where(m => m.Kind is EventKind.Release or EventKind.Resurrection)
            .OrderBy(m => m.Time).ToArray();
        var awaitingRelease = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        int next = 0;
        var events = raid.Result.Events;
        foreach (var item in events)
        {
            ProcessSignals(item.Time);
            var e = item.Representative;
            if (e.Kind == EventKind.Death && names.TryGetValue(e.Target, out var observer))
            {
                if (departures.TryGetValue(observer, out var previous) && previous.Kind == EventKind.Death)
                    Add(previous, null);
                var death = new Boundary(observer, item.Time, e.Text, EventKind.Death);
                markers.Add(death);
                departures[observer] = death;
                awaitingRelease.Add(observer);
            }
            else if (e.ActiveCombat && departures.TryGetValue(e.Actor, out var departure) && item.Time > departure.Time)
            {
                departures.Remove(e.Actor);
                awaitingRelease.Remove(e.Actor);
                if (departure.Kind == EventKind.Death)
                    Add(departure, new(departure.Character, item.Time, e.Text, e.Kind));
                rows.Add(new(departure.Character, "Return to combat", item.Time, null, e.Text, null, null));
            }
        }
        ProcessSignals(raid.End);
        foreach (var departure in departures.Values)
            if (departure.Kind == EventKind.Death) Add(departure, null);

        foreach (var group in markers.OrderBy(m => m.Time).GroupBy(m => m.Character))
        {
            Boundary? pending = null;
            foreach (var marker in group)
            {
                if (pending != null)
                {
                    bool paired = marker.Time > pending.Time && (marker.Kind == EventKind.ControlEnd ||
                        marker.Kind == EventKind.CharmEnd && pending.Kind == EventKind.Charm ||
                        marker.Kind == EventKind.FearEnd && pending.Kind is EventKind.Fear or EventKind.ControlLost);
                    Add(pending, paired ? marker : null);
                    pending = null;
                    if (paired) continue;
                }
                if (marker.Kind is EventKind.ControlLost or EventKind.Fear or EventKind.Charm) pending = marker;
                else if (marker.Kind != EventKind.Death) Add(marker, null);
            }
            if (pending != null) Add(pending, null);
        }
        return rows.OrderBy(r => r.Start).ToArray();

        void ProcessSignals(DateTime through)
        {
            while (next < signals.Length && signals[next].Time <= through)
            {
                var signal = signals[next++];
                // A bind return without a preceding death could simply be Gate.
                bool afterDeath = awaitingRelease.Remove(signal.Character);
                if (signal.Kind == EventKind.Resurrection) departures.TryAdd(signal.Character, signal);
                else if (afterDeath) markers.Add(signal);
            }
        }

        int FirstAt(DateTime time)
        {
            int low = 0, high = events.Count;
            while (low < high)
            {
                var mid = low + (high - low) / 2;
                if (events[mid].Time < time) low = mid + 1;
                else high = mid;
            }
            return low;
        }

        void Add(Boundary marker, Boundary? end)
        {
            var label = marker.Kind switch
            {
                EventKind.Fear => "Fear",
                EventKind.ControlLost => "Control loss",
                EventKind.ControlEnd => "Control regained",
                EventKind.FearEnd => "Fear ended",
                EventKind.CharmEnd => "Charm ended",
                EventKind.Zone => "Zone entry",
                _ => marker.Kind.ToString()
            };
            if (end == null)
            {
                rows.Add(new(marker.Character, label, marker.Time, null, marker.Text, null, null));
                return;
            }
            // Count only [loss, recovery). A missing fade is never evidence of continuous downtime.
            int seen = 0, missed = 0;
            for (var i = FirstAt(marker.Time); i < events.Count && events[i].Time < end.Time; i++)
            {
                if (!events[i].Representative.IsCombat) continue;
                if (events[i].Witnesses.Any(w => w.Character == marker.Character)) seen++;
                else missed++;
            }
            var evidence = marker.Kind == EventKind.Death
                ? $"{marker.Text} → {end.Text} (observed gap to first combat action, not time dead)"
                : $"{marker.Text} → {end.Text}";
            rows.Add(new(marker.Character, label, marker.Time, end.Time, evidence, seen, missed));
        }
    }
}
