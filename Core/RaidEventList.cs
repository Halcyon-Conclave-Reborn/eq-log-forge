using System.Globalization;
using System.Text.Json.Serialization;

namespace Forge;

// The Events tab (WebForge/wwwroot/events.js), in the manner of Warcraft Logs' Events view: every line of the merged raid
// in each fight, in order, with who did what to whom, the spell, the amount and which logs saw it. A fight's rows are
// exactly the master log's lines over the fight's time (Raid.Export): the merged events, and the zone lines the raid
// agreed on, written first in their second as the master log writes them. Fights are Analysis.Periods, numbered as in
// FightViews.List, RaidSegments and Breakdowns. Big fights hold tens of thousands of lines, so a fight is stored as
// columns over two string tables: Names (actors in the raid's one spelling, and spells) and Lines (each line's text as a
// template, the parts that repeat taken out; see EventFight).
public static class RaidEventList
{
    // A row's kind, an index into this list (EventFight.Kinds).
    public static readonly string[] Kinds =
    [
        "damage", "avoided", "heal", "cast", "ability", "effect", "death", "speech", "interrupt", "taunt", "unconscious",
        "mez", "loot", "zone", "other"
    ];
    // What a line's template holds in place of the row's actor, target, amount and spell.
    public const char ActorMark = '\u0001', TargetMark = '\u0002', AmountMark = '\u0003', SpellMark = '\u0004';

    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    public static EventFight[] Build(Analysis view)
    {
        var side = RaidSide.Of(view.Raid);
        var spelling = Breakdowns.Spelling(view.Raid);
        var owner = Breakdowns.Owners(view.Raid, side);
        var logs = view.Names.Select((name, index) => (name, index)).ToDictionary(p => p.name, p => p.index, Names);
        var zones = view.Raid.Zones;
        return [.. view.Periods.Select((period, i) => Fight(view, period, i + 1, zones, logs, spelling, owner))];
    }

    private static EventFight Fight(Analysis view, Period period, int number, IReadOnlyList<RaidZone> zones,
        Dictionary<string, int> logs, Dictionary<string, string> spelling, Func<string, string?> owner)
    {
        var names = new Table(Names);
        var lines = new Table(StringComparer.Ordinal);
        var sets = new Dictionary<string, int>(StringComparer.Ordinal);
        var seen = new List<int[]>();
        var actors = new HashSet<string>(Names);
        List<int> at = [], kinds = [], actor = [], target = [], spell = [], text = [], by = [];
        List<long> amounts = [];
        int Seen(IEnumerable<string> characters)
        {
            var set = characters.Select(c => logs.TryGetValue(c, out var log) ? log : -1).Where(log => log >= 0).Distinct().Order().ToArray();
            var key = string.Join(',', set);
            if (!sets.TryGetValue(key, out var index))
            {
                sets[key] = index = seen.Count;
                seen.Add(set);
            }
            return index;
        }
        int Name(string name)
        {
            if (name.Length == 0) return -1;
            var spelled = spelling.GetValueOrDefault(name, name);
            actors.Add(spelled);
            return names.Index(spelled);
        }
        void Add(DateTime time, int kind, int who, int whom, long amount, int what, string line, int witnesses)
        {
            at.Add((int)(time - period.Start).TotalSeconds);
            kinds.Add(kind);
            actor.Add(who);
            target.Add(whom);
            amounts.Add(amount);
            spell.Add(what);
            text.Add(lines.Index(line));
            by.Add(witnesses);
        }
        var zone = 0;
        while (zone < zones.Count && zones[zone].Time < period.Start) zone++;
        void Zones(DateTime until)
        {
            for (; zone < zones.Count && zones[zone].Time <= until; zone++)
                Add(zones[zone].Time, Array.IndexOf(Kinds, "zone"), -1, -1, 0, -1, zones[zone].Text, Seen(zones[zone].Observers));
        }
        foreach (var item in view.Range(period.Start, period.End))
        {
            Zones(item.Time);
            var e = item.Representative;
            var who = Name(e.Actor);
            var whom = Name(e.Target);
            var name = SpellOf(e);
            var what = name.Length == 0 ? -1 : names.Index(name);
            Add(item.Time, Kind(e), who, whom, e.Amount, what,
                Template(e.Text, who < 0 ? "" : names[who], whom < 0 ? "" : names[whom],
                    e.Kind is EventKind.Damage or EventKind.Heal ? e.Amount.ToString(CultureInfo.InvariantCulture) : "", name),
                Seen(item.Witnesses.Select(w => w.Character)));
        }
        Zones(period.End);
        var pets = new List<int[]>();
        foreach (var name in actors.ToArray())
            if (owner(name) is { } boss) pets.Add([names.Index(name), Name(boss)]);
        return new(number, Stamp(period.Start), (int)(period.End - period.Start).TotalSeconds + 1, view.Names, Kinds,
            names.ToArray(), lines.ToArray(), [.. seen], [.. pets], [.. at], [.. kinds], [.. actor], [.. target], [.. amounts],
            [.. spell], [.. text], [.. by]);
    }

    private static int Kind(Observation e) => Array.IndexOf(Kinds, e.Kind switch
    {
        EventKind.Damage => "damage",
        EventKind.Defense => "avoided",
        EventKind.Heal => "heal",
        EventKind.Cast => "cast",
        EventKind.Ability => "ability",
        EventKind.Effect => "effect",
        EventKind.Death => "death",
        EventKind.Speech => "speech",
        EventKind.Interrupt => "interrupt",
        EventKind.Taunt => "taunt",
        EventKind.Unconscious => "unconscious",
        EventKind.MezBreak => "mez",
        EventKind.Loot => "loot",
        _ => "other"
    });

    // The spell or ability a line names: the one the reader took from it, else a damage or heal's spell as the log spelled it.
    private static string SpellOf(Observation e)
    {
        if (!string.IsNullOrEmpty(e.Spell)) return e.Spell;
        if (e.Kind == EventKind.Damage)
        {
            var (kind, name) = Breakdowns.Ability(e);
            return kind is Breakdowns.Spell or Breakdowns.Dot or Breakdowns.DamageShield ? name : "";
        }
        return e.Kind == EventKind.Heal ? Breakdowns.SpellOf(e) : "";
    }

    // The line with the first place it spells each part exactly taken out, so lines that differ only in those share one
    // template. Putting the parts back where the marks are gives the line again, character for character.
    public static string Template(string line, string actor, string target, string amount, string spell)
    {
        if (line.IndexOfAny([ActorMark, TargetMark, AmountMark, SpellMark]) >= 0) return line;
        foreach (var (part, mark) in new[] { (spell, SpellMark), (actor, ActorMark), (target, TargetMark), (amount, AmountMark) })
        {
            if (part.Length == 0) continue;
            var found = line.IndexOf(part, StringComparison.Ordinal);
            if (found >= 0) line = string.Concat(line.AsSpan(0, found), mark.ToString(), line.AsSpan(found + part.Length));
        }
        return line;
    }

    // A template's line, for a row's parts (what events.js does).
    public static string Line(string template, string actor, string target, string amount, string spell) =>
        template.Replace(ActorMark.ToString(), actor).Replace(TargetMark.ToString(), target)
            .Replace(AmountMark.ToString(), amount).Replace(SpellMark.ToString(), spell);

    private static string Stamp(DateTime time) => time.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture);

    private sealed class Table(StringComparer comparer)
    {
        private readonly Dictionary<string, int> indexes = new(comparer);
        private readonly List<string> strings = [];

        public string this[int index] => strings[index];

        public int Index(string text)
        {
            if (indexes.TryGetValue(text, out var index)) return index;
            indexes[text] = strings.Count;
            strings.Add(text);
            return strings.Count - 1;
        }

        public string[] ToArray() => [.. strings];
    }
}

// One fight's lines, oldest first, as columns: row i is At[i], Kind[i], Actor[i] ... Times are 'yyyy-MM-dd HH:mm:ss' on the
// reference clock and Seconds include both ends, as in FightViews; At is seconds after Start. Logs: the merged logs, the
// reference first (Analysis.Names). Kinds: RaidEventList.Kinds, which Kind indexes. Names: actors (one spelling for the
// whole raid, compared without case) and spells; Actor, Target and Spell index it, -1 for none. Amount: the damage or
// healing, else the line's Observation.Amount (an effect landing 1 or wearing off 0, a taunt 1 or a failed one 0, ...).
// Text indexes Lines, each a template of the line: the marks RaidEventList.ActorMark, TargetMark, AmountMark and SpellMark
// stand for the row's actor, target, amount and spell, and each appears at most once. Seen indexes Sets, the logs that saw
// the line (indexes into Logs). Pets: [pet, owner] for the pets in the fight, indexes into Names.
public sealed record EventFight(int Number, string Start, int Seconds, string[] Logs, string[] Kinds, string[] Names,
    string[] Lines, int[][] Sets, int[][] Pets, int[] At, int[] Kind, int[] Actor, int[] Target, long[] Amount, int[] Spell,
    int[] Text, int[] Seen);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(EventFight))]
public sealed partial class EventListJson : JsonSerializerContext;
