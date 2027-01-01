namespace Forge;

// The spells and abilities warriors, shadow knights and paladins use to build hate (aggro), for the Tanking tab
// (Core/Tanking.cs, WebForge/wwwroot/tanking.js). Taken from the game's spell data (the spells that add hate) and from the
// guild's tanks. EverQuest logs never show hate, only that an ability was used, so this list is what "used an aggro
// ability" means there.
//
// Officers, to add one: copy a line in its class's block and change the name. The name is the spell or ability without
// its rank or the roman numerals at its end: "Bazu Roar", not "Bazu Roar Rk. II"; "Warlord's Fury", not "Warlord's Fury I".
//   Key: for the ones a tank should always use on a boss. The Tanking tab ticks each key off per fight (used or not).
//        Spells of the same line at different levels share one key, so any of them ticks it off.
//   Landing: for the ones others rarely see started, the words the log shows after the tank's name when it lands on them
//        (" is fueled by the Rage of Rallos Zek."). That line then counts as a use, unless the tank was seen starting it.
public static class AggroAbilities
{
    public const int Warrior = 0, ShadowKnight = 1, Paladin = 2;
    public static readonly string[] Classes = ["Warrior", "Shadow Knight", "Paladin"];

    public sealed record Entry(int Class, string Name, string? Key = null, string? Landing = null);

    public static readonly Entry[] All =
    [
        // Warriors. A guild warrior: "if they aren't clicking Rage of Rallos Zek & Warlord's Fury on a boss, aggro is gonna
        // suck". Scoff and Bazu Roar are the weak ones.
        new(Warrior, "Rage of Rallos Zek", Key: "Rage of Rallos Zek", Landing: " is fueled by the Rage of Rallos Zek."),
        new(Warrior, "Warlord's Fury", Key: "Warlord's Fury"),
        new(Warrior, "Blast of Anger"),
        new(Warrior, "Gut Punch"),
        new(Warrior, "Area Taunt"),
        new(Warrior, "Warlord's Grasp"),
        new(Warrior, "Phalanx of Fury"),
        new(Warrior, "Strike of Ire"),
        new(Warrior, "Sneering Grin"),
        new(Warrior, "Infusion of Rage"),
        new(Warrior, "Rageful Provocation", Landing: " feels the strong desire to provoke their enemies."),
        new(Warrior, "Untamed Provocation", Landing: " feels the strong desire to provoke their enemies."),
        new(Warrior, "Mocking of Lanys", Landing: " assumes a mocking demeanor."),
        new(Warrior, "Spirit of Rage Discipline", Landing: " has been filled with a spirit of rage."),
        new(Warrior, "Scoff"),
        new(Warrior, "Jeer"),
        new(Warrior, "Sneer"),
        new(Warrior, "Scowl"),
        new(Warrior, "Mock"),
        new(Warrior, "Bazu Roar"),
        new(Warrior, "Bazu Bluster"),
        new(Warrior, "Bazu Bellow"),
        new(Warrior, "Rallying Roar"),
        new(Warrior, "Wheeling Blades"),
        new(Warrior, "Maelstrom Blade"),
        new(Warrior, "Whorl Blade"),
        new(Warrior, "Vortex Blade"),
        new(Warrior, "Cyclone Blade"),
        new(Warrior, "Whirlwind Blade"),
        new(Warrior, "Incite"),
        new(Warrior, "Bellow of the Mastruq"),
        new(Warrior, "Ancient: Chaos Cry"),
        new(Warrior, "Anger"),
        new(Warrior, "Ageless Enmity"),

        // Shadow knights. The Terror spells are their main single-target hate spells (a best guess from the spell data
        // until the guild's shadow knights say otherwise).
        new(ShadowKnight, "Terror of Rerekalen", Key: "Terror spells"),
        new(ShadowKnight, "Terror of Jelvalak", Key: "Terror spells"),
        new(ShadowKnight, "Terror of the Soulbleeder", Key: "Terror spells"),
        new(ShadowKnight, "Terror of Vergalid", Key: "Terror spells"),
        new(ShadowKnight, "Terror of Discord", Key: "Terror spells"),
        new(ShadowKnight, "Terror of Thule", Key: "Terror spells"),
        new(ShadowKnight, "Terror of Terris", Key: "Terror spells"),
        new(ShadowKnight, "Terror of Death", Key: "Terror spells"),
        new(ShadowKnight, "Terror of Shadows", Key: "Terror spells"),
        new(ShadowKnight, "Terror of Darkness", Key: "Terror spells"),
        new(ShadowKnight, "Confrontation for Power"),
        new(ShadowKnight, "Charge for Power"),
        new(ShadowKnight, "Trial for Power"),
        new(ShadowKnight, "Challenge for Power"),
        new(ShadowKnight, "Loathing"),
        new(ShadowKnight, "Burst of Spite"),
        new(ShadowKnight, "Revile"),
        new(ShadowKnight, "Vilify"),
        new(ShadowKnight, "Dread Gaze"),
        new(ShadowKnight, "Theft of Agony"),
        new(ShadowKnight, "Explosion of Hatred"),
        new(ShadowKnight, "Explosion of Spite"),
        new(ShadowKnight, "Stream of Hatred"),
        new(ShadowKnight, "Hate's Attraction"),
        new(ShadowKnight, "Veil of Darkness"),
        new(ShadowKnight, "Gorgon Lifedraw"),
        new(ShadowKnight, "Voice of Thule"),
        new(ShadowKnight, "Voice of Terris"),
        new(ShadowKnight, "Gift of Iglum", Landing: "'s body shivers with dark energy."),
        new(ShadowKnight, "Gift of Lanys", Landing: "'s body shivers with dark energy."),
        new(ShadowKnight, "Gift of the Soulbleeder", Landing: "'s body shivers with dark energy."),
        new(ShadowKnight, "Gift of the Wailing Three", Landing: "'s body shivers with dark energy."),
        new(ShadowKnight, "Gift of Draygun", Landing: "'s body shivers with dark energy."),
        new(ShadowKnight, "Ageless Enmity"),

        // Paladins. The Crush spells are their biggest single-target hate spells (a best guess from the spell data until the
        // guild's paladins say otherwise).
        new(Paladin, "Crush of Repentance", Key: "Crush spells"),
        new(Paladin, "Crush of Marr", Key: "Crush spells"),
        new(Paladin, "Crush of Compunction", Key: "Crush spells"),
        new(Paladin, "Crush of the Crying Seas", Key: "Crush spells"),
        new(Paladin, "Lesson of Repentance"),
        new(Paladin, "Lesson of Compunction"),
        new(Paladin, "Lesson of Contrition"),
        new(Paladin, "Lesson of Penitence"),
        new(Paladin, "Confrontation for Honor"),
        new(Paladin, "Charge for Honor"),
        new(Paladin, "Trial for Honor"),
        new(Paladin, "Challenge for Honor"),
        new(Paladin, "Force of Marr"),
        new(Paladin, "Force of the Crying Seas"),
        new(Paladin, "Force of Timorous"),
        new(Paladin, "Force of Prexus"),
        new(Paladin, "Earnest Force"),
        new(Paladin, "Devout Force"),
        new(Paladin, "Solemn Force"),
        new(Paladin, "Sacred Force"),
        new(Paladin, "Force of Piety"),
        new(Paladin, "Ancient: Force of Jeron"),
        new(Paladin, "Ancient: Force of Chaos"),
        new(Paladin, "Force of Disruption"),
        new(Paladin, "Divine Stun"),
        new(Paladin, "Disruptive Persecution"),
        new(Paladin, "Divine Call"),
        new(Paladin, "Beacon of the Righteous"),
        new(Paladin, "Hallowed Lodestar"),
        new(Paladin, "Heroic Bound"),
        new(Paladin, "Serene Command"),
        new(Paladin, "Preservation of Marr", Landing: " is surrounded by the preservation of Marr."),
        new(Paladin, "Preservation of Tunare", Landing: " is surrounded by the ward of Tunare."),
        new(Paladin, "Ageless Enmity"),
    ];

    private static readonly StringComparer Same = StringComparer.OrdinalIgnoreCase;
    private static readonly Dictionary<string, Entry[]> ByName = All.GroupBy(e => e.Name, Same).ToDictionary(g => g.Key, g => g.ToArray(), Same);
    private static readonly Dictionary<string, Entry[]> ByLanding = All.Where(e => e.Landing is not null)
        .GroupBy(e => e.Landing!, Same).ToDictionary(g => g.Key, g => g.ToArray(), Same);

    // Each class's keys, in the list's order.
    public static readonly (int Class, string Key)[] Keys =
        [.. All.Where(e => e.Key is not null).Select(e => (e.Class, e.Key!)).Distinct()];

    // The entry a spell or ability the log names is (any rank), the class's own first; null when it isn't on the list.
    public static Entry? Find(string? spell, int @class = -1)
    {
        if (string.IsNullOrEmpty(spell) || !ByName.TryGetValue(SpellTable.Base(SpellBook.Family(spell)), out var entries)) return null;
        return entries.FirstOrDefault(e => e.Class == @class) ?? entries[0];
    }

    // The entries a landing on target is ("Kirra is fueled by the Rage of Rallos Zek."), none when it's none of theirs.
    public static Entry[] Landed(string text, string target) =>
        target.Length > 0 && text.Length > target.Length && text.StartsWith(target, StringComparison.OrdinalIgnoreCase) &&
        ByLanding.TryGetValue(text[target.Length..], out var entries) ? entries : [];

    // The class only this entry's name belongs to, else -1 (Ageless Enmity is all three's).
    public static int OnlyClass(Entry entry) =>
        ByName[entry.Name] is var entries && entries.All(e => e.Class == entry.Class) ? entry.Class : -1;
}
