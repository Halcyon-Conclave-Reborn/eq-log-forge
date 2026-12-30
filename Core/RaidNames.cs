namespace Forge;

// The raids of every expansion by name (RaidNames.Data.cs, read from the game's raid achievements), so the name of a zone
// or shared task in a log can be told from a group mission's: "Tick Tock" is a raid, "Hippity Hoppity Kill" isn't.
public static partial class RaidNames
{
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    // Raid instances whose zone name doesn't hold the raid's. Tick Tock is Gananorn's raid against The Nightmare Clock;
    // Guardian of the House is Lilth's ("House of Thule - Second Floor is now available to you.").
    private static readonly Dictionary<string, string> Instances = new(Names)
    {
        ["House of Thule - First Floor"] = "Tick Tock",
        ["House of Thule - Second Floor"] = "Guardian of the House"
    };

    private static readonly Lazy<Dictionary<string, string>> Raids = new(Load);

    // The raid a zone, task or boss is, as the game spells it; null when it's none. Raid instances are often named
    // "zone: raid" or "zone - raid" ("The Well: Terror in the Dark").
    public static string? Find(string name)
    {
        name = name.Trim();
        if (Instances.TryGetValue(name, out var raid) || Raids.Value.TryGetValue(name, out raid)) return raid;
        var cut = Math.Max(name.LastIndexOf(": ", StringComparison.Ordinal) + 2, name.LastIndexOf(" - ", StringComparison.Ordinal) + 3);
        return cut > 2 && Raids.Value.TryGetValue(name[cut..], out raid) ? raid : null;
    }

    private static Dictionary<string, string> Load()
    {
        var raids = Data.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(line => line[(line.LastIndexOf('|') + 1)..]).ToArray();
        var found = new Dictionary<string, string>(Names);
        foreach (var raid in raids) found.TryAdd(raid, raid);
        // Some achievements name a raid after the NPC who gives it: "A Worrisome Shade - Shei Vinitras".
        foreach (var raid in raids)
            if (raid.LastIndexOf(" - ", StringComparison.Ordinal) is var cut and > 0) found.TryAdd(raid[(cut + 3)..], raid[(cut + 3)..]);
        return found;
    }
}
