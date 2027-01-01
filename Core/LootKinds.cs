namespace Forge;

// Loot the guild treats apart, picked out by item name (any case). The lists are this expansion's: change them when the
// next one brings its own spell runes and keys. A raid's Loot view carries the lists it was made with (LootView.Kinds), so
// the pages never keep a copy of their own.
public sealed record LootKinds(IReadOnlyList<string> SpellRunes, IReadOnlyList<string> Keys, string KeySuffix)
{
    public static LootKinds Current { get; } = new(
        // The rank 3 spell runes, one kind per spell level, lowest level first. Needing on one doesn't count toward a
        // raider's need limit (the guild's rule). Nebulous Dream Fragments are other items: ordinary loot.
        [
            "Minor Tangible Dream Fragment", "Lesser Tangible Dream Fragment", "Median Tangible Dream Fragment",
            "Greater Tangible Dream Fragment", "Glowing Tangible Dream Fragment"
        ],
        // Keys, such as the ornate chests'. Any other item whose name ends in KeySuffix is a key too.
        ["Rusty Gate Key", "Sanctum Key", "Tremulous Key"],
        " Key");

    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    public bool IsRune(string item) => SpellRunes.Contains(item, Names);

    public bool IsKey(string item) => Keys.Contains(item, Names) ||
        KeySuffix.Length > 0 && item.EndsWith(KeySuffix, StringComparison.OrdinalIgnoreCase);
}
