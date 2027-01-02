using System.Globalization;

namespace Forge;

// One boss the raid fought: a named NPC (not "a dragon", nobody's pet, nobody in the raid) it fought for a while in one of
// the game's raids, or, for a raid the game names that it fought with no such boss found in it, the raid itself (Name is
// then the raid's name). A named NPC fought anywhere else is named trash, not a boss: its loot is trash's.
// Attempts counts its attempts: pulls up to a wipe (RaidFight.Wipe) or a reset, so a boss that left and came back, or a
// raid that zoned out and back, is still on one attempt; Killed is when it died, if it did. Zone is where the logs that
// saw the fight were, by the zone lines the clips keep; null when no log says. Raid is the game's raid it was part of
// (RaidNames), by its zone being that raid's instance (else a raid task or the boss: Places.RaidOf); never null in what
// RaidEncounters.Find returns.
public sealed record RaidEncounter(string Name, string? Zone, DateTime Start, DateTime End, int Attempts, DateTime? Killed,
    int Events)
{
    public string? Raid { get; init; }
    // Its pulls in order, each an activity period of Analysis.Periods, with the attempt it was part of; only the last can
    // be a kill.
    public IReadOnlyList<RaidPull> Pulls { get; init; } = [];
}

// One pull at a boss: the activity period (Analysis.Periods) it was fought in, its attempt (1 for the first), and when the
// boss died, if it did. Ended: how its attempt ended, on the attempt's last pull.
public sealed record RaidPull(DateTime Start, DateTime End, int Attempt, DateTime? Killed)
{
    public RaidOutcome? Ended { get; init; }
}

// How an attempt ended: the boss died; the raid wiped (RaidFight.Wipe); the raid's event reset (a reset line the logs saw,
// RaidResets); or it was the last. Zoning never ends one: a port to the bind point can be a shortcut.
public enum RaidOutcome { Killed, Wipe, Reset, Stopped }

// One activity period (Analysis.Periods; Index is its place there) as the raid lived it: where (the zone the logs that saw
// it were in and the game's raid it was part of, by the zone, as for an encounter), how many players took
// part (dealt, took or healed damage) and how many of them died in it or just after, the named NPCs that died, and
// whether the raid wiped: at least WipeShare of its players died while its leading target lived (a kill always wins).
public sealed record RaidFight(int Index, Period Period, string? Zone, string? Raid, int Players, int Died,
    IReadOnlyList<RaidKill> Kills, bool Wipe)
{
    // Its leading target died in it.
    public bool TargetKilled => Kills.Any(k => string.Equals(k.Name, Period.Target, StringComparison.OrdinalIgnoreCase));
    // Everyone not the raid's that its players or pets damaged in it.
    public IReadOnlySet<string> Fought { get; init; } = new HashSet<string>();
}

// A raid instance the raid fought in (fights RaidFight.Raid places in one of the game's raids): everything fought there,
// in attempts. Zone: where most of its fights were.
public sealed record RaidInstance(string Raid, string? Zone, IReadOnlyList<RaidAttempt> Attempts);

// Fights: indexes into Analysis.Periods, in order. Killed: the named NPCs that died in it, the bosses first.
public sealed record RaidAttempt(IReadOnlyList<int> Fights, RaidOutcome Outcome, IReadOnlyList<string> Killed)
{
    // When the event reset, for an attempt that ended in one.
    public DateTime? Reset { get; init; }
}

public sealed record RaidKill(string Name, DateTime Time);

// The raid's side of a fight: its players and their pets. Players are the logs, everyone joining or leaving the raid,
// targeted as a player or winning loot, and anyone by a player's name (one word) a player or a player's pet healed for more
// than a few hit points (a raider a boss mind-controlled is still a raider). Pets named a player their leader, or reported
// to one what they attack (Raid.PetOwners: "Fennix told you, 'Attacking a gnoll Master.'"), or are named after one
// ("Orlen`s warder"), or are called a pet, warder, ward or familiar ("Xyrin`s pet"); "Miragul`s Broken Body" is no one's
// pet but a named NPC. A charmed mob names its leader and reports too, so a claim counts only for a summoned pet's name (one
// word, or "Orlen`s warder"), never for "a gnoll", a name a charm landed on or wore off (CharmSpells), or one a raider
// other than its leader hit (a charm that broke, or mobs of that name) unless a boss had mind-controlled that raider; and
// whoever claimed is never a player.
public sealed class RaidSide
{
    private static readonly string[] PetWords = ["pet", "warder", "ward", "familiar"];
    // A few hit points prove nothing: some nukes "heal" an NPC they hit for 2 or 3 (Kron's Maelstrom, Wildmana Barrage).
    internal const long MinHeal = 10;
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;
    private readonly HashSet<string> players = new(Names);
    private readonly HashSet<string> pets = new(Names);

    public IReadOnlySet<string> Players => players;

    public bool Ours(string name) => players.Contains(name) || Pet(name);

    public bool Pet(string name)
    {
        if (pets.Contains(name)) return true;
        var at = name.IndexOf("`s ", StringComparison.Ordinal);
        if (at < 0) at = name.IndexOf("'s ", StringComparison.Ordinal);
        if (at <= 0) return false;
        var what = name[(at + 3)..];
        return players.Contains(name[..at]) || PetWords.Contains(what[(what.LastIndexOf(' ') + 1)..], Names);
    }

    // A named NPC: not "a dragon" or "an ogre", and not the raid's.
    public bool Named(string name) =>
        name.Length > 0 && char.IsUpper(name[0]) && !name.StartsWith("a ", StringComparison.OrdinalIgnoreCase) &&
        !name.StartsWith("an ", StringComparison.OrdinalIgnoreCase) && !Ours(name);

    public static RaidSide Of(Raid raid) => Of(raid, CharmSpells.Game);

    internal static RaidSide Of(Raid raid, CharmSpells charms)
    {
        var known = new HashSet<string>(raid.Result.Alignments.Select(a => a.Character), Names);
        var claims = new List<(string Pet, string Leader)>();
        var healed = new Dictionary<string, HashSet<string>>(Names);
        foreach (var row in raid.Result.Events)
        {
            var e = row.Representative;
            if (e.Kind == EventKind.Identity && e.Actor.Length > 0 &&
                (e.Text.EndsWith(" joined the raid.", StringComparison.Ordinal) ||
                 e.Text.EndsWith(" has left the raid.", StringComparison.Ordinal)))
                known.Add(e.Actor);
            else if (e.Kind == EventKind.Identity && e.Text.StartsWith("Targeted (Player): ", StringComparison.Ordinal))
                known.Add(e.Target);
            else if (e.Kind == EventKind.Identity && e.Actor.Length > 0 &&
                     e.Text.Contains(" says, 'My leader is ", StringComparison.Ordinal))
                claims.Add((e.Actor, e.Target));
            else if (e.Loot is { Action: not LootAction.Defeated } loot) known.Add(loot.Player);
            else if (e.Kind == EventKind.Heal && e.Amount >= MinHeal && e.Actor.Length > 0 && e.Target.Length > 0 &&
                     !Names.Equals(e.Actor, e.Target))
            {
                if (!healed.TryGetValue(e.Actor, out var targets)) healed[e.Actor] = targets = new(Names);
                targets.Add(e.Target);
            }
        }
        claims.AddRange(raid.PetOwners.Select(report => (report.Pet, report.Owner)));
        // Only pets, summoned or charmed, say these.
        var claimants = claims.Select(c => c.Pet).ToHashSet(Names);
        claims.RemoveAll(c => known.Contains(c.Pet) || !Summoned(c.Pet, c.Leader));
        var rejected = new HashSet<string>(Names);
        if (claims.Count == 0) return Build(known, claims, healed, claimants, rejected);
        var (charmed, hitBy) = Watch(raid, claims.Select(c => c.Pet).ToHashSet(Names), charms);
        rejected.UnionWith(charmed);
        // Its leader hits it too, with spells trading its hit points for theirs ("Cerindar hit Fluffy for 2419 points of
        // unresistable damage by Spectral Symbiosis Rk. II.").
        var leaders = claims.ToLookup(c => c.Pet, c => c.Leader, Names);
        HashSet<string>? controlled = null;
        while (true)
        {
            var side = Build(known, claims, healed, claimants, rejected);
            var hit = leaders.Where(pet => !rejected.Contains(pet.Key) && hitBy.ContainsKey(pet.Key))
                .Select(pet => (Pet: pet.Key, By: hitBy[pet.Key].Where(a => side.players.Contains(a) && !pet.Contains(a, Names)).ToList()))
                .Where(p => p.By.Count > 0).ToList();
            if (hit.Count == 0) return side;
            // Rejecting a pet only shrinks the raid, so these are all the raiders that will ever count.
            controlled ??= Controlled(raid, hit.SelectMany(p => p.By).ToHashSet(Names), side, charms);
            var struck = hit.Where(p => p.By.Any(a => !controlled.Contains(a))).Select(p => p.Pet).ToList();
            if (struck.Count == 0) return side;
            rejected.UnionWith(struck);
        }
    }

    // The side from what the logs say, without the rejected claims: pets are claimed by a player, and whoever the raid's
    // side healed is on it too, and so is whoever they healed, and the pets of any of them.
    private static RaidSide Build(HashSet<string> known, List<(string Pet, string Leader)> claims,
        Dictionary<string, HashSet<string>> healed, HashSet<string> claimants, HashSet<string> rejected)
    {
        var side = new RaidSide();
        side.players.UnionWith(known);
        for (var changed = true; changed;)
        {
            changed = false;
            foreach (var (pet, leader) in claims)
                if (!rejected.Contains(pet) && side.players.Contains(leader)) changed |= side.pets.Add(pet);
            foreach (var (healer, targets) in healed)
            {
                if (!side.Ours(healer)) continue;
                foreach (var target in targets)
                    if (!side.Ours(target) && RaidRoster.Character(target) && !claimants.Contains(target))
                        changed |= side.players.Add(target);
            }
        }
        return side;
    }

    // A name a summoned pet can have: one word ("Fennix"), or its leader's or a pet word's ("Orlen`s warder", "Xyrin`s
    // pet"); not a mob's ("a gnoll", "Tunare`s Shrieker").
    private static bool Summoned(string name, string leader)
    {
        if (RaidRoster.Character(name)) return true;
        var at = name.IndexOf("`s ", StringComparison.Ordinal);
        if (at < 0) at = name.IndexOf("'s ", StringComparison.Ordinal);
        if (at <= 0 || !RaidRoster.Character(name[..at])) return false;
        var what = name[(at + 3)..];
        return Names.Equals(name[..at], leader) || PetWords.Contains(what[(what.LastIndexOf(' ') + 1)..], Names);
    }

    // Which of the claimed names a charm landed on or wore off, and who hit each.
    private static (HashSet<string> Charmed, Dictionary<string, HashSet<string>> HitBy) Watch(Raid raid,
        HashSet<string> claimed, CharmSpells charms)
    {
        var charmed = new HashSet<string>(Names);
        var hitBy = new Dictionary<string, HashSet<string>>(Names);
        foreach (var row in raid.Result.Events)
        {
            var e = row.Representative;
            if (e.Target.Length == 0 || !claimed.Contains(e.Target)) continue;
            if (e.Kind == EventKind.Damage && e.Actor.Length > 0)
            {
                if (!hitBy.TryGetValue(e.Target, out var by)) hitBy[e.Target] = by = new(Names);
                by.Add(e.Actor);
            }
            else if (Charmed(row, charms)) charmed.Add(e.Target);
        }
        // The caster's "Your Allure spell has worn off of Grimfeather.", only in their own log.
        foreach (var own in raid.OwnEffects)
            if (own is { Amount: 0, Target.Length: > 0 } && claimed.Contains(own.Target) && charms.IsCharm(own.Spell))
                charmed.Add(own.Target);
        return (charmed, hitBy);
    }

    // Which of these raiders something mind-controlled: a charm landed on them, or they fought another raider.
    private static HashSet<string> Controlled(Raid raid, HashSet<string> raiders, RaidSide side, CharmSpells charms)
    {
        var controlled = new HashSet<string>(Names);
        foreach (var row in raid.Result.Events)
        {
            var e = row.Representative;
            if (e.Kind == EventKind.Damage && e.Actor.Length > 0 && e.Target.Length > 0 && !Names.Equals(e.Actor, e.Target))
            {
                if (raiders.Contains(e.Actor) && side.players.Contains(e.Target)) controlled.Add(e.Actor);
                if (raiders.Contains(e.Target) && side.players.Contains(e.Actor)) controlled.Add(e.Target);
            }
            else if (e.Target.Length > 0 && raiders.Contains(e.Target) && Charmed(row, charms)) controlled.Add(e.Target);
        }
        return controlled;
    }

    // A charm landing on the event's target: the message others see is mostly a charm's (" has been charmed."), or a log
    // saw its caster begin casting a charm just before (SpellMessages.AttributeCasters). A spell named from its message
    // alone says no more than the message: "'s form shimmers." is only a mob's Deception, which charms no one, unlike the
    // raiders' spells of that name.
    private static bool Charmed(UnionEvent row, CharmSpells charms)
    {
        var e = row.Representative;
        return e.Kind == EventKind.Effect && e.Amount == 1 && e.Text.Length > e.Target.Length &&
               e.Text.StartsWith(e.Target, StringComparison.OrdinalIgnoreCase) &&
               (charms.IsCharmMessage(e.Text[e.Target.Length..].TrimEnd()) ||
                row.Witnesses.Any(w => w.Event.Actor.Length > 0 && charms.IsCharm(w.Event.Spell)));
    }
}

// The bosses a raid fought, read from the merged combat (Analysis.Periods) and the logs' zone lines, so it finds them on any
// server and expansion without a list of bosses; RaidNames names the raid they were part of, and a named NPC in none of
// the game's raids is trash. Several bosses a night, in several zones, are several encounters; pulling the same boss again
// after a wipe is another attempt at the same one, and pulling it again after it died starts another.
public static class RaidEncounters
{
    // A shorter pull that neither killed it nor wiped is a stray hit or a body pull, not part of an attempt.
    public static readonly TimeSpan MinAttempt = TimeSpan.FromMinutes(1);
    // A boss the raid never killed counts only once one pull lasted this long.
    public static readonly TimeSpan MinUnkilled = TimeSpan.FromMinutes(2);
    // A fight is a wipe when at least this share of the players in it died (with its leading target alive), and at least
    // MinWipe of them: a puller dying alone isn't one. On the nights measured, wipes lost 70% to all of the raid, and fights
    // the raid went on from (a boss that left and came back, a raid ported ahead) at most 41%.
    public const double WipeShare = 0.6;
    public const int MinWipe = 3;
    // Deaths can be logged a little after a fight's last hit.
    private static readonly TimeSpan DeathGrace = TimeSpan.FromSeconds(30);
    // Where a pull it survived was fought: a little after it began, before anyone who died released to their bind point.
    private static readonly TimeSpan ZoneProbe = TimeSpan.FromSeconds(30);
    // The longest raid page name the server takes.
    public const int MaxTitle = 80;

    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    public static RaidEncounter[] Find(Analysis view) => Read(view).Encounters;

    public static RaidFight[] Fights(Analysis view) => Read(view).Fights;

    public static RaidInstance[] Instances(Analysis view) => Read(view).Instances;

    // The bosses the raid fought (Find) and the zones it fought in (something pulled for a while there), in the order it met
    // them, which name a raid page (Title) when it fought no raid boss.
    public static (RaidEncounter[] Encounters, string[] Zones) Fought(Analysis view)
    {
        var (fights, _, encounters, side, _) = Read(view);
        return (encounters, [.. fights.Where(f => f.Zone != null && Pulled(f, side)).Select(f => f.Zone!).Distinct(Names)]);
    }

    // Each fight, the raid instances, the bosses and the raid's side at once, for RaidSegments. Resets: when the raid's
    // events reset (RaidResets), each ending the attempt it falls in.
    // Bosses: the named NPCs a fight was led on (Led) in one of the game's raids, by their encounter or a fight led on them
    // in a raid instance; one dying in any fight is a boss kill. Named trash, fought only outside the game's raids, is none.
    internal static (RaidFight[] Fights, RaidInstance[] Instances, RaidEncounter[] Encounters, RaidSide Side,
        IReadOnlySet<string> Bosses) Read(Analysis view)
    {
        var resets = RaidResets.Times(view.Raid);
        var side = RaidSide.Of(view.Raid);
        var places = new Places(view);
        var fights = Fights(view, side, places);
        var led = fights.Where(f => Led(f, side)).Select(f => f.Period.Target).ToHashSet(Names);
        var instances = Instances(fights, side, led, resets);
        var encounters = Find(side, places, fights, instances, led, resets);
        var bosses = encounters.Select(e => e.Name).Concat(fights.Where(f => f.Raid != null && Led(f, side))
            .Select(f => f.Period.Target)).Where(led.Contains).ToHashSet(Names);
        return (fights, instances, encounters, side, bosses);
    }

    // The fight was led on a boss: a named NPC that died in it, wiped the raid or held it for a while.
    private static bool Led(RaidFight fight, RaidSide side) =>
        fight.Period.Target != Analysis.NoTarget && side.Named(fight.Period.Target) &&
        (fight.TargetKilled || fight.Wipe || fight.Period.End - fight.Period.Start >= MinAttempt);

    private static RaidFight[] Fights(Analysis view, RaidSide side, Places places)
    {
        var deaths = view.Raid.Result.Events.Where(row => row.Representative.Kind == EventKind.Death)
            .Select(row => (row.Time, Name: row.Representative.Target)).ToList();
        var periods = view.Periods;
        var fights = new RaidFight[periods.Count];
        for (var i = 0; i < periods.Count; i++)
        {
            var period = periods[i];
            var until = period.End + DeathGrace;
            if (i + 1 < periods.Count && periods[i + 1].Start <= until) until = periods[i + 1].Start.AddTicks(-1);
            var players = new HashSet<string>(Names);
            var fought = new HashSet<string>(Names);
            foreach (var item in view.Range(period.Start, period.End))
            {
                var e = item.Representative;
                if (e.Kind is not (EventKind.Damage or EventKind.Heal)) continue;
                if (side.Players.Contains(e.Actor)) players.Add(e.Actor);
                if (side.Players.Contains(e.Target)) players.Add(e.Target);
                if (e.Kind == EventKind.Damage && e.Target.Length > 0 && side.Ours(e.Actor) && !side.Ours(e.Target))
                    fought.Add(e.Target);
            }
            var died = new HashSet<string>(Names);
            var kills = new List<RaidKill>();
            foreach (var (time, name) in deaths)
            {
                if (time < period.Start || time > until) continue;
                if (side.Players.Contains(name)) died.Add(name);
                else if (side.Named(name) && !kills.Any(k => Names.Equals(k.Name, name))) kills.Add(new(name, time));
            }
            players.UnionWith(died);
            var wipe = !kills.Any(k => Names.Equals(k.Name, period.Target)) && died.Count >= MinWipe && died.Count >= WipeShare * players.Count;
            var zone = places.ZoneOf([(period, null)]);
            fights[i] = new(i, period, zone, places.RaidOf(period.Start, period.End, zone, null), players.Count, died.Count,
                kills, wipe) { Fought = fought };
        }
        return fights;
    }

    // Everything fought in each raid instance, in attempts. A run of fights ends at a wipe, a reset after its last fight
    // (before the night's next; Analysis ends a fight at a reset) or a boss's death, the first of these in that order: a
    // raid can kill one boss and fight the next before its event resets (a checkpoint), and that attempt ended in the
    // reset. A run that neither killed nor wiped where nothing was pulled (looting, a stray hit) joins the attempt before
    // it, or the next when it is first.
    private static RaidInstance[] Instances(RaidFight[] fights, RaidSide side, IReadOnlySet<string> bosses,
        IReadOnlyList<DateTime> resets)
    {
        var instances = new List<RaidInstance>();
        foreach (var instance in fights.Where(f => f.Raid != null).GroupBy(f => f.Raid!, Names))
        {
            var list = instance.ToList();
            var runs = new List<(List<RaidFight> Fights, RaidOutcome Outcome, DateTime? Reset, bool Fought)>();
            var run = new List<RaidFight>();
            for (var i = 0; i < list.Count; i++)
            {
                var fight = list[i];
                run.Add(fight);
                var next = fight.Index + 1 < fights.Length ? fights[fight.Index + 1].Period.Start : DateTime.MaxValue;
                DateTime? reset = resets.Where(t => t > fight.Period.Start && t <= next).Select(t => (DateTime?)t).FirstOrDefault();
                RaidOutcome? end = fight.Wipe ? RaidOutcome.Wipe : reset != null ? RaidOutcome.Reset :
                    fight.Kills.Any(k => bosses.Contains(k.Name)) ? RaidOutcome.Killed :
                    i == list.Count - 1 ? RaidOutcome.Stopped : null;
                if (end is not { } outcome) continue;
                var fought = outcome is RaidOutcome.Killed or RaidOutcome.Wipe || run.Any(f => Pulled(f, side));
                if (!fought && runs.Count > 0) runs[^1].Fights.AddRange(run);
                else
                {
                    if (fought && runs.Count == 1 && !runs[0].Fought)
                    {
                        run.InsertRange(0, runs[0].Fights);
                        runs.Clear();
                    }
                    runs.Add((run, outcome, outcome == RaidOutcome.Reset ? reset : null, fought));
                }
                run = [];
            }
            var zone = list.Select(f => f.Zone).OfType<string>().GroupBy(z => z, Names).MaxBy(g => g.Count())?.Key;
            instances.Add(new(instance.Key, zone, [.. runs.Select(r => new RaidAttempt([.. r.Fights.Select(f => f.Index)],
                r.Outcome, [.. r.Fights.SelectMany(f => f.Kills).OrderBy(k => !bosses.Contains(k.Name)).Select(k => k.Name)
                    .Distinct(Names)]) { Reset = r.Reset })]));
        }
        return [.. instances];
    }

    // Something was pulled in it: someone not the raid's fought for a while.
    private static bool Pulled(RaidFight fight, RaidSide side) =>
        fight.Period.Target != Analysis.NoTarget && !side.Ours(fight.Period.Target) &&
        fight.Period.End - fight.Period.Start >= MinAttempt;

    private static RaidEncounter[] Find(RaidSide side, Places places, RaidFight[] fights, RaidInstance[] instances,
        IReadOnlySet<string> bossNames, IReadOnlyList<DateTime> resets)
    {
        var found = new List<RaidEncounter>();
        var open = new Dictionary<string, (List<RaidPull> Pulls, bool Wiped)>(Names);
        foreach (var fight in fights)
        {
            var pull = fight.Period;
            // A pull of the boss the fight was led on, and of any other boss that died in it.
            var names = fight.Kills.Select(k => k.Name).Where(bossNames.Contains).ToList();
            if (Led(fight, side) && !names.Contains(pull.Target, Names)) names.Insert(0, pull.Target);
            // A wipe is a pull of every boss still standing that the raid fought in it too.
            if (fight.Wipe) names.AddRange(open.Keys.Where(k => fight.Fought.Contains(k) && !names.Contains(k, Names)).ToList());
            foreach (var name in names)
            {
                var killed = fight.Kills.FirstOrDefault(k => Names.Equals(k.Name, name))?.Time;
                var (pulls, wiped) = open.TryGetValue(name, out var boss) ? boss : (new(), false);
                var attempt = 1;
                if (pulls.Count > 0)
                {
                    // A wipe or a reset since its last pull ended the attempt.
                    var last = pulls[^1];
                    var ended = wiped ? RaidOutcome.Wipe :
                        resets.Any(t => t > last.Start && t <= pull.Start) ? RaidOutcome.Reset : (RaidOutcome?)null;
                    pulls[^1] = last with { Ended = ended };
                    attempt = last.Attempt + (ended == null ? 0 : 1);
                }
                pulls.Add(new(pull.Start, pull.End, attempt, killed) { Ended = killed == null ? null : RaidOutcome.Killed });
                open[name] = (pulls, false);
                if (killed != null)
                {
                    found.Add(Encounter(name, pulls));
                    open.Remove(name);
                }
            }
            // A wipe ends the attempt at each boss it was a pull of that's still standing; pulling one again starts its next.
            // A boss the raid didn't fight in it keeps its attempt.
            if (fight.Wipe)
                foreach (var name in names)
                    if (open.TryGetValue(name, out var standing)) open[name] = (standing.Pulls, true);
        }
        foreach (var (name, (pulls, _)) in open)
        {
            if (!pulls.Any(p => p.End - p.Start >= MinUnkilled)) continue;
            var wiped = fights.First(f => f.Period.Start == pulls[^1].Start).Wipe;
            pulls[^1] = pulls[^1] with { Ended = wiped ? RaidOutcome.Wipe : RaidOutcome.Stopped };
            found.Add(Encounter(name, pulls));
        }
        // A named NPC fought outside the game's raids is named trash, however long it held the raid.
        var bosses = found.Select(e => e with { Raid = places.RaidOf(e.Start, e.Killed ?? e.End, e.Zone, e.Name) })
            .Where(e => e.Raid != null).ToList();
        // A raid fought without a boss found in it (waves the raid wiped on, say): one encounter named after the raid, from
        // its long pulls, in the raid instance's attempts.
        var named = bosses.Select(e => e.Raid).OfType<string>().ToHashSet(Names);
        foreach (var instance in instances.Where(i => !named.Contains(i.Raid)))
        {
            var attempts = instance.Attempts.Select(a => (Attempt: a, Pulls: a.Fights.Select(i => fights[i].Period)
                .Where(p => p.Target != Analysis.NoTarget && !side.Ours(p.Target) && p.End - p.Start >= MinUnkilled).ToList()))
                .Where(a => a.Pulls.Count > 0).ToList();
            if (attempts.Count == 0) continue;
            var pulls = attempts.SelectMany((a, n) => a.Pulls.Select((p, i) => new RaidPull(p.Start, p.End, n + 1, null)
                { Ended = i == a.Pulls.Count - 1 ? a.Attempt.Outcome : null })).ToList();
            var first = fights.First(f => f.Period.Start == pulls[0].Start);
            bosses.Add(new(instance.Raid, first.Zone, pulls[0].Start, pulls[^1].End, attempts.Count, null,
                attempts.Sum(a => a.Pulls.Sum(p => p.Events))) { Raid = instance.Raid, Pulls = pulls });
        }
        return [.. bosses.OrderBy(e => e.Start)];

        RaidEncounter Encounter(string name, List<RaidPull> pulls)
        {
            var periods = pulls.Select(p => fights.First(f => f.Period.Start == p.Start).Period).ToList();
            var last = pulls[^1];
            return new(name, places.ZoneOf(periods.Zip(pulls, (p, r) => (p, r.Killed))), pulls[0].Start, last.End,
                last.Attempt, last.Killed, periods.Sum(p => p.Events)) { Pulls = pulls };
        }
    }

    private sealed class Places(Analysis view)
    {
        private readonly ILookup<string, Boundary> zones =
            view.Raid.Boundaries.Where(b => b.Kind == EventKind.Zone).ToLookup(b => b.Character, Names);
        private readonly List<(string Raid, DateTime From, DateTime To)> tasks = RaidTasks(view.Raid);
        // The raids whose own instance the logs entered: zones RaidNames names a raid ("The Force of Eternity", "House of
        // Thule - First Floor"), unlike the open zones outside them ("Miragul's Nightmare").
        private readonly HashSet<string> entered = view.Raid.Boundaries.Where(b => b.Kind == EventKind.Zone)
            .Select(b => CoverageTimeline.ZoneName(b.Text)).OfType<string>().Select(RaidNames.Find).OfType<string>()
            .ToHashSet(Names);

        // The raid a fight was part of: the raid whose instance its zone is. Outside an instance it is trash, even while the
        // logs were in the raid's task (its giver stands among hostile mobs, so a raid kills some after taking the task,
        // before going in); only a raid whose instance these logs never named (an old one whose instance has the open zone's
        // name) takes it by its task, else by the boss's name. With no zone known: a raid task the logs were in, else the boss.
        public string? RaidOf(DateTime start, DateTime end, string? zone, string? name)
        {
            if (zone != null && RaidNames.Find(zone) is { } instance) return instance;
            bool Counts(string raid) => zone == null || !entered.Contains(raid);
            return tasks.Where(t => t.From <= end && t.To >= start && Counts(t.Raid)).GroupBy(t => t.Raid, Names)
                .MaxBy(g => g.Count())?.Key ?? (name != null && RaidNames.Find(name) is { } boss && Counts(boss) ? boss : null);
        }

        // Each log that saw a pull votes for the zone it was last in, by how much of the pull it saw: at the kill, else a
        // little way in, halfway and at the end, so a long fight that began on the run back in counts where most of it was.
        public string? ZoneOf(IEnumerable<(Period Pull, DateTime? Killed)> pulls)
        {
            var votes = new Dictionary<string, long>(Names);
            foreach (var (pull, killed) in pulls)
            {
                DateTime[] probes = killed is { } at ? [at] :
                    [Min(pull.Start + ZoneProbe, pull.End), pull.Start + (pull.End - pull.Start) / 2, pull.End];
                var seen = view.Timeline.Slices(pull.Start, pull.End, 1)[0].Seen;
                foreach (var log in zones)
                    foreach (var probe in probes)
                    {
                        var text = log.LastOrDefault(b => b.Time <= probe)?.Text;
                        if (text == null || CoverageTimeline.ZoneName(text) is not { } zone) continue;
                        votes[zone] = votes.GetValueOrDefault(zone) + 1 + seen.GetValueOrDefault(log.Key);
                    }
            }
            return votes.Count == 0 ? null : votes.MaxBy(v => v.Value).Key;
        }
    }

    // A name for a raid page: its day, then the raids it fought (Raids), else the zones it fought in (zones: Fought), as
    // many as fit in MaxTitle; "Raid on" the day with neither. Named trash never names it.
    public static string Title(DateTime start, IReadOnlyList<RaidEncounter> encounters, IReadOnlyList<string>? zones = null)
    {
        var day = start.ToString("ddd MMM d", CultureInfo.InvariantCulture);
        IReadOnlyList<string> names = Raids(encounters) is { Length: > 0 } raids ? raids : zones ?? [];
        return names.Count == 0 ? $"Raid on {day}" : Fit($"{day} · ", names, MaxTitle);
    }

    // The game's raids the encounters were part of, in the order it met them: only the ones a boss died in, when any did.
    internal static string[] Raids(IReadOnlyList<RaidEncounter> encounters)
    {
        var raids = encounters.Where(e => e.Raid != null).ToArray();
        var killed = raids.Where(e => e.Killed != null).ToArray();
        return [.. (killed.Length > 0 ? killed : raids).Select(e => e.Raid!).Distinct(Names)];
    }

    // The prefix, then as many of the names as fit in max characters ("A, B + 2 more"); the first cut short if it alone
    // doesn't.
    internal static string Fit(string prefix, IReadOnlyList<string> names, int max)
    {
        for (var shown = names.Count; shown > 1; shown--)
        {
            var more = names.Count - shown;
            var text = prefix + string.Join(", ", names.Take(shown)) + (more > 0 ? $" + {more} more" : "");
            if (text.Length <= max) return text;
        }
        var only = prefix + names[0] + (names.Count > 1 ? $" + {names.Count - 1} more" : "");
        return only.Length <= max ? only : only[..(max - 1)] + "…";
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
