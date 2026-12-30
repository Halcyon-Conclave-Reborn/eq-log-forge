using System.Globalization;

namespace Forge;

// The web page's coverage timeline: one row per aligned log across the raid window, showing when its file was running,
// when it saw combat, the raid's combat it missed, and its deaths, releases, rezzes and zoning. It uses the Windows
// timeline's figures and hover text. Times are whole seconds after the raid's start on the reference clock, and every
// field is plain data, so the same JSON can be made wherever Core runs.
public sealed record CoverageTimeline(string Reference, string Start, string End, int Length, int BinSeconds,
    int Combat, bool Single, int[] Activity, int[] Reporting, TimelineZone[] Zones, TimelineRow[] Rows, string[] Excluded)
{
    private const string Entered = "You have entered ";

    // Activity[i] is the combat in bin i (BinSeconds long, the last one possibly shorter) and Reporting[i] how many logs
    // saw some of it.
    public static CoverageTimeline Create(Analysis view, int maxBins)
    {
        var raid = view.Raid;
        int Offset(DateTime time) => (int)(time - raid.Start).TotalSeconds;
        var length = Offset(raid.End) + 1;
        var bins = view.Timeline.Slices(raid.Start, raid.End, Math.Clamp(maxBins, 1, 2000));
        var width = bins.Length > 1 ? Offset(bins[1].Start) : length;
        var single = view.Names.Length == 1;

        var agreed = raid.Zones;
        var zones = agreed.Select((zone, i) => new TimelineZone(Math.Max(0, Offset(zone.Time)),
            i + 1 < agreed.Count ? Offset(agreed[i + 1].Time) - 1 : length - 1, ZoneName(zone.Text) ?? zone.Text,
            zone.Observers.ToArray())).ToArray();

        var rows = view.Names.Select(name =>
        {
            var counts = bins.Select(b => b.Seen.GetValueOrDefault(name)).ToArray();
            var seen = counts.Sum();
            int? first = null, last = null;
            string? covers = null;
            var span = raid.FileSpans.GetValueOrDefault(name);
            if (span != null)
            {
                var from = span.First > raid.Start ? span.First : raid.Start;
                var until = span.Last < raid.End ? span.Last : raid.End;
                if (from <= until)
                {
                    (first, last) = (Offset(from), Offset(until));
                    // The same test and wording as the Discord summary (CoverageNote).
                    if (span.First > raid.Start.AddMinutes(5) || span.Last < raid.End.AddMinutes(-5))
                        covers = $"log covers {from:HH:mm}–{until:HH:mm}";
                }
            }
            var alignment = raid.Result.Alignments.First(a => a.Character == name);
            return new TimelineRow(name, name == raid.Reference, alignment.Offset, seen,
                single ? "Solo" : view.Combat == 0 ? "—" : $"{100d * seen / view.Combat:0.#}%",
                first, last, covers, counts, Gaps(view, name, bins, span, Offset),
                view.Statuses.Where(s => s.Character.Equals(name, StringComparison.OrdinalIgnoreCase)).OrderBy(s => s.Start)
                    .Select(s => Mark(s, Offset)).ToArray());
        }).ToArray();

        return new(raid.Reference, Stamp(raid.Start), Stamp(raid.End), length, width, view.Combat, single,
            bins.Select(b => b.Count).ToArray(), bins.Select(b => b.Seen.Count).ToArray(), zones, rows,
            raid.Result.Alignments.Where(a => a.Offset == null).Select(a => a.Character).ToArray());
    }

    // The Windows timeline's missed stretches, split where the log's file starts or ends: combat before or after the
    // file is "no file", not a miss.
    private static TimelineGap[] Gaps(Analysis view, string name, Slice[] bins, FileSpan? span, Func<DateTime, int> offset)
    {
        bool Outside(Slice bin) => span != null && (bin.End < span.First || bin.Start > span.Last);
        List<TimelineGap> parts = [];
        var next = 0;
        foreach (var gap in view.Timeline.Gaps(name, bins))
        {
            while (bins[next].Start < gap.Start) next++;
            var from = next;
            for (; next < bins.Length && bins[next].End <= gap.End; next++)
            {
                if (next + 1 < bins.Length && bins[next + 1].End <= gap.End && Outside(bins[next + 1]) == Outside(bins[next]))
                    continue;
                var (start, end) = (bins[from].Start, bins[next].End);
                var missed = 0;
                for (var i = from; i <= next; i++) missed += bins[i].Count;
                if (Outside(bins[from]))
                {
                    var edge = start < span!.First ? $"this log starts at {span.First:HH:mm:ss}" : $"this log ends at {span.Last:HH:mm:ss}";
                    parts.Add(new(offset(start), offset(end), missed, false, null, "no file",
                        $"{name}  {start:HH:mm:ss}–{end:HH:mm:ss}\nNo file: {edge}\n" +
                        $"Other logs recorded {missed:N0} combat {(missed == 1 ? "event" : "events")}"));
                }
                else
                {
                    // A zone stable through the whole gap is stable through any part of it.
                    var part = new CoverageGap(start, end, missed, gap.ReportingZone);
                    parts.Add(new(offset(start), offset(end), missed, true, part.ReportingZone, part.Label,
                        view.Timeline.Describe(name, start, end).ReplaceLineEndings("\n")));
                }
                from = next + 1;
            }
        }
        return [.. parts];
    }

    // The Windows timeline's marker colours and labels.
    private static TimelineMark Mark(ObserverStatus status, Func<DateTime, int> offset)
    {
        var kind = status.Status switch
        {
            "Death" => "death",
            "Fear" => "fear",
            "Control loss" or "Charm" => "control",
            "Release" or "Zone entry" or "Loading" => "zone",
            _ => "return"
        };
        var zone = status.Status == "Zone entry" ? ZoneName(status.Evidence) : null;
        var label = status.Status switch
        {
            "Death" when status.Recovery.HasValue => "Death → next action",
            "Return to combat" => "Back in combat",
            "Resurrection" => "Rez",
            "Loading" => "Loading…",
            "Zone entry" => zone ?? status.Status,
            _ => status.Status
        };
        return new(kind, status.Status, label, offset(status.Start), offset(status.Last),
            status.Recovery is { } recovery ? offset(recovery) : null, status.Evidence, status.Seen, status.Missed, zone);
    }

    internal static string? ZoneName(string text) =>
        text.StartsWith(Entered, StringComparison.OrdinalIgnoreCase) ? text[Entered.Length..].TrimEnd('.') : null;

    private static string Stamp(DateTime time) => time.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture);
}

// A zone the merged log puts the raid in, from Start through End, and the logs that agreed.
public sealed record TimelineZone(int Start, int End, string Zone, string[] Observers);

// Counts[i] is how much of bin i's combat this log saw. FileFirst and FileLast are when its file ran inside the window;
// Covers is set when that leaves more than five minutes of the raid out. Shift is its clock shift in seconds.
public sealed record TimelineRow(string Name, bool Reference, int? Shift, int Seen, string Coverage, int? FileFirst,
    int? FileLast, string? Covers, int[] Counts, TimelineGap[] Gaps, TimelineMark[] Marks);

// Raid combat this log has none of, from Start through End. InFile is false while its file wasn't running.
// Detail is the hover text.
public sealed record TimelineGap(int Start, int End, int Missed, bool InFile, string? ReportingZone, string Label,
    string Detail);

// An observer status (Analysis.Statuses). Kind picks the marker: death, fear, control, zone or return. Last is the
// final second of a span (Start without a Recovery). Zone is set for zone entries. A zone entered before the window
// starts has a negative Start.
public sealed record TimelineMark(string Kind, string Status, string Label, int Start, int Last, int? Recovery,
    string Evidence, int? Seen, int? Missed, string? Zone);
