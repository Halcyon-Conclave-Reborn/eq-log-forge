namespace Forge;

// The game's charm spells, so a charmed mob is never taken for a raider's pet (RaidSide): the spell families with the Charm
// effect in every spell a class casts by that name, or in every one when none is a class's (a mob's: the mobs' Commanding
// Voice charms, the raiders' is a group buff), and the landing messages others see that are mostly a charm's (" has been
// charmed."; not "'s form shimmers.", a mob's Deception that charms no one), so a landing too many spells share to name
// one still counts. Daybreak Game Company's data, taken from a raider's own spell files by Tools/SpellTable and embedded
// in Core as CharmSpells.txt.
public sealed class CharmSpells
{
    private readonly HashSet<string> spells = new(StringComparer.OrdinalIgnoreCase);
    private readonly HashSet<string> messages = new(StringComparer.OrdinalIgnoreCase);

    public static CharmSpells Game { get; } = LoadEmbedded();

    public int SpellCount => spells.Count;
    public int MessageCount => messages.Count;

    // text: CharmSpells.txt's lines, "spell\tfamily" and "message\ttext".
    public CharmSpells(string text)
    {
        foreach (var raw in text.Split('\n'))
        {
            var line = raw.TrimEnd('\r');
            if (line.Length == 0 || line[0] == '#') continue;
            var fields = line.Split('\t');
            if (fields is ["spell", var name]) spells.Add(name);
            else if (fields is ["message", var words]) messages.Add(words);
        }
    }

    private static CharmSpells LoadEmbedded()
    {
        using var stream = typeof(CharmSpells).Assembly.GetManifestResourceStream("Forge.CharmSpells.txt");
        if (stream is null) return new("");
        using var reader = new StreamReader(stream);
        return new(reader.ReadToEnd());
    }

    // Whether a spell a log names is a charm: a family ("Allure Rk. II"), the base of numbered lines, or "A / B" (a landing
    // several spells share, SpellMessages.cs) when every one of them is.
    public bool IsCharm(string? spell) =>
        !string.IsNullOrEmpty(spell) && spell.Split(" / ").All(name =>
            SpellBook.Family(name.Trim()) is var family && (spells.Contains(family) || spells.Contains(SpellTable.Base(family))));

    // Whether the message others see when a spell lands (what follows the target's name) is mostly a charm's.
    public bool IsCharmMessage(string message) => messages.Contains(message);
}
