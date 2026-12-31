using System.Globalization;
using System.Text.Json.Serialization;

namespace Forge;

// The report's Timeline graphs (WebForge/wwwroot/graphs.js), in the manner of Warcraft Logs: damage done, healing and
// damage taken over time, the raid's and each actor's, with what happened marked on them. Every fight (Analysis.Periods,
// numbered as in FightViews.List and RaidSegments) is cut into buckets of Step seconds from its start, and each actor's
// amounts are summed per bucket, per mob of the fight for damage (the mob of RaidSegments, as in Breakdowns), so any pick
// of fights, mobs and time is a sum the browser does. The amounts are the union events Analysis.Compare and RaidSegments
// count: over a whole fight an actor's buckets add up to their Summary row and to the Fights view's. Pets keep their own
// series, as in the Summary; Pets says whose they are, so the page can fold them into their owners.
public static class RaidGraphs
{
    // A fight has at most this many buckets: a second each up to 20 minutes, longer ones a few seconds each.
    public const int MaxBuckets = 1200;
    // Marks: one of the raid died (who, killer or -1, mob or -1), an NPC died (who, 1 for a boss else 0, mob), a mob spoke
    // (who, the line, -1), the raid wiped (-1, -1, -1; at the fight's end), the raid's event reset (-1, -1, -1).
    public const int Death = 0, Kill = 1, Speech = 2, Wipe = 3, Reset = 4;
    // What a mob says just before the first hit (a boss's greeting) still belongs to the fight.
    public const int SpeechLead = 15;

    private const string Format = "yyyy-MM-dd HH:mm:ss";
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    public static GraphFight[] Build(Analysis view) => Build(view, RaidSegments.Build(view));

    // segments: RaidSegments.Build of the same view, whose mobs and spelling the series follow.
    public static GraphFight[] Build(Analysis view, SegmentView segments)
    {
        if (segments.Fights.Length != view.Periods.Count) throw new ArgumentException("The segments are of another merge.");
        var side = RaidSide.Of(view.Raid);
        var owner = Breakdowns.Owners(view.Raid, side);
        var spelling = segments.Actors.ToDictionary(n => n, n => n, Names);
        var resets = RaidResets.Times(view.Raid);
        return [.. view.Periods.Select((period, i) =>
        {
            var next = i + 1 < view.Periods.Count ? view.Periods[i + 1].Start : DateTime.MaxValue;
            var lead = period.Start.AddSeconds(-SpeechLead);
            if (i > 0 && lead <= view.Periods[i - 1].End) lead = view.Periods[i - 1].End.AddSeconds(1);
            return Fight(view, period, i + 1, segments.Actors, segments.Fights[i], side, spelling, owner, lead,
                [.. resets.Where(t => t >= period.Start && t < next)]);
        })];
    }

    private static GraphFight Fight(Analysis view, Period period, int number, string[] actors, SegmentFight segment,
        RaidSide side, Dictionary<string, string> spelling, Func<string, string?> owner, DateTime lead, DateTime[] resets)
    {
        var seconds = (int)(period.End - period.Start).TotalSeconds + 1;
        var step = Math.Max(1, (seconds + MaxBuckets - 1) / MaxBuckets);
        var buckets = (seconds + step - 1) / step;
        var table = new Table(spelling);
        var mobs = new Dictionary<(string, string), int>(PairComparer.Instance);
        for (var m = 0; m < segment.Mobs.Length; m++)
            foreach (var hit in segment.Mobs[m].Hits) mobs[(actors[hit[0]], actors[hit[1]])] = m;
        var dealt = new Dictionary<(int Who, int Mob), long[]>();
        var taken = new Dictionary<(int Who, int Mob), long[]>();
        var healing = new Dictionary<(int Who, int Mob), long[]>();
        void Add(Dictionary<(int, int), long[]> series, int who, int mob, int bucket, long amount)
        {
            if (!series.TryGetValue((who, mob), out var row)) series[(who, mob)] = row = new long[buckets];
            row[bucket] += amount;
        }
        var marks = new List<long[]>();
        foreach (var item in view.Range(lead, period.End))
        {
            var e = item.Representative;
            if (e.Kind == EventKind.Speech)
            {
                marks.Add([(long)(item.Time - period.Start).TotalSeconds, Speech, table.Name(e.Actor), table.Text(e.Text), -1]);
                continue;
            }
            if (item.Time < period.Start) continue;
            var bucket = (int)(item.Time - period.Start).TotalSeconds / step;
            if (e.Kind == EventKind.Damage)
            {
                if (!mobs.TryGetValue((e.Actor, e.Target), out var mob))
                    throw new InvalidOperationException($"No mob for {e.Actor} and {e.Target} in fight {number}.");
                Add(dealt, table.Name(e.Actor), mob, bucket, e.Amount);
                Add(taken, table.Name(e.Target), mob, bucket, e.Amount);
            }
            else if (e.Kind == EventKind.Heal) Add(healing, table.Name(e.Actor), -1, bucket, e.Amount);
        }
        foreach (var death in segment.Deaths)
        {
            var who = actors[death[1]];
            marks.Add(side.Ours(who)
                ? [death[0], Death, table.Name(who), death[2] < 0 ? -1 : table.Name(actors[death[2]]), death[3]]
                : [death[0], Kill, table.Name(who), segment.Bosses?.Contains(who, Names) == true ? 1 : 0, death[3]]);
        }
        if (segment.Wipe == true) marks.Add([seconds - 1, Wipe, -1, -1, -1]);
        foreach (var reset in resets) marks.Add([(long)(reset - period.Start).TotalSeconds, Reset, -1, -1, -1]);
        var pets = new List<int[]>();
        foreach (var name in table.Actors.ToArray())
            if (owner(name) is { } boss) pets.Add([table.Name(name), table.Name(boss)]);
        var raid = table.Actors.Where(side.Ours).Select(table.Name).Order().ToArray();
        return new(number, Stamp(period.Start), seconds, step, table.ToArray(), raid, [.. pets], Rows(dealt, true),
            Rows(taken, true), Rows(healing, false), [.. marks.OrderBy(m => m[0]).ThenBy(m => m[1])]);
    }

    // Largest first; each [who, mob (damage only), buckets...], where a run of n empty buckets is written -n and the empty
    // ones at the end are left out.
    private static long[][] Rows(Dictionary<(int Who, int Mob), long[]> series, bool mob) =>
        [.. series.OrderByDescending(p => p.Value.Sum()).ThenBy(p => p.Key.Who).ThenBy(p => p.Key.Mob).Select(p =>
        {
            var row = new List<long> { p.Key.Who };
            if (mob) row.Add(p.Key.Mob);
            var empty = 0;
            foreach (var amount in p.Value)
            {
                if (amount == 0)
                {
                    empty++;
                    continue;
                }
                if (empty > 0) row.Add(-empty);
                empty = 0;
                row.Add(amount);
            }
            return row.ToArray();
        })];

    // A row's amounts back, one per bucket (for tests and checks).
    public static long[] Buckets(long[] row, bool mob, int buckets)
    {
        var amounts = new long[buckets];
        var at = 0;
        for (var i = mob ? 2 : 1; i < row.Length; i++)
        {
            if (row[i] < 0) at += (int)-row[i];
            else amounts[at++] = row[i];
        }
        return amounts;
    }

    private static string Stamp(DateTime time) => time.ToString(Format, CultureInfo.InvariantCulture);

    // The fight's strings, each once: actors in the segments' spelling, then what mobs said.
    private sealed class Table(Dictionary<string, string> spelling)
    {
        private readonly Dictionary<string, int> indexes = new(StringComparer.Ordinal);
        private readonly List<string> strings = [];
        public readonly HashSet<string> Actors = new(StringComparer.Ordinal);

        public int Name(string name)
        {
            var spelled = spelling.GetValueOrDefault(name, name);
            Actors.Add(spelled);
            return Text(spelled);
        }

        public int Text(string text)
        {
            if (indexes.TryGetValue(text, out var index)) return index;
            indexes[text] = strings.Count;
            strings.Add(text);
            return strings.Count - 1;
        }

        public string[] ToArray() => [.. strings];
    }

    private sealed class PairComparer : IEqualityComparer<(string, string)>
    {
        public static readonly PairComparer Instance = new();
        public bool Equals((string, string) x, (string, string) y) => Names.Equals(x.Item1, y.Item1) && Names.Equals(x.Item2, y.Item2);
        public int GetHashCode((string, string) pair) => HashCode.Combine(Names.GetHashCode(pair.Item1), Names.GetHashCode(pair.Item2));
    }
}

// One fight's graphs. Start is 'yyyy-MM-dd HH:mm:ss' on the reference clock and Seconds include both ends, as in
// FightViews; bucket i covers the Step seconds from Start + i * Step. Names holds every string the rows use (actors, in the
// segments' spelling, then what mobs said); numbers that name something are indexes into it. Raid: the names that are the
// raid's players and pets; Pets: [pet, owner].
// Dealt and Taken rows: [actor (dealt) or target (taken), mob (the index in the fight's SegmentFight.Mobs), buckets...];
// Healing rows: [healer, buckets...]; buckets as RaidGraphs.Buckets reads them.
// Marks: [seconds after Start (before it for a greeting), kind (RaidGraphs.Death ... Reset), who, other, mob], in time order.
public sealed record GraphFight(int Number, string Start, int Seconds, int Step, string[] Names, int[] Raid, int[][] Pets,
    long[][] Dealt, long[][] Taken, long[][] Healing, long[][] Marks);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(GraphFight))]
public sealed partial class GraphJson : JsonSerializerContext;
