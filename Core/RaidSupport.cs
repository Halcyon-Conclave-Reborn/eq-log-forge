using System.Globalization;
using System.Text.Json.Serialization;

namespace Forge;

// Support, for the Support tab (WebForge/wwwroot/support.js): what raiders' group buffs and songs added to the others'
// damage, and each group's members and numbers, per fight (Analysis.Periods, numbered as in FightViews.List). Two kinds of
// numbers:
// - Exact: the procs a group buff adds ("Orlen hit a gnoll for 1100 points of magic damage by Tiger Maw III.") name
//   themselves, so their damage goes to whoever gave the buff: the caster whose landing on the holder it was, else the
//   one raider who cast that rank of it within its duration (for a buff on the caster's own group, the one in the
//   holder's group). A buffer's own procs, and their pets', stay theirs; self-only buffs aren't group spells.
// - Estimated: a buff that raises critical chance or damage, or damage (SupportSpells' effect letters), is measured on each
//   receiver's same attack (a melee verb, a spell) while they held the buffer's buff, against the two minutes around it in
//   the same fight when no one's was on them: more crits, bigger crits and bigger hits, with a standard error (1.96 of them
//   either side is a 95% range). Burns and other buffs used at the same moment count in it too; a buff held all fight has
//   nothing to compare with, so no estimate.
// Who held a buff comes from its landings ("Orlen growls with the spirit of the tiger."), each running for the spell's
// duration or until the next; a buff whose landings the logs never show (most songs) reached its caster's group
// (RaidGroups), but for those dead or elsewhere then, and a heal over time's ticks show who had it too. A cast after
// Tranquil Blessings or Mass Group Buff reached everyone nearby. Landings of one spell at once reaching more than a group
// otherwise were several casters' (the logs may show only one of them begin it): each goes to the caster in the receiver's
// group, else to no one known. A hold ends sooner at its receiver's death, its fading in their own log, or a landing on
// them of a buff in a stacking group with it. A receiver who died lost every buff: until a buff reaches them again (landing
// or ticking on them, or their group's song once they're back), their swings count on neither side of its estimate.
// Blocks: a caster's own log says when their buff didn't take hold on someone ("Your Mammoth's Force Rk. III spell did not
// take hold on Nova. (Blocked by Arcane Distillect Effect.)", Raid.BlockedBuffs). That one application, of that rank on
// that receiver (a pet is itself), makes no hold, in landings, a song's group or a proc's buffer; it never ends an earlier
// hold nor another caster's landing. Blocks are counted apart from reach, with what blocked them, on whom the line names (a
// pet's on the pet, never its owner); one tied to no receiver is counted, not assigned. Logs that never kept block lines
// (older clips, raids merged before) show "not recorded", and so does a fight part of which only an older clip of the
// caster's covers (Raid.RecordsBlocks over the fight). Their other buffs' blocks (a single-target buff, say) are listed
// apart, under the caster, where their blocks are recorded.
// Coverage: what else the logs show a receiver holding (landings, their own casts of their group's buffs, familiar summons,
// their own auras; nothing inferred) may cover a buff's effect (Stacking.Compare: the same best-only effect, at least as
// high). Swings while a measured effect was covered count on neither side of its estimate, and a buff covered in every
// effect the whole time it was held has no estimate: "covered by" what covered it.
public static class RaidSupport
{
    // Swings this long before and after a buffer's buff on a receiver, in the same fight, while no one's was on them, are
    // those without it.
    public const int AroundSeconds = 120;
    // The page shows no estimate made from fewer swings with the buff than this: too few to tell.
    public const int MinSwings = 30;
    // How a cast's reach is known (SupportFight.Casts): its landings, its caster's group (the logs show none of its
    // landings), or everyone nearby (after Tranquil Blessings or Mass Group Buff).
    public const int ByLandings = 0, ByGroup = 1, ByMass = 2;
    // How an aura came down (SupportAura.End): the logs don't show it, its caster died, it faded in its caster's own log, its
    // caster invoked it again, or (a short-term aura only) its caster zoned in their own log, or the raid moved to another
    // zone when the logs have none of its caster's zoning.
    public const int AuraEndNotSeen = 0, AuraDied = 1, AuraFaded = 2, AuraInvokedAgain = 3, AuraZoned = 4, AuraRaidMoved = 5;
    // For each attack, the swings either side, and crits and other hits either side, each part of an estimate needs.
    private const int MinSide = 10, MinCrits = 5, MinHits = 5;
    // Procs and heal ticks a buff's measured duration needs (Reader.Durations).
    private const int MinTimings = 20;
    // One cast's landings come within this of each other.
    private static readonly TimeSpan LandingWindow = TimeSpan.FromSeconds(2);
    // A buff can run a tick past its duration, and a proc come a tick after it: swings then are neither with nor without it.
    private static readonly TimeSpan Tick = TimeSpan.FromSeconds(6);
    private static readonly TimeSpan Around = TimeSpan.FromSeconds(AroundSeconds);
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;
    // The modifiers (EqParser) of a crit a crit buff makes likelier or bigger, and of the special hits it doesn't change.
    private static readonly string[] CritTags = ["Critical", "Crippling Blow"];
    private static readonly string[] SpecialTags = ["Finishing Blow", "Deadly Strike", "Headshot", "Assassinate", "Slay Undead", "Decapitate"];

    // An aura the Support tab shows as coverage only (SupportAura): its invoke as shown (Key), the effects it puts on its
    // caster's group (the spell catalog's "Aura Effect:" line; their fading in the caster's own log ends it too), the procs
    // that effect adds (a receiver's own line of one shows they had it), whether it's for their pets instead, the effects
    // only its caster gets (Self; the others are its group's), and whether it's short-term (Short: it drops when its caster
    // zones, and runs out after a while the game's files and the logs don't give).
    private sealed record AuraKind(string Invoke, string[] Effects, string[] Procs, bool Pets = false, string[]? Self = null,
        bool Short = false);

    // Checked in the logs and the game's spell files; item circles and stationary traps are left out. Most auras last through
    // zoning: after zoning with one up, casters invoked it again within ten minutes 2 times in 248 (Pact of the Wolf, its
    // caster's own log) and 5 in 371 (Arcane Distillect), against 30 in 34 and 11 in 12 after dying, and other classes' auras
    // seen from others' logs were invoked again after zoning as seldom (5-14%). The short-term ones, the druid's fire and ice
    // proc auras and the enchanter's reiteration line, drop on zoning (players on the EverQuest forums: "The short term auras
    // have never lasted through zoning"; "Enchanter reiterate line of auras always drops when zoning").
    private static readonly AuraKind[] Auras =
    [
        new("Invoke Pact of the Wolf", ["Pact of the Wolf", "Group Pact of the Wolf"], [], Self: ["Pact of the Wolf"]),
        new("Aura of the Composer", ["Aura of the Composer Effect"], []),
        new("Aura of Renewal", ["Aura of Renewal Effect"], []),
        new("Aura of the Pious", ["Aura of the Pious Effect"], []),
        new("Circle of Divinity", ["Divinity Effect"], []),
        new("Aura of Life", ["Aura of Life Effect"], []),
        new("Frostfell Aura", ["Frostfell Aura Effect"], ["Frostfell Strike"], Short: true),
        new("Wildfire Aura", ["Wildfire Aura Effect"], ["Wildfire Aura Strike"], Short: true),
        new("Twincast Aura", ["Twincast Effect"], []),
        new("Mana Reiteration Aura", ["Mana Reiteration"], ["Mana Reiteration Strike", "Mana Re-Reiteration"], Short: true),
        new("Arcane Distillect", ["Arcane Distillect Effect"], [], Pets: true),
        new("Champion's Aura", ["Champion's Aura Effect"], []),
        new("Master's Aura", ["Master's Aura Effect"], []),
        new("Bloodlust Aura", ["Bloodlust Aura Effect"], []),
        new("Blessed Aura", ["Blessed Aura Effect"], [])
    ];

    // An invoke this soon after the last is a second press of it, and the caster's interrupt this soon cancels it.
    private static readonly TimeSpan AuraRepeat = TimeSpan.FromSeconds(10);

    public static SupportFight[] Build(Analysis view, IReadOnlyList<PlacedDump> dumps) =>
        Build(view, RaidGroups.Build(view.Raid, dumps), SupportSpells.Game);

    // groups: RaidGroups.Build's for the same raid; spells: the group spells, which tests pass their own of.
    public static SupportFight[] Build(Analysis view, GroupTimeline groups, SupportSpells spells) =>
        Build(view, groups, spells, SupportStacking.Game);

    // stacking: what buffs do and which cover which, which tests pass their own of.
    public static SupportFight[] Build(Analysis view, GroupTimeline groups, SupportSpells spells, SupportStacking stacking) =>
        new Reader(view, groups, spells, stacking).Fights();

    // The raid's groups and raid dumps (SupportRaid), from RaidGroups.Build's timeline of it.
    public static SupportRaid Overview(Raid raid, GroupTimeline groups)
    {
        int At(DateTime time) => (int)Math.Floor((time - raid.Start).TotalSeconds);
        var names = new List<string>();
        var index = new Dictionary<string, int>(Names);
        int Name(string name)
        {
            if (!index.TryGetValue(name, out var i))
            {
                index[name] = i = names.Count;
                names.Add(name);
            }
            return i;
        }
        string[] sources = [RaidGroups.FromDump, RaidGroups.FromMessages, RaidGroups.Inferred];
        var stints = groups.Stints.OrderBy(s => s.Group).ThenBy(s => s.Start).ThenBy(s => s.Player, Names)
            .Select(s => (int[])[Name(s.Player), s.Group, At(s.Start), At(s.End), Math.Max(0, Array.IndexOf(sources, s.Source))]).ToArray();
        return new(Stamp(raid.Start), (int)(raid.End - raid.Start).TotalSeconds + 1,
            [.. RaidDumps.Notes(raid).Select(n => new SupportNote(At(n.Time), n.Dumper, n.File))],
            [.. groups.Dumps.Select(d => new SupportDump(d.Dump.Id, d.Dump.FileName, Stamp(d.Dump.Stamp), d.Dump.Source, d.Dump.UtcOffset,
                At(d.Time), d.How, d.Dumper, d.Dump.Rows.Length, d.Dump.Rows.Where(r => r.Group > 0).Select(r => r.Group).Distinct().Count(),
                d.Matched, d.Problem))],
            [.. names], stints, [.. groups.Numbers.Select(n => (int[])[n.Group, At(n.Time), n.Number])],
            new Dictionary<string, string>(groups.Classes, Names));
    }

    private static string Stamp(DateTime time) => time.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture);

    // The name the page shows for a spell: without its rank or the numerals that end its line ("Talisman of the Tiger").
    public static string Key(string spell) =>
        spell.Contains(" / ", StringComparison.Ordinal) ? spell : SpellTable.Base(SpellBook.Family(spell));

    // A buff's landing on a receiver (a player; a pet's is its owner's), by Caster ("" when unknown); Target as the line
    // names it (a pet is itself), for blocks.
    private sealed record Landing(DateTime Time, string Label, string Caster, string Receiver, string Target);

    // One cast of a group buff: its spell as cast (Spell) and as shown (Key), how its reach is known and whom it reached.
    private sealed record Given(DateTime Time, string Caster, string Key, string Spell, int How, string[] Reached, int Seconds);

    // A stretch a receiver held a buff Caster gave ("" when unknown): from a landing to its duration's end or the next.
    // Wide: from a cast that reached more than a group, which says nothing of whose group the receiver was in. Spell: as
    // cast, rank included, when known. Inferred: given by a cast whose landings the logs don't show (a song on its caster's
    // group), not seen on the receiver.
    private sealed record Hold(string Caster, DateTime Start, DateTime End, bool Wide, string Spell = "", bool Inferred = false);

    // A buff the logs show a player holding (a landing, their own cast of their group's buff or a familiar, their own aura),
    // for what it covers: its effects (Spell) and its name as shown (Key), from Start to End.
    private sealed record Known(BuffSpell Spell, string Key, DateTime Start, DateTime End);

    // A stretch in which Other, held by a receiver, covered a buff's component (Answer: Stacking.Compare's), From to To.
    private sealed record Cover(BuffComponent Component, Known Other, StackAnswer Answer, DateTime From, DateTime To);

    // A proc's damage, and who gave its holder the buff ("" when unknown).
    private sealed record Proc(DateTime Time, string Holder, string Buffer, string Key, string Spell, long Amount);

    // An aura up from Start (its invoke) to End (null: the logs don't show it come down), How it came down (AuraDied ...).
    private sealed record AuraSpan(string Caster, AuraKind Kind, string Spell, DateTime Start, DateTime? End, int How);

    // A player's damage line a buff can change: its attack, and its kind ('m' melee, 's' spell, 'd' damage over time).
    private readonly record struct Swing(DateTime Time, int Skill, char Kind, long Amount, bool Crit);

    // Swings on one side of a comparison: how many, how many crits, and the crits' and other hits' sums and squares.
    private struct Tally
    {
        public int Swings, Crits;
        public double CritSum, CritSquares, HitSum, HitSquares;

        public void Add(Swing s)
        {
            Swings++;
            if (s.Crit)
            {
                Crits++;
                CritSum += s.Amount;
                CritSquares += (double)s.Amount * s.Amount;
            }
            else
            {
                HitSum += s.Amount;
                HitSquares += (double)s.Amount * s.Amount;
            }
        }

        public readonly int Hits => Swings - Crits;
        public readonly double Crit => CritSum / Crits;
        public readonly double Hit => HitSum / Hits;

        public void Add(Tally other)
        {
            Swings += other.Swings;
            Crits += other.Crits;
            CritSum += other.CritSum;
            CritSquares += other.CritSquares;
            HitSum += other.HitSum;
            HitSquares += other.HitSquares;
        }

        // The variance of the average crit, and of the average other hit.
        public readonly double CritError => Variance(Crits, CritSum, CritSquares) / Crits;
        public readonly double HitError => Variance(Hits, HitSum, HitSquares) / Hits;

        private static double Variance(int n, double sum, double squares) =>
            n < 2 ? 0 : Math.Max(0, (squares - sum * sum / n) / (n - 1));
    }

    private sealed class Reader
    {
        private readonly Analysis view;
        private readonly Raid raid;
        private readonly GroupTimeline groups;
        private readonly SupportSpells spells;
        private readonly RaidSide side;
        private readonly Func<string, string?> owner;
        private readonly RaidGroups.Lookup lookup;
        private readonly RaidGroups.Matcher same = new();
        private readonly List<RaidGroups.CastLine> casts;
        private readonly HashSet<RaidGroups.CastLine> mass;
        private readonly ILookup<int, GroupStint> byGroup;
        private readonly Dictionary<string, string> spelling;
        private readonly List<Given> given = [];
        // Each receiver's holds of each buff (by Key), in time order.
        private readonly Dictionary<(string Receiver, string Key), List<Hold>> holds = new(PairComparer.Instance);
        private readonly Dictionary<string, List<Swing>> swings = new(Names);
        private readonly List<string> skills = [];
        private readonly List<Proc> procs = [];
        // Group buffs' durations as the logs show them, where longer than listed (Durations), by Key.
        private readonly Dictionary<string, int> lasting = new(Names);
        private readonly List<AuraSpan> auras = [];
        // Each aura's procs (by its Invoke): when, and the player whose line it was.
        private readonly Dictionary<string, List<(DateTime Time, string Holder)>> auraProcs = new(Names);
        // When each player was dead or known to be elsewhere (Away), worked out when first asked.
        private Dictionary<string, List<(DateTime From, DateTime To)>>? away;
        private readonly SupportStacking stacking;
        private readonly BuffBlocks blocks;
        // Each player's deaths, and each caster's interrupts of each spell (by Key), in time order.
        private readonly Dictionary<string, List<DateTime>> deaths = new(Names);
        private readonly Dictionary<(string Caster, string Key), List<DateTime>> interrupts = new(PairComparer.Instance);
        // Buffs fading in each player's own log (by Key; lines naming one spell only), in time order.
        private readonly Dictionary<(string Player, string Key), List<DateTime>> fades = new(PairComparer.Instance);
        // Landings on each player of buffs with effects (SpellEffects), in time order: what they held, and which landings
        // overwrote others.
        private readonly Dictionary<string, List<(DateTime Time, BuffSpell Spell)>> landed = new(Names);
        // What the logs show each player holding (Known), by Start.
        private readonly Dictionary<string, List<Known>> known = new(Names);
        private readonly Dictionary<(int Other, int Buff, BuffComponent Component), StackAnswer> answers = [];

        public Reader(Analysis view, GroupTimeline groups, SupportSpells spells, SupportStacking stacking)
        {
            this.view = view;
            raid = view.Raid;
            this.groups = groups;
            this.spells = spells;
            this.stacking = stacking;
            side = RaidSide.Of(raid);
            owner = Breakdowns.Owners(raid, side);
            lookup = new(spells);
            casts = RaidGroups.Casts(raid);
            mass = [.. RaidGroups.MassCasts(casts, lookup)];
            byGroup = groups.Stints.ToLookup(s => s.Group);
            spelling = Breakdowns.Spelling(raid);
            blocks = new(raid.BlockedBuffs);
            Durations();
            Ends();
            Landed();
            Reached();
            Ticks();
            Swings();
            Procs();
            Up();
            Holding();
        }

        // The player a name is, or whose pet it is; null for anyone else.
        private string? Player(string name)
        {
            if (name.Length == 0) return null;
            if (side.Players.Contains(name)) return name;
            return owner(name) is { } boss && side.Players.Contains(boss) ? boss : null;
        }

        private int? GroupOf(string player, DateTime time) => groups.At(player, time)?.Group;

        // Everyone in a player's group at a time, them included; none when their group isn't known.
        private string[] Mates(string player, DateTime time) =>
            GroupOf(player, time) is { } group
                ? [.. byGroup[group].Where(s => s.Start <= time && time < s.End).Select(s => s.Player).Distinct(Names)]
                : [];

        private int Seconds(string spell) => lookup.Find(spell) is { } found ? Seconds(found) : 0;

        private int Seconds(SupportSource found) => lasting.TryGetValue(Key(found.Name), out var seconds) ? seconds : found.DurationSeconds ?? 0;

        // How long group buffs really ran, where their procs and heal ticks show more than their listed durations (focus
        // effects and AAs lengthen many): the time from the latest cast that could have given a proc or tick to it, at
        // the 95th percentile of at least MinTimings of them, when it's over a tick past the listed duration.
        private void Durations()
        {
            var gaps = new Dictionary<string, (List<double> Gaps, int Listed)>(Names);
            var latest = new Dictionary<string, DateTime>(Names);
            var latestBy = new Dictionary<(string Caster, string Key), DateTime>(PairComparer.Instance);
            void Gap(SupportSource found, DateTime time, DateTime? cast)
            {
                var listed = found.DurationSeconds ?? 0;
                if (cast is not { } at || listed <= 0) return;
                var gap = (time - at).TotalSeconds;
                if (gap > 3 * listed + Tick.TotalSeconds) return;
                var key = Key(found.Name);
                if (!gaps.TryGetValue(key, out var seen)) gaps[key] = seen = ([], listed);
                seen.Gaps.Add(gap);
            }
            var next = 0;
            foreach (var item in raid.Result.Events)
            {
                for (; next < casts.Count && casts[next].Time <= item.Time; next++)
                {
                    var cast = casts[next];
                    latest[cast.Spell] = cast.Time;
                    if (Player(cast.Actor) is { } caster) latestBy[(caster, Key(cast.Spell))] = cast.Time;
                }
                var e = item.Representative;
                if (e.Kind == EventKind.Damage && spells.GrantedBy(Breakdowns.SpellOf(e)) is { Count: > 0 } granting)
                {
                    var cast = granting.Select(g => latest.TryGetValue(g.Name, out var at) ? at : (DateTime?)null).Max();
                    Gap(granting[0], item.Time, cast);
                }
                else if (e.Kind == EventKind.Heal && Breakdowns.HealKind(e) == Breakdowns.HealOverTime &&
                         lookup.Find(Breakdowns.SpellOf(e)) is { } found && SupportSpells.IsGroup(found) && Player(e.Actor) is { } healer)
                    Gap(found, item.Time, latestBy.TryGetValue((healer, Key(found.Name)), out var at) ? at : null);
            }
            foreach (var (key, (list, listed)) in gaps)
            {
                if (list.Count < MinTimings) continue;
                list.Sort();
                var longest = list[(int)Math.Ceiling(0.95 * list.Count) - 1];
                if (longest > listed + Tick.TotalSeconds) lasting[key] = (int)Math.Ceiling(longest);
            }
        }

        // Players' deaths, casters' interrupts, and buffs fading in their owners' own logs.
        private void Ends()
        {
            foreach (var item in raid.Result.Events)
            {
                var e = item.Representative;
                if (e.Kind == EventKind.Death && side.Players.Contains(e.Target)) Entry(deaths, e.Target).Add(item.Time);
                else if (e.Kind == EventKind.Interrupt && e.Spell is { Length: > 0 } cut) Entry(interrupts, (e.Actor, Key(cut))).Add(item.Time);
            }
            foreach (var own in raid.OwnEffects.OrderBy(o => o.Time))
                if (own is { Amount: 0, Target.Length: 0, Spell: { } spell } && !spell.Contains(" / ", StringComparison.Ordinal))
                    Entry(fades, (own.Character, Key(spell))).Add(own.Time);
        }

        // Landings on players of buffs with effects (SpellEffects), of the rank cast just before (Ranked).
        private void Landed()
        {
            if (stacking.Effects.Count == 0) return;
            void Land(string player, DateTime time, string label, string actor)
            {
                foreach (var spell in stacking.Effects.Held(Ranked(label, actor, time))) Entry(landed, player).Add((time, spell));
            }
            foreach (var item in raid.Result.Events)
            {
                var e = item.Representative;
                if (e is { Kind: EventKind.Effect, Amount: not 0, Spell.Length: > 0 } && side.Players.Contains(e.Target))
                    Land(e.Target, item.Time, e.Spell!, e.Actor);
            }
            foreach (var own in raid.OwnEffects)
                if (own is { Amount: not 0, Target.Length: 0, Spell.Length: > 0 } && side.Players.Contains(own.Character))
                    Land(own.Character, own.Time, own.Spell!, "");
            foreach (var list in landed.Values) list.Sort((a, b) => a.Time.CompareTo(b.Time));
        }

        // The spell a landing the logs name as label was, rank included: the one cast of it just before (by actor, when the
        // line names them), else as named; "" when casts of several ranks could have been it.
        private string Ranked(string label, string actor, DateTime time)
        {
            var cast = RaidGroups.Between(casts, time - RaidGroups.CastWindow, time).Select(i => casts[i])
                .Where(c => same.Same(label, c.Spell)).ToArray();
            var theirs = actor.Length > 0 ? cast.Where(c => Names.Equals(c.Actor, actor)).ToArray() : [];
            var named = (theirs.Length > 0 ? theirs : cast).Select(c => c.Spell).Distinct(Names).ToArray();
            return named.Length switch { 0 => label, 1 => named[0], _ => "" };
        }

        // Where a hold of a buff (as shown: key; spell: its effects, when known) on a player from start ends, at the latest
        // end: sooner at their death, its fading in their own log, or a landing on them of another buff in a stacking group
        // with it (landing evidence only: no block is predicted).
        private DateTime Cut(string player, string key, BuffSpell? spell, DateTime start, DateTime end)
        {
            if (Next(deaths.GetValueOrDefault(player), start) is { } died && died < end) end = died;
            if (Next(fades.GetValueOrDefault((player, key)), start) is { } faded && faded < end) end = faded;
            if (spell is not { Groups.Count: > 0 } || !landed.TryGetValue(player, out var list)) return end;
            int low = 0, high = list.Count;
            while (low < high)
            {
                var middle = (low + high) / 2;
                if (list[middle].Time <= start) low = middle + 1;
                else high = middle;
            }
            for (var i = low; i < list.Count && list[i].Time < end; i++)
                if (!Names.Equals(Key(list[i].Spell.Name), key) && list[i].Spell.Groups.Any(g => spell.Groups.Any(h => h.Group == g.Group)))
                    return list[i].Time;
            return end;
        }

        // The first time after a time in a list in time order; null when none.
        private static DateTime? Next(List<DateTime>? list, DateTime time)
        {
            if (list is null) return null;
            int low = 0, high = list.Count;
            while (low < high)
            {
                var middle = (low + high) / 2;
                if (list[middle] <= time) low = middle + 1;
                else high = middle;
            }
            return low < list.Count ? list[low] : null;
        }

        // Whether caster's application of spell (as cast) on target (as the line names them; a pet is itself), cast at from
        // and landing by to, did not take hold.
        private bool Blocked(string caster, string spell, string target, DateTime from, DateTime to) =>
            blocks.All.Count > 0 && blocks.Veto(caster, spell, target, from, to) is not null;

        // How long a buff lasts: as a group spell (Seconds), else as the game's spell files say, the raid through for one that
        // doesn't wear off with time; null when unknown.
        private int? Duration(BuffSpell spell)
        {
            if (lookup.Find(spell.Name) is { } found && Seconds(found) is > 0 and var seconds) return seconds;
            if (SpellBook.Game.Find(spell.Name) is not { } info) return null;
            return info.DurationSeconds ?? (int)Math.Ceiling((raid.End - raid.Start).TotalSeconds) + 1;
        }

        // What the logs show each player holding, for coverage (Known): the buffs landing on them (Landed); their own casts of
        // their own group's buffs and of familiars (what those grant), unless interrupted or blocked on themselves; and their
        // own auras' effects on them. Each from its start for its duration, or sooner (Cut). Nothing inferred counts: a buff
        // from someone's group, or an aura's effect on its group, is unknown, and unknown never covers.
        private void Holding()
        {
            if (stacking.Effects.Count == 0) return;
            void Hold(string player, BuffSpell spell, DateTime start, DateTime? until)
            {
                var key = Key(spell.Name);
                var end = until ?? (Duration(spell) is { } seconds ? start.AddSeconds(seconds) : null);
                if (end is not { } last) return;
                last = Cut(player, key, spell, start, last);
                if (last > start) Entry(known, player).Add(new(spell, key, start, last));
            }
            foreach (var (player, list) in landed)
                foreach (var (time, spell) in list) Hold(player, spell, time, null);
            foreach (var cast in casts)
            {
                if (!side.Players.Contains(cast.Actor) || Auras.Any(k => Names.Equals(k.Invoke, Key(cast.Spell)))) continue;
                if (lookup.Find(cast.Spell)?.Kind != SupportSpells.CasterGroup && stacking.Effects.Of(cast.Spell) is not { Grants.Count: > 0 })
                    continue;
                var key = Key(cast.Spell);
                if (Next(interrupts.GetValueOrDefault((cast.Actor, key)), cast.Time.AddTicks(-1)) is { } cut && cut - cast.Time < AuraRepeat ||
                    Blocked(cast.Actor, cast.Spell, cast.Actor, cast.Time, cast.Time + RaidGroups.CastWindow)) continue;
                foreach (var spell in stacking.Effects.Held(cast.Spell)) Hold(cast.Actor, spell, cast.Time, null);
            }
            foreach (var aura in auras)
                foreach (var spell in AuraEffects(aura, caster: true)) Hold(aura.Caster, spell, aura.Start, aura.End ?? raid.End);
            foreach (var list in known.Values) list.Sort((a, b) => a.Start.CompareTo(b.Start));
        }

        // An aura's effects (SpellEffects) on its caster (those its kind names Self, else all), or on the rest of its group
        // (its kind's Effects but Self).
        private IEnumerable<BuffSpell> AuraEffects(AuraSpan aura, bool caster) =>
            stacking.Effects.Held(aura.Spell).Where(s => caster
                ? aura.Kind.Self is not { } self || self.Contains(Key(s.Name), Names)
                : aura.Kind.Effects.Contains(Key(s.Name), Names) && aura.Kind.Self?.Contains(Key(s.Name), Names) != true);

        private StackAnswer Answer(BuffSpell other, BuffSpell buff, BuffComponent component)
        {
            if (!answers.TryGetValue((other.Id, buff.Id, component), out var answer))
                answers[(other.Id, buff.Id, component)] = answer = stacking.Compare(other, buff, component);
            return answer;
        }

        // The stretches from `from` to `to` in which something a player held (Known), not the buff itself, covered one of the
        // buff's components: the same best-only effect at least as high (Stacking.Compare), sure or likely. Unknown never
        // covers.
        private List<Cover> Covers(string player, BuffSpell buff, DateTime from, DateTime to)
        {
            var found = new List<Cover>();
            if (!known.TryGetValue(player, out var list) || stacking.Components(buff) is not { Count: > 0 } components) return found;
            var key = Key(buff.Name);
            foreach (var other in list)
            {
                if (other.Start >= to) break;
                if (other.End <= from || Names.Equals(other.Key, key)) continue;
                foreach (var component in components)
                    if (Answer(other.Spell, buff, component) is { Verdict: StackVerdict.Covered, Confidence: not StackConfidence.None } answer)
                        found.Add(new(component, other, answer, other.Start > from ? other.Start : from, other.End < to ? other.End : to));
            }
            return found;
        }

        // Every group buff's casts and landings: whom each cast reached, and the holds they gave.
        private void Reached()
        {
            var landings = new List<Landing>();
            foreach (var item in raid.Result.Events)
            {
                var e = item.Representative;
                if (e is not { Kind: EventKind.Effect, Target.Length: > 0 } || e.Amount == 0 || !SupportSpells.IsGroup(lookup.Find(e.Spell)))
                    continue;
                if (Player(e.Target) is { } who) landings.Add(new(item.Time, e.Spell!, Player(e.Actor) ?? "", who, e.Target));
            }
            foreach (var own in raid.OwnEffects)
                if (own is { Amount: not 0, Target.Length: 0 } && SupportSpells.IsGroup(lookup.Find(own.Spell)) && Player(own.Character) is { } who)
                    landings.Add(new(own.Time, own.Spell!, "", who, own.Character));
            landings.Sort((a, b) => a.Time.CompareTo(b.Time));
            var labels = landings.Select(l => l.Label).Distinct(Names).ToArray();
            var seen = new Dictionary<string, bool>(Names);
            bool Lands(string spell)
            {
                if (!seen.TryGetValue(spell, out var any)) seen[spell] = any = labels.Any(l => same.Same(l, spell));
                return any;
            }
            // A spell's landings within LandingWindow of the first are one burst, whoever cast them.
            var open = new Dictionary<string, List<Landing>>(Names);
            var bursts = new List<List<Landing>>();
            foreach (var landing in landings)
            {
                if (open.TryGetValue(landing.Label, out var run) && landing.Time - run[0].Time <= LandingWindow)
                {
                    run.Add(landing);
                    continue;
                }
                open[landing.Label] = run = [landing];
                bursts.Add(run);
            }
            var taken = new HashSet<int>();
            var starts = new Dictionary<(string Receiver, string Key), List<(DateTime Time, string Caster, int Seconds, bool Wide, string Spell, bool Inferred)>>(
                PairComparer.Instance);
            void Start(string receiver, string key, DateTime time, string caster, int seconds, bool wide, string spell, bool inferred = false)
            {
                if (seconds <= 0) return;
                if (!starts.TryGetValue((receiver, key), out var list)) starts[(receiver, key)] = list = [];
                list.Add((time, caster, seconds, wide, spell, inferred));
            }
            foreach (var burst in bursts)
            {
                var first = burst[0];
                var candidates = RaidGroups.Between(casts, first.Time - RaidGroups.CastWindow, first.Time)
                    .Where(i => !taken.Contains(i) && same.Same(first.Label, casts[i].Spell) && Player(casts[i].Actor) is not null).ToArray();
                var casters = candidates.Select(i => Player(casts[i].Actor)!).Concat(burst.Select(l => l.Caster).Where(c => c.Length > 0))
                    .Distinct(Names).ToArray();
                var reached = burst.Select(l => l.Receiver).Distinct(Names).ToArray();
                var massive = candidates.Any(i => mass.Contains(casts[i]));
                var wide = reached.Count(groups.Known) > RaidGroups.GroupSize + 1;
                var castBy = casters.ToDictionary(c => c, c => candidates.Where(i => Names.Equals(Player(casts[i].Actor), c))
                    .Select(i => (RaidGroups.CastLine?)casts[i]).LastOrDefault(), Names);
                string CasterOf(Landing landing)
                {
                    // A caster whose application on the receiver didn't take hold gave them none: the landing was another's.
                    var able = casters.Where(c => castBy[c] is not { } cast || !Blocked(c, cast.Spell, landing.Target, cast.Time, landing.Time))
                        .ToArray();
                    if (able.Length == 1 && (!wide || massive)) return able[0];
                    if (able.Length == 0) return "";
                    if (able.Contains(landing.Receiver, Names)) return landing.Receiver;
                    var group = GroupOf(landing.Receiver, landing.Time);
                    var mates = group is null ? [] : able.Where(c => GroupOf(c, landing.Time) == group).ToArray();
                    return mates.Length == 1 ? mates[0] : "";
                }
                var by = burst.Select(l => (Landing: l, Caster: CasterOf(l))).ToArray();
                foreach (var caster in by.Select(b => b.Caster).Distinct(Names))
                {
                    var own = candidates.Where(i => Names.Equals(Player(casts[i].Actor), caster)).ToArray();
                    var spell = own.Length > 0 ? casts[own[^1]].Spell : first.Label;
                    var key = Key(spell);
                    var seconds = Seconds(spell);
                    foreach (var (landing, _) in by.Where(b => Names.Equals(b.Caster, caster)))
                        Start(landing.Receiver, key, landing.Time, caster, seconds, wide || massive, spell);
                    if (caster.Length == 0) continue;
                    taken.UnionWith(own);
                    var how = own.Any(i => mass.Contains(casts[i])) ? ByMass : ByLandings;
                    var time = own.Length > 0 ? casts[own[^1]].Time : first.Time;
                    given.Add(new(time, caster, key, spell, how,
                        [.. by.Where(b => Names.Equals(b.Caster, caster) && !Names.Equals(b.Landing.Receiver, caster))
                            .Select(b => b.Landing.Receiver).Distinct(Names)], seconds));
                }
            }
            // Casts no landings showed: of a spell whose landings the logs show, none were seen; of one whose landings they
            // never show (most songs), it reached its caster's group, but for those its caster's log says it didn't and those
            // dead or elsewhere then (Away): a song gives a corpse nothing.
            for (var i = 0; i < casts.Count; i++)
            {
                if (taken.Contains(i) || lookup.Find(casts[i].Spell) is not { } found || !SupportSpells.IsGroup(found) ||
                    Player(casts[i].Actor) is not { } caster) continue;
                var cast = casts[i];
                var (key, seconds) = (Key(cast.Spell), Seconds(found));
                if (Lands(cast.Spell))
                {
                    given.Add(new(cast.Time, caster, key, cast.Spell, mass.Contains(cast) ? ByMass : ByLandings, [], seconds));
                    continue;
                }
                if (found.Effects.Length == 0 && found.Procs.Length == 0) continue;
                if (mass.Contains(cast))
                {
                    given.Add(new(cast.Time, caster, key, cast.Spell, ByMass, [], seconds));
                    continue;
                }
                var mates = Mates(caster, cast.Time).Where(m => !Names.Equals(m, caster) && !AwayAt(m, cast.Time) &&
                    !Blocked(caster, cast.Spell, m, cast.Time, cast.Time + RaidGroups.CastWindow)).ToArray();
                foreach (var mate in mates) Start(mate, key, cast.Time, caster, seconds, false, cast.Spell, inferred: true);
                given.Add(new(cast.Time, caster, key, cast.Spell, ByGroup, mates, seconds));
            }
            given.Sort((a, b) => a.Time.CompareTo(b.Time));
            // A landing holds until its duration ends or the next landing of it on the receiver, whoever's, replaces it, or
            // sooner (Cut).
            foreach (var (pair, list) in starts)
            {
                list.Sort((a, b) => a.Time.CompareTo(b.Time));
                var held = new List<Hold>();
                for (var i = 0; i < list.Count; i++)
                {
                    var end = list[i].Time.AddSeconds(list[i].Seconds);
                    if (i + 1 < list.Count && list[i + 1].Time < end) end = list[i + 1].Time;
                    end = Cut(pair.Receiver, pair.Key, stacking.Effects.Of(list[i].Spell), list[i].Time, end);
                    if (end > list[i].Time) held.Add(new(list[i].Caster, list[i].Time, end, list[i].Wide, list[i].Spell, list[i].Inferred));
                }
                holds[pair] = held;
            }
        }

        // A heal over time's tick shows its receiver held the healer's buff then, though no landing the logs show says so.
        private void Ticks()
        {
            foreach (var item in raid.Result.Events)
            {
                var e = item.Representative;
                if (e.Kind != EventKind.Heal || Breakdowns.HealKind(e) != Breakdowns.HealOverTime) continue;
                var spell = Breakdowns.SpellOf(e);
                if (lookup.Find(spell) is not { Effects.Length: > 0 } found || !SupportSpells.IsGroup(found) ||
                    Player(e.Target) is not { } receiver || Player(e.Actor) is not { } healer) continue;
                var key = Key(spell);
                if (!holds.TryGetValue((receiver, key), out var list)) holds[(receiver, key)] = list = [];
                if (Covering(list, item.Time, Tick) is not null) continue;
                // In time order, ending where the next hold begins.
                var at = After(list, item.Time);
                var end = item.Time + Tick;
                if (at < list.Count && list[at].Start < end) end = list[at].Start;
                list.Insert(at, new(healer, item.Time - Tick, end, false, spell));
            }
        }

        // The index of the first hold beginning after a time.
        private static int After(List<Hold> list, DateTime time)
        {
            int low = 0, high = list.Count;
            while (low < high)
            {
                var middle = (low + high) / 2;
                if (list[middle].Start <= time) low = middle + 1;
                else high = middle;
            }
            return low;
        }

        // The hold (in time order, none overlapping) a time falls in, allowing slack past its end; null when none.
        private static Hold? Covering(List<Hold> list, DateTime time, TimeSpan slack)
        {
            var low = After(list, time);
            for (var i = low - 1; i >= 0 && i >= low - 2; i--)
                if (list[i].Start <= time && time <= list[i].End + slack) return list[i];
            return null;
        }

        // Each player's own melee, spells and damage over time on others (not their pets'), in time order. A finishing blow,
        // headshot and the like is its own kind of hit, which no crit buff changes.
        private void Swings()
        {
            var index = new Dictionary<string, int>(StringComparer.Ordinal);
            foreach (var item in raid.Result.Events)
            {
                var e = item.Representative;
                if (e.Kind != EventKind.Damage || !side.Players.Contains(e.Actor) || side.Ours(e.Target) || Special(e.Text)) continue;
                var (kind, name) = Breakdowns.Ability(e);
                var letter = kind switch { Breakdowns.Melee => 'm', Breakdowns.Spell => 's', Breakdowns.Dot => 'd', _ => '\0' };
                if (letter == '\0' || name.Length == 0) continue;
                var skill = letter + name;
                if (!index.TryGetValue(skill, out var number))
                {
                    index[skill] = number = skills.Count;
                    skills.Add(skill);
                }
                if (!swings.TryGetValue(e.Actor, out var list)) swings[e.Actor] = list = [];
                list.Add(new(item.Time, number, letter, e.Amount, Tagged(e.Text, CritTags)));
            }
        }

        private static bool Special(string text) => Tagged(text, SpecialTags);

        // Whether a damage line's modifiers ("... for 9856 points of damage. (Lucky Critical)") hold one of some tags.
        private static bool Tagged(string text, string[] tags)
        {
            if (!text.EndsWith(')')) return false;
            var at = text.LastIndexOf(" (", StringComparison.Ordinal);
            if (at < 0) return false;
            var modifiers = text.AsSpan(at + 2, text.Length - at - 3);
            foreach (var tag in tags)
                if (modifiers.Contains(tag, StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        // The damage of every proc a group buff adds, and whose buff it was.
        private void Procs()
        {
            foreach (var item in raid.Result.Events)
            {
                var e = item.Representative;
                if (e.Kind != EventKind.Damage || e.Actor.Length == 0 || side.Ours(e.Target)) continue;
                var spell = Breakdowns.SpellOf(e);
                if (spell.Length == 0) continue;
                var granting = spells.GrantedBy(spell);
                if (granting.Count == 0 || Player(e.Actor) is not { } holder) continue;
                var key = Key(granting[0].Name);
                // Casts twice its duration back could still have given it: a recast the logs missed would have.
                var seconds = granting.Max(Seconds);
                // A caster whose every application of it on the holder didn't take hold gave them none.
                var candidates = RaidGroups.Between(casts, item.Time - TimeSpan.FromSeconds(2 * seconds) - Tick, item.Time)
                    .Where(i => granting.Any(g => Names.Equals(g.Name, casts[i].Spell)) && Player(casts[i].Actor) is not null)
                    .GroupBy(i => Player(casts[i].Actor)!, Names)
                    .Where(g => g.Any(i => !Blocked(casts[i].Actor, casts[i].Spell, e.Actor, casts[i].Time, casts[i].Time + RaidGroups.CastWindow)))
                    .Select(g => g.Key).ToArray();
                procs.Add(new(item.Time, holder, Buffer(holder, item.Time, key, granting[0].Kind, candidates), key, granting[0].Name, e.Amount));
            }
        }

        // Who gave a proc's holder its buff, of those who cast the rank that adds it just before; "" when the logs can't say.
        // A caster holds their own buff, so a holder who cast it had their own.
        private string Buffer(string holder, DateTime time, string key, char kind, string[] candidates)
        {
            if (candidates.Length == 0) return "";
            if (candidates.Contains(holder, Names)) return holder;
            var held = holds.TryGetValue((holder, key), out var list) ? Covering(list, time, Tick) : null;
            if (held is { Caster.Length: > 0 } && candidates.Contains(held.Caster, Names)) return held.Caster;
            var group = GroupOf(holder, time);
            var mates = group is null ? [] : candidates.Where(c => GroupOf(c, time) == group).ToArray();
            if (mates.Length == 1) return mates[0];
            // A caster whose buff on their own group the holder held then is in the holder's group.
            var near = OwnGroup(holder).Select(h => Covering(h, time, Tick)).Where(h => h is { Wide: false })
                .Select(h => h!.Caster).Where(c => candidates.Contains(c, Names)).Distinct(Names).ToArray();
            if (near.Length == 1) return near[0];
            // The one caster gave it, unless the holder's landing was someone's the logs didn't show.
            return candidates.Length == 1 && held is not { Caster.Length: 0 } && (kind == SupportSpells.TargetGroup || group is null)
                ? candidates[0]
                : "";
        }

        private Dictionary<string, List<Hold>[]>? ownGroup;

        // A receiver's holds of buffs on their caster's own group, each buff's apart.
        private List<Hold>[] OwnGroup(string receiver)
        {
            ownGroup ??= holds.Where(h => lookup.Find(h.Key.Key)?.Kind == SupportSpells.CasterGroup)
                .GroupBy(h => h.Key.Receiver, Names).ToDictionary(g => g.Key, g => g.Select(h => h.Value).ToArray(), Names);
            return ownGroup.GetValueOrDefault(receiver) ?? [];
        }

        // Every aura put up (Auras): from its invoke to its caster's death, its fading in the caster's own log or their next
        // invoke of it, whichever comes first; most last through zoning, but a short-term one also comes down when its caster
        // zones (their own log's zone lines; with none of theirs, when the raid moves to another zone: either they went too
        // and it dropped, or they stayed and it's out of the raid's reach), and an end the logs don't show stays unknown. A
        // cast start isn't a landing: an invoke its caster's interrupt of it cancels puts none up, and one within AuraRepeat of
        // the last is a second press of it.
        private void Up()
        {
            var kinds = Auras.ToDictionary(k => k.Invoke, Names);
            foreach (var item in raid.Result.Events)
            {
                var e = item.Representative;
                if (e.Kind == EventKind.Damage && side.Players.Contains(e.Actor) && Breakdowns.SpellOf(e) is { Length: > 0 } proc &&
                    Auras.FirstOrDefault(k => k.Procs.Contains(Key(proc), Names)) is { } kind)
                    Entry(auraProcs, kind.Invoke).Add((item.Time, e.Actor));
            }
            var auraFades = new Dictionary<(string, string), List<DateTime>>(PairComparer.Instance);
            foreach (var own in raid.OwnEffects)
            {
                if (own is not { Amount: 0, Target.Length: 0, Spell: { } spell }) continue;
                foreach (var part in spell.Split(" / "))
                    if (Auras.FirstOrDefault(k => Names.Equals(k.Invoke, Key(part)) || k.Effects.Contains(Key(part), Names)) is { } kind)
                        Entry(auraFades, (own.Character, kind.Invoke)).Add(own.Time);
            }
            var invokes = casts.Where(c => side.Players.Contains(c.Actor) && kinds.ContainsKey(Key(c.Spell)))
                .GroupBy(c => (c.Actor, Key(c.Spell)), PairComparer.Instance);
            foreach (var invoke in invokes)
            {
                var (caster, key) = invoke.Key;
                var list = invoke.OrderBy(c => c.Time).ToArray();
                var cuts = interrupts.GetValueOrDefault((caster, key)) ?? [];
                var starts = new List<RaidGroups.CastLine>();
                for (var i = 0; i < list.Length; i++)
                {
                    var until = list[i].Time + AuraRepeat;
                    if (i + 1 < list.Length && list[i + 1].Time < until) until = list[i + 1].Time;
                    if (cuts.Any(t => t >= list[i].Time && t < until)) continue;
                    if (starts.Count > 0 && list[i].Time - starts[^1].Time <= AuraRepeat) continue;
                    starts.Add(list[i]);
                }
                var died = deaths.GetValueOrDefault(caster) ?? [];
                var faded = auraFades.GetValueOrDefault((caster, key)) ?? [];
                var zoned = kinds[key].Short ? Zoned(caster) : [];
                for (var i = 0; i < starts.Count; i++)
                {
                    var from = starts[i].Time;
                    DateTime? end = null;
                    var how = AuraEndNotSeen;
                    void Sooner(DateTime? time, int reason)
                    {
                        if (time is { } t && (end is null || t < end)) (end, how) = (t, reason);
                    }
                    Sooner(died.Where(t => t > from).Select(t => (DateTime?)t).FirstOrDefault(), AuraDied);
                    // A fade just after an invoke is the aura it replaced.
                    Sooner(faded.Where(t => t > from + AuraRepeat).Select(t => (DateTime?)t).FirstOrDefault(), AuraFaded);
                    if (i + 1 < starts.Count) Sooner(starts[i + 1].Time, AuraInvokedAgain);
                    var zone = zoned.FindIndex(z => from < z.Began);
                    if (zone >= 0) Sooner(zoned[zone].Time, zoned[zone].Own ? AuraZoned : AuraRaidMoved);
                    auras.Add(new(caster, kinds[key], starts[i].Spell, from, end, how));
                }
            }
            auras.Sort((a, b) => a.Start.CompareTo(b.Start));
        }

        // When a caster left a zone, in time order: their own log's loading and zone lines (Own), and after their own logs end
        // (or with none of theirs) the raid's moves to another zone (Raid.Zones, which a raider's death run doesn't move).
        // A move counts from when the raid's zone changed (most logs there), but ends only an aura invoked before it began
        // (Began: the first arrival, of the logs there then, that stayed: someone who looked in and came back doesn't count),
        // since a caster who went ahead may have invoked theirs there.
        private List<(DateTime Time, DateTime Began, bool Own)> Zoned(string caster)
        {
            var own = raid.Boundaries.Where(b => Names.Equals(b.Character, caster) && b.Kind is EventKind.Zone or EventKind.Loading)
                .Select(b => (b.Time, Began: b.Time, Own: true)).ToList();
            var spans = raid.FileSpans.Where(p => Names.Equals(p.Key, caster)).Select(p => p.Value).ToArray();
            DateTime? lastOwn = spans.Length > 0 ? spans.Max(s => s.Last) : null;
            var zones = raid.Zones;
            for (var i = 1; i < zones.Count; i++)
            {
                var (before, move) = (zones[i - 1], zones[i]);
                if (lastOwn is { } last && move.Time <= last) continue;
                var there = new HashSet<string>(move.Observers, Names);
                var began = raid.Boundaries.Where(b => b.Kind == EventKind.Zone && b.Time > before.Time && b.Time <= move.Time &&
                        there.Contains(b.Character) && Names.Equals(b.Text, move.Text))
                    .GroupBy(b => b.Character, Names).Select(g => (DateTime?)g.Max(b => b.Time)).Min() ?? move.Time;
                own.Add((move.Time, began, false));
            }
            own.Sort((a, b) => a.Time.CompareTo(b.Time));
            return own;
        }

        private static List<TValue> Entry<TKey, TValue>(Dictionary<TKey, List<TValue>> map, TKey key) where TKey : notnull
        {
            if (!map.TryGetValue(key, out var list)) map[key] = list = [];
            return list;
        }

        // When a player was away from an aura, in time order: dead (from their death to their next line of their own, zoning
        // in or being resurrected), or known to be elsewhere (their own log in another zone than the raid's, or released to
        // their bind point until they zone in again).
        private List<(DateTime From, DateTime To)> Away(string player)
        {
            if (away is null)
            {
                var spans = new Dictionary<string, List<(DateTime From, DateTime To)>>(Names);
                var dead = new Dictionary<string, DateTime>(Names);
                void Back(string who, DateTime time)
                {
                    // A line in the same second as the death was written before it.
                    if (dead.TryGetValue(who, out var since) && time > since)
                    {
                        dead.Remove(who);
                        Entry(spans, who).Add((since, time));
                    }
                }
                var revived = raid.Boundaries.Where(b => b.Kind is EventKind.Zone or EventKind.Resurrection).ToArray();
                var next = 0;
                foreach (var item in raid.Result.Events)
                {
                    for (; next < revived.Length && revived[next].Time <= item.Time; next++) Back(revived[next].Character, revived[next].Time);
                    var e = item.Representative;
                    if (e.Kind == EventKind.Death && side.Players.Contains(e.Target)) dead.TryAdd(e.Target, item.Time);
                    // Their own doing, not a damage or heal over time of theirs still ticking.
                    else if (e.Kind is EventKind.Cast or EventKind.Ability or EventKind.Interrupt ||
                             e.Kind == EventKind.Damage && Breakdowns.SpellOf(e).Length == 0) Back(e.Actor, item.Time);
                }
                for (; next < revived.Length; next++) Back(revived[next].Character, revived[next].Time);
                foreach (var (who, since) in dead) Entry(spans, who).Add((since, raid.End));
                var zones = raid.Zones;
                string? RaidZone(DateTime time)
                {
                    string? at = null;
                    foreach (var z in zones)
                        if (z.Time <= time) at = z.Text;
                        else break;
                    return at;
                }
                foreach (var own in raid.Boundaries.Where(b => b.Kind is EventKind.Zone or EventKind.Loading or EventKind.Release)
                             .GroupBy(b => b.Character, Names))
                {
                    var mine = own.OrderBy(b => b.Time).ToArray();
                    var times = mine.Select(b => b.Time).Concat(zones.Select(z => z.Time)).Distinct().Order().ToArray();
                    string? at = null;
                    var released = false;
                    DateTime? gone = null;
                    var m = 0;
                    foreach (var time in times)
                    {
                        for (; m < mine.Length && mine[m].Time <= time; m++)
                        {
                            if (mine[m].Kind == EventKind.Release) released = true;
                            else if (mine[m].Kind == EventKind.Loading) at = null;
                            else (at, released) = (mine[m].Text, false);
                        }
                        var there = RaidZone(time);
                        var off = released || at is not null && there is not null && !Names.Equals(at, there);
                        if (off && gone is null) gone = time;
                        else if (!off && gone is { } left)
                        {
                            Entry(spans, own.Key).Add((left, time));
                            gone = null;
                        }
                    }
                    if (gone is { } still) Entry(spans, own.Key).Add((still, raid.End));
                }
                away = spans.ToDictionary(p => p.Key, p => Merge(p.Value), Names);
            }
            return away.GetValueOrDefault(player) ?? [];
        }

        // Whether a player was away (Away) at a time.
        private bool AwayAt(string player, DateTime time) => Away(player).Any(s => s.From <= time && time < s.To);

        // When a player who died at a time was back (Away: their next line of their own, or back in the raid's zone).
        private DateTime BackAfter(string player, DateTime death) =>
            Away(player).FirstOrDefault(s => s.From <= death && death < s.To) is { To: var back } && back > death ? back : death;

        private static List<(DateTime From, DateTime To)> Merge(List<(DateTime From, DateTime To)> list)
        {
            var merged = new List<(DateTime From, DateTime To)>();
            foreach (var (from, to) in list.OrderBy(s => s.From))
                if (merged.Count > 0 && from <= merged[^1].To) merged[^1] = (merged[^1].From, to > merged[^1].To ? to : merged[^1].To);
                else merged.Add((from, to));
            return merged;
        }

        // The parts of a stretch outside some others (in time order, none overlapping).
        private static IEnumerable<(DateTime From, DateTime To)> Outside(DateTime from, DateTime to, List<(DateTime From, DateTime To)> others)
        {
            foreach (var (a, b) in others)
            {
                if (b <= from) continue;
                if (a >= to) break;
                if (a > from) yield return (from, a);
                from = b;
                if (from >= to) yield break;
            }
            if (from < to) yield return (from, to);
        }

        // An aura in a fight: how long it was up in it, and whom it likely reached (its caster's group then, not dead or
        // known to be elsewhere, while its caster wasn't either), with the proc lines of its effect that confirm it.
        private SupportAura Aura(AuraSpan aura, Period period, Breakdowns.Table table)
        {
            var from = aura.Start > period.Start ? aura.Start : period.Start;
            var to = aura.End is { } end && end < period.End ? end : period.End;
            var likely = new Dictionary<string, double>(Names);
            var spans = new Dictionary<string, List<(DateTime From, DateTime To)>>(Names);
            foreach (var stint in groups.Stints.Where(s => Names.Equals(s.Player, aura.Caster) && s.Start < to && s.End > from))
                foreach (var (a, b) in Outside(stint.Start > from ? stint.Start : from, stint.End < to ? stint.End : to, Away(aura.Caster)))
                    foreach (var mate in byGroup[stint.Group].Where(s => !Names.Equals(s.Player, aura.Caster) && s.Start < b && s.End > a))
                        foreach (var (c, d) in Outside(mate.Start > a ? mate.Start : a, mate.End < b ? mate.End : b, Away(mate.Player)))
                        {
                            likely[mate.Player] = likely.GetValueOrDefault(mate.Player) + (d - c).TotalSeconds;
                            Entry(spans, mate.Player).Add((c, d));
                        }
            var confirmed = new Dictionary<string, int>(Names);
            foreach (var (time, holder) in auraProcs.GetValueOrDefault(aura.Kind.Invoke) ?? [])
                if (time >= from && time <= to && Gave(aura, holder, time)) confirmed[holder] = confirmed.GetValueOrDefault(holder) + 1;
            // What else a receiver held covered its effects on them (Covers), while it likely reached them.
            var effects = aura.Kind.Pets ? [] : AuraEffects(aura, caster: false).ToArray();
            SupportCover[]? Covered(string player) =>
                effects.Length > 0 && spans.TryGetValue(player, out var list) &&
                Rows(Merge(list).SelectMany(s => effects.SelectMany(e => Covers(player, e, s.From, s.To))), table) is { Length: > 0 } rows
                    ? rows
                    : null;
            int At(DateTime time) => (int)Math.Floor((time - period.Start).TotalSeconds);
            var reach = likely.Keys.Concat(confirmed.Keys).Distinct(Names)
                .Select(p => (Player: p, Seconds: (int)Math.Round(likely.GetValueOrDefault(p)), Confirmed: confirmed.GetValueOrDefault(p)))
                .Where(r => r.Seconds > 0 || r.Confirmed > 0)
                .OrderByDescending(r => r.Seconds).ThenByDescending(r => r.Confirmed).ThenBy(r => r.Player, Names)
                .Select(r => new SupportReach(table.Name(r.Player), r.Seconds, r.Confirmed, Covered(r.Player)))
                .ToArray();
            return new(table.Name(aura.Caster), table.Text(aura.Kind.Invoke), table.Text(aura.Spell), At(aura.Start),
                aura.End is { } e ? At(e) : null, aura.How, (int)Math.Round((to - from).TotalSeconds), aura.Kind.Pets ? true : null, reach,
                aura.Kind.Short ? true : null);
        }

        // Whether a proc line of an aura's effect was this aura's: not its caster's own, and the only one of it up then, else
        // the only one up whose caster was in the holder's group.
        private bool Gave(AuraSpan aura, string holder, DateTime time)
        {
            if (Names.Equals(holder, aura.Caster)) return false;
            var up = auras.Where(a => a.Kind == aura.Kind && a.Start <= time && (a.End is not { } end || end >= time)).ToArray();
            if (up.Any(a => Names.Equals(a.Caster, holder))) return false;
            if (up.Length == 1) return up[0] == aura;
            var group = GroupOf(holder, time);
            var near = group is null ? [] : up.Where(a => GroupOf(a.Caster, time) == group).ToArray();
            return near.Length == 1 && near[0] == aura;
        }

        public SupportFight[] Fights()
        {
            var periods = view.Periods;
            // Each cast goes to the fight it buffed first: cast in it, or before it within its duration; each block too.
            var placed = periods.Select(_ => new List<Given>()).ToArray();
            int? Place(DateTime time, int seconds)
            {
                for (var i = 0; i < periods.Count; i++)
                {
                    if (time > periods[i].End) continue;
                    return time >= periods[i].Start.AddSeconds(-seconds) ? i : null;
                }
                return null;
            }
            foreach (var cast in given)
                if (Place(cast.Time, cast.Seconds) is { } i) placed[i].Add(cast);
            // Blocks of raiders' group buffs on others, by receiver as the line names them (a pet is itself, never its owner;
            // "" when the line names none); and of their other buffs (any spell not a group buff listed), by whom the line names.
            var blocked = periods.Select(_ => new List<(BlockedBuff Block, string Receiver)>()).ToArray();
            var others = periods.Select(_ => new List<BlockedBuff>()).ToArray();
            var whole = (int)Math.Ceiling((raid.End - raid.Start).TotalSeconds) + 1;
            foreach (var block in blocks.All)
            {
                if (!side.Players.Contains(block.Caster)) continue;
                if (lookup.Find(block.Spell) is not { } found || !SupportSpells.IsGroup(found))
                {
                    // As long as the game's spell files say it lasts; the raid through when they don't say.
                    if (Place(block.Time, SpellBook.Game.Find(block.Spell)?.DurationSeconds ?? whole) is { } j) others[j].Add(block);
                    continue;
                }
                // Only the caster's own self is dropped: a block on their pet, or on someone else's, is that pet's.
                var receiver = block.Target.Length == 0 ? "" : Player(block.Target) is null ? null : block.Target;
                if (receiver is null || Names.Equals(receiver, block.Caster)) continue;
                if (Place(block.Time, Seconds(found)) is { } i) blocked[i].Add((block, receiver));
            }
            return [.. periods.Select((period, i) => Fight(period, i + 1, placed[i], blocked[i], others[i]))];
        }

        private SupportFight Fight(Period period, int number, List<Given> fightCasts, List<(BlockedBuff Block, string Receiver)> fightBlocks,
            List<BlockedBuff> otherBlocks)
        {
            var table = new Breakdowns.Table(spelling);
            var stats = new Dictionary<string, (long Damage, long Healing, int Deaths)>(Names);
            foreach (var item in view.Range(period.Start, period.End))
            {
                var e = item.Representative;
                switch (e.Kind)
                {
                    case EventKind.Damage when Player(e.Actor) is { } who:
                        var d = stats.GetValueOrDefault(who);
                        stats[who] = (d.Damage + e.Amount, d.Healing, d.Deaths);
                        break;
                    case EventKind.Heal when Player(e.Actor) is { } who:
                        var h = stats.GetValueOrDefault(who);
                        stats[who] = (h.Damage, h.Healing + e.Amount, h.Deaths);
                        break;
                    case EventKind.Death when side.Players.Contains(e.Target):
                        var x = stats.GetValueOrDefault(e.Target);
                        stats[e.Target] = (x.Damage, x.Healing, x.Deaths + 1);
                        break;
                }
            }
            var main = groups.Main(period.Start, period.End);
            var players = main.Keys.Concat(stats.Keys).Distinct(Names)
                .OrderByDescending(p => stats.GetValueOrDefault(p).Damage).ThenBy(p => p, Names).ToArray();
            var rows = players.Select(p =>
            {
                var s = stats.GetValueOrDefault(p);
                return new SupportPlayer(table.Name(p), main.TryGetValue(p, out var g) ? g.Group : 0, s.Damage, s.Healing, s.Deaths,
                    groups.Classes.GetValueOrDefault(p, ""));
            }).ToArray();
            var fightGroups = main.GroupBy(p => p.Value.Group).OrderBy(g => g.Key).Select(g => new SupportGroup(g.Key,
                groups.Number(g.Key, period.Start) ?? 0, RaidGroups.Weakest(g.Select(p => p.Value.Source)),
                [.. g.Select(p => p.Key).OrderByDescending(p => stats.GetValueOrDefault(p).Damage).ThenBy(p => p, Names).Select(table.Name)]))
                .ToArray();

            var gifts = new Dictionary<(string Buffer, string Key, string Receiver), (long Proc, int Procs, string Spell)>(TripleComparer.Instance);
            foreach (var proc in procs)
            {
                if (proc.Time < period.Start || proc.Time > period.End || Names.Equals(proc.Buffer, proc.Holder)) continue;
                var gift = gifts.GetValueOrDefault((proc.Buffer, proc.Key, proc.Holder));
                gifts[(proc.Buffer, proc.Key, proc.Holder)] = (gift.Proc + proc.Amount, gift.Procs + 1, proc.Spell);
            }
            var estimates = new Dictionary<(string Buffer, string Key, string Receiver), SupportEstimate>(TripleComparer.Instance);
            var coverage = new Dictionary<(string Buffer, string Key, string Receiver), (SupportCover[] Rows, int Held, string? Covered)>(
                TripleComparer.Instance);
            // Coverage only for the fight's players: a hold on someone not in it says nothing of what the buff did here.
            var here = new HashSet<string>(players, Names);
            foreach (var ((receiver, key), list) in holds)
            {
                var found = lookup.Find(key);
                var own = swings.GetValueOrDefault(receiver);
                foreach (var caster in list.Where(h => h.Caster.Length > 0 && !Names.Equals(h.Caster, receiver) &&
                             h.Start <= period.End && h.End >= period.Start).Select(h => h.Caster).Distinct(Names))
                {
                    var mine = list.Where(h => Names.Equals(h.Caster, caster) && h.Start <= period.End && h.End >= period.Start).ToArray();
                    var estimate = found is { Effects.Length: > 0 } && own is not null ? Estimate(own, list, mine, found.Effects, period, receiver) : null;
                    if (estimate is not null) estimates[(caster, key, receiver)] = estimate;
                    if (!here.Contains(receiver)) continue;
                    var covered = Coverage(receiver, mine, period, table);
                    if (covered.Rows.Length > 0) coverage[(caster, key, receiver)] = (covered.Rows, covered.Held, estimate is null ? covered.Full : null);
                }
            }
            // Whether a caster's own log kept block lines all through the fight and from the first of their casts and blocks
            // it counts (Raid.RecordsBlocks over that span): where an older clip of theirs alone covers part of it, their
            // blocks here are "not recorded" and left out, never a count that may be short.
            var keeps = new Dictionary<string, bool>(Names);
            bool Keeps(string caster)
            {
                if (keeps.TryGetValue(caster, out var known)) return known;
                var from = fightCasts.Where(c => Names.Equals(c.Caster, caster)).Select(c => c.Time)
                    .Concat(fightBlocks.Where(b => Names.Equals(b.Block.Caster, caster)).Select(b => b.Block.Time))
                    .Concat(otherBlocks.Where(b => Names.Equals(b.Caster, caster)).Select(b => b.Time))
                    .Append(period.Start).Min();
                return keeps[caster] = raid.RecordsBlocks(caster, from, period.End);
            }
            var blockedBy = new Dictionary<(string Buffer, string Key, string Receiver), Dictionary<string, int>>(TripleComparer.Instance);
            foreach (var (block, receiver) in fightBlocks.Where(b => Keeps(b.Block.Caster)))
            {
                if (!blockedBy.TryGetValue((block.Caster, Key(block.Spell), receiver), out var by))
                    blockedBy[(block.Caster, Key(block.Spell), receiver)] = by = new(StringComparer.Ordinal);
                by[block.BlockedBy] = by.GetValueOrDefault(block.BlockedBy) + 1;
            }
            // The spell as its buffer cast it most in the fight, for what it does.
            string Cast(string buffer, string key, string fallback) =>
                fightCasts.Where(c => Names.Equals(c.Caster, buffer) && Names.Equals(c.Key, key)).GroupBy(c => c.Spell, Names)
                    .OrderByDescending(g => g.Count()).Select(g => g.Key).FirstOrDefault() ?? fallback;
            var all = gifts.Keys.Concat(estimates.Keys).Concat(blockedBy.Keys).Concat(coverage.Keys)
                .Distinct<(string Buffer, string Key, string Receiver)>(TripleComparer.Instance)
                .OrderBy(k => k.Buffer.Length == 0).ThenBy(k => k.Buffer, Names).ThenBy(k => k.Key, Names).ThenBy(k => k.Receiver, Names)
                .ToArray();
            var rowsOut = new List<SupportGift>();
            foreach (var k in all)
            {
                var gift = gifts.GetValueOrDefault(k);
                var estimate = estimates.GetValueOrDefault(k);
                var by = blockedBy.GetValueOrDefault(k);
                var spell = gift.Spell ?? fightBlocks.Where(b => Names.Equals(b.Block.Caster, k.Buffer) && Names.Equals(Key(b.Block.Spell), k.Key))
                    .Select(b => b.Block.Spell).FirstOrDefault() ?? k.Key;
                var covered = coverage.TryGetValue(k, out var cover) ? cover : default;
                rowsOut.Add(new(k.Buffer.Length == 0 ? -1 : table.Name(k.Buffer), table.Text(k.Key),
                    table.Text(Cast(k.Buffer, k.Key, spell)), k.Receiver.Length == 0 ? -1 : table.Name(k.Receiver), gift.Proc, gift.Procs,
                    estimate, by?.Values.Sum(),
                    by?.OrderByDescending(p => p.Value).ThenBy(p => p.Key, Names).Select(p => (int[])[p.Key.Length == 0 ? -1 : table.Text(p.Key), p.Value])
                        .ToArray(),
                    covered.Rows, covered.Rows is null ? null : covered.Covered, covered.Rows is null ? null : covered.Held));
            }
            var castRows = fightCasts.Select(c => (int[])[table.Name(c.Caster), table.Text(c.Key), table.Text(c.Spell),
                (int)Math.Floor((c.Time - period.Start).TotalSeconds), c.How, .. c.Reached.Select(table.Name)]).ToArray();
            var up = auras.Where(a => a.Start <= period.End && (a.End is not { } end || end > period.Start))
                .OrderBy(a => a.Caster, Names).ThenBy(a => a.Kind.Invoke, Names).ThenBy(a => a.Start).Select(a => Aura(a, period, table)).ToArray();
            // Whose logs keep block lines here, of the buffers and players here: any other's blocks are "not recorded", never none.
            var recorded = raid.BlockRecorders.Where(r => side.Players.Contains(r) &&
                    (players.Contains(r, Names) || all.Any(k => Names.Equals(k.Buffer, r)) || otherBlocks.Any(b => Names.Equals(b.Caster, r))) &&
                    Keeps(r))
                .Distinct(Names).ToArray();
            var recordedRows = recorded.Select(table.Name).Order().ToArray();
            // Their other buffs' blocks: [caster, spell as written, what blocked it (-1 none named), whom (-1 no one named), count].
            var others = otherBlocks.Where(b => recorded.Contains(b.Caster, Names))
                .GroupBy(b => $"{b.Caster}\n{b.Spell}\n{b.BlockedBy}\n{b.Target}", Names).Select(g => (Block: g.First(), Count: g.Count()))
                .OrderBy(g => g.Block.Caster, Names).ThenByDescending(g => g.Count).ThenBy(g => g.Block.Spell, Names)
                .ThenBy(g => g.Block.BlockedBy, Names).ThenBy(g => g.Block.Target, Names)
                .Select(g => (int[])[table.Name(g.Block.Caster), table.Text(g.Block.Spell), g.Block.BlockedBy.Length == 0 ? -1 : table.Text(g.Block.BlockedBy),
                    g.Block.Target.Length == 0 ? -1 : table.Name(g.Block.Target), g.Count])
                .ToArray();
            return new(number, period.Start.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture),
                (int)(period.End - period.Start).TotalSeconds + 1, table.ToArray(), rows, fightGroups, [.. rowsOut], castRows, up,
                recordedRows, others.Length > 0 ? others : null, ProcsOnly(all.Select(k => k.Key), table));
        }

        // The buffs here (as shown) whose only damage the game's files give is a proc (Talisman of the Tiger's Tiger Maw, a
        // song's): their procs are all they add, counted exactly, so there's nothing to estimate. Null with none.
        private int[]? ProcsOnly(IEnumerable<string> keys, Breakdowns.Table table)
        {
            var only = keys.Distinct(Names).Where(k => lookup.Find(k) is { Effects.Length: 0, Procs.Length: > 0 }).Select(table.Text).Order().ToArray();
            return only.Length > 0 ? only : null;
        }

        // What covered a buffer's holds (mine) of a buff on a receiver in a fight (Covers), by component and what covered
        // it: for how long, how sure (the least), and Stacking's source (the first); the seconds the receiver held it in the
        // fight; and "sure" or "likely" when every component it has was covered the whole time (Full).
        private (SupportCover[] Rows, int Held, string? Full) Coverage(string receiver, Hold[] mine, Period period, Breakdowns.Table table)
        {
            var found = new List<Cover>();
            var spans = new List<(DateTime From, DateTime To)>();
            var full = true;
            foreach (var hold in mine)
            {
                var (from, to) = (hold.Start > period.Start ? hold.Start : period.Start, hold.End < period.End ? hold.End : period.End);
                if (to <= from) continue;
                spans.Add((from, to));
                var buff = stacking.Effects.Of(hold.Spell);
                var covers = buff is null ? [] : Covers(receiver, buff, from, to);
                found.AddRange(covers);
                full = full && buff is not null && stacking.Components(buff) is { Count: > 0 } components && components.All(c =>
                    Merge([.. covers.Where(x => x.Component == c).Select(x => (x.From, x.To))]) is [var (a, b)] && a <= from && b >= to);
            }
            if (found.Count == 0) return ([], 0, null);
            return (Rows(found, table), Seconds(spans), spans.Count > 0 && full ? Sure(found.Min(x => x.Answer.Confidence)) : null);
        }

        // Covers by component and what covered it: for how long (overlaps once), how sure (the least), and Stacking's source
        // (the first).
        private static SupportCover[] Rows(IEnumerable<Cover> found, Breakdowns.Table table) =>
        [
            .. found.GroupBy(x => (x.Component, x.Other.Key))
                .Select(g => (g.Key.Component, By: g.Key.Key, Seconds: Seconds(g.Select(x => (x.From, x.To))),
                    Confidence: g.Min(x => x.Answer.Confidence), g.OrderBy(x => x.From).First().Answer.Source))
                .Where(r => r.Seconds > 0)
                .OrderBy(r => r.Component).ThenByDescending(r => r.Seconds).ThenBy(r => r.By, Names)
                .Select(r => new SupportCover(table.Text(r.By), Camel(r.Component), Sure(r.Confidence), r.Seconds, table.Text(r.Source)))
        ];

        // The seconds some stretches span, overlaps once.
        private static int Seconds(IEnumerable<(DateTime From, DateTime To)> spans) =>
            (int)Math.Round(Merge([.. spans]).Sum(s => (s.To - s.From).TotalSeconds));

        private static string Sure(StackConfidence confidence) => confidence == StackConfidence.Sure ? "sure" : "likely";

        private static string Camel(BuffComponent component) =>
            component.ToString() is var name ? char.ToLowerInvariant(name[0]) + name[1..] : "";

        // What a buffer's holds (mine) on a receiver added to the receiver's swings (own) in the fight, against the
        // receiver's swings within Around of them while no one's hold of the buff (all) was on; null when no attack had
        // enough swings either side for any part the buff's effects change. A part (crit chance, crits, other hits) a
        // swing's covered buff (Covers) didn't change then leaves that swing out of it, either side.
        private SupportEstimate? Estimate(List<Swing> own, List<Hold> all, Hold[] mine, string effects, Period period, string receiver)
        {
            var parts = new Dictionary<char, (bool Chance, bool Crits, bool Hits)>
            {
                ['m'] = (effects.Contains(SupportSpells.MeleeCritChance),
                    effects.Contains(SupportSpells.MeleeCritDamage) || effects.Contains(SupportSpells.MeleeDamage),
                    effects.Contains(SupportSpells.MeleeDamage)),
                ['s'] = (effects.Contains(SupportSpells.SpellCritChance), effects.Contains(SupportSpells.SpellDamage),
                    effects.Contains(SupportSpells.SpellDamage)),
                ['d'] = (effects.Contains(SupportSpells.DotCrit), effects.Contains(SupportSpells.DotCrit), false)
            };
            // By attack and the parts the swings count in.
            var with = new Dictionary<(int Skill, int Parts), Tally>();
            var without = new Dictionary<(int Skill, int Parts), Tally>();
            var outside = new Dictionary<int, int>();
            // A receiver who died lost every buff: until this one reaches them again, their swings would credit it with all
            // of them, so they count on neither side. Reached again: seen landing or ticking on them (no corpse gets either),
            // or given by their group's song once they were back (Away), never before.
            var died = deaths.GetValueOrDefault(receiver);
            bool Stripped(DateTime time)
            {
                if (died is null) return false;
                DateTime? last = null;
                foreach (var d in died)
                    if (d <= time) last = d;
                    else break;
                if (last is not { } death) return false;
                var back = BackAfter(receiver, death);
                return !all.Any(h => h.Start > death && h.Start <= time && (!h.Inferred || h.Start >= back));
            }
            foreach (var hold in mine)
            {
                var buff = stacking.Effects.Of(hold.Spell);
                var components = buff is null ? [] : stacking.Components(buff);
                var covers = components.Count == 0 ? [] : Covers(receiver, buff!, hold.Start - Around, hold.End + Tick + Around);
                int Counts(Swing s) => Active(parts, s.Kind) & ~Covered(s.Kind, components, covers, s.Time);
                var (from, to) = (hold.Start > period.Start ? hold.Start : period.Start, hold.End < period.End ? hold.End : period.End);
                for (var i = First(own, from); i < own.Count && own[i].Time <= to; i++)
                {
                    var s = own[i];
                    if (Counts(s) is not (> 0 and var counts)) continue;
                    var t = with.GetValueOrDefault((s.Skill, counts));
                    t.Add(s);
                    with[(s.Skill, counts)] = t;
                }
                // Only the same fight's: another fight's swings were at other mobs, with other buffs and burns, and after
                // deaths and rezzes, which say nothing about this buff. A buff held all fight has none to compare with.
                foreach (var (a, b) in new[] { (hold.Start - Around, hold.Start), (hold.End + Tick, hold.End + Tick + Around) })
                    for (var i = First(own, a > period.Start ? a : period.Start); i < own.Count && own[i].Time <= b && own[i].Time <= period.End; i++)
                        if (Active(parts, own[i].Kind) != 0 && Covering(all, own[i].Time, Tick) is null && !Stripped(own[i].Time))
                            outside[i] = Counts(own[i]) & (outside.TryGetValue(i, out var before) ? before : ~0);
            }
            foreach (var (i, counts) in outside)
            {
                if (counts == 0) continue;
                var t = without.GetValueOrDefault((own[i].Skill, counts));
                t.Add(own[i]);
                without[(own[i].Skill, counts)] = t;
            }
            double more = 0, bigger = 0, hits = 0, variance = 0;
            Tally inTotal = default, outTotal = default;
            var used = false;
            foreach (var skill in with.Keys.Select(k => k.Skill).Distinct())
            {
                Tally Sum(Dictionary<(int Skill, int Parts), Tally> side, int bits)
                {
                    Tally sum = default;
                    foreach (var (k, t) in side)
                        if (k.Skill == skill && (k.Parts & bits) != 0) sum.Add(t);
                    return sum;
                }
                var (chance, crits, normal) = parts[skills[skill][0]];
                var counted = 0;
                if (chance && Sum(with, Chance) is { Swings: >= MinSide } a1 && Sum(without, Chance) is { Swings: >= MinSide } b1 &&
                    b1.Crits >= MinCrits && b1.Hits >= MinHits)
                {
                    double p1 = (double)a1.Crits / a1.Swings, p0 = (double)b1.Crits / b1.Swings, spread = b1.Crit - b1.Hit;
                    more += a1.Swings * (p1 - p0) * spread;
                    variance += (double)a1.Swings * a1.Swings * (spread * spread * (p1 * (1 - p1) / a1.Swings + p0 * (1 - p0) / b1.Swings) +
                        (p1 - p0) * (p1 - p0) * (b1.CritError + b1.HitError));
                    counted |= Chance;
                }
                if (crits && Sum(with, Crits) is { Swings: >= MinSide } a2 && Sum(without, Crits) is { Swings: >= MinSide } b2 &&
                    a2.Crits >= MinCrits && b2.Crits >= MinCrits)
                {
                    bigger += a2.Crits * (a2.Crit - b2.Crit);
                    variance += (double)a2.Crits * a2.Crits * (a2.CritError + b2.CritError);
                    counted |= Crits;
                }
                if (normal && Sum(with, Hits) is { Swings: >= MinSide } a3 && Sum(without, Hits) is { Swings: >= MinSide } b3 &&
                    a3.Hits >= MinHits && b3.Hits >= MinHits)
                {
                    hits += a3.Hits * (a3.Hit - b3.Hit);
                    variance += (double)a3.Hits * a3.Hits * (a3.HitError + b3.HitError);
                    counted |= Hits;
                }
                if (counted == 0) continue;
                used = true;
                var (a, b) = (Sum(with, counted), Sum(without, counted));
                inTotal.Swings += a.Swings;
                inTotal.Crits += a.Crits;
                inTotal.CritSum += a.CritSum;
                inTotal.HitSum += a.HitSum;
                outTotal.Swings += b.Swings;
                outTotal.Crits += b.Crits;
                outTotal.CritSum += b.CritSum;
                outTotal.HitSum += b.HitSum;
            }
            if (!used) return null;
            return new((long)Math.Round(more + bigger + hits), (long)Math.Round(Math.Sqrt(variance)), (long)Math.Round(more),
                (long)Math.Round(bigger), (long)Math.Round(hits), inTotal.Swings, inTotal.Crits, (long)inTotal.CritSum,
                (long)inTotal.HitSum, outTotal.Swings, outTotal.Crits, (long)outTotal.CritSum, (long)outTotal.HitSum);
        }

        // The parts of an attack's damage an estimate measures: more crits (crit chance), bigger crits, bigger other hits.
        private const int Chance = 1, Crits = 2, Hits = 4;

        // The parts a buff's effects (parts) change of an attack of a kind.
        private static int Active(Dictionary<char, (bool Chance, bool Crits, bool Hits)> parts, char kind) =>
            parts.TryGetValue(kind, out var p) ? (p.Chance ? Chance : 0) | (p.Crits ? Crits : 0) | (p.Hits ? Hits : 0) : 0;

        // The components (Stacking) a buff changes a part of an attack of a kind through: melee crit chance, melee crit
        // damage and damage, spell damage. Spell crit chance and damage over time have none, so are never covered.
        private static BuffComponent[] Needs(char kind, int part) => (kind, part) switch
        {
            ('m', Chance) => [BuffComponent.CritChance],
            ('m', Crits) => [BuffComponent.CritDamage, BuffComponent.MeleeDamage],
            ('m', Hits) => [BuffComponent.MeleeDamage],
            ('s', Crits or Hits) => [BuffComponent.SpellDamage],
            _ => []
        };

        // The parts of an attack of a kind a buff (its components) didn't change at a time: every component it changes that
        // part through was covered then.
        private static int Covered(char kind, IReadOnlyList<BuffComponent> components, List<Cover> covers, DateTime time)
        {
            if (covers.Count == 0) return 0;
            var covered = 0;
            foreach (var part in (int[])[Chance, Crits, Hits])
            {
                var needs = Needs(kind, part).Where(components.Contains).ToArray();
                if (needs.Length > 0 && needs.All(c => covers.Any(x => x.Component == c && x.From <= time && time < x.To))) covered |= part;
            }
            return covered;
        }
        // The first swing at or after a time.
        private static int First(List<Swing> list, DateTime time)
        {
            int low = 0, high = list.Count;
            while (low < high)
            {
                var middle = (low + high) / 2;
                if (list[middle].Time < time) low = middle + 1;
                else high = middle;
            }
            return low;
        }
    }

    private sealed class PairComparer : IEqualityComparer<(string, string)>
    {
        public static readonly PairComparer Instance = new();
        public bool Equals((string, string) x, (string, string) y) => Names.Equals(x.Item1, y.Item1) && Names.Equals(x.Item2, y.Item2);
        public int GetHashCode((string, string) pair) => HashCode.Combine(Names.GetHashCode(pair.Item1), Names.GetHashCode(pair.Item2));
    }

    private sealed class TripleComparer : IEqualityComparer<(string, string, string)>
    {
        public static readonly TripleComparer Instance = new();
        public bool Equals((string, string, string) x, (string, string, string) y) =>
            Names.Equals(x.Item1, y.Item1) && Names.Equals(x.Item2, y.Item2) && Names.Equals(x.Item3, y.Item3);
        public int GetHashCode((string, string, string) t) =>
            HashCode.Combine(Names.GetHashCode(t.Item1), Names.GetHashCode(t.Item2), Names.GetHashCode(t.Item3));
    }
}

// One fight's support (RaidSupport). Start is 'yyyy-MM-dd HH:mm:ss' on the reference clock and Seconds include both ends,
// as in FightViews. Names holds every string the rows use (players in the raid's spelling, spells); the numbers that name
// something are indexes into it. Casts: one row per cast of a group buff that buffed the fight, [caster, spell as shown,
// spell as cast, seconds after Start it began (below zero before the fight), how its reach is known (RaidSupport.ByLandings,
// ByGroup or ByMass), then everyone else it reached]. Auras: those up in the fight, coverage only (null in support built
// before auras were read, which the page says weren't recorded). Recorded: the buffers and players here whose own logs keep
// block lines all through the fight and from the first of their casts and blocks it counts (Raid.RecordsBlocks over that
// span); anyone else's blocks (left out), and everyone's in support built before blocks were read (null), are "not
// recorded", never none. OtherBlocks: those recorded casters' applications of buffs other than the group buffs
// listed (a single-target buff, say) that didn't take hold, each in the fight it would have buffed first, as a cast is:
// [caster, spell as written, what blocked it (-1 when the game names none), whom the line names (-1 no one), count], by
// caster, then count (null with none). ProcsOnly: the buffs here (as shown) whose only damage effect is a proc, so all they
// add is their exact procs and there's nothing to estimate (null with none, and in support built before it was kept).
public sealed record SupportFight(int Number, string Start, int Seconds, string[] Names, SupportPlayer[] Players,
    SupportGroup[] Groups, SupportGift[] Gifts, int[][] Casts, SupportAura[]? Auras = null, int[]? Recorded = null,
    int[][]? OtherBlocks = null, int[]? ProcsOnly = null);

// An aura up in a fight (RaidSupport): Caster, Spell (its invoke as shown) and Cast (as cast), From and To the seconds after
// the fight's Start it went up and came down (below zero before it, past its Seconds after; To null when the logs don't show
// it come down, so within the fight it ran to the fight's end), End how it came down (RaidSupport.AuraEndNotSeen, AuraDied,
// AuraFaded, AuraInvokedAgain, AuraZoned or AuraRaidMoved), Seconds how long it was up in the fight, Pets true when its effect
// is for the group's pets, Reach whom it likely reached, and Short true for a short-term aura (it drops when its caster
// zones, and runs out after a while the logs don't show, so its time up may be too long). Receivers log nothing of most
// auras, so it has no damage estimate.
public sealed record SupportAura(int Caster, int Spell, int Cast, int From, int? To, int End, int Seconds, bool? Pets,
    SupportReach[] Reach, bool? Short = null);

// A player an aura likely reached in a fight: Seconds in its caster's group while it was up, neither of them dead or known to
// be elsewhere (likely, same group); Confirmed the lines of its effect's procs they made then, the only sign receivers log of
// most auras; Coverage what else they held covered its effects then (null when nothing did).
public sealed record SupportReach(int Receiver, int Seconds, int Confirmed, SupportCover[]? Coverage = null);

// A player in the fight, their pets' numbers in theirs: their group's Id in the fight (where they were longest; 0 in none
// known), damage, healing, deaths, and class when a raid dump gives it ("" otherwise).
public sealed record SupportPlayer(int Name, int Group, long Damage, long Healing, int Deaths, string Class);

// A group in the fight: Id is the same group all raid (RaidGroups' label), Number what a raid dump called it (0 with none),
// Source how its members are known (the least certain of RaidGroups.FromDump, FromMessages, Inferred), Members by damage.
public sealed record SupportGroup(int Id, int Number, string Source, int[] Members);

// What one buffer's buff (Spell, as shown; Cast, as cast) added to one receiver's damage in the fight: the exact damage of
// its procs (Proc, over Procs hits) and an estimate of what its effects added (null when it changes no damage, there were
// too few swings, or it was covered). Buffer is -1 for procs whose buff the logs can't say who gave; Receiver -1 for blocks
// whose line names no one, and a pet for blocks on it (never its owner). Blocked: how many of the buffer's applications of
// it on the receiver didn't take hold, apart from its reach, and BlockedBy what blocked them, [the blocking spell as
// written (-1 when the game names none), count] by count (both null with none). Coverage: what else the receiver, a player
// in the fight, held covered it (null when nothing did), over Held, the seconds they held it in the fight. Covered: "sure"
// or "likely" when it was covered in every effect the whole time, so has no estimate.
public sealed record SupportGift(int Buffer, int Spell, int Cast, int Receiver, long Proc, int Procs, SupportEstimate? Estimate,
    int? Blocked = null, int[][]? BlockedBy = null, SupportCover[]? Coverage = null, string? Covered = null, int? Held = null);

// What covered a buff on a receiver for part of the time (RaidSupport): By the buff they held that did (as shown), the
// Component it covered (critChance, critDamage, meleeDamage, spellDamage, haste, doubleAttack), Confidence ("sure" or
// "likely"), Seconds how long in the fight, and Source where Stacking's rule comes from. Nothing covered is left out.
public sealed record SupportCover(int By, string Component, string Confidence, int Seconds, int Source);

// What buffs do and which cover which (RaidSupport.Build): the game's (SpellEffects.Game, Stacking), or a test's own.
public sealed record SupportStacking(SpellEffects Effects, Func<BuffSpell, IReadOnlyList<BuffComponent>> Components,
    Func<BuffSpell, BuffSpell, BuffComponent, StackAnswer> Compare)
{
    public static SupportStacking Game { get; } = new(SpellEffects.Game, Stacking.Components, Stacking.Compare);
}

// An estimate (RaidSupport): Gain = MoreCrits + BiggerCrits + BiggerHits, Error its standard error. Swings, Crits and their
// damage (crits', other hits') are the receiver's with the buff in the fight, the Without ones in the two minutes around
// it in the same fight, over the attacks the estimate counts.
public sealed record SupportEstimate(long Gain, long Error, long MoreCrits, long BiggerCrits, long BiggerHits, int Swings,
    int Crits, long CritDamage, long HitDamage, int Without, int CritsWithout, long CritDamageWithout, long HitDamageWithout);

// The raid's groups and raid dumps (RaidSupport.Overview), for the Support tab's Groups view and the pages' raid dump lists
// (a shared raid's support.json). Start is the raid's, 'yyyy-MM-dd HH:mm:ss' on the reference clock, and the times (At,
// from, to) are whole seconds after it.
// - Notes: the game's notes that raiders saved a raid dump (RaidDumps.Notes), added or not.
// - Dumps: the raid dumps added, on the raid's clock (RaidDumps.Place).
// - Names and Stints: everyone's group over the raid (RaidGroups.Build), one row per stint: [player (in Names), group, from,
//   to, how it's known (0 raid dump, 1 group messages, 2 inferred from group buffs)]. Numbers: [group, at, number], the
//   numbers the dumps gave the groups.
// - Classes: the classes the dumps give, by name.
public sealed record SupportRaid(string Start, int Seconds, SupportNote[] Notes, SupportDump[] Dumps, string[] Names,
    int[][] Stints, int[][] Numbers, Dictionary<string, string> Classes);

// The game's note that someone saved a raid dump: At on the raid's clock, in Dumper's log, File the dump's file name.
public sealed record SupportNote(int At, string Dumper, string File);

// A raid dump added: Id (RaidDumps.Id), FileName (the game's; null when it was renamed), Made (on its maker's clock,
// 'yyyy-MM-dd HH:mm:ss'), Source (how that's known: RaidDumps.FromName, FromModified or FromAsked), UtcOffset (its maker's
// time zone, when known), At on the raid's clock and How that's known (PlacedDump), Dumper (whose log has its note),
// Raiders and Groups (how many it lists), Matched (its raiders in the raid) and Problem (why it isn't used, else null).
public sealed record SupportDump(string Id, string? FileName, string Made, string Source, int? UtcOffset, int At, string How,
    string? Dumper, int Raiders, int Groups, int Matched, string? Problem);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(SupportFight))]
[JsonSerializable(typeof(SupportRaid))]
[JsonSerializable(typeof(RaidDump))]
[JsonSerializable(typeof(RaidDump[]))]
public sealed partial class SupportJson : JsonSerializerContext;
