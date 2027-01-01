using System.Globalization;
using System.Text.Json.Serialization;

namespace Forge;

// What the role views on the Abilities tab (WebForge/wwwroot/roles.js: a damage dealer's spell value, a healer's healing)
// need beside each fight's actions (RaidActions) and breakdown (Breakdowns): how long each spell or ability the raid used
// takes to cast, from the game's spell files (SpellBook), and whom each of the raid's healers healed. Per fight
// (Analysis.Periods, numbered as in FightViews.List, RaidActions and Breakdowns). The heals are the union events
// Breakdowns counts, so a healer's heals here add up to their healing rows there, overheal included. EQ logs don't record
// mana, so what a spell is worth can only be told per cast second.
public static class RaidRoles
{
    public static RoleFight[] Build(Analysis view) => Build(view, SpellBook.Game);

    // book: what the game's spell files say about cast times; tests pass their own.
    public static RoleFight[] Build(Analysis view, SpellBook book)
    {
        var side = RaidSide.Of(view.Raid);
        var spelling = Breakdowns.Spelling(view.Raid);
        return [.. view.Periods.Select((period, i) => Fight(view, period, i + 1, side, book, spelling))];
    }

    private static RoleFight Fight(Analysis view, Period period, int number, RaidSide side, SpellBook book,
        Dictionary<string, string> spelling)
    {
        var table = new Breakdowns.Table(spelling);
        var families = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var casts = new List<int[]>();
        var heals = new Dictionary<(int Healer, int Target), long[]>();
        var raid = new HashSet<int>();
        void Ours(string name)
        {
            if (name.Length > 0 && side.Ours(name)) raid.Add(table.Name(name));
        }
        foreach (var item in view.Range(period.Start, period.End))
        {
            var e = item.Representative;
            if (e.Kind is EventKind.Damage or EventKind.Heal)
            {
                Ours(e.Actor);
                Ours(e.Target);
            }
            if (e.Kind is EventKind.Cast or EventKind.Ability && !string.IsNullOrEmpty(e.Spell) && side.Ours(e.Actor))
            {
                Ours(e.Actor);
                var family = SpellBook.Family(e.Spell);
                if (families.Add(family)) casts.Add([table.Text(family), book.Find(family)?.CastMilliseconds ?? -1]);
            }
            else if (e.Kind == EventKind.Heal && e.Actor.Length > 0 && side.Ours(e.Actor))
            {
                var key = (table.Name(e.Actor), table.Name(e.Target));
                if (!heals.TryGetValue(key, out var row)) heals[key] = row = new long[4];
                row[0] += e.Amount;
                row[1]++;
                // Counted once however many logs saw the heal, as Breakdowns counts it.
                if (Breakdowns.Asked(item) is { } asked)
                {
                    row[2] += Math.Max(0, asked - e.Amount);
                    row[3]++;
                }
            }
        }
        return new(number, period.Start.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture),
            (int)(period.End - period.Start).TotalSeconds + 1, table.ToArray(), [.. raid.Order()], [.. casts],
            [.. heals.OrderByDescending(p => p.Value[0]).Select(p => new[] { p.Key.Healer, p.Key.Target, p.Value[0], p.Value[1], p.Value[2], p.Value[3] })]);
    }
}

// One fight's role data. Start is 'yyyy-MM-dd HH:mm:ss' on the reference clock and Seconds include both ends, as in
// FightViews. Names holds every string the rows use (names in the raid's spelling, as Breakdowns has them, and spell
// families); the numbers that name something are indexes into it.
// Raid: the raid's players and pets (RaidSide) among the fight's casters, healers, heal targets, attackers and the attacked,
// so a view can tell them from the mobs (a tank is a raider the mobs hit).
// Casts: [family, cast time in milliseconds (0 for instant) or -1 when the game's spell files don't know it] for every
// spell or ability family (SpellBook.Family: ranks grouped) the raid's players and pets began or activated in the fight.
// Heals: [healer, target, amount, heals, overheal, known]: each of the raid's healers' healing of each target over the whole
// fight; overheal is over the known heals (those whose line said what they could have healed), as in BreakdownFight.Healing.
public sealed record RoleFight(int Number, string Start, int Seconds, string[] Names, int[] Raid, int[][] Casts, long[][] Heals);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(RoleFight))]
public sealed partial class RolesJson : JsonSerializerContext;
