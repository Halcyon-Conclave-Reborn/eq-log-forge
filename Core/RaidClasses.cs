using System.Text.Json.Serialization;

namespace Forge;

// What a shared raid stores of its raiders' classes (classes.json), so loot.html, adding up spell runes across raids, can
// say how many of each a raider's class can use without reading every fight's casts or the spell catalog. Raiders: each
// raider's class, from the raid dumps (RaidGroups.Classes, source "dump") or else inferred from the spells and abilities
// they used over the whole raid exactly as classes.js does on the raid's own pages (source "inferred", with how many of
// their class spells name it, out of how many): the fights in order, the raid's own players only, one spell per family
// named as the player first used it, told by the spell catalog (SpellClasses) and guessed by the same rules. A raider
// neither tells is left out. Dumps: the raid dumps' classes by name, as the game wrote them. Spells and Evidence: the
// spells those others used that name classes, each once, and the class codes each names ("CLR DRU"); Used[player] indexes
// into them, so loot.html can put one person's spells over several raids together.
public sealed record RaidClassEvidence(IReadOnlyDictionary<string, string> Dumps, IReadOnlyList<string> Spells,
    IReadOnlyList<string> Evidence, IReadOnlyDictionary<string, int[]> Used, IReadOnlyDictionary<string, RaidClass> Raiders);

// One raider's class: its code (CLR), and for an inferred one the votes and of of classes.js's guess.
public sealed record RaidClass(string Code, string Source,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? Votes = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? Of = null)
{
    public const string Dump = "dump", Inferred = "inferred";
}

public static class RaidClasses
{
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    // The class codes of the catalog, in RaidDumps.Classes' order (classes.js's CLASSES).
    public static readonly string[] Codes =
        ["WAR", "CLR", "PAL", "RNG", "SHD", "DRU", "MNK", "BRD", "ROG", "SHM", "NEC", "WIZ", "MAG", "ENC", "BST", "BER"];

    // A class's code from its code or name in any case and spacing ("Shadow Knight", "shadowknight", "SHD"), as classes.js
    // reads a raid dump's; null for anything else.
    public static string? CodeOf(string? name)
    {
        var squeezed = new string((name ?? "").ToLowerInvariant().Where(c => c is >= 'a' and <= 'z').ToArray());
        if (squeezed.Length == 0) return null;
        for (var i = 0; i < Codes.Length; i++)
            if (squeezed == Codes[i].ToLowerInvariant() || squeezed == RaidDumps.Classes[i].Replace(" ", "").ToLowerInvariant())
                return Codes[i];
        return null;
    }

    public static RaidClassEvidence Build(IEnumerable<ActionFight> fights, IReadOnlyDictionary<string, string> dumps,
        SpellClasses catalog)
    {
        var known = dumps.Where(d => !string.IsNullOrWhiteSpace(d.Key) && CodeOf(d.Value) is not null)
            .OrderBy(d => d.Key, Names).ToDictionary(d => d.Key, d => d.Value, Names);
        // Player (as first spelt) -> family (any case) -> the spell to ask the catalog about. A raider a dump names needs none.
        var used = new Dictionary<string, Dictionary<string, string>>(Names);
        foreach (var f in fights)
        {
            var ours = f.Raid.ToHashSet();
            var family = new Dictionary<int, int>();
            foreach (var row in f.Spells) family[row[0]] = row[1];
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
        var evidence = new List<string>();
        var index = new Dictionary<string, int>(StringComparer.Ordinal);
        var told = new Dictionary<string, string?>(StringComparer.Ordinal);
        string? Told(string name)
        {
            if (!told.TryGetValue(name, out var codes)) told[name] = codes = catalog.Find(name);
            return codes;
        }
        int Index(string name)
        {
            if (index.TryGetValue(name, out var i)) return i;
            index[name] = spells.Count;
            spells.Add(name);
            evidence.Add(Told(name)!);
            return spells.Count - 1;
        }
        var raiders = new SortedDictionary<string, RaidClass>(Names);
        foreach (var (name, value) in known) raiders[name] = new(CodeOf(value)!, RaidClass.Dump);
        var players = new Dictionary<string, int[]>(Names);
        foreach (var (who, mine) in used.OrderBy(p => p.Key, Names))
        {
            var named = mine.Values.Where(n => Told(n) is not null).ToList();
            if (named.Count == 0) continue;
            players[who] = [.. named.Select(Index)];
            if (SpellClasses.Guess(named.Select(Told)) is { } guess)
                raiders[who] = new(guess.Code, RaidClass.Inferred, guess.Votes, guess.Of);
        }
        return new(known, spells, evidence, players, raiders);
    }
}

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(RaidClassEvidence))]
public sealed partial class RaidClassesJson : JsonSerializerContext;
