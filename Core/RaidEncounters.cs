using System.Globalization;

namespace Forge;

// One boss the raid fought: a named NPC (not "a dragon", nobody's pet, nobody in the raid) it fought for a while, or, for a
// raid the game names that it fought with no such boss found in it, the raid itself (Name is then the raid's name).
// Attempts counts its pulls, wipes included; Killed is when it died, if it did. Zone is where the logs that saw the
// fight were, by the zone lines the clips keep; null when no log says. Raid is the game's raid it was part of (RaidNames),
// by a raid task the logs were in while it was fought, else its zone, else the boss itself; null when none is one.
public sealed record RaidEncounter(string Name, string? Zone, DateTime Start, DateTime End, int Attempts, DateTime? Killed,
    int Events)
{
    public string? Raid { get; init; }
}

// The bosses a raid fought, read from the merged combat (Analysis.Periods) and the logs' zone lines, so it finds them on any
// server and expansion without a list of bosses; RaidNames only names the raid they were part of. Several bosses a night,
// in several zones, are several encounters; pulling the same boss again after a wipe is another attempt at the same one,
// and pulling it again after it died starts another.
public static class RaidEncounters
{
    // A shorter pull that didn't kill it is a stray hit or a body pull, not an attempt.
    public static readonly TimeSpan MinAttempt = TimeSpan.FromMinutes(1);
    // A boss the raid never killed counts only once one pull lasted this long.
    public static readonly TimeSpan MinUnkilled = TimeSpan.FromMinutes(2);
    // Its death can be logged a little after the pull's last hit.
    private static readonly TimeSpan DeathGrace = TimeSpan.FromSeconds(30);
    // Where a pull it survived was fought: a little after it began, before anyone who died released to their bind point.
    private static readonly TimeSpan ZoneProbe = TimeSpan.FromSeconds(30);
    // The longest raid page name the server takes.
    public const int MaxTitle = 80;

    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    public static RaidEncounter[] Find(Analysis view)
    {
        var raid = view.Raid;
        // Raiders: the logs, everyone joining or leaving the raid, everyone targeted as a player, and loot winners.
        var players = new HashSet<string>(raid.Result.Alignments.Select(a => a.Character), Names);
        var deaths = new List<(DateTime Time, string Name)>();
        foreach (var row in raid.Result.Events)
        {
            var e = row.Representative;
            if (e.Kind == EventKind.Death) deaths.Add((row.Time, e.Target));
            else if (e.Kind == EventKind.Identity && e.Actor.Length > 0 &&
                     (e.Text.EndsWith(" joined the raid.", StringComparison.Ordinal) ||
                      e.Text.EndsWith(" has left the raid.", StringComparison.Ordinal)))
                players.Add(e.Actor);
            else if (e.Kind == EventKind.Identity && e.Text.StartsWith("Targeted (Player): ", StringComparison.Ordinal))
                players.Add(e.Target);
            else if (e.Loot is { Action: not LootAction.Defeated } loot) players.Add(loot.Player);
        }

        var zones = raid.Boundaries.Where(b => b.Kind == EventKind.Zone).ToLookup(b => b.Character, Names);
        var found = new List<RaidEncounter>();
        var open = new Dictionary<string, List<(Period Pull, DateTime? Killed)>>(Names);
        foreach (var pull in view.Periods)
        {
            var name = pull.Target;
            if (name == Analysis.NoTarget || !LootLedger.Named(name) || players.Contains(name)) continue;
            var killed = deaths.Where(d => Names.Equals(d.Name, name) && d.Time >= pull.Start && d.Time <= pull.End + DeathGrace)
                .Select(d => (DateTime?)d.Time).FirstOrDefault();
            if (killed == null && pull.End - pull.Start < MinAttempt) continue;
            if (!open.TryGetValue(name, out var pulls)) open[name] = pulls = [];
            pulls.Add((pull, killed));
            if (killed == null) continue;
            found.Add(Encounter(pulls));
            open.Remove(name);
        }
        found.AddRange(open.Values.Where(pulls => pulls.Any(p => p.Pull.End - p.Pull.Start >= MinUnkilled)).Select(Encounter));
        var tasks = RaidTasks(raid);
        var bosses = found.Select(e => e with { Raid = RaidOf(e.Start, e.Killed ?? e.End, e.Zone, e.Name) }).ToList();
        // A raid fought without a boss found in it (waves the raid wiped on, say): one encounter named after the raid, from
        // its long pulls.
        var named = bosses.Select(e => e.Raid).OfType<string>().ToHashSet(Names);
        foreach (var pulls in view.Periods
            .Where(p => p.Target != Analysis.NoTarget && !players.Contains(p.Target) && p.End - p.Start >= MinUnkilled)
            .Select(p => (Pull: p, Zone: ZoneOf([(p, null)])))
            .Select(p => (p.Pull, p.Zone, Raid: RaidOf(p.Pull.Start, p.Pull.End, p.Zone, null)))
            .Where(p => p.Raid != null && !named.Contains(p.Raid)).GroupBy(p => p.Raid!, Names))
            bosses.Add(new(pulls.Key, pulls.First().Zone, pulls.First().Pull.Start, pulls.Last().Pull.End, pulls.Count(), null,
                pulls.Sum(p => p.Pull.Events)) { Raid = pulls.Key });
        return [.. bosses.OrderBy(e => e.Start)];

        // The raid a fight was part of: a raid task the logs were in then, else its zone, else the boss.
        string? RaidOf(DateTime start, DateTime end, string? zone, string? name) =>
            tasks.Where(t => t.From <= end && t.To >= start).GroupBy(t => t.Raid, Names).MaxBy(g => g.Count())?.Key ??
            (zone == null ? null : RaidNames.Find(zone)) ?? (name == null ? null : RaidNames.Find(name));

        RaidEncounter Encounter(List<(Period Pull, DateTime? Killed)> pulls)
        {
            var last = pulls[^1];
            return new(last.Pull.Target, ZoneOf(pulls), pulls[0].Pull.Start, last.Pull.End, pulls.Count, last.Killed,
                pulls.Sum(p => p.Pull.Events));
        }

        // Each log that saw a pull votes for the zone it was last in, by how much of the pull it saw.
        string? ZoneOf(IEnumerable<(Period Pull, DateTime? Killed)> pulls)
        {
            var votes = new Dictionary<string, long>(Names);
            foreach (var (pull, killed) in pulls)
            {
                var at = killed ?? Min(pull.Start + ZoneProbe, pull.End);
                var seen = view.Timeline.Slices(pull.Start, pull.End, 1)[0].Seen;
                foreach (var log in zones)
                {
                    var text = log.LastOrDefault(b => b.Time <= at)?.Text;
                    if (text == null || CoverageTimeline.ZoneName(text) is not { } zone) continue;
                    votes[zone] = votes.GetValueOrDefault(zone) + 1 + seen.GetValueOrDefault(log.Key);
                }
            }
            return votes.Count == 0 ? null : votes.MaxBy(v => v.Value).Key;
        }
    }

    // A name for a raid page: its day, then the raids it fought, or the bosses when none was in a raid the game names, in
    // the order it met them, as many as fit in MaxTitle. Only the ones it killed, when it killed any.
    public static string Title(DateTime start, IReadOnlyList<RaidEncounter> encounters)
    {
        var day = start.ToString("ddd MMM d", CultureInfo.InvariantCulture);
        var raids = encounters.Where(e => e.Raid != null).ToArray();
        var fought = raids.Length > 0 ? raids : encounters;
        var killed = fought.Where(e => e.Killed != null).ToArray();
        var bosses = (killed.Length > 0 ? killed : fought).Select(e => e.Raid ?? e.Name).Distinct(Names).ToArray();
        if (bosses.Length == 0) return $"Raid on {day}";
        for (var shown = bosses.Length; shown > 1; shown--)
        {
            var more = bosses.Length - shown;
            var title = $"{day} · {string.Join(", ", bosses.Take(shown))}" + (more > 0 ? $" + {more} more" : "");
            if (title.Length <= MaxTitle) return title;
        }
        var only = $"{day} · {bosses[0]}" + (bosses.Length > 1 ? $" + {bosses.Length - 1} more" : "");
        return only.Length <= MaxTitle ? only : only[..(MaxTitle - 1)] + "…";
    }

    // When each log was in a raid's task (one RaidNames knows; group missions and other tasks are passed over): from being
    // assigned it until removed from it or it ends, else until the raid ends. A log whose first line in the raid about the
    // task is its replay timer or removal was assigned it before the raid began.
    private static List<(string Raid, DateTime From, DateTime To)> RaidTasks(Raid raid)
    {
        var held = new List<(string Raid, DateTime From, DateTime To)>();
        foreach (var log in raid.Boundaries.Where(b => b.Kind == EventKind.Task).GroupBy(b => b.Character, Names))
        {
            string? current = null;
            var since = raid.Start;
            var seen = new HashSet<string>(Names);
            foreach (var line in log.OrderBy(b => b.Time))
            {
                if (EqParser.ReadTask(log.Key, line.Text) is not (var type, var task) || RaidNames.Find(task) is not { } name)
                    continue;
                var first = seen.Add(name);
                if (type == "assigned" && !Names.Equals(current, name))
                {
                    Close(line.Time);
                    (current, since) = (name, line.Time);
                }
                else if (type == "timer" && current == null && first) (current, since) = (name, raid.Start);
                else if (type is "removed" or "ended" && Names.Equals(current, name)) Close(line.Time);
                else if (type is "removed" or "ended" && current == null && first) held.Add((name, raid.Start, line.Time));
            }
            Close(raid.End);

            void Close(DateTime time)
            {
                if (current != null) held.Add((current, since, time));
                current = null;
            }
        }
        return held;
    }

    private static DateTime Min(DateTime a, DateTime b) => a < b ? a : b;
}
