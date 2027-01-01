using System.Globalization;
using System.Text.Json.Serialization;

namespace Forge;

// Crowd control, for the Crowd Control tab (WebForge/wwwroot/cc.js): who woke mesmerized mobs, whose mezzes landed and how
// long they held, per fight (Analysis.Periods, numbered as in FightViews.List, RaidSegments and Breakdowns). Breaks are the
// game's own "A gnoll has been awakened by Bob." lines (EventKind.MezBreak), which everyone nearby sees, so the merged log
// holds each once; a pet's break names the pet, not its owner, and a raider a mob mezzed being woken isn't one. The same
// breaker waking two or more mobs within AeSeconds of the first is one AE break ("Bob woke 4 mobs at once"). Landings are
// what others see when a spell lands on a mob: its spell is a mez, or its message is mostly a mez's (MezSpells: " gazes
// happily into space.", which the logs can't pin on one spell), and a mob put to sleep (" falls unconscious.", some
// lullabies' and slumber spells' line). The caster is the one a log saw begin casting it just before
// (SpellTable.AttributeCasters), else the one raider the merged casts show beginning a mez with that message just before.
// How long a mez held: the logs name a mob only by its name, so same-named mobs are told apart by order (a break ends the
// oldest running mez of that name; a new landing on a name none of whose mobs is awake refreshes its oldest mez at least
// RemezGap seconds old). Only its caster's log says a mez wore off ("Your Mesmerize spell has worn off of a gnoll.",
// Raid.OwnEffects), and it says so when a mez breaks too (real logs show a root broken by a hit giving its caster the same
// line): a caster's line within PairSeconds of a break of that name is that break's, and names whose mez it was; any other
// ends their oldest running mez of that name at least RemezGap seconds old (Seen), or gives the exact time to one taken to
// have worn off just before. A mez that wasn't broken or refreshed and whose caster's log didn't say is taken to have worn
// off at the end of its longest duration.
public static class CrowdControl
{
    // Breaks this close to the breaker's first are one AE break.
    public const int AeSeconds = 2;
    // A mez lands before the tank's first hit, so what comes up to Before seconds ahead of a fight is its pull (a negative
    // At), and what follows its last combat line by up to After seconds is its aftermath.
    public const int Before = 60, After = 30;
    // How a landing ended (CcLanding.End).
    public const string Broken = "broken", Remezzed = "remezzed", WoreOff = "wore off", Open = "open";
    // A caster's wear-off this close to a break of that name is the break's (whole-second stamps from two logs' clocks).
    private const int PairSeconds = 2;
    private const int RemezGap = 3, CastSlack = 3;
    private const string Lullaby = " falls unconscious.";

    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    public static CcFight[] Build(Analysis view) => Build(view, MezSpells.Game);

    // mez: which spells and messages are mezzes; tests pass their own.
    public static CcFight[] Build(Analysis view, MezSpells mez)
    {
        var raid = view.Raid;
        var side = RaidSide.Of(raid);
        var (breaks, landings, deaths, wearOffs) = Read(raid, side, mez);
        Hold(breaks, landings, deaths, wearOffs, mez);
        var spelling = Spelling(raid);
        var owner = Breakdowns.Owners(raid, side);
        var periods = view.Periods;
        var placed = periods.Select(_ => (Breaks: new List<Break>(), Landings: new List<Landing>())).ToArray();
        foreach (var b in breaks)
            if (Place(periods, b.Time) is { } i) placed[i].Breaks.Add(b);
        foreach (var l in landings)
            if (Place(periods, l.Time) is { } i) placed[i].Landings.Add(l);
        return [.. periods.Select((period, i) => Fight(period, i + 1, placed[i].Breaks, placed[i].Landings, spelling, owner))];
    }

    private sealed record Break(DateTime Time, string Mob, string By);

    // A caster's own line that their mez wore off a mob ("Your Mesmerize spell has worn off of a gnoll."); Spell is its family.
    private sealed record WearOff(DateTime Time, string Mob, string Spell, string Caster);

    private sealed class Landing(DateTime time, string mob, string? spell, string message, string caster, int? seconds)
    {
        public DateTime Time { get; } = time;
        public string Mob { get; } = mob;
        // null when the logs can't say which, until its caster's wear-off names it.
        public string? Spell { get; set; } = spell;
        public string Message { get; } = message;
        // "" when unknown, until its caster's wear-off names them.
        public string Caster { get; set; } = caster;
        // The longest it can last; null when unknown.
        public int? Seconds { get; } = seconds;
        public string End { get; set; } = Open;
        public int Held { get; set; } = -1;
        public string By { get; set; } = "";
        // It wore off when its caster's log said, not at the end of its longest duration.
        public bool Seen { get; set; }
    }

    // The raid's mez breaks, mez landings on mobs, mob deaths and the casters' mez wear-offs, each in time order.
    private static (List<Break> Breaks, List<Landing> Landings, List<(DateTime Time, string Mob)> Deaths, List<WearOff> WearOffs)
        Read(Raid raid, RaidSide side, MezSpells mez)
    {
        var breaks = new List<Break>();
        var landings = new List<Landing>();
        var deaths = new List<(DateTime, string)>();
        var casts = new List<(DateTime Time, string Actor, string Spell)>();
        foreach (var item in raid.Result.Events)
        {
            var e = item.Representative;
            switch (e.Kind)
            {
                case EventKind.MezBreak when e.Target.Length > 0 && !side.Ours(e.Target):
                    breaks.Add(new(item.Time, e.Target, e.Actor));
                    break;
                case EventKind.Death when e.Target.Length > 0 && !side.Ours(e.Target):
                    deaths.Add((item.Time, e.Target));
                    break;
                case EventKind.Cast or EventKind.Ability when e.Actor.Length > 0 && mez.IsMez(e.Spell):
                    casts.RemoveAll(c => item.Time - c.Time > TimeSpan.FromMinutes(1));
                    casts.Add((item.Time, e.Actor, e.Spell!));
                    break;
                case EventKind.Effect or EventKind.Unconscious when e.Amount == 1 && e.Target.Length > 0 && !side.Ours(e.Target) &&
                    e.Text.Length > e.Target.Length && e.Text.StartsWith(e.Target, StringComparison.OrdinalIgnoreCase):
                    var message = e.Text[e.Target.Length..].TrimEnd();
                    if (e.Kind == EventKind.Unconscious && message != Lullaby) break;
                    // A log that saw the cast named the caster and the spell; the representative may be a log that didn't.
                    var seen = item.Witnesses.Select(w => w.Event).FirstOrDefault(w => w.Actor.Length > 0 && w.Kind == e.Kind);
                    var spell = seen?.Spell ?? e.Spell;
                    if (!mez.IsMez(spell) && !mez.IsMezMessage(message)) break;
                    var caster = seen?.Actor ?? "";
                    if (caster.Length == 0) (caster, spell) = Caster(casts, item.Time, message, spell, mez);
                    landings.Add(new(item.Time, e.Target, spell, message, caster, mez.Seconds(spell, message)));
                    break;
            }
        }
        // Only a caster's own log has these, so they're never in the master log.
        var wearOffs = raid.OwnEffects
            .Where(o => o is { Amount: 0, Target.Length: > 0 } && mez.IsMez(o.Spell) && !side.Ours(o.Target))
            .Select(o => new WearOff(o.Time, o.Target, o.Spell!, o.Character)).ToList();
        return (breaks, landings, deaths, wearOffs);
    }

    // The one raider the merged casts show beginning a mez that lands with this message (and is the landing's spell, when it
    // names one) within its cast time of the landing, and the spell when the landing didn't name it; "" when none or several.
    private static (string Caster, string? Spell) Caster(List<(DateTime Time, string Actor, string Spell)> casts, DateTime at,
        string message, string? spell, MezSpells mez)
    {
        var named = spell?.Split(" / ", StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        string? caster = null, family = null;
        foreach (var (time, actor, cast) in casts)
        {
            if (time > at || (at - time).TotalSeconds > mez.CastSeconds(cast) + CastSlack || !mez.Lands(cast, message)) continue;
            var of = SpellBook.Family(cast);
            if (named is not null && !named.Any(n => Names.Equals(n, of) || Names.Equals(n, SpellTable.Base(of)))) continue;
            if (caster is not null && !Names.Equals(caster, actor)) return ("", spell);
            caster = actor;
            family = family is null || Names.Equals(family, of) ? of : "";
        }
        return caster is null ? ("", spell) : (caster, spell ?? (family is { Length: > 0 } ? family : null));
    }

    // How each landing ended, over the whole raid in time order (at a tie: landings, then wear-offs, then breaks, then
    // deaths). A break ends the oldest running mez on that name (its caster's, when their wear-off came with it) and leaves a
    // mob of it awake; a landing mezzes an awake one again if there is one, else refreshes the oldest running mez on that name
    // at least RemezGap seconds old (a new mob when there's none); any other wear-off ends its caster's oldest running mez on
    // that name at least RemezGap seconds old and leaves its mob awake, else is the line of one of theirs just broken or
    // mezzed again, else gives its time to one of theirs taken to have worn off; a death takes an awake one; a mez running
    // past its longest duration wore off, and its mob is awake. A wear-off also names the caster of a mez nobody was seen
    // casting, and its spell when the logs couldn't say which.
    private static void Hold(List<Break> breaks, List<Landing> landings, List<(DateTime Time, string Mob)> deaths,
        List<WearOff> wearOffs, MezSpells mez)
    {
        var open = new Dictionary<string, List<Landing>>(Names);
        var ended = new Dictionary<string, List<Landing>>(Names);
        var awake = new Dictionary<string, int>(Names);
        List<Landing> Of(Dictionary<string, List<Landing>> map, string mob) => map.TryGetValue(mob, out var list) ? list : map[mob] = [];
        void Wake(string mob) => awake[mob] = awake.GetValueOrDefault(mob) + 1;
        bool Take(string mob)
        {
            if (awake.GetValueOrDefault(mob) == 0) return false;
            awake[mob]--;
            return true;
        }
        void End(List<Landing> running, Landing l, string end, DateTime at)
        {
            (l.End, l.Held) = (end, (int)(at - l.Time).TotalSeconds);
            running.Remove(l);
            Of(ended, l.Mob).Add(l);
        }
        void Expire(DateTime now)
        {
            foreach (var (mob, running) in open)
            {
                running.RemoveAll(l =>
                {
                    if (l.Seconds is not { } seconds || l.Time.AddSeconds(seconds) >= now) return false;
                    (l.End, l.Held) = (WoreOff, seconds);
                    Of(ended, mob).Add(l);
                    Wake(mob);
                    return true;
                });
            }
        }
        // Whether a wear-off can be this landing's: cast by its caster or by no one the logs showed, and of its spell (when
        // the landing names none, a spell that lands with its message).
        bool Theirs(Landing l, WearOff w) =>
            (l.Caster.Length == 0 || Names.Equals(l.Caster, w.Caster)) &&
            (l.Spell is { } named ? named.Split(" / ").Any(n => SameFamily(n, w.Spell)) : mez.Lands(w.Spell, l.Message));
        // The oldest landing the wear-off can be, the caster's own before one nobody was seen casting.
        Landing? Pick(IEnumerable<Landing> candidates, WearOff w)
        {
            Landing? unknown = null;
            foreach (var l in candidates.Where(l => Theirs(l, w)))
            {
                if (l.Caster.Length > 0) return l;
                unknown ??= l;
            }
            return unknown;
        }
        // The wear-off names the caster, and the spell when the landing's message is several spells'.
        void Claim(Landing l, WearOff w)
        {
            if (l.Caster.Length == 0) l.Caster = w.Caster;
            if (l.Spell is null || l.Spell.Contains(" / ", StringComparison.Ordinal)) l.Spell = w.Spell;
        }
        // The caster's mez taken to have worn off at the end of its longest duration that was still running when their
        // wear-off came (a whole-second stamp later, or focus effects the game's files don't show): the last to end, the
        // caster's own before one nobody was seen casting.
        Landing? Late(WearOff w, DateTime now)
        {
            var late = Of(ended, w.Mob).Where(l => l is { End: WoreOff, Seen: false, Seconds: { } most } && Theirs(l, w) &&
                (now - l.Time).TotalSeconds <= 2 * most).ToList();
            return late.LastOrDefault(l => l.Caster.Length > 0) ?? late.LastOrDefault();
        }

        // A broken mez gives both the break and its caster's wear-off: each break takes the nearest wear-off on that name
        // within PairSeconds, one to one. Both lists are in time order.
        var pairs = new List<(double Gap, int Break, int Off)>();
        for (int w = 0, first = 0; w < wearOffs.Count; w++)
        {
            var off = wearOffs[w];
            while (first < breaks.Count && (off.Time - breaks[first].Time).TotalSeconds > PairSeconds) first++;
            for (var b = first; b < breaks.Count && (breaks[b].Time - off.Time).TotalSeconds <= PairSeconds; b++)
                if (Names.Equals(breaks[b].Mob, off.Mob)) pairs.Add((Math.Abs((breaks[b].Time - off.Time).TotalSeconds), b, w));
        }
        var partner = new int[breaks.Count];
        Array.Fill(partner, -1);
        var paired = new bool[wearOffs.Count];
        foreach (var (_, b, w) in pairs.OrderBy(p => p.Gap).ThenBy(p => p.Break).ThenBy(p => p.Off))
            if (partner[b] < 0 && !paired[w]) (partner[b], paired[w]) = (w, true);

        var steps = landings.Select((l, i) => (l.Time, Order: 0, Index: i))
            .Concat(wearOffs.Select((w, i) => (w.Time, Order: 1, Index: i)).Where(s => !paired[s.Index]))
            .Concat(breaks.Select((b, i) => (b.Time, Order: 2, Index: i)))
            .Concat(deaths.Select((d, i) => (d.Time, Order: 3, Index: i)))
            .OrderBy(s => s.Time).ThenBy(s => s.Order).ThenBy(s => s.Index);
        foreach (var (time, order, index) in steps)
        {
            Expire(time);
            if (order == 0)
            {
                var landing = landings[index];
                var running = Of(open, landing.Mob);
                if (!Take(landing.Mob) && running.FirstOrDefault(l => (time - l.Time).TotalSeconds >= RemezGap) is { } old)
                    End(running, old, Remezzed, time);
                running.Add(landing);
            }
            else if (order == 1)
            {
                var w = wearOffs[index];
                var running = Of(open, w.Mob);
                if (Pick(running.Where(l => (time - l.Time).TotalSeconds >= RemezGap), w) is { } off)
                {
                    Claim(off, w);
                    off.Seen = true;
                    End(running, off, WoreOff, time);
                    Wake(w.Mob);
                }
                // Else the line of one of theirs just broken or mezzed again, or one that ran longer than its estimate.
                else if (!Of(ended, w.Mob).Any(l => l.End is Broken or Remezzed && Theirs(l, w) &&
                    (time - l.Time.AddSeconds(l.Held)).TotalSeconds is >= 0 and <= PairSeconds) && Late(w, time) is { } late)
                {
                    Claim(late, w);
                    (late.Seen, late.Held) = (true, (int)(time - late.Time).TotalSeconds);
                }
            }
            else if (order == 2)
            {
                var b = breaks[index];
                var running = Of(open, b.Mob);
                var w = partner[index] >= 0 ? wearOffs[partner[index]] : null;
                var broken = w is null ? null : Pick(running, w);
                if (broken is null && w is not null && Late(w, time) is { } late)
                {
                    // Its caster's mez, running longer than its estimate; its mob was taken to be awake already.
                    Claim(late, w);
                    (late.End, late.Held, late.By) = (Broken, (int)(time - late.Time).TotalSeconds, b.By);
                    continue;
                }
                if (broken is not null) Claim(broken, w!);
                if ((broken ?? running.FirstOrDefault()) is { } woken)
                {
                    woken.By = b.By;
                    End(running, woken, Broken, time);
                }
                Wake(b.Mob);
            }
            else Take(deaths[index].Mob);
        }
        foreach (var running in open.Values)
            foreach (var l in running)
                if (l.Seconds is { } seconds) (l.End, l.Held) = (WoreOff, seconds);
    }

    // "Ensorcelling Wave Rk. III" and "Ensorcelling Wave", or "Beam of Slumber II" and "Beam of Slumber" (SpellTable.Base).
    private static bool SameFamily(string a, string b)
    {
        var (x, y) = (SpellBook.Family(a.Trim()), SpellBook.Family(b.Trim()));
        return Names.Equals(x, y) || Names.Equals(SpellTable.Base(x), SpellTable.Base(y));
    }

    // The fight an event belongs to: the one it's in, else the nearest it comes up to Before seconds ahead of or follows by
    // up to After seconds (at a tie, the one it's ahead of); null for none.
    private static int? Place(IReadOnlyList<Period> periods, DateTime time)
    {
        int? best = null;
        var distance = double.MaxValue;
        for (var i = 0; i < periods.Count; i++)
        {
            var p = periods[i];
            if (time >= p.Start && time <= p.End) return i;
            var ahead = time < p.Start;
            var d = ahead ? (p.Start - time).TotalSeconds : (time - p.End).TotalSeconds;
            if (d > (ahead ? Before : After) || d > distance || d == distance && !ahead) continue;
            (best, distance) = (i, d);
        }
        return best;
    }

    private static CcFight Fight(Period period, int number, List<Break> breaks, List<Landing> landings,
        Dictionary<string, string> spelling, Func<string, string?> owner)
    {
        var table = new Table(spelling);
        int At(DateTime time) => (int)Math.Floor((time - period.Start).TotalSeconds);
        int Who(string name) => name.Length > 0 ? table.Name(name) : -1;

        // AE breaks: a breaker's breaks within AeSeconds of their first, when there are two or more.
        var group = new int[breaks.Count];
        Array.Fill(group, -1);
        var used = new bool[breaks.Count];
        var groups = new List<CcGroup>();
        for (var i = 0; i < breaks.Count; i++)
        {
            if (used[i] || breaks[i].By.Length == 0) continue;
            var members = new List<int> { i };
            for (var j = i + 1; j < breaks.Count && (breaks[j].Time - breaks[i].Time).TotalSeconds <= AeSeconds; j++)
                if (!used[j] && Names.Equals(breaks[j].By, breaks[i].By)) members.Add(j);
            foreach (var m in members) used[m] = true;
            if (members.Count < 2) continue;
            foreach (var m in members) group[m] = groups.Count;
            groups.Add(new(table.Name(breaks[i].By), At(breaks[i].Time), At(breaks[members[^1]].Time), members.Count));
        }
        var rows = breaks.Select((b, i) => new CcBreak(At(b.Time), table.Name(b.Mob), Who(b.By), group[i])).ToArray();

        var players = new Dictionary<int, (int Breaks, int Ae, int Woken)>();
        foreach (var b in rows.Where(b => b.By >= 0))
        {
            var (count, ae, woken) = players.GetValueOrDefault(b.By);
            players[b.By] = (count + (b.Group < 0 ? 1 : 0), ae, woken + 1);
        }
        foreach (var g in groups)
        {
            var (count, ae, woken) = players[g.By];
            players[g.By] = (count + 1, ae + 1, woken);
        }

        var mezzes = landings.Select(l => new CcLanding(At(l.Time), table.Name(l.Mob), l.Spell is null ? -1 : table.Text(l.Spell),
            table.Text(l.Message), Who(l.Caster), l.Held, l.End, Who(l.By), l.Seen)).ToArray();
        var casters = mezzes.GroupBy(l => l.Caster).Select(g => new CcCaster(g.Key, g.Count(), g.Count(l => l.End == Broken),
            g.Count(l => l.End == Remezzed), g.Count(l => l.End == WoreOff), g.Count(l => l.End == Open),
            g.Where(l => l.End == Broken).Sum(l => l.Held), g.Count(l => l.Seen)))
            .OrderBy(c => c.Name < 0).ThenByDescending(c => c.Landed).ThenBy(c => c.Name < 0 ? "" : table.Text(c.Name), Names).ToArray();

        var pets = new List<int[]>();
        foreach (var name in table.Actors.ToArray())
            if (owner(table.Text(name)) is { Length: > 0 } leader) pets.Add([name, table.Name(leader)]);

        return new(number, period.Start.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture),
            (int)(period.End - period.Start).TotalSeconds + 1, table.ToArray(), rows, [.. groups],
            [.. players.OrderByDescending(p => p.Value.Woken).ThenByDescending(p => p.Value.Ae).ThenBy(p => table.Text(p.Key), Names)
                .Select(p => new CcPlayer(p.Key, p.Value.Breaks, p.Value.Ae, p.Value.Woken))],
            [.. pets], mezzes, casters);
    }

    // One spelling of every name for the whole raid, as Breakdowns and RaidSegments pick it: a lower-case first letter wins
    // ("a gnoll" over "A gnoll", which starts a sentence).
    private static Dictionary<string, string> Spelling(Raid raid)
    {
        var names = new Dictionary<string, string>(Names);
        void Add(string name)
        {
            if (name.Length == 0) return;
            if (!names.TryGetValue(name, out var known) || char.IsUpper(known[0]) && char.IsLower(name[0])) names[name] = name;
        }
        foreach (var row in raid.Result.Events)
        {
            var e = row.Representative;
            if (e.Kind is not (EventKind.Damage or EventKind.Heal or EventKind.Death or EventKind.Cast or EventKind.Ability or
                EventKind.Effect or EventKind.Unconscious or EventKind.MezBreak)) continue;
            Add(e.Actor);
            Add(e.Target);
        }
        return names;
    }

    // The fight's strings, each once: names in the raid's spelling, spells and messages as the logs wrote them.
    private sealed class Table(Dictionary<string, string> spelling)
    {
        private readonly Dictionary<string, int> indexes = new(StringComparer.Ordinal);
        private readonly List<string> strings = [];
        public readonly SortedSet<int> Actors = [];

        public int Name(string name)
        {
            var index = Text(spelling.GetValueOrDefault(name, name));
            Actors.Add(index);
            return index;
        }

        public int Text(string text)
        {
            if (indexes.TryGetValue(text, out var index)) return index;
            indexes[text] = strings.Count;
            strings.Add(text);
            return strings.Count - 1;
        }

        public string Text(int index) => strings[index];
        public string[] ToArray() => [.. strings];
    }
}

// One fight's crowd control. Start is 'yyyy-MM-dd HH:mm:ss' on the reference clock and Seconds include both ends, as in
// FightViews; every At is whole seconds after Start, negative before the pull (CrowdControl.Before). Names holds every string
// the rows use; a number that names something is an index into it, -1 for no one.
// Breaks: every mez break, in time order: the mob woken, who woke it (-1 when the game names no one) and its AE break in
// Groups (-1 for none). Groups: one breaker waking Mobs mobs between At and Until, each within CrowdControl.AeSeconds of the
// first. Players: everyone who woke a mob: Breaks (an AE break counts once), Ae (AE breaks) and Woken (mobs woken), most mobs
// woken first. Pets: [pet, owner] for the pets named here.
// Landings: every mez that landed on a mob, in time order: Spell (-1 when the logs can't say which), Message (what others saw
// after the mob's name), Caster (-1 when unknown), and how it ended (End, CrowdControl.Broken and the rest) after Held seconds
// (-1 when open): broken (By woke it), remezzed, wore off or open (no known duration). Seen: it wore off when its caster's
// own log said; a wore off without it is an estimate (its longest duration).
// Casters: per caster (Name -1 for unknown), their landings by how they ended, Held: the seconds the broken ones held, and
// Seen: how many wore off when their log said.
public sealed record CcFight(int Number, string Start, int Seconds, string[] Names, CcBreak[] Breaks, CcGroup[] Groups,
    CcPlayer[] Players, int[][] Pets, CcLanding[] Landings, CcCaster[] Casters);

public sealed record CcBreak(int At, int Mob, int By, int Group);

public sealed record CcGroup(int By, int At, int Until, int Mobs);

public sealed record CcPlayer(int Name, int Breaks, int Ae, int Woken);

public sealed record CcLanding(int At, int Mob, int Spell, int Message, int Caster, int Held, string End, int By, bool Seen);

public sealed record CcCaster(int Name, int Landed, int Broken, int Remezzed, int WoreOff, int Open, int Held, int Seen);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(CcFight))]
public sealed partial class CrowdControlJson : JsonSerializerContext;
