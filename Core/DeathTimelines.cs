using System.Globalization;
using System.Text.Json.Serialization;

namespace Forge;

// The Deaths tab (WebForge/wwwroot/deaths.js): for each death of a raider (a player or a pet), what happened to them in
// the last minute before it, in the manner of a Warcraft Logs death recap. EQ logs have no hit points, mana or positions,
// so a timeline is only what the logs saw: hits taken and avoided, heals received and from whom, their own casts and
// abilities, spell effects landing on them or wearing off (a buff or a debuff when the SpellBook knows the spell; their
// own log's landings and wear-offs too when they sent one), their interrupted spells and taunts, being knocked
// unconscious, mob speech (naming them or not), the killer's own casts and abilities, and other raiders dying. Every
// fight (Analysis.Periods, numbered as in FightViews.List) is stored on its own, its deaths in the order of
// SegmentFight.Deaths, so the segment picker's death index opens the same death here.
public static class DeathTimelines
{
    // How far back a timeline goes; the page shows the last 10, 20, 30 or all 60 seconds of it.
    public const int StoredSeconds = 60;
    // At most this many rows, the latest; a tank's minute can hold many more. Taken and Healed still count all of them.
    public const int MaxRows = 400;
    // Row types.
    public const int Hit = 0, Heal = 1, Avoided = 2, Cast = 3, Ability = 4, Effect = 5, Interrupt = 6, Taunt = 7,
        Unconscious = 8, Speech = 9, Death = 10, Own = 11;
    // How an avoided hit was avoided (the Defense line's outcome), in Avoided rows' Detail.
    public static readonly string[] Outcomes = ["misses", "parries", "ripostes", "blocks", "dodges", "absorbs", "is INVULNERABLE"];
    // What the SpellBook says of a spell, in Cast, Ability, Effect and Own rows' Detail; Line when the log named no spell
    // and the row's ability is the line as written.
    public const int Unknown = 0, Buff = 1, Debuff = 2, Line = 3;

    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    public static DeathFight[] Build(Analysis view, SpellBook book) => Build(view, RaidSegments.Build(view), book);

    // segments: RaidSegments.Build of the same view, whose deaths these follow.
    public static DeathFight[] Build(Analysis view, SegmentView segments, SpellBook book)
    {
        if (segments.Fights.Length != view.Periods.Count) throw new ArgumentException("The segments are of another merge.");
        var side = RaidSide.Of(view.Raid);
        var spelling = Breakdowns.Spelling(view.Raid);
        return [.. view.Periods.Select((period, i) => Fight(view, period, i + 1, segments.Fights[i], side, spelling, book))];
    }

    private static DeathFight Fight(Analysis view, Period period, int number, SegmentFight segment, RaidSide side,
        Dictionary<string, string> spelling, SpellBook book)
    {
        var table = new Breakdowns.Table(spelling);
        var deaths = new List<DeathTimeline>();
        foreach (var item in view.Range(period.Start, period.End))
        {
            if (item.Representative.Kind != EventKind.Death) continue;
            if (deaths.Count >= segment.Deaths.Length) throw new InvalidOperationException($"Fight {number}'s deaths differ.");
            deaths.Add(Timeline(view, item, period, (int)segment.Deaths[deaths.Count][3], side, table, book));
        }
        if (deaths.Count != segment.Deaths.Length) throw new InvalidOperationException($"Fight {number}'s deaths differ.");
        return new(number, Stamp(period.Start), (int)(period.End - period.Start).TotalSeconds + 1, table.ToArray(), [.. deaths]);
    }

    private static DeathTimeline Timeline(Analysis view, UnionEvent death, Period period, int mob, RaidSide side,
        Breakdowns.Table table, SpellBook book)
    {
        var e = death.Representative;
        var who = e.Target;
        var killer = e.Actor;
        var at = (int)(death.Time - period.Start).TotalSeconds;
        var killerIndex = killer.Length > 0 ? table.Name(killer) : -1;
        var whoIndex = table.Name(who);
        if (!side.Ours(who))
            return new(at, whoIndex, killerIndex, mob, false, -1, [], 0, [], []);

        var rows = new List<long[]>();
        var taken = new long[StoredSeconds + 1];
        var healed = new long[StoredSeconds + 1];
        long[]? last = null, slayer = null;
        var passed = false;
        int Index(string name) => name.Length > 0 ? table.Name(name) : -1;
        int Text(string? text) => string.IsNullOrEmpty(text) ? -1 : table.Text(text);
        int Known(string? spell) => Kind(book, spell);
        // A landing or wear-off: its spell (the family, "A / B" when several share the message), or the line as written when
        // too many do.
        long[] Landed(int before, int type, string actor, string? spell, long amount, string text) => spell is null
            ? [before, type, Index(actor), -1, Text(text), amount, Line]
            : [before, type, Index(actor), -1, Text(spell), amount, Known(spell)];
        // A second past the death too: another log may stamp what came just before it a second later (Breakdowns.Recap).
        foreach (var item in view.Range(death.Time.AddSeconds(-StoredSeconds), death.Time.AddSeconds(1)))
        {
            if (ReferenceEquals(item, death))
            {
                passed = true;
                continue;
            }
            if (!Breakdowns.Before(item, death, passed)) continue;
            var x = item.Representative;
            var before = Math.Max(0, (int)(death.Time - item.Time).TotalSeconds);
            long[]? row = null;
            bool On(string name) => Names.Equals(name, who);
            switch (x.Kind)
            {
                case EventKind.Damage when On(x.Target):
                {
                    var (kind, ability) = Breakdowns.Ability(x);
                    row = [before, Hit, Index(x.Actor), -1, Text(ability), x.Amount, kind * 2 + (Breakdowns.Crit(x) ? 1 : 0)];
                    taken[before] += x.Amount;
                    if (before <= Breakdowns.RecapSeconds)
                    {
                        last = row;
                        if (killer.Length > 0 && Names.Equals(x.Actor, killer)) slayer = row;
                    }
                    break;
                }
                // A heal that landed nothing (the target was already full) says nothing about the death.
                case EventKind.Heal when On(x.Target) && x.Amount > 0:
                    row = [before, Heal, Index(x.Actor), -1, Text(Breakdowns.SpellOf(x)), x.Amount,
                        Breakdowns.HealKind(x) * 2 + (Breakdowns.Crit(x) ? 1 : 0)];
                    healed[before] += x.Amount;
                    break;
                case EventKind.Defense when On(x.Target):
                {
                    var type = Breakdowns.Field(x.Signature, 3);
                    var colon = type.IndexOf(':');
                    var outcome = colon < 0 ? "absorbs" : type[(colon + 1)..];
                    var ability = colon < 0 ? Breakdowns.SpellOf(x) : Breakdowns.Capital(type[..colon].ToLowerInvariant());
                    row = [before, Avoided, Index(x.Actor), -1, Text(ability), 0,
                        Math.Max(0, Array.FindIndex(Outcomes, o => o.Equals(outcome, StringComparison.OrdinalIgnoreCase)))];
                    break;
                }
                case EventKind.Cast or EventKind.Ability when On(x.Actor) || killer.Length > 0 && Names.Equals(x.Actor, killer):
                    row = [before, x.Kind == EventKind.Cast ? Cast : Ability, Index(x.Actor), -1, Text(x.Spell), 0, Known(x.Spell)];
                    break;
                case EventKind.Effect when On(x.Target):
                    row = Landed(before, Effect, x.Actor, x.Spell, x.Amount, x.Text);
                    break;
                case EventKind.Interrupt when On(x.Actor):
                    row = [before, Interrupt, Index(x.Actor), -1, Text(x.Spell), 0, 0];
                    break;
                case EventKind.Taunt when On(x.Actor):
                    row = [before, Taunt, Index(x.Actor), Index(x.Target), -1, x.Amount, 0];
                    break;
                case EventKind.Unconscious when On(x.Target):
                    row = [before, Unconscious, -1, Index(x.Target), -1, x.Amount, 0];
                    break;
                case EventKind.Speech:
                    row = [before, Speech, Index(x.Actor), Index(x.Target), Text(x.Text), 0, 0];
                    break;
                case EventKind.Death when !On(x.Target) && side.Ours(x.Target):
                    row = [before, Death, Index(x.Actor), Index(x.Target), -1, 0, 0];
                    break;
            }
            if (row is not null) rows.Add(row);
        }
        // What only the victim's own log saw (they sent one): landings no one else had a message for, and wear-offs. They're
        // never in the master log, so they join their second here, after what everyone saw in it. Their own spells wearing off
        // someone else (OwnEffect.Target) didn't happen to them.
        var own = view.Raid.OwnEffects.Where(o => Names.Equals(o.Character, who) && o.Target.Length == 0 && o.Time <= death.Time &&
            o.Time >= death.Time.AddSeconds(-StoredSeconds)).ToArray();
        if (own.Length > 0)
            rows = [.. rows.Concat(own.Select(o => Landed((int)(death.Time - o.Time).TotalSeconds, Own, "", o.Spell, o.Amount, o.Text)))
                .OrderByDescending(r => r[0])];
        var blow = slayer ?? last;
        var dropped = Math.Max(0, rows.Count - MaxRows);
        var index = blow is null ? -1 : rows.IndexOf(blow) - dropped;
        return new(at, whoIndex, killerIndex, mob, true, Math.Max(-1, index), [.. rows.Skip(dropped)], dropped, taken, healed);
    }

    // Buff or Debuff when the SpellBook knows the spell; a label naming several ("A / B") only when they all agree.
    internal static int Kind(SpellBook book, string? spell)
    {
        if (spell is null) return Unknown;
        bool? helps = null;
        foreach (var name in spell.Split(" / "))
        {
            if (book.Find(name)?.Beneficial is not { } one || helps is { } seen && seen != one) return Unknown;
            helps = one;
        }
        return helps is true ? Buff : Debuff;
    }

    private static string Stamp(DateTime time) => time.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture);
}

// One fight's death timelines. Start is 'yyyy-MM-dd HH:mm:ss' on the reference clock and Seconds include both ends, as in
// FightViews. Names holds every string the rows use (actors in the raid's one spelling, abilities, spells and what mobs
// said); the numbers that name something are indexes into it.
public sealed record DeathFight(int Number, string Start, int Seconds, string[] Names, DeathTimeline[] Deaths);
// A death, in the order of the fight's SegmentFight.Deaths: At seconds after the fight's Start, Who died, the Killer the log
// named (-1 for none) and the Mob it goes with (-1 for the whole fight). Ours: a player or pet of the raid; only they have
// rows. Rows are what happened to them in the last DeathTimelines.StoredSeconds, oldest first, each
// [seconds before the death, type (DeathTimelines.Hit ... Death), actor or -1, other or -1, ability or -1, amount, detail]:
// - Hit: actor hit them with ability for amount; detail is the kind (Breakdowns.Melee ... Other) * 2 + 1 for a critical.
// - Heal: actor healed them by spell ability (-1 when the log names none); detail is Breakdowns.Heal or HealOverTime * 2
//   + 1 for a critical.
// - Avoided: actor's attack (ability, the verb or the spell) failed; detail indexes DeathTimelines.Outcomes.
// - Cast, Ability: actor (them, or their killer) began casting or activated ability; Effect: ability landed on them
//   (amount 1) or wore off (0), actor its caster when the log shows it. Own: the same, seen only by their own log (in the
//   raid when they sent one; Raid.OwnEffects, never the master log). Detail: DeathTimelines.Buff, Debuff or Unknown; for
//   Effect and Own, Line when the log named no spell (too many share its message) and ability is the line as written.
//   An Effect's or Own's spell is its family, "A / B" when several share the message.
// - Interrupt: their spell ability was interrupted. Taunt: they taunted other (amount 1) or failed to (0).
// - Unconscious: they (other) were knocked unconscious (amount 1) or came to (0).
// - Speech: actor (a mob) said, shouted or emoted ability (the line as the log wrote it), naming other (-1 for no one).
// - Death: another raider, other, died, killed by actor.
// Blow is the index of the killing blow in Rows (the slayer's last hit in the last Breakdowns.RecapSeconds, else the last
// hit then, as in the breakdowns' recap), -1 for none. Dropped: how many older rows were left out to keep at most
// DeathTimelines.MaxRows. Taken and Healed: the damage taken and healing received in each second before the death (index
// 0 is the death's own second), counting the dropped rows too.
public sealed record DeathTimeline(int At, int Who, int Killer, int Mob, bool Ours, int Blow, long[][] Rows, int Dropped,
    long[] Taken, long[] Healed);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(DeathFight))]
public sealed partial class DeathJson : JsonSerializerContext;
