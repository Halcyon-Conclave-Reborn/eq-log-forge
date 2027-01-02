using System.Globalization;
using System.Text.Json.Serialization;

namespace Forge;

// The segment picker's data (WebForge/wwwroot/segments.js): the merged raid cut into its fights (Analysis.Periods, numbered
// like FightViews.List) and every fight into the mobs fought in it. Inside a raid instance (a fight RaidEncounters places
// in one of the game's raids, by its zone) everything fought belongs to that raid, in attempts that end at a boss kill, a
// wipe or a reset (RaidEncounters.Instances); elsewhere a fight is a pull of a raid's boss (RaidEncounters.Find: a raid
// known by its boss, in its attempts) or trash, named mobs included. Every damage event of a fight goes to exactly one mob,
// so the mobs are disjoint and the figures of any selection are sums the browser does: on the merge page and on a shared
// raid page, which only has this JSON. A fight's mob amounts add up to FightViews.Detail for the fight, and all fights to
// the whole raid's, since damage and healing are combat and all combat falls inside a fight.
public static class RaidSegments
{
    private const string Format = "yyyy-MM-dd HH:mm:ss";
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    public static SegmentView Build(Analysis view)
    {
        var raid = view.Raid;
        var logs = view.Names.Select((name, index) => (name, index)).ToDictionary(v => v.name, v => v.index);
        var (fights, instances, bosses, side, named) = RaidEncounters.Read(view);
        var actors = new Actors();
        var numbers = fights.ToDictionary(f => f.Period.Start, f => f.Index);
        var resets = RaidResets.Times(raid);
        var groups = new List<(string Name, bool Instance, string? Raid, string? Zone,
            List<(int[] Fights, RaidOutcome Outcome, DateTime? Reset)> Attempts)>();
        // Each fight's encounter and attempt; attempt 0 is trash.
        var owners = new (int Encounter, int Attempt)[fights.Length];

        // A raid instance: everything fought in it.
        foreach (var instance in instances)
        {
            for (var a = 0; a < instance.Attempts.Count; a++)
                foreach (var i in instance.Attempts[a].Fights) owners[i] = (groups.Count, a + 1);
            groups.Add((instance.Raid, true, instance.Raid, instance.Zone,
                [.. instance.Attempts.Select(a => (a.Fights.ToArray(), a.Outcome, a.Reset))]));
        }
        // A raid's boss fought outside a raid instance (a raid known by its boss, or a pull outside its instance): its pulls
        // there, also when it was killed more than once.
        foreach (var same in bosses.GroupBy(b => b.Name, Names))
        {
            var tries = same.SelectMany(boss => boss.Pulls.Where(p => numbers.TryGetValue(p.Start, out var i) &&
                owners[i].Attempt == 0).GroupBy(p => p.Attempt)).ToList();
            if (tries.Count == 0) continue;
            var boss = same.First();
            for (var a = 0; a < tries.Count; a++)
                foreach (var p in tries[a]) owners[numbers[p.Start]] = (groups.Count, a + 1);
            groups.Add((boss.Name, false, boss.Raid, boss.Zone, [.. tries.Select(g =>
            {
                var outcome = g.Last().Ended ?? RaidOutcome.Stopped;
                var reset = outcome == RaidOutcome.Reset ? resets.Where(t => t > g.Last().Start).Select(t => (DateTime?)t)
                    .FirstOrDefault() : null;
                return (g.Select(p => numbers[p.Start]).ToArray(), outcome, reset);
            })]));
        }
        var built = new SegmentFight[fights.Length];
        for (var i = 0; i < fights.Length; i++)
        {
            var fight = fights[i];
            var period = fight.Period;
            var items = view.Range(period.Start, period.End).ToArray();
            var mobs = Mobs(view, items, side.Ours, logs, actors, period);
            var healing = new Rows(view, logs, false);
            foreach (var item in items)
                if (item.Representative.Kind == EventKind.Heal) healing.Add(item, actors.Intern(item.Representative.Actor), 0);
            var (encounter, attempt) = owners[i];
            var bossKills = fight.Kills.Where(k => named.Contains(k.Name)).Select(k => k.Name).ToArray();
            built[i] = new(i + 1, Stamp(period.Start), Stamp(period.End), Seconds(period.Start, period.End), period.Target,
                period.Events, attempt > 0 ? encounter : -1, attempt, fight.Raid, fight.Zone, fight.Players, fight.Died,
                fight.Wipe ? true : null, fight.Kills.Count > 0 ? [.. fight.Kills.Select(k => k.Name)] : null,
                bossKills.Length > 0 ? bossKills : null, mobs, healing.ToArray(), Deaths(items, mobs, actors, period, side));
        }
        // Whose pets are whose, when the owner is a player's name, so a page can fold each pet into its owner's row.
        var owner = Breakdowns.Owners(raid, side);
        var pets = new List<int[]>();
        foreach (var pet in actors.ToArray())
            if (owner(pet) is { } boss && RaidRoster.Character(boss) && !Names.Equals(boss, pet))
                pets.Add([actors.Intern(pet), actors.Intern(boss)]);
        // Each mob spelled as in Actors, which a later fight may have changed.
        foreach (var fight in built)
            for (var i = 0; i < fight.Mobs.Length; i++)
                if (fight.Mobs[i].Name is { } name) fight.Mobs[i] = fight.Mobs[i] with { Name = actors.Name(actors.Intern(name)) };
        var encounters = groups.Select(g => new SegmentEncounter(g.Name, g.Instance, g.Raid, g.Zone, [.. g.Attempts.Select(a =>
        {
            var list = a.Fights.Select(i => fights[i]).ToList();
            var killed = list.SelectMany(f => f.Kills).Where(k => named.Contains(k.Name)).OrderBy(k => k.Time)
                .Select(k => k.Name).Distinct(Names).ToArray();
            return new SegmentAttempt([.. a.Fights.Select(i => i + 1)], Outcome(a.Outcome),
                Label(list, built, named, killed, a.Outcome, a.Reset), killed.Length > 0 ? killed : null);
        })]));
        return new(raid.Reference, view.Names, Stamp(raid.Start), Stamp(raid.End), Seconds(raid.Start, raid.End),
            actors.ToArray(), [.. encounters], built, [.. pets]);
    }

    // An attempt's name, so a night's progress shows ("The Synarcana killed · Miragul Reformed · reset 17:27"): the bosses
    // that died in it in order, the bosses fought in it that didn't (else what it was mostly fought on), and how it ended
    // when not by a kill.
    private static string Label(List<RaidFight> fights, SegmentFight[] built, IReadOnlySet<string> bosses, string[] killed,
        RaidOutcome outcome, DateTime? reset)
    {
        var fought = fights.SelectMany(f => built[f.Index].Mobs).Where(m => m.Name != null && bosses.Contains(m.Name) &&
            !killed.Contains(m.Name, Names)).OrderBy(m => m.Start, StringComparer.Ordinal).Select(m => m.Name!)
            .Distinct(Names).ToArray();
        List<string> parts = [];
        if (killed.Length > 0) parts.Add(List(killed) + " killed");
        if (fought.Length > 0) parts.Add(List(fought));
        else if (killed.Length == 0 && fights.Where(f => f.Period.Target != Analysis.NoTarget).MaxBy(f => f.Period.Events)
            is { } most) parts.Add(most.Period.Target);
        if (outcome == RaidOutcome.Wipe)
            parts.Add("wipe " + Clock((fights.LastOrDefault(f => f.Wipe) ?? fights[^1]).Period.End));
        else if (outcome == RaidOutcome.Reset && reset is { } at) parts.Add("reset " + Clock(at));
        return parts.Count > 0 ? string.Join(" · ", parts) : Outcome(outcome);

        static string List(string[] names) =>
            names.Length <= 3 ? string.Join(", ", names) : $"{names[0]}, {names[1]} + {names.Length - 2} more";
        static string Clock(DateTime time) => time.ToString("HH:mm", CultureInfo.InvariantCulture);
    }

    // Each damage event's mob: whichever side the raid fought (a name its players or pets damaged in this fight), else
    // whichever side isn't the raid's; null when neither side is a mob (a damage over time with no caster named on a
    // player, say).
    private static SegmentMob[] Mobs(Analysis view, UnionEvent[] items, Func<string, bool> ours,
        Dictionary<string, int> logs, Actors actors, Period period)
    {
        var damage = items.Where(i => i.Representative.Kind == EventKind.Damage).ToArray();
        var fought = new HashSet<string>(damage.Select(i => i.Representative)
            .Where(e => e.Target.Length > 0 && ours(e.Actor) && !ours(e.Target)).Select(e => e.Target), Names);
        var mobs = new Dictionary<string, (Rows Rows, DateTime First, DateTime Last, long Taken)>(Names);
        var other = new Rows(view, logs, true);
        DateTime otherFirst = period.Start, otherLast = period.End;
        var anyOther = false;
        foreach (var item in damage)
        {
            var e = item.Representative;
            var mob = fought.Contains(e.Target) ? e.Target : fought.Contains(e.Actor) ? e.Actor :
                e.Target.Length > 0 && !ours(e.Target) ? e.Target : e.Actor.Length > 0 && !ours(e.Actor) ? e.Actor : null;
            var target = actors.Intern(e.Target);
            var actor = actors.Intern(e.Actor);
            if (mob == null)
            {
                if (!anyOther) (otherFirst, otherLast) = (item.Time, item.Time);
                anyOther = true;
                otherLast = item.Time;
                other.Add(item, actor, target);
                continue;
            }
            if (!mobs.TryGetValue(mob, out var leaf)) leaf = (new Rows(view, logs, true), item.Time, item.Time, 0);
            leaf.Rows.Add(item, actor, target);
            mobs[mob] = (leaf.Rows, leaf.First, item.Time, leaf.Taken + (Names.Equals(e.Target, mob) ? e.Amount : 0));
        }
        var list = mobs.OrderByDescending(m => m.Value.Taken).ThenBy(m => m.Value.First)
            .Select(m => new SegmentMob(m.Key, Stamp(m.Value.First), Stamp(m.Value.Last),
                Seconds(m.Value.First, m.Value.Last), m.Value.Rows.ToArray())).ToList();
        // The fight's leftovers, or the whole fight when nothing in it was damaged, so every fight can be picked.
        if (anyOther || list.Count == 0)
            list.Add(new(null, Stamp(otherFirst), Stamp(otherLast), Seconds(otherFirst, otherLast), other.ToArray()));
        return [.. list];
    }

    // The fight's deaths, each with the mob it goes with: the mob that died, else the mob that killed, else none (-1), so
    // a death counts when its mob is picked, or any of the fight when it has none. Ours marks the raid's players and pets,
    // whose deaths have timelines (DeathTimelines), so a page can count them before loading those; Pet marks the pets,
    // whose deaths a page can leave out.
    private static long[][] Deaths(UnionEvent[] items, SegmentMob[] mobs, Actors actors, Period period, RaidSide side)
    {
        int Mob(string name) => name.Length == 0 ? -1 : Array.FindIndex(mobs, m => m.Name != null && Names.Equals(m.Name, name));
        return [.. items.Where(i => i.Representative.Kind == EventKind.Death).Select(item =>
        {
            var e = item.Representative;
            var mob = Mob(e.Target) is >= 0 and var dead ? dead : Mob(e.Actor);
            return new long[] { (long)(item.Time - period.Start).TotalSeconds, actors.Intern(e.Target),
                e.Actor.Length > 0 ? actors.Intern(e.Actor) : -1, mob, side.Ours(e.Target) ? 1 : 0, side.Pet(e.Target) ? 1 : 0 };
        })];
    }

    private static string Outcome(RaidOutcome outcome) => outcome.ToString().ToLowerInvariant();
    private static int Seconds(DateTime start, DateTime end) => (int)(end - start).TotalSeconds + 1;
    private static string Stamp(DateTime time) => time.ToString(Format, CultureInfo.InvariantCulture);

    // Every name the rows use, once, whatever its casing: the game capitalizes a mob at the start of a sentence ("A rotdog
    // pup hits") and not in the middle ("hits a rotdog pup"), so a lower-case first letter wins.
    private sealed class Actors
    {
        private readonly Dictionary<string, int> indexes = new(Names);
        private readonly List<string> names = [];

        public int Intern(string name)
        {
            if (indexes.TryGetValue(name, out var index))
            {
                if (names[index].Length > 0 && name.Length > 0 && char.IsUpper(names[index][0]) && char.IsLower(name[0]))
                    names[index] = name;
                return index;
            }
            indexes[name] = names.Count;
            names.Add(name);
            return names.Count - 1;
        }

        public string Name(int index) => names[index];
        public string[] ToArray() => [.. names];
    }

    // Amounts like Analysis.Compare's, per actor and target (hits) or per actor (healing):
    // [actor, target, union, uncertain, lag, doubt, seen by log 0, seen by log 1, ...] or the same without target.
    private sealed class Rows(Analysis view, Dictionary<string, int> logs, bool pairs)
    {
        private readonly Dictionary<(int, int), long[]> rows = [];
        private readonly int width = (pairs ? 6 : 5) + view.Names.Length;

        public void Add(UnionEvent item, int actor, int target)
        {
            var e = item.Representative;
            if (!rows.TryGetValue((actor, target), out var row))
            {
                rows[(actor, target)] = row = new long[width];
                row[0] = actor;
                if (pairs) row[1] = target;
            }
            var at = pairs ? 2 : 1;
            row[at] += e.Amount;
            if (item.Uncertain)
            {
                row[at + 1]++;
                row[at + 3] += e.Amount;
            }
            if (view.LagCopies.Contains(item)) row[at + 2] += e.Amount;
            foreach (var witness in item.Witnesses) row[at + 4 + logs[witness.Character]] += e.Amount;
        }

        public long[][] ToArray() => [.. rows.Values.OrderByDescending(r => r[pairs ? 2 : 1])];
    }
}

// Times are 'yyyy-MM-dd HH:mm:ss' on the reference clock and Seconds include both ends, as in FightViews. Actors holds
// every name the rows use; a row's actor and target are indexes into it. Seen arrays follow Logs, the reference first.
// Encounters: the raid instances fought in, then the raids' bosses fought outside one. Pets: [pet, owner] for every pet
// among Actors whose owner is a player's name (Breakdowns.Owners), the owner among Actors too; always written, even empty,
// so a page can tell a raid built before it (no pets field).
public sealed record SegmentView(string Reference, string[] Logs, string Start, string End, int Seconds, string[] Actors,
    SegmentEncounter[] Encounters, SegmentFight[] Fights, int[][] Pets);
// Instance: a raid instance (Name is the raid's), whose fights are everything fought in it; else a raid's boss (Name) and
// its pulls outside one. Raid is the game's raid it was part of (never null: a named mob outside the game's raids is
// trash), Zone where most of it was fought.
public sealed record SegmentEncounter(string Name, bool Instance, string? Raid, string? Zone, SegmentAttempt[] Attempts);
// Fights: the numbers of its fights, in order. Outcome: "killed", "wipe", "reset" or "stopped" (RaidOutcome); Label: what
// it was (bosses killed and fought, how it ended); Killed: the bosses that died in it.
public sealed record SegmentAttempt(int[] Fights, string Outcome, string Label, string[]? Killed);
// Encounter: the index of its encounter, -1 for trash; Attempt: which of the encounter's attempts (1 for the first), 0 for
// trash. Players: how many players took part, Died: how many of them died; Wipe is true when the raid wiped
// (RaidEncounters.WipeShare), Kills names the NPCs that died and Bosses the raids' bosses among them (RaidEncounters.Read;
// a named mob outside the game's raids is none).
// Healing rows: [healer, union, uncertain, lag, doubt, seen...], counted for the whole fight. Deaths: [seconds after
// Start, who died, killer or -1, the index in Mobs it goes with or -1 for the whole fight, 1 when who died is one of the
// raid's players or pets (RaidSide) else 0, 1 when who died is a pet else 0], in order.
public sealed record SegmentFight(int Number, string Start, string End, int Seconds, string Target, int Events, int Encounter,
    int Attempt, string? Raid, string? Zone, int Players, int Died, bool? Wipe, string[]? Kills, string[]? Bosses,
    SegmentMob[] Mobs, long[][] Healing, long[][] Deaths);
// Name is null for the fight's damage with no mob on either side, and for a fight with no damage at all. Start and End:
// its first and last damage. Hits rows: [actor, target, union, uncertain, lag, doubt, seen...] for every damage event of
// it; damage dealt sums them by actor, damage taken by target. Low = union - lag, High = union + doubt.
public sealed record SegmentMob(string? Name, string Start, string End, int Seconds, long[][] Hits);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(SegmentView))]
public sealed partial class SegmentJson : JsonSerializerContext;
