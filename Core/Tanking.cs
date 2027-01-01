using System.Globalization;
using System.Text.Json.Serialization;

namespace Forge;

// The Tanking tab (WebForge/wwwroot/tanking.js), for tanks and for the damage dealers who need to know how hard to push,
// per fight (Analysis.Periods, numbered as in FightViews.List, RaidSegments and Breakdowns):
// - every melee swing the mobs took at the raid's players and pets and how it ended: a hit, a miss, a parry, a riposte, a
//   block, a dodge, a rune's magical skin absorbing it, or the target being invulnerable;
// - the hate-building spells and abilities (AggroAbilities) each player used, and the taunts the log shows (a failed one, an
//   improved one; a plain taunt that works shows nothing);
// - each mob's main tank, the one it swung at most, and its hits on anyone else: "aggro pulls";
// - the raid's players who died early in a fight, and what they did first.
// EverQuest logs hold no hate numbers, no positions and no gear, so none of this says who had aggro, only who the mobs hit
// and when. A mob's rampage, wild rampage and riposte hits go to others than its target, so the main tank is by the other
// swings, and an aggro pull leaves those out, the flurries and any second the mob hit three or more of the raid in too.
public static class Tanking
{
    // Outcomes of Swings rows.
    public const int Hit = 0, Miss = 1, Parry = 2, Riposte = 3, Block = 4, ShieldBlock = 5, Dodge = 6, Absorb = 7, Invulnerable = 8;
    // How an Aggro use was seen: the spell begun, the ability activated, or its landing on the user (AggroAbilities.Entry.Landing).
    public const int Cast = 0, Ability = 1, Landing = 2;
    // A death this many seconds or fewer after a fight's start is early.
    public const int EarlySeconds = 30;
    // A mob's hits on the same player this many seconds apart or closer are one aggro pull.
    public const int PullGap = 6;
    // A player dying this many seconds or fewer after a pull's last hit died soon after.
    public const int DiedWithin = 20;
    // A tank's first aggro use counts for a mob from this many seconds before the mob's first swing or hit (a tank often
    // starts one as the mob comes in).
    public const int PullLead = 10;
    // A landing is a use of its own unless its user was seen starting it this many seconds before or after.
    private const int LandingBefore = 12, LandingAfter = 1;
    // A mob hitting this many of the raid within one second is an area attack.
    private const int AreaTargets = 3;

    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    public static TankingFight[] Build(Analysis view) => Build(view, RaidSegments.Build(view));

    // segments: RaidSegments.Build of the same view, whose mobs the swing rows point at.
    public static TankingFight[] Build(Analysis view, SegmentView segments)
    {
        if (segments.Fights.Length != view.Periods.Count) throw new ArgumentException("The segments are of another merge.");
        var side = RaidSide.Of(view.Raid);
        var owner = Breakdowns.Owners(view.Raid, side);
        var spelling = Breakdowns.Spelling(view.Raid);
        var (classes, started) = Starts(view.Raid, side);
        return [.. view.Periods.Select((period, i) =>
            Fight(view, period, i + 1, segments.Fights[i], side, owner, spelling, classes, started))];
    }

    // Every aggro ability each player was seen starting over the whole raid, and each player's tank class: the class whose
    // own abilities (AggroAbilities.OnlyClass) they used most, starts and landings alike.
    private static (Dictionary<string, int> Classes, Dictionary<string, List<(DateTime Time, AggroAbilities.Entry Entry)>> Started)
        Starts(Raid raid, RaidSide side)
    {
        var votes = new Dictionary<string, int[]>(Names);
        var started = new Dictionary<string, List<(DateTime, AggroAbilities.Entry)>>(Names);
        void Vote(string player, AggroAbilities.Entry entry)
        {
            if (AggroAbilities.OnlyClass(entry) is not (>= 0 and var only)) return;
            if (!votes.TryGetValue(player, out var counts)) votes[player] = counts = new int[AggroAbilities.Classes.Length];
            counts[only]++;
        }
        foreach (var item in raid.Result.Events)
        {
            var e = item.Representative;
            if (e.Kind is EventKind.Cast or EventKind.Ability && e.Actor.Length > 0 && side.Players.Contains(e.Actor) &&
                AggroAbilities.Find(e.Spell) is { } entry)
            {
                if (!started.TryGetValue(e.Actor, out var list)) started[e.Actor] = list = [];
                list.Add((item.Time, entry));
                Vote(e.Actor, entry);
            }
            else if (Landed(e, side) is { Length: > 0 } entries) Vote(e.Target, entries[0]);
        }
        var classes = new Dictionary<string, int>(Names);
        foreach (var (player, counts) in votes)
        {
            var most = counts.Max();
            if (counts.Count(c => c == most) == 1) classes[player] = Array.IndexOf(counts, most);
        }
        return (classes, started);
    }

    // An aggro ability landing on the player who used it: the landing names no one else as its caster.
    private static AggroAbilities.Entry[] Landed(Observation e, RaidSide side) =>
        e.Kind == EventKind.Effect && e.Amount != 0 && e.Target.Length > 0 && side.Players.Contains(e.Target) &&
        (e.Actor.Length == 0 || Names.Equals(e.Actor, e.Target))
            ? AggroAbilities.Landed(e.Text, e.Target)
            : [];

    // The line's modifiers (EqParser keeps them at the end of the text: "... for 900 points of damage. (Wild Rampage)").
    private static string Tags(Observation e) =>
        e.Text.EndsWith(')') && e.Text.LastIndexOf(" (", StringComparison.Ordinal) is > 0 and var at ? e.Text[(at + 2)..^1] : "";

    private static int Outcome(Observation e)
    {
        var type = Breakdowns.Field(e.Signature, 3);
        var colon = type.IndexOf(':');
        if (colon < 0) return -1;
        return type[(colon + 1)..] switch
        {
            "MISSES" => Miss,
            "PARRIES" => Parry,
            "RIPOSTES" => Riposte,
            "BLOCKS" => e.Text.Contains(" with their shield", StringComparison.Ordinal) ||
                        e.Text.Contains(" with their staff", StringComparison.Ordinal) ? ShieldBlock : Block,
            "DODGES" => Dodge,
            "ABSORBS" => Absorb,
            "IS INVULNERABLE" => Invulnerable,
            _ => -1
        };
    }

    private sealed record Swing(DateTime Time, int At, int Attacker, int Defender, int Outcome, long Amount, bool Targeted, bool Flurry);

    private static TankingFight Fight(Analysis view, Period period, int number, SegmentFight segment, RaidSide side,
        Func<string, string?> owner, Dictionary<string, string> spelling, Dictionary<string, int> classes,
        Dictionary<string, List<(DateTime Time, AggroAbilities.Entry Entry)>> started)
    {
        var table = new Table(spelling);
        var seconds = (int)(period.End - period.Start).TotalSeconds + 1;
        int At(DateTime time) => (int)Math.Floor((time - period.Start).TotalSeconds);
        int Mob(string name) => Array.FindIndex(segment.Mobs, m => m.Name != null && Names.Equals(m.Name, name));
        var swings = new List<Swing>();
        var mobOf = new Dictionary<int, int>();
        // When each mob first swung or was hit in the fight, each player first damaged each mob, and every second each player
        // damaged a mob in. A player's damage shield is the mob's doing (it fires when the mob hits them): it counts only for
        // the mob.
        var first = new Dictionary<int, int>();
        var firstOn = new Dictionary<(int Player, int Mob), int>();
        var dealtAt = new Dictionary<int, List<int>>();
        var present = new HashSet<int>();
        var aggro = new List<int[]>();
        var taunts = new List<int[]>();
        var uses = new List<(int At, int Actor, int Spell, int Aggro)>();
        var deaths = new List<(int At, Observation Event)>();
        void First<TKey>(Dictionary<TKey, int> when, TKey key, int at) where TKey : notnull
        {
            if (!when.TryGetValue(key, out var known) || at < known) when[key] = at;
        }
        int Key(AggroAbilities.Entry entry) => entry.Key is { } key ? table.Text(key) : -1;
        foreach (var item in view.Range(period.Start, period.End))
        {
            var e = item.Representative;
            var at = At(item.Time);
            switch (e.Kind)
            {
                case EventKind.Damage or EventKind.Defense when e.Actor.Length > 0 && e.Target.Length > 0:
                {
                    var (byUs, onUs) = (side.Ours(e.Actor), side.Ours(e.Target));
                    if (byUs) present.Add(table.Name(e.Actor));
                    if (onUs) present.Add(table.Name(e.Target));
                    if (byUs && !onUs)
                    {
                        var mob = table.Name(e.Target);
                        First(first, mob, at);
                        if (e.Kind == EventKind.Damage && Breakdowns.Ability(e).Kind != Breakdowns.DamageShield)
                        {
                            var player = table.Name(e.Actor);
                            First(firstOn, (player, mob), at);
                            if (!dealtAt.TryGetValue(player, out var times)) dealtAt[player] = times = [];
                            if (times.Count == 0 || times[^1] != at) times.Add(at);
                        }
                        break;
                    }
                    if (byUs || !onUs) break;
                    var outcome = e.Kind == EventKind.Damage ? Breakdowns.Ability(e).Kind == Breakdowns.Melee ? Hit : -1 : Outcome(e);
                    var attacker = table.Name(e.Actor);
                    First(first, attacker, at);
                    if (outcome < 0) break;
                    if (!mobOf.ContainsKey(attacker)) mobOf[attacker] = Mob(e.Actor);
                    // A rampage's and wild rampage's hits, and a riposte (which hits whoever was parried), aren't at the mob's target.
                    var tags = Tags(e);
                    swings.Add(new(item.Time, at, attacker, table.Name(e.Target), outcome, e.Kind == EventKind.Damage ? e.Amount : 0,
                        !tags.Contains("Rampage", StringComparison.Ordinal) && !tags.Contains("Riposte", StringComparison.Ordinal),
                        tags.Contains("Flurry", StringComparison.Ordinal)));
                    break;
                }
                case EventKind.Cast or EventKind.Ability when e.Actor.Length > 0 && !string.IsNullOrEmpty(e.Spell):
                {
                    if (!side.Players.Contains(e.Actor)) break;
                    var actor = table.Name(e.Actor);
                    present.Add(actor);
                    var entry = AggroAbilities.Find(e.Spell, classes.GetValueOrDefault(e.Actor, -1));
                    var spell = table.Text(e.Spell);
                    uses.Add((at, actor, spell, entry is null ? 0 : 1));
                    if (entry is not null) aggro.Add([at, actor, spell, Key(entry), e.Kind == EventKind.Cast ? Cast : Ability]);
                    break;
                }
                case EventKind.Effect:
                {
                    if (Landed(e, side) is not { Length: > 0 } entries) break;
                    var seen = started.GetValueOrDefault(e.Target)?.Any(s => entries.Contains(s.Entry) &&
                        s.Time >= item.Time.AddSeconds(-LandingBefore) && s.Time <= item.Time.AddSeconds(LandingAfter)) ?? false;
                    if (seen) break;
                    var entry = entries.FirstOrDefault(x => x.Class == classes.GetValueOrDefault(e.Target, -1)) ?? entries[0];
                    aggro.Add([at, table.Name(e.Target), table.Text(entry.Name), Key(entry), Landing]);
                    break;
                }
                case EventKind.Taunt when e.Actor.Length > 0 && e.Target.Length > 0:
                    taunts.Add([at, table.Name(e.Actor), table.Name(e.Target), e.Amount != 0 ? 1 : 0]);
                    break;
                case EventKind.Death:
                    deaths.Add((at, e));
                    break;
            }
        }

        // Each mob's main tank: the one it swung at most, its rampages and ripostes aside.
        var targeted = swings.Where(s => s.Targeted).GroupBy(s => s.Attacker).ToDictionary(g => g.Key,
            g => g.GroupBy(s => s.Defender).Select(d => (Defender: d.Key, Swings: d.Count())).ToArray());
        var tankOf = targeted.ToDictionary(p => p.Key, p => p.Value.OrderByDescending(d => d.Swings).ThenBy(d => d.Defender).First());
        // A tank's first aggro use for a mob: from a little before the mob's first swing or hit on.
        int TankFirst(int tank, int from) =>
            aggro.Where(a => a[1] == tank && a[0] >= from - PullLead).Select(a => a[0]).DefaultIfEmpty(-1).First();
        var mobs = tankOf.OrderBy(p => first[p.Key]).Select(p =>
        {
            var (tank, swingsAtTank) = p.Value;
            var start = first[p.Key];
            return new[] { p.Key, tank, swingsAtTank, targeted[p.Key].Sum(d => d.Swings), start, TankFirst(tank, start), mobOf[p.Key] };
        }).ToArray();

        // The mobs' hits on others than their main tank, one pull per player and mob until the hits stop for PullGap seconds.
        var area = swings.Where(s => s.Outcome == Hit).GroupBy(s => (s.Attacker, s.At))
            .Where(g => g.Select(s => s.Defender).Distinct().Count() >= AreaTargets).Select(g => g.Key).ToHashSet();
        bool Counts(Swing s) => s.Targeted && !s.Flurry && !area.Contains((s.Attacker, s.At)) &&
            tankOf.TryGetValue(s.Attacker, out var tank) && tank.Defender != s.Defender;
        var pulls = new List<long[]>();
        var open = new Dictionary<(int Attacker, int Defender), long[]>();
        foreach (var s in swings.Where(s => s.Outcome == Hit && Counts(s)))
        {
            if (!open.TryGetValue((s.Attacker, s.Defender), out var pull) || s.At - pull[1] > PullGap)
            {
                open[(s.Attacker, s.Defender)] = pull = [s.At, s.At, s.Attacker, s.Defender, 0, 0, 0, -1, -1, -1];
                pulls.Add(pull);
            }
            pull[1] = s.At;
            pull[4]++;
            pull[6] += s.Amount;
        }
        var deathOf = deaths.Select((d, i) => (d.At, Who: table.Name(d.Event.Target), Index: i)).ToArray();
        foreach (var pull in pulls)
        {
            var (from, last, attacker, victim) = ((int)pull[0], (int)pull[1], (int)pull[2], (int)pull[3]);
            // Every swing the mob aimed at them meanwhile, whatever became of it.
            pull[5] = swings.Count(s => s.Attacker == attacker && s.Defender == victim && s.At >= from && s.At <= last && s.Targeted && !s.Flurry);
            (pull[7], pull[8]) = deathOf.Where(d => d.Who == victim && d.At >= from && d.At <= last + DiedWithin)
                .Select(d => (d.Index, d.At)).DefaultIfEmpty((-1, -1)).First();
            pull[9] = firstOn.GetValueOrDefault((victim, attacker), -1);
        }

        // The raid's players who died early: soon after the fight's start, or after their killer's first swing or hit (a mob
        // pulled later in a fight of many), with what they did from a little before that.
        var early = new List<TankingDeath>();
        foreach (var (death, index) in deaths.Select((d, i) => (d, i)))
        {
            var e = death.Event;
            if (!side.Players.Contains(e.Target) || side.Pet(e.Target)) continue;
            var killer = e.Actor.Length > 0 ? table.Name(e.Actor) : -1;
            var pull = death.At <= EarlySeconds ? 0 : killer >= 0 && first.TryGetValue(killer, out var engaged) ? engaged : -1;
            if (pull < 0 || death.At - pull > EarlySeconds) continue;
            var who = table.Name(e.Target);
            var from = Math.Max(0, pull - PullLead);
            var dealt = dealtAt.GetValueOrDefault(who)?.FirstOrDefault(s => s >= from, -1) ?? -1;
            var on = killer >= 0 && firstOn.TryGetValue((who, killer), out var hit) && hit <= death.At ? hit : -1;
            early.Add(new(death.At, who, killer, index, pull, dealt <= death.At ? dealt : -1, on,
                swings.Count(s => s.Defender == who && s.Outcome == Hit && s.At >= from && s.At <= death.At && Counts(s)),
                [.. uses.Where(u => u.Actor == who && u.At >= from && u.At <= death.At).Select(u => new[] { u.At, u.Spell, u.Aggro })]));
        }

        // The tanks: everyone a mob swung at most, then the tank classes' players who took part and anyone of the raid who used
        // an aggro ability or taunted, most swings taken first.
        var taken = swings.Where(s => s.Targeted).GroupBy(s => s.Defender).ToDictionary(g => g.Key, g => g.Count());
        var tanks = tankOf.Values.Select(t => t.Defender)
            .Concat(present.Where(p => classes.ContainsKey(table.Text(p)) && side.Players.Contains(table.Text(p))))
            .Concat(aggro.Select(a => a[1])).Concat(taunts.Select(t => t[1]).Where(t => side.Ours(table.Text(t))))
            .Distinct().OrderByDescending(t => taken.GetValueOrDefault(t)).ThenBy(t => table.Text(t), Names)
            .Select(t => new[] { t, classes.GetValueOrDefault(table.Text(t), -1) }).ToArray();

        var rows = swings.GroupBy(s => (Mob: mobOf[s.Attacker], s.Attacker, s.Defender, s.Outcome))
            .Select(g => new[] { g.Key.Mob, g.Key.Attacker, g.Key.Defender, g.Key.Outcome, g.Count(), g.Sum(s => s.Amount), g.Max(s => s.Amount) })
            .OrderBy(r => r[2]).ThenBy(r => r[1]).ThenBy(r => r[3]).ToArray();
        var keys = AggroAbilities.Keys.Select(k => new[] { k.Class, table.Text(k.Key) }).ToArray();
        var pets = new List<int[]>();
        foreach (var name in table.Actors.ToArray())
            if (owner(table.Text(name)) is { } boss) pets.Add([name, table.Name(boss)]);
        return new(number, period.Start.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture), seconds, table.ToArray(),
            [.. pets], keys, rows, tanks, [.. aggro], [.. taunts], mobs, [.. pulls], [.. early]);
    }

    // The fight's strings, each once whatever its casing: names in the raid's spelling (a lower-case first letter wins, as
    // in RaidSegments: the game capitalizes a mob starting a sentence), then spells as the log spelled them.
    private sealed class Table(Dictionary<string, string> spelling)
    {
        private readonly Dictionary<string, int> indexes = new(Names);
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

        public string Text(int index) => strings[index];
        public string[] ToArray() => [.. strings];
    }
}

// One fight's tanking. Start is 'yyyy-MM-dd HH:mm:ss' on the reference clock and Seconds include both ends, as in FightViews;
// every At below is whole seconds after Start. Names holds every string the rows use (actors, spells and keys); the numbers
// that name something are indexes into it. Pets: [pet, owner] for the pets in the fight.
// Keys: [class (AggroAbilities.Warrior, ShadowKnight or Paladin), key] for every class's keys (AggroAbilities.Entry.Key).
// Swings: [mob (the index in the fight's SegmentFight.Mobs, -1 for none), attacker, defender, outcome (Tanking.Hit ...
// Invulnerable), swings, melee damage, largest hit]: every melee swing a mob took at the raid's players and pets.
// Tanks: [tank, class or -1 when unknown]: every mob's main tank, the tank classes' players in the fight and anyone of the
// raid who used an aggro ability or taunted, the most swings taken first. Aggro: [at, player, spell, its key or -1,
// Tanking.Cast, Ability or Landing]: aggro abilities used.
// Taunts: [at, player, mob, 1 for an improved taunt or 0 for a failed one].
// Mobs: [mob, its main tank, swings at the tank, swings at anyone (rampages and ripostes aside), its first swing or hit,
// the tank's first aggro use from Tanking.PullLead seconds before that on or -1, the index in SegmentFight.Mobs or -1]:
// in order of their first swing or hit. Pulls: [at, last hit, mob, player, hits, swings, damage, the death (its index in the
// fight's deaths, as in the Deaths tab) if they died before Tanking.DiedWithin seconds after the last hit or -1, when they
// died or -1, the player's first damage to the mob or -1]: a mob's hits on others than its main tank, in order.
public sealed record TankingFight(int Number, string Start, int Seconds, string[] Names, int[][] Pets, int[][] Keys,
    long[][] Swings, int[][] Tanks, int[][] Aggro, int[][] Taunts, int[][] Mobs, long[][] Pulls, TankingDeath[] Early);
// A player who died early: Tanking.EarlySeconds or fewer after the fight's start, or after their killer's first swing or hit
// in the fight. At: when; Who; Killer: the killer the log named (-1 for none); Death: the death's index in the fight's deaths;
// Pull: 0, or when the killer was first seen, whichever the death was early after; FirstDamage: their first damage to a mob
// from Tanking.PullLead seconds before Pull on (-1 for none before dying); FirstOn: their first damage to the killer (-1 for
// none before dying); Hits: the mobs' hits on them from then on that count for an aggro pull; Uses: the spells and abilities
// they used from then on, [at, spell, 1 when it's on AggroAbilities' list else 0].
public sealed record TankingDeath(int At, int Who, int Killer, int Death, int Pull, int FirstDamage, int FirstOn, int Hits, int[][] Uses);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(TankingFight))]
public sealed partial class TankingJson : JsonSerializerContext;
