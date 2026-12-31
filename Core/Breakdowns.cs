using System.Globalization;

namespace Forge;

// The drill-downs the segment picker's Summary opens (WebForge/wwwroot/breakdown.js), in the manner of a Warcraft Logs
// report: one actor's damage done by ability (each melee verb, spell, damage over time, damage shield), healing by spell,
// damage taken by source and ability, and a recap of each death. Every fight (Analysis.Periods, numbered as in
// FightViews.List and RaidSegments) is stored on its own, and every damage row carries the index of its mob in the fight's
// SegmentFight.Mobs, so any pick of fights and mobs is a sum the browser does: amounts, hits and crits add up, and the
// largest hit is the largest of the parts. The rows are the union events Analysis.Compare and RaidSegments count, so an
// actor's rows add up to the Summary's row for them and, over a whole fight, to the Fights view's. Pets keep their own rows,
// as in the Summary; Pets says whose they are. EQ logs don't record hit points, so a recap only lists what happened.
public static class Breakdowns
{
    // Ability kinds of damage rows, and of the damage events in recaps.
    public const int Melee = 0, Spell = 1, Dot = 2, DamageShield = 3, Other = 4;
    // Healing kinds.
    public const int Heal = 0, HealOverTime = 1;
    // A recap lists the damage taken and heals received in the last seconds before a death, at most this many, the latest.
    public const int RecapSeconds = 10;
    public const int MaxRecapEvents = 100;
    // Active time: the seconds an actor's damage (or healing) landed in are active, and so is the pause between two of them
    // at most this many seconds apart; hits further apart, such as the ticks of a damage or heal over time every 6 seconds,
    // count only their own seconds. The meters' Active % (WebForge/wwwroot/meters.js) is these seconds' share of the pick.
    public const int ActiveGap = 5;

    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;
    private static readonly string[] CritTags = ["Critical", "Crippling Blow", "Deadly Strike", "Finishing Blow"];

    public static BreakdownFight[] Build(Analysis view) => Build(view, RaidSegments.Build(view));

    // segments: RaidSegments.Build of the same view, whose mobs the damage rows point at.
    public static BreakdownFight[] Build(Analysis view, SegmentView segments)
    {
        if (segments.Fights.Length != view.Periods.Count) throw new ArgumentException("The segments are of another merge.");
        var side = RaidSide.Of(view.Raid);
        var spelling = Spelling(view.Raid);
        var owner = Owners(view.Raid, side);
        return [.. view.Periods.Select((period, i) => Fight(view, period, i + 1, segments.Actors, segments.Fights[i], side,
            spelling, owner))];
    }

    // Whose pet a name is (null when it isn't a pet): its leader by its "My leader is" lines, else the owner its name holds.
    internal static Func<string, string?> Owners(Raid raid, RaidSide side)
    {
        var leaders = Leaders(raid, side);
        return name =>
        {
            if (!side.Pet(name)) return null;
            if (leaders.TryGetValue(name, out var leader)) return leader;
            var at = name.IndexOf("`s ", StringComparison.Ordinal);
            if (at < 0) at = name.IndexOf("'s ", StringComparison.Ordinal);
            return at > 0 ? name[..at] : null;
        };
    }

    private static BreakdownFight Fight(Analysis view, Period period, int number, string[] actors, SegmentFight segment,
        RaidSide side, Dictionary<string, string> spelling, Func<string, string?> owner)
    {
        var table = new Table(spelling);
        // Every (actor, target) pair goes to one mob of the fight (RaidSegments.Mobs), so the segment rows say which.
        var mobs = new Dictionary<(string, string), int>(PairComparer.Instance);
        for (var m = 0; m < segment.Mobs.Length; m++)
            foreach (var hit in segment.Mobs[m].Hits) mobs[(actors[hit[0]], actors[hit[1]])] = m;
        var damage = new Dictionary<(int Mob, int Actor, int Target, int Kind, int Ability), long[]>();
        var healing = new Dictionary<(int Healer, int Kind, int Spell), long[]>();
        var dealing = new Dictionary<(int Mob, int Actor), List<int>>();
        var healers = new Dictionary<int, List<int>>();
        var deaths = new List<BreakdownDeath>();
        foreach (var item in view.Range(period.Start, period.End))
        {
            var e = item.Representative;
            var second = (int)(item.Time - period.Start).TotalSeconds;
            if (e.Kind == EventKind.Damage)
            {
                if (!mobs.TryGetValue((e.Actor, e.Target), out var mob))
                    throw new InvalidOperationException($"No mob for {e.Actor} and {e.Target} in fight {number}.");
                var (kind, ability) = Ability(e);
                var actor = table.Name(e.Actor);
                Add(damage, (mob, actor, table.Name(e.Target), kind, table.Text(ability)), e, 4);
                Active(dealing, (mob, actor), second);
            }
            else if (e.Kind == EventKind.Heal)
            {
                var spell = SpellOf(e);
                var healer = table.Name(e.Actor);
                var row = Add(healing, (healer, HealKind(e), spell.Length == 0 ? -1 : table.Text(spell)), e, 6);
                // Counted once however many logs saw the heal, as its amount is.
                if (Asked(item) is { } asked)
                {
                    row[4] += Math.Max(0, asked - e.Amount);
                    row[5]++;
                }
                Active(healers, healer, second);
            }
            else if (e.Kind == EventKind.Death)
            {
                var index = deaths.Count;
                deaths.Add(Recap(view, item, period, segment.Deaths[index][3], side.Ours(e.Target), table));
            }
        }
        if (deaths.Count != segment.Deaths.Length) throw new InvalidOperationException($"Fight {number}'s deaths differ.");
        var pets = new List<int[]>();
        foreach (var name in table.Actors.ToArray())
            if (owner(name) is { } boss) pets.Add([table.Name(name), table.Name(boss)]);
        return new(number, Stamp(period.Start), (int)(period.End - period.Start).TotalSeconds + 1, table.ToArray(), [.. pets],
            [.. damage.OrderByDescending(p => p.Value[0]).Select(p => new[]
            {
                p.Key.Mob, p.Key.Actor, p.Key.Target, p.Key.Kind, p.Key.Ability, p.Value[0], p.Value[1], p.Value[2], p.Value[3]
            })],
            [.. healing.OrderByDescending(p => p.Value[0]).Select(p => new[]
            {
                p.Key.Healer, p.Key.Kind, p.Key.Spell, p.Value[0], p.Value[1], p.Value[2], p.Value[3], p.Value[4], p.Value[5]
            })],
            [.. deaths])
        {
            ActiveDamage = [.. dealing.Select(p => (int[])[p.Key.Mob, p.Key.Actor, .. p.Value])],
            ActiveHealing = [.. healers.Select(p => (int[])[p.Key, .. p.Value])]
        };
    }

    // [amount, hits, crits, largest], then whatever the caller adds up in the rest of the row.
    private static long[] Add<TKey>(Dictionary<TKey, long[]> rows, TKey key, Observation e, int width) where TKey : notnull
    {
        if (!rows.TryGetValue(key, out var row)) rows[key] = row = new long[width];
        row[0] += e.Amount;
        row[1]++;
        if (Crit(e)) row[2]++;
        row[3] = Math.Max(row[3], e.Amount);
        return row;
    }

    // What a heal could have healed, from the log the merge took it from, else from another that saw it with the number.
    internal static long? Asked(UnionEvent item) =>
        item.Representative.Asked ?? item.Witnesses.Select(w => w.Event.Asked).FirstOrDefault(a => a is not null);

    // Adds a second (in time order) to an actor's active spans, [from, to, from, to, ...] with both ends counted, joining it
    // to the last span when it's at most ActiveGap seconds after it.
    private static void Active<TKey>(Dictionary<TKey, List<int>> spans, TKey key, int second) where TKey : notnull
    {
        if (!spans.TryGetValue(key, out var list)) spans[key] = list = [];
        if (list.Count > 0 && second - list[^1] <= ActiveGap) list[^1] = Math.Max(list[^1], second);
        else list.AddRange([second, second]);
    }

    // The damage taken and heals received in the last RecapSeconds before a death (never after its line, even in the same
    // second), and the killing blow: the slayer's last hit on the victim, else whoever hit them last. Only the raid's
    // players and pets get the list; a mob's would be the whole raid's damage.
    private static BreakdownDeath Recap(Analysis view, UnionEvent death, Period period, long mob, bool ours, Table table)
    {
        var e = death.Representative;
        var events = new List<(UnionEvent Item, bool Heal)>();
        UnionEvent? last = null, slayer = null;
        var passed = false;
        // A second past the death too: another log may stamp its killing blow a second after the death's merged time.
        foreach (var item in view.Range(death.Time.AddSeconds(-RecapSeconds), death.Time.AddSeconds(1)))
        {
            if (ReferenceEquals(item, death))
            {
                passed = true;
                continue;
            }
            var x = item.Representative;
            if (x.Kind is not (EventKind.Damage or EventKind.Heal) || !Names.Equals(x.Target, e.Target) || !Before(item, death, passed))
                continue;
            if (x.Kind == EventKind.Damage)
            {
                last = item;
                if (e.Actor.Length > 0 && Names.Equals(x.Actor, e.Actor)) slayer = item;
            }
            if (ours) events.Add((item, x.Kind == EventKind.Heal));
        }
        long[] Row(UnionEvent item)
        {
            var x = item.Representative;
            var before = Math.Max(0, (long)(death.Time - item.Time).TotalSeconds);
            if (x.Kind == EventKind.Heal)
            {
                var spell = SpellOf(x);
                return [before, 1, table.Name(x.Actor), HealKind(x), spell.Length == 0 ? -1 : table.Text(spell), x.Amount,
                    Crit(x) ? 1 : 0];
            }
            var (kind, ability) = Ability(x);
            return [before, 0, table.Name(x.Actor), kind, table.Text(ability), x.Amount, Crit(x) ? 1 : 0];
        }
        var blow = slayer ?? last;
        return new((int)(death.Time - period.Start).TotalSeconds, table.Name(e.Target),
            e.Actor.Length > 0 ? table.Name(e.Actor) : -1, (int)mob, blow is null ? null : Row(blow),
            [.. events.Skip(Math.Max(0, events.Count - MaxRecapEvents)).Select(p => Row(p.Item))]);
    }

    // Whether an event came before a death: by the lines of a log that saw both, else by the merged order (the logs'
    // clocks can stamp the same moment a second apart).
    internal static bool Before(UnionEvent item, UnionEvent death, bool passed)
    {
        foreach (var w in item.Witnesses)
        {
            foreach (var d in death.Witnesses)
            {
                if (string.Equals(w.Character, d.Character, StringComparison.OrdinalIgnoreCase) && w.Event.Origin == d.Event.Origin)
                    return w.Event.Line < d.Event.Line;
            }
        }
        return !passed && item.Time <= death.Time;
    }

    // What a damage event was, by the parser's type (EqParser): a melee verb, a spell, a damage over time, a damage shield or
    // other non-melee damage.
    internal static (int Kind, string Name) Ability(Observation e)
    {
        var type = Field(e.Signature, 3);
        if (type.StartsWith("DIRECT:", StringComparison.Ordinal)) return (Spell, SpellOf(e));
        if (type == "DOT") return (Dot, SpellOf(e));
        if (type.StartsWith("SHIELD:", StringComparison.Ordinal)) return (DamageShield, Capital(SpellOf(e)));
        if (type == "REVERSE SHIELD") return (Other, "Reverse damage shield");
        if (type == "NON-MELEE") return (Other, "Non-melee");
        var verb = type.ToLowerInvariant();
        return (Melee, Capital(verb.EndsWith(" on", StringComparison.Ordinal) ? verb[..^3] : verb));
    }

    internal static int HealKind(Observation e) => Field(e.Signature, 3) == "HOT" ? HealOverTime : Heal;

    // The spell as the log spelled it: the signature has it in capitals, the text in its place before the closing period
    // ("... by Spell."), before the caster ("... from Spell by Caster.") or, for a damage shield, after the owner.
    internal static string SpellOf(Observation e)
    {
        var upper = Field(e.Signature, 5);
        if (upper.Length == 0) return "";
        var text = Untagged(e.Text);
        foreach (var end in new[] { text.Length - 1, text.Length - 1 - e.Actor.Length - 4 })
            if (end - upper.Length >= 0 && string.Compare(text, end - upper.Length, upper, 0, upper.Length,
                    StringComparison.OrdinalIgnoreCase) == 0)
                return text.Substring(end - upper.Length, upper.Length);
        var at = text.LastIndexOf(upper, StringComparison.OrdinalIgnoreCase);
        return at >= 0 ? text.Substring(at, upper.Length) : upper;
    }

    // Critical hits and heals, as EQLogParser counts them: the line's modifiers name a critical, crippling blow, deadly
    // strike or finishing blow.
    internal static bool Crit(Observation e)
    {
        var text = e.Text;
        if (!text.EndsWith(')')) return false;
        var tags = text[(text.LastIndexOf(" (", StringComparison.Ordinal) + 2)..^1];
        return CritTags.Any(tag => tags.Contains(tag, StringComparison.OrdinalIgnoreCase));
    }

    private static string Untagged(string text) =>
        text.EndsWith(')') && text.LastIndexOf(" (", StringComparison.Ordinal) is > 0 and var at ? text[..at] : text;

    // Names and spells never hold '|', so the signature's fields split cleanly; the spell is the last.
    internal static string Field(string signature, int index)
    {
        var start = 0;
        for (var i = 0; i < index; i++) start = signature.IndexOf('|', start) + 1;
        var end = index == 5 ? signature.Length : signature.IndexOf('|', start);
        return signature[start..end];
    }

    internal static string Capital(string text) =>
        text.Length == 0 ? text : char.ToUpperInvariant(text[0]) + text[1..];

    // Each pet's leader, by most of its "My leader is" lines; only a player leads a pet (RaidSide).
    private static Dictionary<string, string> Leaders(Raid raid, RaidSide side)
    {
        var votes = new Dictionary<string, Dictionary<string, int>>(Names);
        foreach (var row in raid.Result.Events)
        {
            var e = row.Representative;
            if (e.Kind != EventKind.Identity || e.Actor.Length == 0 || !side.Players.Contains(e.Target) ||
                !e.Text.Contains(" says, 'My leader is ", StringComparison.Ordinal)) continue;
            if (!votes.TryGetValue(e.Actor, out var leaders)) votes[e.Actor] = leaders = new(Names);
            leaders[e.Target] = leaders.GetValueOrDefault(e.Target) + 1;
        }
        return votes.ToDictionary(p => p.Key, p => p.Value.MaxBy(v => v.Value).Key, Names);
    }

    // One spelling of every name for the whole raid, as RaidSegments picks it: a lower-case first letter wins ("a rotdog
    // pup" over "A rotdog pup", which starts a sentence).
    internal static Dictionary<string, string> Spelling(Raid raid)
    {
        var names = new Dictionary<string, string>(Names);
        void Add(string name)
        {
            if (!names.TryGetValue(name, out var known) ||
                known.Length > 0 && name.Length > 0 && char.IsUpper(known[0]) && char.IsLower(name[0]))
                names[name] = name;
        }
        foreach (var row in raid.Result.Events)
        {
            var e = row.Representative;
            if (e.Kind is not (EventKind.Damage or EventKind.Heal or EventKind.Death)) continue;
            Add(e.Actor);
            Add(e.Target);
        }
        return names;
    }

    private static string Stamp(DateTime time) => time.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture);

    // The fight's strings, each once: actors in the raid's spelling, then abilities and spells as the log spelled them.
    internal sealed class Table(Dictionary<string, string> spelling)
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

// One fight's breakdown rows. Times are 'yyyy-MM-dd HH:mm:ss' on the reference clock and Seconds include both ends, as in
// FightViews. Names holds every string the rows use: actors (one spelling for the whole raid) and abilities; the numbers
// below that name something are indexes into it. Pets: [pet, owner] for the pets in the fight.
// Damage rows: [mob (the index in the fight's SegmentFight.Mobs), actor, target, kind (Breakdowns.Melee ... Other),
// ability, amount, hits, crits, largest hit]; damage done sums them by actor, damage taken by target.
// Healing rows: [healer, kind (Breakdowns.Heal or HealOverTime), spell or -1 when the log names none, amount, hits, crits,
// largest, overheal, heals with a known overheal], for the whole fight as in the Summary. Overheal adds up what the heals
// with a bracketed number ("for 0 (4359) hit points") could have healed beyond what they did; a heal without one has an
// unknown overheal and isn't in it. A raid page built before overheal was kept has rows without the last two.
// ActiveDamage: [mob, actor, from, to, from, to, ...] for each actor's damage on each mob, and ActiveHealing: [healer, from,
// to, ...] for the whole fight: the stretches the actor was active (Breakdowns.ActiveGap), in seconds after Start with both
// ends counted. Joining several mobs' or fights' stretches by the same rule gives the stretches of all of them. Null on a
// raid page built before they were kept.
public sealed record BreakdownFight(int Number, string Start, int Seconds, string[] Names, int[][] Pets, long[][] Damage,
    long[][] Healing, BreakdownDeath[] Deaths)
{
    public int[][]? ActiveDamage { get; init; }
    public int[][]? ActiveHealing { get; init; }
}
// A death, in the order of the fight's SegmentFight.Deaths: At seconds after the fight's Start, Who died, the Killer the
// log named (-1 for none) and the Mob it goes with (-1 for the whole fight). Blow is the killing blow and Events the damage
// taken and heals received in the last Breakdowns.RecapSeconds before it, oldest first, both as [seconds before the death,
// 0 for damage or 1 for a heal, source, kind, ability or -1, amount, 1 for a critical]. Only the raid's players and pets
// have Events; Blow is null when nothing hit them.
public sealed record BreakdownDeath(int At, int Who, int Killer, int Mob, long[]? Blow, long[][] Events);
