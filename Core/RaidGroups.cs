namespace Forge;

// A stretch of a player's group membership. Group is a label, the same for a group all night however it's numbered or
// changes (GroupTimeline.Number says what a raid dump called it). Source: RaidGroups.FromDump, FromMessages or Inferred.
public sealed record GroupStint(string Player, int Group, DateTime Start, DateTime End, string Source);

// Who was in which group over the raid (RaidGroups.Build).
public sealed class GroupTimeline(IReadOnlyList<GroupStint> stints, IReadOnlyList<(int Group, DateTime Time, int Number)> numbers,
    IReadOnlyDictionary<string, string> classes, IReadOnlyList<PlacedDump> dumps, IReadOnlySet<string>? known = null)
{
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;
    private readonly ILookup<string, GroupStint> byPlayer = stints.ToLookup(s => s.Player, Names);

    public IReadOnlyList<GroupStint> Stints => stints;
    // The numbers raid dumps gave the groups, and when.
    public IReadOnlyList<(int Group, DateTime Time, int Number)> Numbers => numbers;
    // The classes raid dumps give (the latest dump's), by name.
    public IReadOnlyDictionary<string, string> Classes => classes;
    public IReadOnlyList<PlacedDump> Dumps => dumps;

    // Whether the logs show a name is a player (RaidGroups.Known), not only getting the raid's heals and buffs (a pet, maybe).
    public bool Known(string name) => known?.Contains(name) ?? true;

    // The group a player was in at a time, and how that's known; null when in none, or unknown.
    public GroupStint? At(string player, DateTime time) =>
        byPlayer[player].FirstOrDefault(s => s.Start <= time && time < s.End);

    // The number a raid dump gave a group: the nearest dump's before or after the time.
    public int? Number(int group, DateTime time) =>
        numbers.Where(n => n.Group == group).OrderBy(n => (n.Time - time).Duration()).Select(n => (int?)n.Number).FirstOrDefault();

    // Each player's group over a stretch: where they were longest, with how many seconds and how it's known (the least
    // certain of the stints there).
    public Dictionary<string, (int Group, int Seconds, string Source)> Main(DateTime start, DateTime end)
    {
        var main = new Dictionary<string, (int Group, int Seconds, string Source)>(Names);
        foreach (var player in byPlayer)
        {
            var best = player.Where(s => s.Start <= end && s.End > start)
                .Select(s => (Stint: s, Seconds: (int)Math.Round(((s.End < end ? s.End : end) - (s.Start > start ? s.Start : start)).TotalSeconds)))
                .GroupBy(s => s.Stint.Group)
                .Select(g => (Group: g.Key, Seconds: g.Sum(s => s.Seconds), Source: RaidGroups.Weakest(g.Select(s => s.Stint.Source))))
                .OrderByDescending(g => g.Seconds).ThenBy(g => g.Group).FirstOrDefault();
            if (best.Group != 0) main[player.Key] = best;
        }
        return main;
    }
}

// Who was in which group over a raid, from three kinds of evidence:
// - Raid dumps (RaidDumps.Place): every group exactly, at the moment each was made ("raid dump").
// - The group messages in the logs, which only that group's members see: "X has joined the group.", "X has left the group.",
//   "You have been removed from the group.", "X is now the leader of your group.", and the raid's joins and leaves. They
//   change the seers' own group exactly ("group messages").
// - Group spells landing together: a group buff or song, group heal or heal over time reaches one group, and its caster
//   wherever they are, so the others one cast reached at once were in one group ("inferred from group buffs", an
//   estimate). A cast reaching more than six others, or its caster's next group spell after Tranquil Blessings or Mass
//   Group Buff, reached everyone nearby and says nothing (a heal over time's ticks all of them, however few each tick
//   reaches); nor do landings no cast or two casters' casts explain, nor the ticks of a heal over time its healer had
//   running twice. Pets count as their owners.
// Groups change through the night, so each player's membership is a run of stints, and the casts are read two minutes at a
// time: the players a window's casts put together are the groups it shows (Observed). A group shown is the one two or more
// of its players are in already (or all those placed), else a new one: players of two groups shown together have formed
// another, as far as anyone can tell. Only what's seen counts: a member out of range, dead or zoned gets no buff, so a
// missed landing says nothing. A membership ends only when a message, a dump or the player leaving the raid says so, or
// when two casts within ten minutes show them with another group. A group holds six, mercenaries included: a player
// shown in a full group pushes out the member seen least recently, if one wasn't seen since. Once a message or dump puts a
// log's owner in a group, their messages show its every change while their log runs: casts move none of its members out,
// and whoever casts show in it was in it by then. Casts before a message or dump placed a player say nothing more of them,
// and a dump places everyone: it lists the whole raid, so its ungrouped raiders and whoever it doesn't list were in no group
// then. Players first seen in a group are taken to have been in it since the raid began, or since they joined the raid or
// left their last group, or from a second after the last raid dump. Only known players count toward the six, or a cast's
// reach (Known): a name the logs show only getting the raid's heals and buffs is mostly a pet no "My leader is" line
// named, and group spells reach the members' pets too.
public static class RaidGroups
{
    public const string FromDump = "raid dump", FromMessages = "group messages", Inferred = "inferred from group buffs";
    public const int GroupSize = 6;
    // One cast's landings and heals come within this of each other (whole-second stamps, several logs' clocks).
    private static readonly TimeSpan LandingWindow = TimeSpan.FromSeconds(2);
    // A landing comes at most this long after its caster begins casting.
    internal static readonly TimeSpan CastWindow = TimeSpan.FromSeconds(12);
    // A move between groups needs a second cast to agree within this.
    private static readonly TimeSpan MoveWindow = TimeSpan.FromMinutes(10);
    // The casts of each stretch this long are taken together, as showing the groups then.
    private static readonly TimeSpan WindowLength = TimeSpan.FromMinutes(2);
    // Tranquil Blessings or Mass Group Buff waits this long at most for its caster's next group spell.
    private static readonly TimeSpan MassWindow = TimeSpan.FromMinutes(2);
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    // The least certain of several sources.
    public static string Weakest(IEnumerable<string> sources)
    {
        var all = sources.ToArray();
        return all.Contains(Inferred) || all.Length == 0 ? Inferred : all.Contains(FromMessages) ? FromMessages : FromDump;
    }

    public static GroupTimeline Build(Raid raid, IReadOnlyList<PlacedDump> dumps) => Build(raid, dumps, SupportSpells.Game);

    // dumps: RaidDumps.Place's; those with a Problem aren't used.
    public static GroupTimeline Build(Raid raid, IReadOnlyList<PlacedDump> dumps, SupportSpells spells)
    {
        var side = RaidSide.Of(raid);
        var owner = Breakdowns.Owners(raid, side);
        var used = dumps.Where(d => d.Problem is null).OrderBy(d => d.Time).ToArray();
        var known = Known(raid, used);
        var facts = new List<(DateTime Time, int Order, Action Apply)>();
        // When each log's last line is: its owner's messages show their group's changes till then.
        var ends = new Dictionary<string, DateTime>(Names);
        foreach (var item in raid.Result.Events)
            foreach (var witness in item.Witnesses)
                if (!ends.TryGetValue(witness.Character, out var end) || item.Time > end) ends[witness.Character] = item.Time;
        var state = new State(raid.Start, known, ends);
        foreach (var dump in used) facts.Add((dump.Time, 1, () => state.Dump(dump)));
        foreach (var item in raid.Result.Events)
        {
            var e = item.Representative;
            if (e.Kind != EventKind.Identity || e.Actor.Length == 0 || Message(e.Text) is not { } kind) continue;
            var witnesses = item.Witnesses.Select(w => w.Character).Distinct(Names).ToArray();
            facts.Add((item.Time, 0, () => state.Message(kind, e.Actor, witnesses, item.Time)));
        }
        foreach (var window in Clusters(raid, spells, side, owner, known).GroupBy(c => (c.Time - raid.Start).Ticks / WindowLength.Ticks))
        {
            var clusters = window.ToArray();
            facts.Add((raid.Start + WindowLength * (window.Key + 1), 2, () => state.Window(clusters)));
        }
        foreach (var (_, _, apply) in facts.OrderBy(f => f.Time).ThenBy(f => f.Order)) apply();
        var classes = new Dictionary<string, string>(Names);
        foreach (var dump in used)
            foreach (var row in dump.Dump.Rows) classes[row.Name] = row.Class;
        return new(state.Finish(raid.End), state.Numbers, classes, dumps, known);
    }

    // The names the logs show are players: the logs' owners, whoever joined or left the raid or a group, was targeted as
    // a player or won loot, and whoever a raid dump lists. RaidSide also takes whoever the raid healed, which takes in the
    // pets no "My leader is" line named.
    internal static HashSet<string> Known(Raid raid, IEnumerable<PlacedDump> dumps)
    {
        var known = new HashSet<string>(raid.Result.Alignments.Select(a => a.Character), Names);
        foreach (var item in raid.Result.Events)
        {
            var e = item.Representative;
            if (e.Kind == EventKind.Identity && e.Actor.Length > 0 && !e.Actor.StartsWith("a hired ", StringComparison.OrdinalIgnoreCase) &&
                Message(e.Text) is not null) known.Add(e.Actor);
            else if (e.Kind == EventKind.Identity && e.Text.StartsWith("Targeted (Player): ", StringComparison.Ordinal)) known.Add(e.Target);
            else if (e.Loot is { Action: not LootAction.Defeated } loot) known.Add(loot.Player);
        }
        foreach (var dump in dumps)
            foreach (var row in dump.Dump.Rows) known.Add(row.Name);
        return known;
    }

    private enum Kind { Joined, Left, Leader, JoinedRaid, LeftRaid }

    private static Kind? Message(string text) =>
        text.EndsWith(" has joined the group.", StringComparison.Ordinal) ? Kind.Joined :
        text.EndsWith(" has left the group.", StringComparison.Ordinal) ? Kind.Left :
        text.EndsWith(" is now the leader of your group.", StringComparison.Ordinal) ? Kind.Leader :
        text.EndsWith(" joined the raid.", StringComparison.Ordinal) ? Kind.JoinedRaid :
        text.EndsWith(" has left the raid.", StringComparison.Ordinal) ? Kind.LeftRaid : null;

    // One cast of a group spell as its landings show it: when, the spell as they name it, its caster and the others it
    // reached (pets as their owners). Cast: which cast it was (a heal over time's ticks are all its cast's), for telling
    // two casts from one.
    internal sealed record Cluster(DateTime Time, string Spell, string Caster, string[] Members, int Cast);

    // A spell begun or ability used.
    internal readonly record struct CastLine(DateTime Time, string Actor, string Spell);

    // What a group spell's landing or heal tells: its spell, its caster when the logs show it, and the one it reached. Tick:
    // a heal over time's.
    internal sealed record Reach(DateTime Time, string Spell, string Caster, string Target, char Kind, bool Heal, bool Tick);

    // Whether a landing's spell ("A / B", a family or a base) is a cast's ("Talisman of the Tiger Rk. III").
    internal static bool SameSpell(string landing, string cast)
    {
        var family = SpellBook.Family(cast);
        var stem = SpellTable.Base(family);
        foreach (var name in landing.Split(" / ", StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            if (Names.Equals(name, cast) || Names.Equals(name, family) || Names.Equals(name, stem) ||
                Names.Equals(SpellTable.Base(SpellBook.Family(name)), stem)) return true;
        return false;
    }

    // SameSpell, remembered: a raid asks about the same few pairs many times.
    internal sealed class Matcher
    {
        private readonly Dictionary<string, bool> known = new(Names);

        public bool Same(string landing, string cast)
        {
            var key = landing + "\n" + cast;
            if (!known.TryGetValue(key, out var same)) known[key] = same = SameSpell(landing, cast);
            return same;
        }
    }

    // What the support spells say of a spell as a log names it, remembered.
    internal sealed class Lookup(SupportSpells spells)
    {
        private readonly Dictionary<string, SupportSource?> known = new(Names);

        public SupportSource? Find(string? spell)
        {
            if (string.IsNullOrEmpty(spell)) return null;
            if (!known.TryGetValue(spell, out var found)) known[spell] = found = spells.Find(spell);
            return found;
        }
    }

    // Every landing of a group spell (Effect events and the owners' own, Raid.OwnEffects) and every group heal or tick, in
    // time order.
    internal static List<Reach> Reaches(Raid raid, Lookup spells)
    {
        var reaches = new List<Reach>();
        foreach (var item in raid.Result.Events)
        {
            var e = item.Representative;
            string? spell = e.Kind switch
            {
                EventKind.Effect when e.Amount != 0 && e.Target.Length > 0 => e.Spell,
                EventKind.Heal when e.Target.Length > 0 && e.Actor.Length > 0 => Breakdowns.SpellOf(e),
                _ => null
            };
            if (spells.Find(spell) is not { Kind: SupportSpells.CasterGroup or SupportSpells.TargetGroup } group) continue;
            var heal = e.Kind == EventKind.Heal;
            reaches.Add(new(item.Time, spell!, e.Actor, e.Target, group.Kind, heal, heal && Breakdowns.HealKind(e) == Breakdowns.HealOverTime));
        }
        foreach (var own in raid.OwnEffects)
            if (own.Amount != 0 && spells.Find(own.Spell) is { Kind: SupportSpells.CasterGroup or SupportSpells.TargetGroup } group)
                reaches.Add(new(own.Time, own.Spell!, "", own.Character, group.Kind, false, false));
        return [.. reaches.OrderBy(r => r.Time)];
    }

    // Spells begun and abilities used, in time order.
    internal static List<CastLine> Casts(Raid raid) =>
        [.. raid.Result.Events.Where(i => i.Representative is { Kind: EventKind.Cast or EventKind.Ability, Spell.Length: > 0, Actor.Length: > 0 })
            .Select(i => new CastLine(i.Time, i.Representative.Actor, i.Representative.Spell!)).OrderBy(c => c.Time)];

    // The casts that reached everyone nearby: each caster's next group spell after their Tranquil Blessings or Mass Group
    // Buff, in time order.
    internal static List<CastLine> MassCasts(List<CastLine> casts, Lookup spells)
    {
        var armed = new Dictionary<string, DateTime>(Names);
        var mass = new List<CastLine>();
        foreach (var cast in casts)
        {
            var found = spells.Find(cast.Spell);
            if (found?.Kind == SupportSpells.Mass) armed[cast.Actor] = cast.Time;
            else if (SupportSpells.IsGroup(found) && armed.Remove(cast.Actor, out var at) && cast.Time - at <= MassWindow) mass.Add(cast);
        }
        return mass;
    }

    // The indexes of the casts from one time to another (casts in time order).
    internal static IEnumerable<int> Between(List<CastLine> casts, DateTime from, DateTime to)
    {
        int low = 0, high = casts.Count;
        while (low < high)
        {
            var middle = (low + high) / 2;
            if (casts[middle].Time < from) low = middle + 1;
            else high = middle;
        }
        for (var i = low; i < casts.Count && casts[i].Time <= to; i++) yield return i;
    }

    // known: Known's players; only they count toward a cast's reach.
    internal static List<Cluster> Clusters(Raid raid, SupportSpells spells, RaidSide side, Func<string, string?> owner,
        IReadOnlySet<string> known)
    {
        var lookup = new Lookup(spells);
        var casts = Casts(raid);
        var mass = MassCasts(casts, lookup);
        var same = new Matcher();
        // Casts already matched to an earlier landing: a cast lands once.
        var taken = new HashSet<int>();
        // Casts whose landings reached more than a group.
        var wide = new HashSet<int>();
        // A heal over time's ticks, and everyone each cast's reached: each tick reaches a few, so they wait for the last.
        var ticks = new List<Cluster>();
        var reached = new Dictionary<int, HashSet<string>>();
        // Landings and heals no cast line explains are each a cast of their own, numbered below zero.
        var unmatched = 0;
        // A spell's landings are taken together whoever cast them (they seldom name their caster); a healer's heals by healer.
        var open = new Dictionary<(string Spell, string Healer), (DateTime Start, List<Reach> Reaches)>();
        var clusters = new List<Cluster>();
        void Close((DateTime Start, List<Reach> Reaches) run)
        {
            var first = run.Reaches[0];
            var named = run.Reaches.Select(r => r.Caster).Where(c => c.Length > 0).Distinct(Names).ToArray();
            if (named.Length > 1) return;
            var caster = named.FirstOrDefault() ?? "";
            bool Mass(DateTime from, DateTime to) =>
                Between(mass, from, to).Any(i => Names.Equals(mass[i].Actor, caster) && same.Same(first.Spell, mass[i].Spell));
            int cast;
            if (!first.Heal)
            {
                // The casts that could have made these landings; two casters' could have made any of them.
                var candidates = Between(casts, run.Start - CastWindow, run.Start)
                    .Where(i => !taken.Contains(i) && same.Same(first.Spell, casts[i].Spell)).ToArray();
                var casters = candidates.Select(i => casts[i].Actor).Concat(named).Distinct(Names).ToArray();
                if (casters.Length > 1) return;
                taken.UnionWith(candidates);
                if (caster.Length == 0 && casters.Length == 1) caster = casters[0];
                cast = candidates.Length > 0 ? candidates[^1] : --unmatched;
            }
            else if (first.Tick)
            {
                // A heal over time ticks on whoever its cast reached: with two of its healer's casts of it running (on
                // two groups, maybe), or a mass one, whose tick this is can't be told.
                var window = TimeSpan.FromSeconds((lookup.Find(first.Spell)?.DurationSeconds ?? 0) + 6);
                var own = Between(casts, run.Start - window, run.Start)
                    .Where(i => Names.Equals(casts[i].Actor, caster) && same.Same(first.Spell, casts[i].Spell)).ToArray();
                if (own.Length != 1 || Mass(casts[own[0]].Time, casts[own[0]].Time)) return;
                cast = own[0];
            }
            else cast = --unmatched;
            // Its caster gets it too, whatever group they're in: even a Caster Group spell can reach another group (the logs
            // show some cast on another group's member). So the caster says nothing, and landings whose caster is unknown
            // may hold someone from another group.
            if (caster.Length == 0) return;
            var members = new HashSet<string>(Names);
            foreach (var reach in run.Reaches)
            {
                var who = side.Players.Contains(reach.Target) ? reach.Target : owner(reach.Target);
                if (who is not null && side.Players.Contains(who)) members.Add(who);
            }
            members.Remove(caster);
            if (first.Tick)
            {
                if (!reached.TryGetValue(cast, out var all)) reached[cast] = all = new(Names);
                all.UnionWith(members);
            }
            else if (members.Count(known.Contains) > GroupSize || Mass(run.Start - CastWindow, run.Start))
            {
                wide.Add(cast);
                return;
            }
            if (members.Count < 2) return;
            (first.Tick ? ticks : clusters).Add(new(run.Start, first.Spell, caster, [.. members.Order(Names)], cast));
        }
        foreach (var reach in Reaches(raid, lookup))
        {
            var key = (reach.Spell.ToUpperInvariant(), reach.Heal ? reach.Caster.ToUpperInvariant() : "");
            if (open.TryGetValue(key, out var run))
            {
                if (reach.Time - run.Start <= LandingWindow)
                {
                    run.Reaches.Add(reach);
                    continue;
                }
                Close(run);
            }
            open[key] = (reach.Time, [reach]);
        }
        foreach (var run in open.Values.OrderBy(r => r.Start)) Close(run);
        clusters.AddRange(ticks.Where(t => !wide.Contains(t.Cast) && reached[t.Cast].Count(known.Contains) <= GroupSize));
        return [.. clusters.OrderBy(c => c.Time)];
    }

    private sealed class Member
    {
        public int Group;
        public DateTime Since, Seen;
        public required string Source;
    }

    // A cast as a window takes it: the known players it reached since anything exact was said of them.
    private readonly record struct Shown(DateTime Time, string Caster, int Cast, string[] Members);

    // The groups one window's casts show: players casts put together, the pairs most casts did first, a group at most six,
    // and two groups taken as one only when two players or more of each were shown with the other's (one player shown with
    // both has moved from one to the other).
    private static List<HashSet<string>> Observed(List<Shown> shown)
    {
        static (string, string) Pair(string a, string b)
        {
            var (x, y) = (a.ToUpperInvariant(), b.ToUpperInvariant());
            return string.CompareOrdinal(x, y) < 0 ? (x, y) : (y, x);
        }
        var pairs = new Dictionary<(string, string), (HashSet<int> Casts, DateTime Last)>();
        var of = new Dictionary<string, HashSet<string>>(Names);
        foreach (var s in shown)
            for (var i = 0; i < s.Members.Length; i++)
            {
                if (!of.ContainsKey(s.Members[i])) of[s.Members[i]] = new(Names) { s.Members[i] };
                for (var j = i + 1; j < s.Members.Length; j++)
                {
                    var key = Pair(s.Members[i], s.Members[j]);
                    if (!pairs.TryGetValue(key, out var pair)) pair = ([], s.Time);
                    pair.Casts.Add(s.Cast);
                    pairs[key] = (pair.Casts, s.Time > pair.Last ? s.Time : pair.Last);
                }
            }
        bool Linked(string a, string b) => pairs.ContainsKey(Pair(a, b));
        foreach (var ((a, b), _) in pairs.OrderByDescending(p => p.Value.Casts.Count).ThenByDescending(p => p.Value.Last)
            .ThenBy(p => p.Key.Item1, StringComparer.Ordinal).ThenBy(p => p.Key.Item2, StringComparer.Ordinal))
        {
            var (x, y) = (of[a], of[b]);
            if (x == y || x.Count + y.Count > GroupSize) continue;
            if (x.Count >= 2 && y.Count >= 2 && (x.Count(p => y.Any(q => Linked(p, q))) < 2 || y.Count(q => x.Any(p => Linked(p, q))) < 2))
                continue;
            x.UnionWith(y);
            foreach (var p in y) of[p] = x;
        }
        return [.. of.Values.Distinct().Where(g => g.Count >= 2)];
    }

    // known: Known's players; only they and mercenaries take a group's places. ends: when each log's last line is.
    private sealed class State(DateTime start, IReadOnlySet<string> known, IReadOnlyDictionary<string, DateTime> ends)
    {
        private readonly Dictionary<string, Member> of = new(Names);
        private readonly Dictionary<int, HashSet<string>> groups = [];
        private readonly Dictionary<int, HashSet<string>> mercs = [];
        // When each player last left a group, the raid, or joined it: they were in no group since, as far as anyone knows.
        private readonly Dictionary<string, DateTime> free = new(Names);
        // A second after the last raid dump: it lists the whole raid, so whoever it didn't put in a group joined one then at
        // the earliest.
        private DateTime floor = start;
        // A move a cast showed, waiting for another cast to agree: whom it showed them with.
        private readonly Dictionary<string, (HashSet<string> Mates, DateTime First, int Cast)> pending = new(Names);
        // When a message or dump last said where each player was: casts before then say nothing more of them.
        private readonly Dictionary<string, DateTime> exact = new(Names);
        private readonly List<GroupStint> done = [];
        // Groups only their one member's own join shows: whoever casts show them with, they're with.
        private readonly HashSet<int> lone = [];
        // When a full group last had a place come free: a player first seen in it was in it since then at the earliest.
        private readonly Dictionary<int, DateTime> opened = [];
        public readonly List<(int Group, DateTime Time, int Number)> Numbers = [];
        private int next = 1;

        private int New()
        {
            groups[next] = new(Names);
            mercs[next] = new(Names);
            return next++;
        }

        private int Size(int group) => groups[group].Count(known.Contains) + mercs[group].Count;
        private bool Real(int group) => Size(group) >= 2;
        private bool Fits(int group, string player) => !known.Contains(player) || Size(group) < GroupSize;
        private DateTime Free(string player) => free.TryGetValue(player, out var at) && at > floor ? at : floor;

        private void Close(string player, DateTime at)
        {
            if (!of.Remove(player, out var m)) return;
            if (known.Contains(player) && Size(m.Group) >= GroupSize) opened[m.Group] = at;
            groups[m.Group].Remove(player);
            if (at > m.Since) done.Add(new(player, m.Group, m.Since, at, m.Source));
        }

        private void Put(string player, int group, DateTime at, string source, DateTime? seen = null)
        {
            pending.Remove(player);
            if (of.TryGetValue(player, out var m) && m.Group == group)
            {
                if ((seen ?? at) > m.Seen) m.Seen = seen ?? at;
                // Already there: a surer source starts a stint of its own.
                if (m.Source != Inferred || source == Inferred) return;
            }
            Close(player, at);
            of[player] = new() { Group = group, Since = at, Seen = seen ?? at, Source = source };
            groups[group].Add(player);
            if (Real(group)) lone.Remove(group);
            free.Remove(player);
        }

        private void Leave(string player, DateTime at)
        {
            pending.Remove(player);
            Close(player, at);
            free[player] = at;
        }

        // The group most of these players are in (a real group over a lone member's), else a new one.
        private int Majority(IEnumerable<string> players)
        {
            var found = players.Select(p => of.GetValueOrDefault(p)?.Group ?? 0).Where(g => g != 0)
                .GroupBy(g => g).OrderByDescending(g => Real(g.Key)).ThenByDescending(g => g.Count()).ThenByDescending(g => Size(g.Key))
                .ThenBy(g => g.Key).Select(g => g.Key).FirstOrDefault();
            return found > 0 ? found : New();
        }

        // A lone member (their own join is all the logs show of their group) is in this group: since they joined.
        private void Relabel(Member m, string player, int group, DateTime at)
        {
            groups[m.Group].Remove(player);
            m.Group = group;
            m.Seen = at;
            groups[group].Add(player);
            pending.Remove(player);
        }

        public void Dump(PlacedDump dump)
        {
            var taken = new HashSet<int>();
            var listed = new HashSet<string>(Names);
            foreach (var number in dump.Dump.Rows.Where(r => r.Group > 0).GroupBy(r => r.Group).OrderByDescending(g => g.Count()).ThenBy(g => g.Key))
            {
                // The label most of its raiders already have, so a group keeps its label from dump to dump.
                var label = number.Select(r => of.GetValueOrDefault(r.Name)?.Group ?? 0).Where(g => g != 0 && !taken.Contains(g))
                    .GroupBy(g => g).OrderByDescending(g => g.Count()).ThenBy(g => g.Key).Select(g => g.Key).FirstOrDefault();
                if (label == 0) label = New();
                taken.Add(label);
                Numbers.Add((label, dump.Time, number.Key));
                foreach (var row in number)
                {
                    listed.Add(row.Name);
                    // Nothing earlier placed them: in this group since they were last free, as an estimate.
                    if (!of.ContainsKey(row.Name) && Free(row.Name) < dump.Time)
                        done.Add(new(row.Name, label, Free(row.Name), dump.Time, Inferred));
                    Put(row.Name, label, dump.Time, FromDump);
                }
            }
            foreach (var player in of.Keys.Where(p => !listed.Contains(p)).ToArray()) Leave(player, dump.Time);
            // Its ungrouped raiders, and whoever it doesn't list (not in the raid then), were in no group at that moment;
            // casts before it say nothing more of anyone.
            floor = dump.Time.AddSeconds(1);
            foreach (var player in known) exact[player] = dump.Time;
        }

        public void Message(Kind kind, string actor, string[] witnesses, DateTime at)
        {
            var others = witnesses.Where(w => !Names.Equals(w, actor)).ToArray();
            // A group joins a raid as one, so joining says nothing of a player's group: the casts before still count.
            if (kind == Kind.JoinedRaid)
            {
                if (!of.ContainsKey(actor)) free[actor] = at;
                return;
            }
            if (!actor.StartsWith("a hired ", StringComparison.OrdinalIgnoreCase)) exact[actor] = at;
            if (kind == Kind.LeftRaid)
            {
                Leave(actor, at);
                return;
            }
            foreach (var w in others) exact[w] = at;
            // Whoever else saw it is in the group it's about.
            var group = others.Length > 0 ? Majority(others) : 0;
            foreach (var w in others) Put(w, group, at, FromMessages);
            if (actor.StartsWith("a hired ", StringComparison.OrdinalIgnoreCase))
            {
                if (group == 0) return;
                if (kind == Kind.Left)
                {
                    if (Size(group) >= GroupSize) opened[group] = at;
                    mercs[group].Remove(actor);
                }
                else mercs[group].Add(actor);
                if (Real(group)) lone.Remove(group);
                return;
            }
            if (kind == Kind.Left) Leave(actor, at);
            else if (group != 0) Put(actor, group, at, FromMessages);
            // Only the joiner saw it: a group of theirs no other log shows yet.
            else if (kind == Kind.Joined || !of.ContainsKey(actor))
            {
                var alone = New();
                lone.Add(alone);
                Put(actor, alone, at, FromMessages);
            }
        }

        // One window's casts: the groups they show (Observed), each taking the label most of its players have (the groups
        // showing most of a label first), the rest new labels.
        public void Window(IReadOnlyList<Cluster> clusters)
        {
            var shown = new List<Shown>();
            foreach (var c in clusters)
            {
                var members = c.Members.Where(p => known.Contains(p) && c.Time >= exact.GetValueOrDefault(p, DateTime.MinValue)).ToArray();
                if (members.Length >= 2) shown.Add(new(c.Time, c.Caster, c.Cast, members));
            }
            var observed = Observed(shown);
            // A member's label, for telling which group a window shows: none for a lone member's.
            int LabelOf(string p) => of.GetValueOrDefault(p) is { } m && !(lone.Contains(m.Group) && !Real(m.Group)) ? m.Group : 0;
            // A label is a group's when it's two or more of its players', or all of those in a group's: players of two groups
            // a label each are a new group, as far as anyone can tell.
            var candidates = observed.SelectMany((o, i) =>
                {
                    var labels = o.Select(LabelOf).Where(g => g != 0).ToArray();
                    return labels.GroupBy(g => g).Where(g => g.Count() >= 2 || g.Count() == labels.Length)
                        .Select(g => (Observed: i, Group: g.Key, Count: g.Count(), Share: (double)g.Count() / groups[g.Key].Count));
                })
                .OrderByDescending(c => c.Count).ThenByDescending(c => c.Share).ThenBy(c => c.Group).ThenBy(c => c.Observed);
            var label = new int[observed.Count];
            var order = new List<int>();
            var used = new HashSet<int>();
            foreach (var c in candidates)
                if (label[c.Observed] == 0 && used.Add(c.Group))
                {
                    label[c.Observed] = c.Group;
                    order.Add(c.Observed);
                }
            // A group shown in parts: a part of only its members (and players in none) that fits with them is still it.
            for (var i = 0; i < observed.Count; i++)
            {
                if (label[i] != 0) continue;
                var labels = observed[i].Select(LabelOf).Where(g => g != 0).Distinct().ToArray();
                if (labels.Length == 1 && groups[labels[0]].Union(observed[i], Names).Count(known.Contains) + mercs[labels[0]].Count <= GroupSize)
                {
                    label[i] = labels[0];
                    order.Add(i);
                }
            }
            order.AddRange(Enumerable.Range(0, observed.Count).Where(i => label[i] == 0));
            foreach (var i in order) Join(observed[i], label[i], shown);
        }

        // Players a window's casts showed together, in a group (0: a new one). Whoever casts showed with its members twice
        // moves in (once, and again in a later window), whoever was in no group is in it since they were last free, and a
        // full group's member seen longest ago makes room. A group a log owner's messages show every change of keeps its
        // members, and takes in only those who can have been in it before the messages began.
        private void Join(HashSet<string> together, int group, List<Shown> shown)
        {
            var anchors = group == 0 ? [] : together.Where(p => of.GetValueOrDefault(p)?.Group == group).ToHashSet(Names);
            foreach (var player in together.Order(Names))
            {
                var with = shown.Where(s => s.Members.Contains(player, Names) &&
                    s.Members.Any(q => !Names.Equals(q, player) && (anchors.Count > 0 ? anchors.Contains(q) : together.Contains(q)))).ToArray();
                if (with.Length == 0) continue;
                var (first, last) = (with.Min(s => s.Time), with.Max(s => s.Time));
                var m = of.GetValueOrDefault(player);
                if (m is not null && m.Group == group)
                {
                    if (last > m.Seen) m.Seen = last;
                    pending.Remove(player);
                    continue;
                }
                if (m is not null && lone.Contains(m.Group) && !Real(m.Group))
                {
                    if (group == 0) group = New();
                    else if (Witnessed(group, first) is not null) continue;
                    if (!Room(group, player, m.Since, together) && !Room(group, player, first, together)) continue;
                    Relabel(m, player, group, last);
                    continue;
                }
                if (m is not null && Locked(m, first)) continue;
                DateTime since;
                if (m is null) since = Free(player);
                else if (with.Select(s => s.Cast).Distinct().Count() >= 2) since = first;
                else if (pending.TryGetValue(player, out var move) && together.Overlaps(move.Mates) && move.Cast != with[0].Cast &&
                    last - move.First <= MoveWindow) since = move.First;
                else
                {
                    pending[player] = ([.. together.Where(p => !Names.Equals(p, player))], first, with[0].Cast);
                    continue;
                }
                if (group == 0) group = New();
                if (!Room(group, player, m is null ? first : since, together)) continue;
                if (m is null && opened.TryGetValue(group, out var room) && room > since) since = room;
                // Whoever joined since its messages began would show in them: a player shown in it was in it by then.
                if (Witnessed(group, first) is { } watched && since > watched)
                {
                    if (m is null || m.Since >= watched) continue;
                    since = watched;
                }
                Put(player, group, since, Inferred, last);
            }
            // A cast's caster, if taken to be in the group it reached, did nothing to say otherwise.
            if (group == 0) return;
            foreach (var s in shown.Where(s => s.Members.Any(together.Contains)))
                if (of.GetValueOrDefault(s.Caster) is { } caster && caster.Group == group && s.Time > caster.Seen) caster.Seen = s.Time;
        }

        // Room in a group for a player shown in it at a time: if full, its known member seen longest ago, not since and not
        // shown with it now, leaves then.
        private bool Room(int group, string player, DateTime at, HashSet<string> together)
        {
            if (Fits(group, player)) return true;
            var stale = groups[group].Where(p => known.Contains(p) && !together.Contains(p) && !Locked(of[p], at) && of[p].Seen < at)
                .MinBy(p => of[p].Seen);
            if (stale is null) return false;
            Leave(stale, at);
            return Fits(group, player);
        }

        // Since when a log owner's own group messages show every change of a group, if they do at a time: an owner a message
        // or dump put in it, whose log runs on till then.
        private DateTime? Witnessed(int group, DateTime at) =>
            groups[group].Where(p => of[p].Source != Inferred && ends.TryGetValue(p, out var end) && end >= at)
                .Select(p => (DateTime?)of[p].Since).Min();

        // Whether casts can't move a member at a time: an owner's messages would show them leaving.
        private bool Locked(Member m, DateTime at) => Witnessed(m.Group, at) <= at;

        public List<GroupStint> Finish(DateTime end)
        {
            foreach (var player in of.Keys.ToArray()) Close(player, end > of[player].Since ? end : of[player].Since.AddSeconds(1));
            return [.. done.OrderBy(s => s.Start).ThenBy(s => s.Player, Names)];
        }
    }
}
