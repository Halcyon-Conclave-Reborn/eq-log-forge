using System.IO.Compression;
using Forge;

namespace ForgeServer;

public sealed record CleanClip(string Path, string[] Characters, string Server, int Lines);

// What people upload. Inspect is the quick check when an upload is confirmed; Clean re-filters every log in the zip with
// EQ Log Clipper's allowlist (RaidClip), so only combat, casts, zoning and raid notices are ever stored, even if someone
// sends a whole raw log full of tells.
public static class Clips
{
    private const int MaxEntries = 24;
    // A 25 MB zip of raw raid logs is about 250 MB of text; a whole raid's lines from one log are a few MB.
    public const long MaxExpanded = 512L << 20, MaxKept = 32L << 20;

    // The logs Forge recognizes in the zip (eqlog_<Character>_<server>...).
    public static IReadOnlyList<LogSource> Inspect(string zip)
    {
        if (new FileInfo(zip).Length > Rules.MaxUploadBytes) throw new RuleException(Rules.TooBig);
        try
        {
            using (var archive = ZipFile.OpenRead(zip))
            {
                if (archive.Entries.Count > MaxEntries) throw new RuleException($"That zip holds more than {MaxEntries} files.");
                if (archive.Entries.Sum(e => e.Length) > MaxExpanded) throw new RuleException($"That zip expands to more than {MaxExpanded >> 20} MB. {SendAClip}");
            }
            var logs = LogReader.Discover([zip]);
            if (logs.Count == 0)
                throw new RuleException("No EverQuest logs in that zip. Logs must keep their game names, like " +
                    "eqlog_Name_server.txt; a clip from EQ Log Forge or EQ Log Clipper already has them.");
            if (logs.Select(l => l.Server).Distinct(StringComparer.OrdinalIgnoreCase).Count() > 1)
                throw new RuleException("That zip mixes logs from different servers.");
            return logs;
        }
        catch (InvalidDataException)
        {
            throw new RuleException("That file isn't a readable zip.");
        }
    }

    // Writes a new zip of the allowlisted lines into folder. Logs left with no lines are dropped. The sizes a zip declares
    // can lie, so the budget counts what is actually read and kept.
    public static CleanClip Clean(string zip, string folder, CancellationToken token = default, ClipBudget? budget = null)
    {
        var logs = Inspect(zip);
        budget ??= new ClipBudget(MaxExpanded, MaxKept);
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var parts = new List<ClipPart>();
        try
        {
            foreach (var log in logs)
            {
                var part = RaidClip.Filter(log, Entry(log, names), token, budget);
                if (part.Kept > 0) parts.Add(part);
            }
        }
        catch (ClipTooLargeException e)
        {
            throw new RuleException($"That zip is too big to check. {e.Message} {SendAClip}");
        }
        if (parts.Count == 0) throw new RuleException("That zip has no combat or raid lines to share.");
        var saved = RaidClip.Save(parts, folder);
        return new(saved.Path, parts.Select(p => p.Source.Character).Distinct(StringComparer.OrdinalIgnoreCase).ToArray(),
            parts[0].Source.Server.ToLowerInvariant(), parts.Sum(p => p.Kept));
    }

    private const string SendAClip = "Send a clip of just the raid (EQ Log Forge or EQ Log Clipper makes one).";

    // The log's own file name, as a plain text file, numbered if the zip has two with the same name.
    private static string Entry(LogSource log, HashSet<string> taken)
    {
        var name = Path.GetFileName(log.Entry!);
        if (name.EndsWith(".gz", StringComparison.OrdinalIgnoreCase)) name = name[..^3];
        if (!name.EndsWith(".txt", StringComparison.OrdinalIgnoreCase) && !name.EndsWith(".log", StringComparison.OrdinalIgnoreCase))
            name += ".txt";
        var stem = Path.GetFileNameWithoutExtension(name);
        var extension = Path.GetExtension(name);
        for (var copy = 2; !taken.Add(name); copy++) name = $"{stem} ({copy}){extension}";
        return name;
    }
}
