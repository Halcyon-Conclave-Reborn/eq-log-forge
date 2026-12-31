namespace Forge;

// Lines the game writes when a raid event gives up on the raid and resets, so a try ends there as a failed one even when
// few raiders died. Each is the game's whole sentence, matched exactly, so chat that quotes one never counts. Clips keep
// them (RaidClip); the master log never does. Taken from raid triggers and raiders' logs, with the raid each belongs to
// (RaidNames). A line is listed only when its exact text is certain: seen in raiders' logs, or matched as the whole line
// by its trigger (^...$). Most reset triggers look for their text anywhere in a line, so they don't say where the line
// starts or ends; add one here once a log shows the whole line.
public static class RaidResets
{
    private static readonly Dictionary<string, string> Lines = new(StringComparer.Ordinal)
    {
        // Printed to each raider; the event can be pulled again about five minutes later. Seen in logs.
        ["As Miragul loses interest in you, the scene before you fades."] = "The Force of Eternity",
        // Not seen in logs yet; its trigger matches exactly this line.
        ["The Queen grows bored. You have failed."] = "Queen Velazul Di`Zok",
        // Seen in a real log; no trigger has it. Printed early in Tick Tock after rotdogs killed eleven raiders; the
        // clock was killed later that night.
        ["Alas, time is against you and you have failed."] = "Tick Tock"
    };

    // Every line is checked, so most are turned away by length before any lookup.
    private static readonly HashSet<int> Lengths = [.. Lines.Keys.Select(l => l.Length)];
    private static readonly Dictionary<string, string>.AlternateLookup<ReadOnlySpan<char>> ByText =
        Lines.GetAlternateLookup<ReadOnlySpan<char>>();

    // One reset seen by several logs, after their clocks are aligned.
    private static readonly TimeSpan Same = TimeSpan.FromSeconds(30);

    // The raid a reset line belongs to, or null when the line isn't one.
    public static string? RaidOf(ReadOnlySpan<char> line) =>
        Lengths.Contains(line.Length) && ByText.TryGetValue(line, out var raid) ? raid : null;

    // When the raid's events reset, on the reference clock: once per reset, however many logs saw it.
    public static DateTime[] Times(Raid raid)
    {
        var times = new List<DateTime>();
        foreach (var reset in raid.Boundaries.Where(b => b.Kind == EventKind.Reset).OrderBy(b => b.Time))
            if (times.Count == 0 || reset.Time - times[^1] > Same) times.Add(reset.Time);
        return [.. times];
    }
}
