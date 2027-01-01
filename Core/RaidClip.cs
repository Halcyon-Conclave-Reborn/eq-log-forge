using System.Buffers.Binary;
using System.IO.Compression;

namespace Forge;

public sealed record ClipResult(string Path, IReadOnlyList<ClipPart> Parts)
{
    public int Kept => Parts.Sum(p => p.Kept);
}

// One character's shareable lines for one raid, held in memory until they are zipped.
public sealed class ClipPart
{
    internal ClipPart(LogSource source, DateTime start, string entry, byte[] text, int kept, int scanned, int combat,
        DateTime first, DateTime last)
    {
        Source = source;
        Start = start;
        Entry = entry;
        Text = text;
        Kept = kept;
        Scanned = scanned;
        Combat = combat;
        First = first;
        Last = last;
    }

    public LogSource Source { get; }
    public DateTime Start { get; }
    // The file name inside the archive. Forge reads the character and server from it.
    public string Entry { get; }
    internal byte[] Text { get; }
    public int Kept { get; }
    public int Scanned { get; }
    // Recognized combat lines between the raid's start and end, without the lead-in and tail.
    public int Combat { get; }
    public DateTime First { get; }
    public DateTime Last { get; }
}

// Copies one raid from character logs into a small archive for sharing. This is an allowlist: a line is kept
// only when Forge recognizes it as combat, a cast, an observer status, a zone change, a raid notice, a pet naming
// its owner ("Fennix says, 'My leader is Orlen.'", exactly that sentence, which EQLogParser uses to assign the pet),
// a pet telling its owner what it attacks ("Fennix told you, 'Attacking a gnoll Master.'", exactly the game's sentence,
// and only when that pet fought that mob in the span: players' tells read "tells you", never "told you"),
// a loot line: rolls and their results, looted items, hand-outs, /random results, master looter changes and
// "has been defeated by a group of hardy adventurers" announcements, your own shared task being assigned, timed,
// ended or left (later expansions' raids are shared tasks), or a raid event's reset message (RaidResets), each matched
// as the game's whole sentence, or a spell message, exactly the game's text: a landing on someone else (a name followed
// by the spell's message), a landing on you, a spell wearing off you or one of your own spells wearing off someone ("Your
// Mesmerize spell has worn off of a gnoll.", Core/SpellMessages.cs). It also keeps the game's own
// ability, interrupt, unconscious, taunt and mez break ("A gnoll has been awakened by Bob.") messages, and what a mob
// says, shouts or emotes when MobSpeech finds the speaker is a mob in this span of the log and never a player in the
// file (a charmed raider could pass for one).
// Tells, /em emotes (which the game starts with ":"), guild, group, raid and channel chat are
// never copied. Kept lines are byte-for-byte the original text.
public static class RaidClip
{
    public static readonly TimeSpan Lead = TimeSpan.FromMinutes(10);
    public static readonly TimeSpan Tail = TimeSpan.FromMinutes(5);

    public static string Name(LogSource source, DateTime start) =>
        $"eqlog_{source.Character}_{source.Server}_raid_{start:yyyy-MM-dd_HHmm}";

    public static ClipResult Write(LogSource source, DateTime start, DateTime end, string folder,
        CancellationToken token = default) => Save([Collect(source, start, end, token)], folder);

    public static ClipPart Collect(LogSource source, DateTime start, DateTime end, CancellationToken token = default)
    {
        if (source.NeedsIdentity) throw new ArgumentException("Choose the character who recorded this log first.");
        if (end < start) throw new ArgumentException("The raid ends before it starts.");
        return Copy(source, start, end, start - Lead, end + Tail, Name(source, start) + ".txt", token);
    }

    // The whole log through the same allowlist, for the shared-raid server: whatever someone uploads, only these lines
    // are kept. A clip made by Collect passes through unchanged. entry is the file name to give it in an archive.
    // budget, shared by every log of one upload, stops a small zip that expands to gigabytes.
    public static ClipPart Filter(LogSource source, string entry, CancellationToken token = default, ClipBudget? budget = null)
    {
        if (source.NeedsIdentity) throw new ArgumentException("Choose the character who recorded this log first.");
        return Copy(source, DateTime.MinValue, DateTime.MaxValue, DateTime.MinValue, DateTime.MaxValue, entry, token, budget);
    }

    // Lines from `from` through `to`, after the last zone entered before them. Combat counts between start and end.
    // Mob speech (MobSpeech) is decided once every line of the file has been seen, so kept lines wait until then.
    private static ClipPart Copy(LogSource source, DateTime start, DateTime end, DateTime from, DateTime to, string entry,
        CancellationToken token, ClipBudget? budget = null)
    {
        int scanned = 0, combat = 0;
        var lines = new List<(int Number, DateTime Time, string Line)>();
        var said = new List<(int Number, DateTime Time, string Line, string Action)>();
        // Pets' reports to their owner wait until the whole span shows whom each pet fought; "\n" never joins names.
        var reports = new List<(int Number, DateTime Time, string Line, string Fight)>();
        var fought = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var speakers = new MobSpeech(source.Character);
        // The last zone entered before the raid tells the parser where the raid began.
        string? zone = null, loading = null;
        LogReader.ScanLines(source, token, (time, number, line, action) =>
        {
            if (time < from || time > to) speakers.SeeElsewhere(time, number, action);
            if (time < from)
            {
                if (action.StartsWith("You have entered ", StringComparison.Ordinal) &&
                    EqParser.Parse(time, number, source.Character, action.ToString()) is { Kind: EventKind.Zone })
                    (zone, loading) = (line.ToString(), null);
                else if (action.Equals("LOADING, PLEASE WAIT...", StringComparison.OrdinalIgnoreCase))
                    loading = line.ToString();
                return;
            }
            if (time > to) return;
            scanned++;
            var text = action.ToString();
            var parsed = EqParser.Parse(time, number, source.Character, text);
            speakers.See(text, parsed);
            if (parsed == null && !SessionFinder.IsRaidNotice(action, source.Character))
            {
                if (MobSpeech.MaybeSpeech(text)) said.Add((number, time, line.ToString(), text));
                return;
            }
            if (parsed is { IsCombat: true } && time >= start && time <= end) combat++;
            if (parsed is { Kind: EventKind.Damage or EventKind.Defense, Actor.Length: > 0, Target.Length: > 0 })
            {
                fought.Add($"{parsed.Actor}\n{parsed.Target}");
                fought.Add($"{parsed.Target}\n{parsed.Actor}");
            }
            if (parsed != null && EqParser.IsPetReport(parsed))
            {
                reports.Add((number, time, line.ToString(), $"{parsed.Actor}\n{EqParser.PetReportMob(parsed)}"));
                return;
            }
            budget?.Keep(line.Length + 2);
            lines.Add((number, time, line.ToString()));
        }, read: budget == null ? null : budget.Read);

        speakers.Finish();
        var added = false;
        foreach (var (number, time, line, action) in said)
            if (EqParser.Parse(time, number, source.Character, action, speakers) is { Kind: EventKind.Speech })
            {
                budget?.Keep(line.Length + 2);
                lines.Add((number, time, line));
                added = true;
            }
        // A report is kept only when its pet fought that mob in this span (either hit the other, or tried to).
        foreach (var (number, time, line, fight) in reports)
            if (fought.Contains(fight))
            {
                budget?.Keep(line.Length + 2);
                lines.Add((number, time, line));
                added = true;
            }
        if (added) lines.Sort((a, b) => a.Number.CompareTo(b.Number));

        using var buffer = new MemoryStream();
        using (var writer = new StreamWriter(buffer, LogReader.LegacyEncoding, leaveOpen: true) { NewLine = "\r\n" })
        {
            if (lines.Count > 0)
            {
                if (zone != null) budget?.Keep(zone.Length + 2);
                if (loading != null) budget?.Keep(loading.Length + 2);
                if (zone != null) writer.WriteLine(zone);
                if (loading != null) writer.WriteLine(loading);
            }
            foreach (var kept in lines) writer.WriteLine(kept.Line);
        }
        DateTime first = lines.Count > 0 ? lines[0].Time : default, last = lines.Count > 0 ? lines[^1].Time : default;
        return new(source, start == DateTime.MinValue ? first : start, entry, buffer.ToArray(), lines.Count, scanned, combat, first, last);
    }

    // One archive with a file per character. Several characters share it when one person boxes them in the same raid.
    // The same parts give the same bytes wherever it runs, in the Windows clipper or in a browser: each file is dated
    // by its last line, has no attributes and is marked as made on Windows.
    public static ClipResult Save(IReadOnlyList<ClipPart> parts, string folder)
    {
        if (parts.Count == 0) throw new ArgumentException("Nothing to save.");
        if (parts.FirstOrDefault(p => p.Kept == 0) is { } empty)
            throw new InvalidDataException($"No combat or raid lines for {empty.Source.Character} around that raid.");
        if (parts.DistinctBy(p => p.Entry, StringComparer.OrdinalIgnoreCase).Count() != parts.Count)
            throw new ArgumentException("Choose one log per character.");
        var lead = parts[0].Source;
        var name = parts.Count == 1
            ? Path.GetFileNameWithoutExtension(parts[0].Entry)
            : $"eqlog_{string.Join("+", parts.Select(p => p.Source.Character))}_{lead.Server}_raid_{parts[0].Start:yyyy-MM-dd_HHmm}";
        Directory.CreateDirectory(folder);
        var path = Path.Combine(folder, name + ".zip");
        for (var copy = 2; File.Exists(path); copy++)
            path = Path.Combine(folder, $"{name} ({copy}).zip");
        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var zip = new ZipArchive(File.Open(temp, FileMode.CreateNew, FileAccess.Write), ZipArchiveMode.Create))
                foreach (var part in parts)
                {
                    var entry = zip.CreateEntry(part.Entry, CompressionLevel.SmallestSize);
                    entry.LastWriteTime = new(DateTime.SpecifyKind(part.Last, DateTimeKind.Unspecified), TimeSpan.Zero);
                    entry.ExternalAttributes = 0;
                    using var stream = entry.Open();
                    stream.Write(part.Text);
                }
            MadeOnWindows(temp);
            File.Move(temp, path);
        }
        finally
        {
            File.Delete(temp);
        }
        return new(path, parts);
    }

    // .NET marks each file in an archive with the system it ran on: 0 (Windows) in the clipper, 3 (Unix) in a browser.
    // Windows' mark goes everywhere, so files with no attributes read as ordinary files on any system.
    private static void MadeOnWindows(string path)
    {
        using var file = File.Open(path, FileMode.Open, FileAccess.ReadWrite);
        Span<byte> end = stackalloc byte[22];
        file.Seek(-end.Length, SeekOrigin.End);
        file.ReadExactly(end);
        var count = BinaryPrimitives.ReadUInt16LittleEndian(end[10..]);
        var size = BinaryPrimitives.ReadUInt32LittleEndian(end[12..]);
        var offset = BinaryPrimitives.ReadUInt32LittleEndian(end[16..]);
        if (BinaryPrimitives.ReadUInt32LittleEndian(end) != 0x06054b50 || offset == uint.MaxValue)
            throw new InvalidDataException("The archive just written has no end record.");
        var directory = new byte[size];
        file.Position = offset;
        file.ReadExactly(directory);
        for (int at = 0, i = 0; i < count; i++)
        {
            directory[at + 5] = 0;
            at += 46 + BinaryPrimitives.ReadUInt16LittleEndian(directory.AsSpan(at + 28)) +
                BinaryPrimitives.ReadUInt16LittleEndian(directory.AsSpan(at + 30)) +
                BinaryPrimitives.ReadUInt16LittleEndian(directory.AsSpan(at + 32));
        }
        file.Position = offset;
        file.Write(directory);
    }
}

// Limits on what one upload may cost to filter: characters read after decompression (zip and gzip sizes are only what
// the file claims) and characters kept in memory until the clip is saved.
public sealed class ClipBudget(long maxRead, long maxKept)
{
    private long read, kept;

    internal void Read(int count)
    {
        read += count;
        if (read > maxRead) throw new ClipTooLargeException($"The logs expand to more than {maxRead >> 20} MB.");
    }

    internal void Keep(int count)
    {
        kept += count;
        if (kept > maxKept) throw new ClipTooLargeException($"The logs hold more than {maxKept >> 20} MB of combat and raid lines.");
    }
}

public sealed class ClipTooLargeException(string message) : Exception(message);
