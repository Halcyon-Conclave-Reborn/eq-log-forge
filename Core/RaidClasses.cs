using System.Text.Json.Serialization;

namespace Forge;

// What a shared raid stores of its raiders' classes (classes.json), so loot.html, adding up spell runes across raids, can
// say how many of each a raider's class can use without reading every fight's casts. Dumps: the classes the raid dumps
// give (RaidGroups.Classes), by name, as the game wrote them. For everyone else, the spells and abilities they used over
// the whole raid, one per spell family: exactly what classes.js infers a class from on the raid's own pages (its infer:
// the fights in order, the raid's own players only, each family named as the player first used it), so the guess from
// the spell catalog is the same. Spells holds each name once; Used[player] indexes into it.
public sealed record RaidClassEvidence(IReadOnlyDictionary<string, string> Dumps, IReadOnlyList<string> Spells,
    IReadOnlyDictionary<string, int[]> Used);

public static class RaidClasses
{
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    public static RaidClassEvidence Build(IEnumerable<ActionFight> fights, IReadOnlyDictionary<string, string> dumps)
    {
        var known = dumps.Where(d => !string.IsNullOrWhiteSpace(d.Key) && !string.IsNullOrWhiteSpace(d.Value))
            .OrderBy(d => d.Key, Names).ToDictionary(d => d.Key, d => d.Value, Names);
        // Player (as first spelt) -> family (any case) -> the spell to ask the catalog about. A raider a dump names needs none.
        var used = new Dictionary<string, Dictionary<string, string>>(Names);
        foreach (var f in fights)
        {
            var ours = f.Raid.ToHashSet();
            var family = new Dictionary<int, int>();
            foreach (var row in f.Spells) family.TryAdd(row[0], row[1]);
            foreach (var use in f.Uses)
            {
                var (actor, spell) = (use[1], use[2]);
                if (spell < 0 || !ours.Contains(actor)) continue;
                var who = f.Names[actor];
                if (string.IsNullOrEmpty(who) || known.ContainsKey(who)) continue;
                if (!used.TryGetValue(who, out var mine)) used[who] = mine = new(Names);
                mine.TryAdd(f.Names[family.GetValueOrDefault(spell, spell)], f.Names[spell]);
            }
        }
        var spells = new List<string>();
        var index = new Dictionary<string, int>(StringComparer.Ordinal);
        int Index(string name)
        {
            if (index.TryGetValue(name, out var i)) return i;
            index[name] = spells.Count;
            spells.Add(name);
            return spells.Count - 1;
        }
        var players = used.OrderBy(p => p.Key, Names).ToDictionary(p => p.Key, p => p.Value.Values.Select(Index).ToArray());
        return new(known, spells, players);
    }
}

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(RaidClassEvidence))]
public sealed partial class RaidClassesJson : JsonSerializerContext;
