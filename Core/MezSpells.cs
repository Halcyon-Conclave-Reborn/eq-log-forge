using System.Globalization;

namespace Forge;

// The game's mesmerize spells, for the Crowd Control tab (CrowdControl.cs): the spell families with the Mesmerize effect
// that hold their target for more than a tick, and the landing messages others see that are mostly theirs (" gazes happily
// into space."), so a landing too many spells share to name one still counts. Daybreak Game Company's data, taken from a
// raider's own spell files by Tools/SpellTable and embedded in Core as MezSpells.txt.
public sealed class MezSpells
{
    private readonly Dictionary<string, (int Cast, int Seconds, string Message)> spells = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, int> messages = new(StringComparer.OrdinalIgnoreCase);

    public static MezSpells Game { get; } = LoadEmbedded();

    public int SpellCount => spells.Count;
    public int MessageCount => messages.Count;

    // text: MezSpells.txt's lines, "spell\tfamily\tcast\tseconds\tmessage" and "message\ttext\tseconds".
    public MezSpells(string text)
    {
        foreach (var raw in text.Split('\n'))
        {
            var line = raw.TrimEnd('\r');
            if (line.Length == 0 || line[0] == '#') continue;
            var fields = line.Split('\t');
            if (fields is ["spell", var name, var cast, var seconds, var message])
                spells[name] = (Number(cast), Number(seconds), message);
            else if (fields is ["message", var words, var longest]) messages[words] = Number(longest);
        }
        static int Number(string value) => int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var n) ? n : 0;
    }

    private static MezSpells LoadEmbedded()
    {
        using var stream = typeof(MezSpells).Assembly.GetManifestResourceStream("Forge.MezSpells.txt");
        if (stream is null) return new("");
        using var reader = new StreamReader(stream);
        return new(reader.ReadToEnd());
    }

    // Whether a spell a log names is a mez: a family ("Ensorcelling Wave Rk. III"), the base of numbered lines ("Beam of
    // Slumber"), or "A / B" (a landing several spells share, SpellMessages.cs) when every one of them is.
    public bool IsMez(string? spell) =>
        !string.IsNullOrEmpty(spell) && spell.Split(" / ").All(name => Find(name) is not null);

    // Whether the message others see when a spell lands (what follows the target's name) is mostly a mez's.
    public bool IsMezMessage(string message) => messages.ContainsKey(message);

    // How long a mez lasts at most, in seconds: the spell's, else the longest of the mezzes that use the message.
    public int? Seconds(string? spell, string message)
    {
        var named = string.IsNullOrEmpty(spell) ? [] : spell.Split(" / ").Select(Find).ToArray();
        if (named.Length > 0 && named.All(s => s is not null)) return named.Max(s => s!.Value.Seconds) is > 0 and var most ? most : null;
        return messages.TryGetValue(message, out var longest) && longest > 0 ? longest : null;
    }

    // The mez families a cast of this spell ("Dara begins casting Ensorcelling Wave Rk. III.") can land with this message.
    public bool Lands(string? cast, string message) =>
        Find(cast) is { } mez && (mez.Message.Length == 0 || mez.Message.Equals(message, StringComparison.OrdinalIgnoreCase));

    // A cast's longest cast time, for how soon after it began its landing comes.
    public int CastSeconds(string? spell) => Find(spell)?.Cast ?? 0;

    private (int Cast, int Seconds, string Message)? Find(string? name)
    {
        if (string.IsNullOrEmpty(name)) return null;
        var family = SpellBook.Family(name.Trim());
        return spells.TryGetValue(family, out var mez) ? mez : spells.TryGetValue(SpellTable.Base(family), out mez) ? mez : null;
    }
}
