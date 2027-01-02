namespace Forge;

// Loot the guild treats apart, picked out by item name (any case). The lists are this expansion's: change them when the
// next one brings its own spell runes and keys. A raid's Loot view carries the lists it was made with (LootView.Kinds), so
// the pages never keep a copy of their own. RuneRewards is null in a view made without the table.
public sealed record LootKinds(IReadOnlyList<string> SpellRunes, IReadOnlyList<string> Keys, string KeySuffix,
    RuneRewards? RuneRewards = null)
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
        " Key",
        RuneRewards.Current);

    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    public bool IsRune(string item) => SpellRunes.Contains(item, Names);

    public bool IsKey(string item) => Keys.Contains(item, Names) ||
        KeySuffix.Length > 0 && item.EndsWith(KeySuffix, StringComparison.OrdinalIgnoreCase);
}

// What the spell runes buy. Spensur in The Grounds takes one fragment for one reward line of the raider's class at the
// fragment's spell level: their pick of the class's rank 3 spells (or tomes) of that level, a line sometimes giving two
// spells together. So a class can use as many fragments of a level as it has reward lines there, which is fewer than its
// rank 3 spells when lines pair them. Lines[class] holds the counts in SpellRunes' order (Levels, Quests likewise).
public sealed record RuneRewards(IReadOnlyList<int> Levels, IReadOnlyList<int> Quests,
    IReadOnlyDictionary<string, IReadOnlyList<int>> Lines)
{
    // Daybreak Game Company's game data, as Allakhazam's Spensur quests list it ("Each line listed below represents one
    // reward; some spells are rewarded together"): https://everquest.allakhazam.com/db/quest.html?quest=5137 (Minor,
    // level 86) to 5141 (Glowing, level 90). Checked against the spell catalog (RuneRewardsTests): no count is above the
    // class's rank 3 spells of that level, and the melee classes' equal them. Where the site is off, its count stands:
    // four names are misspelt (Ward of Earnest, Mana Recursion, Mana Recursion Aura, Call Skeleton Crush); Cascading
    // Deathshield and Protective Devotion are level 107 and 110 spells in the catalog; Shaman 90 lists a Beastlord spell
    // (Spinechiller Blood); and Shadow Knight 90 says one of its spells belongs with another line without saying which,
    // so its 6 may be one too many. The catalog has a few rank 3 spells of these levels no line names (later additions,
    // or lines the site missed). The site also says the level 89 and 90 rewards need Dream Delvers faction.
    public static RuneRewards Current { get; } = new([86, 87, 88, 89, 90], [5137, 5138, 5139, 5140, 5141],
        new Dictionary<string, IReadOnlyList<int>>
        {
            ["Bard"] = [6, 6, 6, 4, 6],
            ["Beastlord"] = [6, 6, 6, 6, 5],
            ["Berserker"] = [4, 3, 3, 3, 3],
            ["Cleric"] = [6, 6, 6, 6, 6],
            ["Druid"] = [6, 6, 6, 6, 6],
            ["Enchanter"] = [6, 6, 6, 6, 6],
            ["Magician"] = [6, 6, 6, 6, 6],
            ["Monk"] = [3, 2, 2, 3, 4],
            ["Necromancer"] = [6, 6, 6, 6, 6],
            ["Paladin"] = [6, 6, 6, 5, 5],
            ["Ranger"] = [6, 5, 6, 5, 6],
            ["Rogue"] = [4, 3, 3, 3, 4],
            ["Shadow Knight"] = [6, 5, 6, 6, 6],
            ["Shaman"] = [6, 6, 6, 6, 6],
            ["Warrior"] = [3, 3, 2, 3, 4],
            ["Wizard"] = [6, 6, 6, 6, 6],
        });
}
