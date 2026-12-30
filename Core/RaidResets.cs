namespace Forge;

// Lines the game writes when a raid event gives up on the raid and resets, so a try ends there as a failed one even when
// few raiders died. Each is the game's whole sentence, matched exactly, so chat that quotes one never counts. Clips keep
// them (RaidClip); the master log never does. Taken from raid trigger packs, with the raid each belongs to (RaidNames);
// only The Force of Eternity's has been seen in logs so far. Add a raid's reset line here when one is known.
public static class RaidResets
{
    private static readonly Dictionary<string, string> Lines = new(StringComparer.Ordinal)
    {
        // Printed to each raider; the event can be pulled again about five minutes later.
        ["As Miragul loses interest in you, the scene before you fades."] = "The Force of Eternity",
        ["Your lack of attention to the battle gives the enemy a chance to recover and reset their defenses."] = "Burn Out",
        ["The Queen grows bored. You have failed."] = "Queen Velazul Di`Zok",
        ["The great Cactiikii flees while you are not paying attention."] = "Fell Foliage",
        ["The Sathir family returns to their dark toiling."] = "The Sathir Line"
    };

    // Every line is checked, so most are turned away by length before any lookup.
    private static readonly HashSet<int> Lengths = [.. Lines.Keys.Select(l => l.Length)];

    // One reset seen by several logs, after their clocks are aligned.
    private static readonly TimeSpan Same = TimeSpan.FromSeconds(30);

    // The raid a reset line belongs to, or null when the line isn't one.
    public static string? RaidOf(string line) =>
        Lengths.Contains(line.Length) && Lines.TryGetValue(line, out var raid) ? raid : null;

    // When the raid's events reset, on the reference clock: once per reset, however many logs saw it.
    public static DateTime[] Times(Raid raid)
    {
        var times = new List<DateTime>();
        foreach (var reset in raid.Boundaries.Where(b => b.Kind == EventKind.Reset).OrderBy(b => b.Time))
            if (times.Count == 0 || reset.Time - times[^1] > Same) times.Add(reset.Time);
        return [.. times];
    }
}
