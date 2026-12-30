namespace Forge;

// Why another log on the same computer did or didn't go into a raid clip beside the chosen character's log.
public enum BoxedVerdict
{
    Boxed, Renamed, SameCharacter, OtherServer, NotWrittenSince, NoLines, LittleCombat, SmallerCopy
}

// The clipper's rule for boxed characters: other characters' logs from the same server, written since the raid began,
// with at least ten combat lines during the raid. When one character has several such logs, the fullest is used.
public static class BoxedLogs
{
    public const int MinimumCombat = 10;

    // Whether a log can't be boxed without reading it, or null when it has to be clipped to tell.
    public static BoxedVerdict? Screen(LogSource other, LogSource main, DateTime raidStart, DateTime lastWritten)
    {
        if (other.NeedsIdentity) return BoxedVerdict.Renamed;
        if (other.Character.Equals(main.Character, StringComparison.OrdinalIgnoreCase)) return BoxedVerdict.SameCharacter;
        if (!other.Server.Equals(main.Server, StringComparison.OrdinalIgnoreCase)) return BoxedVerdict.OtherServer;
        return lastWritten < raidStart - RaidClip.Lead ? BoxedVerdict.NotWrittenSince : null;
    }

    public static BoxedVerdict Judge(ClipPart part) =>
        part.Scanned == 0 ? BoxedVerdict.NoLines : part.Combat < MinimumCombat ? BoxedVerdict.LittleCombat : BoxedVerdict.Boxed;

    // One part per character, the one keeping the most lines, in the order the characters first appear.
    public static List<ClipPart> Best(IEnumerable<ClipPart> parts) =>
        parts.GroupBy(p => p.Source.Character, StringComparer.OrdinalIgnoreCase).Select(g => g.MaxBy(p => p.Kept)!).ToList();
}
