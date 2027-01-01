namespace Forge;

// A stretch of a player's group membership. Group is a label, the same for a group all night however it's numbered or
// changes (GroupTimeline.Number says what a raid dump called it). Source: RaidGroups.FromDump, FromMessages or Inferred.
public sealed record GroupStint(string Player, int Group, DateTime Start, DateTime End, string Source);

// Who was in which group over the raid (RaidGroups.Build).
public sealed class GroupTimeline(IReadOnlyList<GroupStint> stints, IReadOnlyList<(int Group, DateTime Time, int Number)> numbers,
    IReadOnlyDictionary<string, string> classes, IReadOnlyList<PlacedDump> dumps)
{
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;
    private readonly ILookup<string, GroupStint> byPlayer = stints.ToLookup(s => s.Player, Names);

    public IReadOnlyList<GroupStint> Stints => stints;
    // The classes raid dumps give (the latest dump's), by name.
    public IReadOnlyDictionary<string, string> Classes => classes;
    public IReadOnlyList<PlacedDump> Dumps => dumps;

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
// - Group spells landing together: a group buff or song, group heal or heal over time reaches its target's group (Target
//   Group spells; the caster gets it too, wherever they are) or its caster's (Caster Group), so the players one cast
//   reached at once were in one group ("inferred from group buffs", an estimate). A cast reaching more than six players,
//   or its caster's next group spell after Tranquil Blessings or Mass Group Buff, reached everyone nearby and says
//   nothing; nor do landings two casters' casts could have made. Pets count as their owners.
// Groups change through the night, so each player's membership is a run of stints. Only what's seen counts: a member out
// of range, dead or zoned gets no buff, so a missed landing says nothing. A membership ends only when a message, a dump or
// the player leaving the raid says so, or when two casts in a row show them in another group (moved back to the first).
// A group holds six, mercenaries included: a player two casts show in a full group pushes out the member seen least
// recently. Players first seen in a group are taken to have been in it since the raid began, or since they joined the raid
// or left their last group.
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
        var facts = new List<(DateTime Time, int Order, Action Apply)>();
        var state = new State(raid.Start);
        foreach (var dump in used) facts.Add((dump.Time, 1, () => state.Dump(dump)));
        foreach (var item in raid.Result.Events)
        {
            var e = item.Representative;
            if (e.Kind != EventKind.Identity || e.Actor.Length == 0 || Message(e.Text) is not { } kind) continue;
            var witnesses = item.Witnesses.Select(w => w.Character).Distinct(Names).ToArray();
            facts.Add((item.Time, 0, () => state.Message(kind, e.Actor, witnesses, item.Time)));
        }
        foreach (var cluster in Clusters(raid, spells, side, owner))
            facts.Add((cluster.Time, 2, () => state.Cluster(cluster.Members, cluster.Time)));
        foreach (var (_, _, apply) in facts.OrderBy(f => f.Time).ThenBy(f => f.Order)) apply();
        var classes = new Dictionary<string, string>(Names);
        foreach (var dump in used)
            foreach (var row in dump.Dump.Rows) classes[row.Name] = row.Class;
        return new(state.Finish(raid.End), state.Numbers, classes, dumps);
    }

    private enum Kind { Joined, Left, Leader, JoinedRaid, LeftRaid }

    private static Kind? Message(string text) =>
        text.EndsWith(" has joined the group.", StringComparison.Ordinal) ? Kind.Joined :
        text.EndsWith(" has left the group.", StringComparison.Ordinal) ? Kind.Left :
        text.EndsWith(" is now the leader of your group.", StringComparison.Ordinal) ? Kind.Leader :
        text.EndsWith(" joined the raid.", StringComparison.Ordinal) ? Kind.JoinedRaid :
        text.EndsWith(" has left the raid.", StringComparison.Ordinal) ? Kind.LeftRaid : null;

    // One cast of a group spell as its landings show it: when, the spell as they name it, its caster when known ("" if
    // not) and the players it reached (pets as their owners; a Target Group spell's caster left out).
    internal sealed record Cluster(DateTime Time, string Spell, string Caster, string[] Members);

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

    internal static List<Cluster> Clusters(Raid raid, SupportSpells spells, RaidSide side, Func<string, string?> owner)
    {
        var lookup = new Lookup(spells);
        var casts = Casts(raid);
        var mass = MassCasts(casts, lookup);
        var same = new Matcher();
        // Casts already matched to an earlier landing: a cast lands once.
        var taken = new HashSet<int>();
        // A spell's landings are taken together whoever cast them (they seldom name their caster); a healer's heals by healer.
        var open = new Dictionary<(string Spell, string Healer), (DateTime Start, List<Reach> Reaches)>();
        var clusters = new List<Cluster>();
        void Close((DateTime Start, List<Reach> Reaches) run)
        {
            var first = run.Reaches[0];
            var named = run.Reaches.Select(r => r.Caster).Where(c => c.Length > 0).Distinct(Names).ToArray();
            if (named.Length > 1) return;
            var caster = named.FirstOrDefault() ?? "";
            if (!first.Heal)
            {
                // The casts that could have made these landings; two casters' could have made any of them.
                var candidates = Between(casts, run.Start - CastWindow, run.Start)
                    .Where(i => !taken.Contains(i) && same.Same(first.Spell, casts[i].Spell)).ToArray();
                var casters = candidates.Select(i => casts[i].Actor).Concat(named).Distinct(Names).ToArray();
                if (casters.Length > 1) return;
                taken.UnionWith(candidates);
                if (caster.Length == 0 && casters.Length == 1) caster = casters[0];
            }
            else if (first.Tick && first.Kind == SupportSpells.TargetGroup &&
                     Between(casts, run.Start - TimeSpan.FromSeconds((lookup.Find(first.Spell)?.DurationSeconds ?? 0) + 6), run.Start)
                         .Count(i => Names.Equals(casts[i].Actor, caster) && same.Same(first.Spell, casts[i].Spell)) > 1)
                return; // Its healer put it on more than one group: whose tick this is can't be told.
            if (Between(mass, run.Start - CastWindow, run.Start)
                .Any(i => (caster.Length == 0 || Names.Equals(mass[i].Actor, caster)) && same.Same(first.Spell, mass[i].Spell)))
                return;
            var members = new HashSet<string>(Names);
            foreach (var reach in run.Reaches)
            {
                var who = side.Players.Contains(reach.Target) ? reach.Target : owner(reach.Target);
                if (who is not null && side.Players.Contains(who)) members.Add(who);
            }
            // A Target Group spell's caster gets it too, in whatever group they're in.
            if (first.Kind == SupportSpells.TargetGroup) members.Remove(caster);
            else if (named.Length == 1 && side.Players.Contains(caster)) members.Add(caster);
            if (members.Count is >= 2 and <= GroupSize) clusters.Add(new(run.Start, first.Spell, caster, [.. members.Order(Names)]));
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
        return [.. clusters.OrderBy(c => c.Time)];
    }

    private sealed class Member
    {
        public int Group;
        public DateTime Since, Seen;
        public required string Source;
    }

    private sealed class State(DateTime start)
    {
        private readonly Dictionary<string, Member> of = new(Names);
        private readonly Dictionary<int, HashSet<string>> groups = [];
        private readonly Dictionary<int, HashSet<string>> mercs = [];
        // When each player last left a group, the raid, or joined it: they were in no group since, as far as anyone knows.
        private readonly Dictionary<string, DateTime> free = new(Names);
        // A move a cast showed, waiting for a second to agree.
        private readonly Dictionary<string, (int Group, DateTime First)> pending = new(Names);
        private readonly List<GroupStint> done = [];
        // Groups only their one member's own join shows: whoever casts show them with, they're with.
        private readonly HashSet<int> lone = [];
        public readonly List<(int Group, DateTime Time, int Number)> Numbers = [];
        private int next = 1;

        private int New()
        {
            groups[next] = new(Names);
            mercs[next] = new(Names);
            return next++;
        }

        private int Size(int group) => groups[group].Count + mercs[group].Count;
        private bool Real(int group) => Size(group) >= 2;
        private DateTime Free(string player) => free.GetValueOrDefault(player, start);

        private void Close(string player, DateTime at)
        {
            if (!of.Remove(player, out var m)) return;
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
            foreach (var row in dump.Dump.Rows.Where(r => r.Group == 0)) free[row.Name] = dump.Time;
        }

        public void Message(Kind kind, string actor, string[] witnesses, DateTime at)
        {
            var others = witnesses.Where(w => !Names.Equals(w, actor)).ToArray();
            if (kind == Kind.LeftRaid)
            {
                Leave(actor, at);
                return;
            }
            if (kind == Kind.JoinedRaid)
            {
                if (!of.ContainsKey(actor)) free[actor] = at;
                return;
            }
            // Whoever else saw it is in the group it's about.
            var group = others.Length > 0 ? Majority(others) : 0;
            foreach (var w in others) Put(w, group, at, FromMessages);
            if (actor.StartsWith("a hired ", StringComparison.OrdinalIgnoreCase))
            {
                if (group == 0) return;
                if (kind == Kind.Left) mercs[group].Remove(actor);
                else mercs[group].Add(actor);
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

        public void Cluster(string[] members, DateTime at)
        {
            var group = Majority(members);
            foreach (var player in members)
            {
                var m = of.GetValueOrDefault(player);
                if (m?.Group == group)
                {
                    m.Seen = at;
                    pending.Remove(player);
                    continue;
                }
                if (m is not null && lone.Contains(m.Group) && !Real(m.Group) && Size(group) < GroupSize)
                {
                    // A lone member (their own join is all the logs show of their group) is in this one: since they joined.
                    groups[m.Group].Remove(player);
                    m.Group = group;
                    m.Seen = at;
                    m.Source = Inferred;
                    groups[group].Add(player);
                    pending.Remove(player);
                    continue;
                }
                if (m is null && Size(group) < GroupSize)
                {
                    Put(player, group, Free(player), Inferred, at);
                    continue;
                }
                // A move, or a place in a full group, waits for a second cast to agree.
                if (!pending.TryGetValue(player, out var move) || move.Group != group || at - move.First > MoveWindow)
                {
                    pending[player] = (group, at);
                    continue;
                }
                var since = m is null ? Free(player) : move.First;
                if (Size(group) >= GroupSize)
                {
                    var stale = groups[group].Where(p => !members.Contains(p, Names)).MinBy(p => of[p].Seen);
                    if (stale is null) continue;
                    var left = of[stale].Seen > move.First ? of[stale].Seen : move.First;
                    Leave(stale, left);
                    if (since < left) since = left;
                }
                Put(player, group, since, Inferred, at);
            }
        }

        public List<GroupStint> Finish(DateTime end)
        {
            foreach (var player in of.Keys.ToArray()) Close(player, end > of[player].Since ? end : of[player].Since.AddSeconds(1));
            return [.. done.OrderBy(s => s.Start).ThenBy(s => s.Player, Names)];
        }
    }
}
