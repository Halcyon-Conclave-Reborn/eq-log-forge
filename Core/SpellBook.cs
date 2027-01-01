namespace Forge;

// What the game's spell files say about a spell: its name without rank, how long it lasts at most (null when unknown
// or when it doesn't wear off with time) and whether it helps (a buff) or harms (a debuff), null when unknown. Id is
// the game's id of its first spell, for the catalog the web pages load (wwwroot/spells.js). CastMilliseconds is how long
// it takes to cast (0 for instant; a class's own version's when the name has others), null when unknown.
public sealed record SpellInfo(string Name, int? DurationSeconds, bool? Beneficial)
{
    public int? Id { get; init; }
    public int? CastMilliseconds { get; init; }
}

public sealed class SpellBook
{
    private readonly Dictionary<string, SpellInfo> spells = new(StringComparer.OrdinalIgnoreCase);

    public SpellBook(IEnumerable<SpellInfo> known)
    {
        foreach (var spell in known) spells.TryAdd(Family(spell.Name), spell);
    }

    // The spells Forge ships with, read from a raider's own copy of the game's spell files by Tools/SpellTable
    // (Core/SpellTable.bin): every spell family a log can name, with the messages Forge reads landings by.
    public static SpellBook Game => SpellTable.Game.Book;

    // Finds a spell by the name a log uses, with or without its rank. Numbered lines that share a message are known by
    // their base ("Abundant Healing VII" -> "Abundant Healing") when the table has no entry of their own.
    public SpellInfo? Find(string? name) => name is null ? null :
        spells.GetValueOrDefault(Family(name)) ?? spells.GetValueOrDefault(SpellTable.Base(Family(name)));

    // "Shield Topple Rk. III" -> "Shield Topple". Numerals that belong to the name ("Battle Leap IV") stay.
    public static string Family(string name)
    {
        var rank = name.LastIndexOf(" Rk.", StringComparison.Ordinal);
        return rank > 0 && name[(rank + 4)..].Trim() is { Length: > 0 } numeral && numeral.All(c => c is 'I' or 'V' or 'X')
            ? name[..rank]
            : name;
    }
}
