namespace Forge;

// What the game's spell files say about a spell: its name without rank, how long it lasts at most (null when unknown
// or when it doesn't wear off with time) and whether it helps (a buff) or harms (a debuff), null when unknown.
public sealed record SpellInfo(string Name, int? DurationSeconds, bool? Beneficial);

public sealed class SpellBook
{
    private readonly Dictionary<string, SpellInfo> spells = new(StringComparer.OrdinalIgnoreCase);

    public SpellBook(IEnumerable<SpellInfo> known)
    {
        foreach (var spell in known) spells.TryAdd(Family(spell.Name), spell);
    }

    // The spells Forge ships with. They come from a raider's own copy of the game's spell files, and only names,
    // durations and hashes of the messages are committed, never the game's text. Until that table exists, this knows
    // no spells and views fall back to what the logs show.
    public static SpellBook Game { get; } = new([]);

    // Finds a spell by the name a log uses, with or without its rank.
    public SpellInfo? Find(string? name) => name is null ? null : spells.GetValueOrDefault(Family(name));

    // "Shield Topple Rk. III" -> "Shield Topple". Numerals that belong to the name ("Battle Leap IV") stay.
    public static string Family(string name)
    {
        var rank = name.LastIndexOf(" Rk.", StringComparison.Ordinal);
        return rank > 0 && name[(rank + 4)..].Trim() is { Length: > 0 } numeral && numeral.All(c => c is 'I' or 'V' or 'X')
            ? name[..rank]
            : name;
    }
}
