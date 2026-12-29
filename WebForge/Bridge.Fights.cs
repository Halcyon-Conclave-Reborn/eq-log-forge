using System.Globalization;
using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;
using System.Text.Json;
using System.Text.Json.Serialization;
using Forge;

namespace ForgeWeb;

// The Fights view (wwwroot/fights.js): the merged raid's activity periods and, for one of them or any other range,
// the Windows app's damage and healing comparison and its "What differed?" breakdown.
[SupportedOSPlatform("browser")]
public static partial class Bridge
{
    [JSExport]
    public static string Fights() => JsonSerializer.Serialize(FightViews.List(Merged), FightsJson.Default.FightList);

    [JSExport]
    public static string Fight(string start, string end) =>
        JsonSerializer.Serialize(FightViews.Detail(Merged, Parse(start), Parse(end)), FightsJson.Default.FightDetail);

    // query: a FightQuery as JSON.
    [JSExport]
    public static string WhatDiffered(string query) =>
        JsonSerializer.Serialize(FightViews.Differences(Merged, Query(query)), FightsJson.Default.FightDifferences);

    [JSExport]
    public static string WhatDifferedEvent(string query, int index) =>
        JsonSerializer.Serialize(FightViews.Evidence(Merged, Query(query), index), FightsJson.Default.FightEvidence);

    private static Analysis Merged => analysis ?? throw new InvalidOperationException("Merge the logs first.");

    private static FightQuery Query(string json) =>
        JsonSerializer.Deserialize(json, FightsJson.Default.FightQuery) ?? throw new ArgumentException("No query.");
}

// Plain view models built from Core's Analysis, the same way Desktop\MainWindow and DifferenceWindow use it, so the
// figures match the Windows app. Nothing here depends on the browser.
public static class FightViews
{
    private const string Format = "yyyy-MM-dd HH:mm:ss";
    private const string OutsideSpan = "Outside shared span";

    private sealed record Metric(string Key, string Name, string Who, string Measure, EventKind Kind, bool ByTarget);

    private static readonly Metric[] Metrics =
    [
        new("dealt", "Damage dealt", "Actor", "damage", EventKind.Damage, false),
        new("taken", "Damage taken", "Target", "damage", EventKind.Damage, true),
        new("healing", "Healing", "Actor", "healing", EventKind.Heal, false)
    ];

    // Activity periods (combat separated by more than 45 seconds) and how many of each one's combat events each log saw.
    public static FightList List(Analysis view)
    {
        var raid = view.Raid;
        var fights = view.Periods.Select((p, i) => new FightRow(i + 1, Stamp(p.Start), Stamp(p.End), Seconds(p.Start, p.End),
            p.Target, p.Events, Seen(view, view.Timeline.Slices(p.Start, p.End, 1)))).ToArray();
        return new(raid.Reference, view.Names, Stamp(raid.Start), Stamp(raid.End), Seconds(raid.Start, raid.End), view.Combat,
            Seen(view, view.Bins), fights);
    }

    // Both endpoint seconds are included, as everywhere in Forge.
    public static FightDetail Detail(Analysis view, DateTime start, DateTime end)
    {
        if (end < start) throw new ArgumentException("The end of a range can't be before its start.");
        var bins = view.Timeline.Slices(start, end, 1);
        var events = bins.Sum(b => b.Count);
        var seen = Seen(view, bins);
        return new(Stamp(start), Stamp(end), Seconds(start, end), events, seen, seen.Select(s => events - s).ToArray(),
            Metrics.Select(m => Amounts(view, start, end, m)).ToArray());
    }

    private static FightMetric Amounts(Analysis view, DateTime start, DateTime end, Metric metric)
    {
        var rows = view.Compare(start, end, metric.Kind, metric.ByTarget);
        var union = rows.Sum(r => r.Combined);
        var seen = view.Names.Select((_, i) => rows.Sum(r => r.Seen[i])).ToArray();
        return new(metric.Key, metric.Name, metric.Who, metric.Measure, union, seen, seen.Select(s => union - s).ToArray(),
            rows.Select(r => new FightAmount(r.Actor, r.Seen, r.Combined, r.Missing, r.Uncertain, r.AtLeast, r.UpTo)).ToArray());
    }

    // The "What differed?" window for one actor (target for damage taken), metric and range.
    public static FightDifferences Differences(Analysis view, FightQuery query)
    {
        var (comparison, metric, start, end) = Compare(view, query);
        var names = comparison.Observers.ToArray();
        var shared = query.Shared && comparison.Overlap != null;
        var rows = shared ? comparison.Rows.Where(r => r.InOverlap).ToArray() : comparison.Rows;
        var totals = EventComparison.Totals(names, rows);
        var counted = rows.Where(r => r.Group != VisibilityGroup.Neither).ToArray();
        long union = counted.Sum(r => r.Amount);
        long seenByAll = rows.Where(r => r.Group == VisibilityGroup.All).Sum(r => r.Amount);
        long other = rows.Where(r => r.Group == VisibilityGroup.Neither).Sum(r => r.Amount);
        double? Share(long amount) => union > 0 ? (double)amount / union : null;
        var uncertain = counted.Where(r => r.Item.Uncertain).ToArray();
        var lagged = counted.Where(r => view.LagCopies.Contains(r.Item)).ToArray();

        var filters = Filters(view, comparison);
        var filter = Math.Clamp(query.Filter, 0, filters.Length - 1);
        var search = (query.Search ?? "").Trim();
        var filtered = rows.Where(filters[filter].Keep).Where(r => r.Action.Contains(search, StringComparison.OrdinalIgnoreCase) ||
            r.Context.Contains(search, StringComparison.OrdinalIgnoreCase) ||
            r.SeenBy.Contains(search, StringComparison.OrdinalIgnoreCase)).ToArray();
        var range = shared ? comparison.Overlap : null;
        var summary = DifferenceSummary.Create(filtered, names, range?.First ?? start, range?.Last ?? end);

        // Selecting a context row, or one of its time bars, narrows the event list to it; the summary stays as it was.
        var shown = filtered;
        int focus = -1, bucket = -1;
        DifferenceBucket? focusBucket = null;
        if (query.Focus >= 0 && query.Focus < summary.Contexts.Length)
        {
            focus = query.Focus;
            var context = summary.Contexts[focus];
            if (query.Bucket >= 0 && query.Bucket < context.Buckets.Length)
            {
                bucket = query.Bucket;
                focusBucket = context.Buckets[bucket];
            }
            shown = context.Rows.Where(r => focusBucket == null || (r.Time >= focusBucket.Start && r.Time <= focusBucket.End))
                .ToArray();
        }
        var index = comparison.Rows.Select((row, i) => (row, i))
            .ToDictionary(p => p.row, p => p.i, (IEqualityComparer<EventDifference>)ReferenceEqualityComparer.Instance);
        var page = Sort(shown, query.Sort, query.Descending).Take(Math.Clamp(query.Limit, 1, 5000))
            .Select(r => new FightEvent(index[r], Stamp(r.Time), r.SeenBy, r.Marks, r.Amount, r.Action, r.Match, r.Context))
            .ToArray();

        var scale = TimeViewport.Fit(summary.Start, summary.End);
        var contexts = summary.Contexts.Select(c => new FightContext(c.Side, Color(view, names, c.Lane), c.Context, c.Count,
            c.Amount, c.Share, c.Buckets.Select(b => new FightBucket(Stamp(b.Start), Stamp(b.End), b.Count, b.Amount,
                scale.Position(b.Start), scale.Position(b.End.AddSeconds(1)) - scale.Position(b.Start),
                (double)b.Amount / Math.Max(1, summary.Peak))).ToArray())).ToArray();

        return new(query.Actor, metric.Name, metric.Who, metric.Measure, Stamp(start), Stamp(end), view.Raid.Reference, names,
            names.Select(n => Array.IndexOf(view.Names, n)).ToArray(),
            comparison.Overlap is { } overlap ? Stamp(overlap.First) : null,
            comparison.Overlap is { } last ? Stamp(last.Last) : null,
            comparison.Rows.Count(r => !r.InOverlap), shared,
            union, seenByAll, Share(seenByAll), other, names.Length == 2 ? totals[0].SeenAmount - totals[1].SeenAmount : null,
            totals.Select(t => new FightLogTotal(t.Observer, t.Seen, t.SeenAmount, Share(t.SeenAmount), t.Missed, t.MissedAmount,
                t.OutsideFile, t.OutsideAmount)).ToArray(),
            union - lagged.Sum(r => r.Amount), union + uncertain.Sum(r => r.Amount), uncertain.Length, uncertain.Sum(r => r.Amount),
            lagged.Length, lagged.Sum(r => r.Amount), counted.Count(r => r.Item.LeanMatch),
            filters.Select(f => f.Label).ToArray(), filter,
            Stamp(summary.Start), scale.Length > 2 ? Stamp(scale.At(.5)) : null, Stamp(summary.End), contexts,
            focus, bucket, focusBucket is null ? null : Stamp(focusBucket.Start), focusBucket is null ? null : Stamp(focusBucket.End),
            shown.Length, shown.Sum(r => r.Amount), page);
    }

    // The matched log lines behind one event of the comparison, as in the Windows app's evidence box.
    public static FightEvidence Evidence(Analysis view, FightQuery query, int index)
    {
        var (comparison, _, _, _) = Compare(view, query);
        if (index < 0 || index >= comparison.Rows.Length) throw new ArgumentOutOfRangeException(nameof(index));
        var row = comparison.Rows[index];
        var lines = new List<FightEvidenceLine>();
        foreach (var name in comparison.Observers.Concat(row.Item.Witnesses.Select(w => w.Character)).Distinct())
        {
            var witness = row.Item.Witnesses.FirstOrDefault(w => w.Character == name);
            if (witness == null)
            {
                lines.Add(new(name, false, row.Sightings.FirstOrDefault(s => s.Observer == name)?.Reason ?? "", null, null, null, null,
                    null));
                continue;
            }
            var shift = view.Raid.Result.Alignments.Single(a => a.Character == name).Offset.GetValueOrDefault();
            var file = witness.Event.Origin ?? view.Raid.Sources
                .First(s => s.Character.Equals(name, StringComparison.OrdinalIgnoreCase)).Label;
            lines.Add(new(name, true, "", file, witness.Event.Line, Stamp(witness.Event.Time),
                Stamp(witness.Event.Time.AddSeconds(shift)), witness.Event.Text));
        }
        return new(Stamp(row.Time), row.Action, lines.ToArray());
    }

    private static (EventComparison, Metric, DateTime, DateTime) Compare(Analysis view, FightQuery query)
    {
        if (view.Names.Length < 2) throw new InvalidOperationException("What differed? needs two aligned logs.");
        var metric = Metrics.FirstOrDefault(m => m.Key == query.Metric) ?? throw new ArgumentException("Unknown metric.");
        var (start, end) = (Parse(query.Start), Parse(query.End));
        var ticked = query.Logs ?? [];
        var names = view.Names.Where(n => ticked.Contains(n, StringComparer.OrdinalIgnoreCase)).ToArray();
        var items = view.MetricEvents(start, end, metric.Kind, metric.ByTarget, query.Actor).ToArray();
        return (new EventComparison(view, items, names.Length >= 2 ? names : view.Names, start, end), metric, start, end);
    }

    private static (string Label, Func<EventDifference, bool> Keep)[] Filters(Analysis view, EventComparison comparison)
    {
        var names = comparison.Observers;
        List<(string, Func<EventDifference, bool>)> list = [("Differences", r => r.Group == VisibilityGroup.Partial)];
        for (var i = 0; i < names.Count; i++)
        {
            var index = i;
            list.Add(($"Missed by {names[i]}", r => r.Group == VisibilityGroup.Partial && !r.Sightings[index].Seen));
        }
        if (names.Count > 2)
            for (var i = 0; i < names.Count; i++)
            {
                var index = i;
                list.Add(($"Only {names[i]}", r => r.Seen.Length == 1 && r.Sightings[index].Seen));
            }
        list.Add((names.Count == 2 ? "Both" : "Seen by all", r => r.Group == VisibilityGroup.All));
        list.Add(("All events", _ => true));
        list.Add(("Uncertain matches", r => r.Item.Uncertain));
        list.Add(("Clock lean matches", r => r.Item.LeanMatch));
        list.Add(("Possible lag", r => r.Item.PossibleLag));
        list.Add((OutsideSpan, r => !r.InOverlap && comparison.Overlap != null));
        if (names.Count < view.Names.Length) list.Add(("Other logs only", r => r.Group == VisibilityGroup.Neither));
        return [.. list];
    }

    // The event list is in time order unless a column is chosen; "mark:N" sorts by the Nth ticked log's mark.
    private static IEnumerable<EventDifference> Sort(EventDifference[] rows, string? sort, bool descending)
    {
        Func<EventDifference, object>? key = sort switch
        {
            "seenBy" => r => r.SeenBy,
            "amount" => r => r.Amount,
            "action" => r => r.Action,
            "match" => r => r.Match,
            "context" => r => r.Context,
            _ when sort?.StartsWith("mark:") == true && int.TryParse(sort[5..], out var i) && i >= 0 &&
                rows.FirstOrDefault()?.Marks.Length > i => r => r.Marks[i],
            _ => null
        };
        if (key == null) return descending ? Enumerable.Reverse(rows) : rows;
        return descending ? rows.OrderByDescending(key, Comparer<object>.Default) : rows.OrderBy(key, Comparer<object>.Default);
    }

    // Color index for a context row: the log's position among all aligned logs, or -1 seen by all, -2 other logs only.
    private static int Color(Analysis view, string[] names, int lane) =>
        lane >= 0 ? Array.IndexOf(view.Names, names[lane]) : lane;

    private static int[] Seen(Analysis view, IEnumerable<Slice> bins) =>
        view.Names.Select(n => bins.Sum(b => b.Seen.GetValueOrDefault(n))).ToArray();

    private static int Seconds(DateTime start, DateTime end) => (int)(end - start).TotalSeconds + 1;
    private static string Stamp(DateTime time) => time.ToString(Format, CultureInfo.InvariantCulture);

    private static DateTime Parse(string value) =>
        DateTime.TryParseExact(value.Trim(), Format, CultureInfo.InvariantCulture, DateTimeStyles.None, out var time)
            ? time : throw new ArgumentException("Use yyyy-MM-dd HH:mm:ss.");
}

// Seen arrays follow Logs: the aligned logs, the reference first.
public sealed record FightList(string Reference, string[] Logs, string Start, string End, int Seconds, int Events, int[] Seen,
    FightRow[] Fights);
public sealed record FightRow(int Number, string Start, string End, int Seconds, string Target, int Events, int[] Seen);
public sealed record FightDetail(string Start, string End, int Seconds, int Events, int[] Seen, int[] Recovered,
    FightMetric[] Metrics);
// Rows follow the Windows app's order: most added to the reference log first, then largest.
public sealed record FightMetric(string Key, string Name, string Who, string Measure, long Union, long[] Seen,
    long[] Recovered, FightAmount[] Rows);
// Low: union if every possible-lag pair were one event recorded late. High: union if every uncertain one-second match
// were two separate events. Missing: union minus what the reference log saw.
public sealed record FightAmount(string Actor, long[] Seen, long Union, long Missing, int Uncertain, long Low, long High);

public sealed record FightQuery(string Start, string End, string Metric, string Actor, string[] Logs, bool Shared, int Filter,
    string Search, int Focus, int Bucket, string? Sort, bool Descending, int Limit);
public sealed record FightLogTotal(string Log, int Seen, long SeenAmount, double? Share, int Missed, long MissedAmount,
    int OutsideFile, long OutsideAmount);
public sealed record FightBucket(string Start, string End, int Count, long Amount, double X, double Width, double Height);
public sealed record FightContext(string Side, int Color, string Context, int Count, long Amount, double? Share,
    FightBucket[] Buckets);
public sealed record FightEvent(int Index, string Time, string SeenBy, string[] Marks, long Amount, string Action, string Match,
    string Context);
public sealed record FightDifferences(string Actor, string Metric, string Who, string Measure, string Start, string End,
    string Reference, string[] Logs, int[] Colors, string? SharedFirst, string? SharedLast, int OutsideShared, bool Shared,
    long Union, long SeenByAll, double? SeenByAllShare, long OtherLogs, long? PairDifference, FightLogTotal[] Totals,
    long Low, long High, int Uncertain, long UncertainAmount, int LagCopies, long LagAmount, int LeanMatches,
    string[] Filters, int Filter, string AxisStart, string? AxisMiddle, string AxisEnd, FightContext[] Contexts,
    int Focus, int Bucket, string? FocusStart, string? FocusEnd, int Shown, long ShownAmount, FightEvent[] Events);
public sealed record FightEvidenceLine(string Log, bool Matched, string Reason, string? File, int? Line, string? Local,
    string? Aligned, string? Text);
public sealed record FightEvidence(string Time, string Action, FightEvidenceLine[] Lines);

// Its own context: the JSON source generator can't combine [JsonSerializable] lists from several partial declarations
// of one context (BridgeJson).
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(FightList))]
[JsonSerializable(typeof(FightDetail))]
[JsonSerializable(typeof(FightQuery))]
[JsonSerializable(typeof(FightDifferences))]
[JsonSerializable(typeof(FightEvidence))]
internal sealed partial class FightsJson : JsonSerializerContext;
