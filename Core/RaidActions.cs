using System.Globalization;
using System.Text.Json.Serialization;

namespace Forge;

// What everyone did and what landed on whom, for the Abilities tab (WebForge/wwwroot/abilities.js) and the Buffs & Debuffs
// tab (buffs.js), in the manner of a Warcraft Logs report: every spell begun and ability activated, every interrupted
// spell, and every spell effect that landed or wore off, each with its time, per fight (Analysis.Periods, numbered as in
// FightViews.List, RaidSegments and Breakdowns). The rows are the merged raid's union events, so a fight's counts are the
// merged log's lines in it. The browser sums any pick of fights and mobs (a mob picked alone is its stretch of the fight).
// Uptime is an estimate: EverQuest shows a landing only to players near enough to see it, and logs never say what's
// still running. A landing lasts until the earliest of its duration (SpellBook), the next landing of the same spell on the
// same target, a wear-off message or the target's death; without a known duration only the landing itself is known.
public static class RaidActions
{
    // Kinds of Uses rows.
    public const int Cast = 0, Ability = 1;

    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    public static ActionFight[] Build(Analysis view) => Build(view, SpellBook.Game);

    // book: what the game's spell files say about durations and buffs vs debuffs; tests pass their own.
    public static ActionFight[] Build(Analysis view, SpellBook book)
    {
        var side = RaidSide.Of(view.Raid);
        var landings = Landings(view.Raid, book);
        var spelling = Spelling(view.Raid);
        return [.. view.Periods.Select((period, i) => Fight(view, period, i + 1, side, book, landings, spelling))];
    }

    private sealed record Landing(DateTime Time, string Target, string Spell, string Caster)
    {
        // When the estimate ends; null when the spell's duration is unknown.
        public DateTime? End { get; set; }
    }

    // Every landing of the raid, each with the end of its estimate. Landings before a fight can still be running in it.
    private static List<Landing> Landings(Raid raid, SpellBook book)
    {
        var all = new List<Landing>();
        var open = new Dictionary<(string Target, string Family), Landing>(PairComparer.Instance);
        void Close(Landing landing, DateTime at)
        {
            if (landing.End is { } end && at < end) landing.End = at;
        }
        foreach (var item in raid.Result.Events)
        {
            var e = item.Representative;
            if (e.Kind == EventKind.Death)
            {
                foreach (var key in open.Keys.Where(k => Names.Equals(k.Target, e.Target)).ToArray())
                {
                    Close(open[key], item.Time);
                    open.Remove(key);
                }
                continue;
            }
            if (e.Kind != EventKind.Effect || e.Target.Length == 0 || string.IsNullOrEmpty(e.Spell)) continue;
            var family = SpellBook.Family(e.Spell);
            if (open.Remove((e.Target, family), out var running)) Close(running, item.Time);
            if (e.Amount == 0) continue;
            var landing = new Landing(item.Time, e.Target, e.Spell, e.Actor);
            if (book.Find(e.Spell)?.DurationSeconds is { } seconds) landing.End = item.Time.AddSeconds(seconds);
            all.Add(landing);
            open[(e.Target, family)] = landing;
        }
        return all;
    }

    private static ActionFight Fight(Analysis view, Period period, int number, RaidSide side, SpellBook book,
        List<Landing> landings, Dictionary<string, string> spelling)
    {
        var table = new Table(spelling);
        var seconds = (int)(period.End - period.Start).TotalSeconds + 1;
        int At(DateTime time) => (int)Math.Floor((time - period.Start).TotalSeconds);
        int Spell(string? spell) => string.IsNullOrEmpty(spell) ? -1 : table.Spell(spell);
        var uses = new List<int[]>();
        var interrupts = new List<int[]>();
        var effects = new List<int[]>();
        var fades = new List<int[]>();
        var deaths = new List<int[]>();
        var fought = new SortedSet<int>();
        int[] Effect(Landing l) => [At(l.Time), table.Name(l.Target), table.Spell(l.Spell), l.Caster.Length > 0 ? table.Name(l.Caster) : -1,
            l.End is { } end ? Math.Min(At(end), seconds) : -1];
        // Landings before the fight still running at its start, at a negative time.
        foreach (var landing in landings)
        {
            if (landing.Time >= period.Start) break;
            if (landing.End is { } end && end > period.Start) effects.Add(Effect(landing));
        }
        var next = landings.FindIndex(l => l.Time >= period.Start);
        foreach (var item in view.Range(period.Start, period.End))
        {
            var e = item.Representative;
            switch (e.Kind)
            {
                case EventKind.Cast or EventKind.Ability:
                    uses.Add([At(item.Time), table.Name(e.Actor), Spell(e.Spell), e.Kind == EventKind.Cast ? Cast : Ability]);
                    break;
                case EventKind.Interrupt:
                    interrupts.Add([At(item.Time), table.Name(e.Actor), Spell(e.Spell)]);
                    break;
                case EventKind.Damage or EventKind.Heal or EventKind.Defense:
                    if (e.Actor.Length > 0) fought.Add(table.Name(e.Actor));
                    if (e.Target.Length > 0) fought.Add(table.Name(e.Target));
                    break;
                case EventKind.Death:
                    deaths.Add([At(item.Time), table.Name(e.Target)]);
                    break;
                case EventKind.Effect when e.Target.Length > 0 && !string.IsNullOrEmpty(e.Spell):
                    if (e.Amount == 0) fades.Add([At(item.Time), table.Name(e.Target), table.Spell(e.Spell)]);
                    else effects.Add(Effect(landings[next++]));
                    break;
            }
        }
        var spells = new List<int[]>();
        // A family is a spell too (a family's family is itself), so the list grows until every family has its row.
        for (var s = 0; s < table.Spells.Count; s++)
        {
            var name = table.Text(table.Spells[s]);
            var info = book.Find(name);
            spells.Add([table.Spells[s], table.Spell(SpellBook.Family(name)), info?.DurationSeconds ?? -1,
                info?.Beneficial is { } helps ? helps ? 1 : 0 : -1]);
        }
        var raid = table.Actors.Where(i => side.Ours(table.Text(i))).Order().ToArray();
        return new(number, period.Start.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture), seconds, table.ToArray(),
            raid, [.. spells], [.. uses], [.. interrupts], [.. effects], [.. fades], [.. deaths], [.. fought]);
    }

    // The fight's strings, each once: names (a lower-case first letter wins, as in RaidSegments: the game capitalizes a mob
    // starting a sentence) and spells as the log spelled them.
    // One spelling of every name for the whole raid, as Breakdowns and RaidSegments pick it: a lower-case first letter wins.
    private static Dictionary<string, string> Spelling(Raid raid)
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
            if (e.Kind is not (EventKind.Damage or EventKind.Heal or EventKind.Death or EventKind.Cast or EventKind.Ability or
                EventKind.Interrupt or EventKind.Effect)) continue;
            Add(e.Actor);
            Add(e.Target);
        }
        return names;
    }

    private sealed class Table(Dictionary<string, string> spelling)
    {
        private readonly Dictionary<string, int> indexes = new(Names);
        private readonly List<string> strings = [];
        public readonly SortedSet<int> Actors = [];
        public readonly List<int> Spells = [];
        private readonly HashSet<int> spells = [];

        private int Intern(string text)
        {
            if (indexes.TryGetValue(text, out var index))
            {
                var known = strings[index];
                if (known.Length > 0 && text.Length > 0 && char.IsUpper(known[0]) && char.IsLower(text[0])) strings[index] = text;
                return index;
            }
            indexes[text] = strings.Count;
            strings.Add(text);
            return strings.Count - 1;
        }

        public int Name(string name)
        {
            var index = Intern(spelling.GetValueOrDefault(name, name));
            Actors.Add(index);
            return index;
        }

        public int Spell(string spell)
        {
            var index = Intern(spell);
            if (spells.Add(index)) Spells.Add(index);
            return index;
        }

        public string Text(int index) => strings[index];
        public string[] ToArray() => [.. strings];
    }

    private sealed class PairComparer : IEqualityComparer<(string, string)>
    {
        public static readonly PairComparer Instance = new();
        public bool Equals((string, string) x, (string, string) y) => Names.Equals(x.Item1, y.Item1) && Names.Equals(x.Item2, y.Item2);
        public int GetHashCode((string, string) pair) => HashCode.Combine(Names.GetHashCode(pair.Item1), Names.GetHashCode(pair.Item2));
    }
}

// One fight's actions. Start is 'yyyy-MM-dd HH:mm:ss' on the reference clock and Seconds include both ends, as in FightViews;
// every At below is whole seconds after Start. Names holds every string the rows use (actors and spells); the numbers that
// name something are indexes into it. Raid: the names that are the raid's players and pets; everyone else is a mob.
// Spells: [spell, its family (SpellBook.Family: ranks grouped), duration in seconds or -1 when unknown, 1 for a buff, 0 for a
// debuff, -1 when unknown] for every spell named below, the families included.
// Uses: [at, actor, spell or -1, RaidActions.Cast or Ability]: spells begun and abilities activated.
// Interrupts: [at, actor, spell or -1]. Deaths: [at, who].
// Effects: [at, target, spell, caster or -1, until or -1]: landings, oldest first. Until is when the estimate ends (at most
// Seconds), -1 when the duration is unknown. Landings before the fight still running at its start come first, with a
// negative At. Fades: [at, target, spell]: wear-off messages. Fought: everyone who dealt, took or avoided damage or healing in
// the fight (the Buffs & Debuffs tab measures a target's uptime and gaps only over fights it took part in).
public sealed record ActionFight(int Number, string Start, int Seconds, string[] Names, int[] Raid, int[][] Spells, int[][] Uses,
    int[][] Interrupts, int[][] Effects, int[][] Fades, int[][] Deaths, int[] Fought);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(ActionFight))]
public sealed partial class ActionsJson : JsonSerializerContext;
