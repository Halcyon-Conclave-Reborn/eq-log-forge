using System.Text.RegularExpressions;

namespace Forge;

// A short plain-language summary of how a merged parse was built and how far timing doubt can move it,
// for posting next to the parse in Discord.
public static partial class CoverageNote
{
    [GeneratedRegex(@"^[A-Z][a-z]+$")]
    private static partial Regex PlayerName();

    // encounters: RaidEncounters.Find(view), if the caller already has them.
    public static string Create(Analysis view, IReadOnlyList<RaidEncounter>? encounters = null)
    {
        var raid = view.Raid;
        var lines = new List<string>();
        var span = $"{raid.Start:ddd MMM d HH:mm}–" + (raid.End.Date == raid.Start.Date ? $"{raid.End:HH:mm}" : $"{raid.End:MMM d HH:mm}");
        lines.Add($"**Merged raid parse** · {span} ({raid.Reference}'s clock)" +
            (MainZone(view) is { } zone ? $" · mostly {ZoneNames.Short(zone)}" : ""));
        if (Fought(encounters ?? RaidEncounters.Find(view)) is { } fought) lines.Add(fought);

        string Percent(double value) => $"{Math.Round(value * 100):0}%";
        string Covers(string name) => raid.FileSpans.TryGetValue(name, out var file) &&
            (file.First > raid.Start.AddMinutes(5) || file.Last < raid.End.AddMinutes(-5))
            ? $" (log covers {(file.First > raid.Start ? file.First : raid.Start):HH:mm}–{(file.Last < raid.End ? file.Last : raid.End):HH:mm})"
            : "";
        var shares = view.Names
            .Select(name => (Name: name, Share: view.Combat == 0 ? 0 : (double)view.Bins.Sum(b => b.Seen.GetValueOrDefault(name)) / view.Combat))
            .OrderByDescending(s => s.Share)
            .Select(s => $"{s.Name} {Percent(s.Share)}{Covers(s.Name)}");
        lines.Add($"Built from {view.Names.Length} logs. Share of all recorded combat each log saw: {string.Join(", ", shares)}.");
        if (view.Combat > 0)
            lines.Add($"{view.Combat:N0} combat events; {view.Recovered:N0} of them ({Percent((double)view.Recovered / view.Combat)}) " +
                $"were missing from {raid.Reference}'s own log.");

        var players = view.Compare(raid.Start, raid.End, EventKind.Damage)
            .Where(d => d.Combined > 0 && PlayerName().IsMatch(d.Actor))
            .OrderByDescending(d => d.Combined).Take(25).ToArray();
        var widest = players.MaxBy(d => (double)(d.UpTo - d.AtLeast) / d.Combined);
        if (widest == null || widest.UpTo == widest.AtLeast)
            lines.Add("Timing doubt: none of the top damage totals depend on an uncertain match.");
        else
        {
            string Change(long amount) => $"{(double)(amount - widest.Combined) / widest.Combined:+0.0%;-0.0%;0.0%}";
            var small = widest.UpTo - widest.AtLeast < widest.Combined / 50;
            lines.Add($"Timing doubt{(small ? " is small" : "")}: the widest player range is {widest.Actor} {widest.Combined:N0}, " +
                $"which could be {widest.AtLeast:N0}–{widest.UpTo:N0} ({Change(widest.AtLeast)} to {Change(widest.UpTo)}).");
        }
        lines.Add("Hits that no log recorded are still missing, so anyone far from every logger may still be low.");
        return string.Join(Environment.NewLine, lines);
    }

    // "Raids: A, B. Killed: X, Y ×2. Not killed: Z.", leaving out empty parts; null when the raid fought no boss.
    private static string? Fought(IReadOnlyList<RaidEncounter> encounters)
    {
        var names = StringComparer.OrdinalIgnoreCase;
        var raids = encounters.Select(e => e.Raid).OfType<string>().Distinct(names).ToArray();
        var killed = encounters.Where(e => e.Killed != null).GroupBy(e => e.Name, names)
            .Select(g => g.Count() > 1 ? $"{g.Key} ×{g.Count()}" : g.Key).ToArray();
        var standing = encounters.Where(e => e.Killed == null).Select(e => e.Name).Distinct(names)
            .Where(n => !encounters.Any(e => e.Killed != null && names.Equals(e.Name, n))).ToArray();
        var parts = new List<string>();
        if (raids.Length > 0) parts.Add($"Raids: {string.Join(", ", raids)}.");
        if (killed.Length > 0) parts.Add($"Killed: {string.Join(", ", killed)}.");
        if (standing.Length > 0) parts.Add($"Not killed: {string.Join(", ", standing)}.");
        return parts.Count == 0 ? null : string.Join(" ", parts);
    }

    // The agreed zone with the most combat, if the observers agreed on any.
    private static string? MainZone(Analysis view)
    {
        var zones = view.Raid.Zones;
        if (zones.Count == 0) return null;
        var counts = new Dictionary<string, int>();
        var next = 0;
        string? current = null;
        foreach (var item in view.Raid.Result.Events)
        {
            if (!item.Representative.IsCombat) continue;
            for (; next < zones.Count && zones[next].Time <= item.Time; next++)
                current = zones[next].Text.Replace("You have entered ", "").TrimEnd('.');
            if (current != null) counts[current] = counts.GetValueOrDefault(current) + 1;
        }
        return counts.Count == 0 ? null : counts.MaxBy(p => p.Value).Key;
    }
}
