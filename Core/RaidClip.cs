using System.Buffers.Binary;
using System.IO.Compression;
using System.Runtime.InteropServices;

namespace Forge;

public sealed record ClipResult(string Path, IReadOnlyList<ClipPart> Parts)
{
    public int Kept => Parts.Sum(p => p.Kept);
}

// One character's shareable lines for one raid, held in memory until they are zipped.
public sealed class ClipPart
{
    internal ClipPart(LogSource source, DateTime start, string entry, byte[] text, int kept, int scanned, int combat,
        DateTime first, DateTime last, IReadOnlyList<LogSource>? sources = null, bool keepsBlocks = false)
    {
        Source = source;
        Sources = sources ?? [source];
        Start = start;
        Entry = entry;
        Text = text;
        Kept = kept;
        Scanned = scanned;
        Combat = combat;
        First = first;
        Last = last;
        KeepsBlocks = keepsBlocks;
    }

    public LogSource Source { get; }
    // Every file the lines came from: more than one when the character's log is split across files.
    public IReadOnlyList<LogSource> Sources { get; }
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
    // The clip begins with RaidClip.Header: its log showed the spells that did not take hold, so this keeps them.
    public bool KeepsBlocks { get; }
}

// Copies one raid from character logs into a small archive for sharing. This is an allowlist: a line is kept
// only when Forge recognizes it as combat, a cast, an observer status, a zone change, a raid or group notice (who
// joined or left your raid or group, mercenaries included, and who leads it), the game's note that you saved a raid
// roster ("Outputfile Complete: RaidRoster_teek-20261227-190014.txt", no other /outputfile note), a pet naming
// its owner ("Fennix says, 'My leader is Orlen.'", exactly that sentence, which EQLogParser uses to assign the pet),
// a pet telling its owner what it attacks ("Fennix told you, 'Attacking a gnoll Master.'", exactly the game's sentence,
// and only when that pet fought that mob in the span: players' tells read "tells you", never "told you"),
// a loot line: rolls and their results, looted items, hand-outs, /random results, master looter changes and
// "has been defeated by a group of hardy adventurers" announcements, your own shared task being assigned, timed,
// ended or left (later expansions' raids are shared tasks), or a raid event's reset message (RaidResets), each matched
// as the game's whole sentence, or a spell message, exactly the game's text: a landing on someone else (a name followed
// by the spell's message), a landing on you, a spell wearing off you or one of your own spells wearing off someone ("Your
// Mesmerize spell has worn off of a gnoll.", Core/SpellMessages.cs), or one of your own spells that did not take hold
// ("Your Mammoth's Force Rk. III spell did not take hold on Nova. (Blocked by Arcane Distillect Effect.)"). It also
// keeps the game's own ability, interrupt, unconscious, taunt and mez break ("A gnoll has been awakened by Bob.")
// messages, and what a mob says, shouts or emotes when MobSpeech finds the speaker is a mob in this span of the log and
// never a player in the file (a charmed raider could pass for one). Tells, /em emotes (which the game starts with ":"),
// guild, group, raid and channel chat are never copied. Kept lines are byte-for-byte the original text, after the
// clip's Header.
public static class RaidClip
{
    // A clip's first line, with no timestamp, so log readers pass it by: "EQ Log Forge clip, version 2". Version 2 and
    // later clips keep the caster's "did not take hold" lines (BlockedBuff); a clip without it is older and never had
    // them. It is written only when the log it came from had them (BlockEvidence): a raw log, or a clip with this
    // line. A clip of several files gets it only when they had them for all of its time.
    public const int Version = 2;
    public const string Header = "EQ Log Forge clip, version 2";
    private const string HeaderStart = "EQ Log Forge clip, version ";
    public static readonly TimeSpan Lead = TimeSpan.FromMinutes(10);
    public static readonly TimeSpan Tail = TimeSpan.FromMinutes(5);

    internal static bool IsHeader(ReadOnlySpan<char> line) =>
        line.StartsWith(HeaderStart, StringComparison.Ordinal) &&
        int.TryParse(line[HeaderStart.Length..], System.Globalization.NumberStyles.None,
            System.Globalization.CultureInfo.InvariantCulture, out var version) && version >= Version;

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

    // One character's log in several files (EverQuest started a new file after a relog, the raider played on another
    // install or computer, or a log archiver moved the older part away): the raid's lines from all of them, as from one
    // log. Mob speech is told from every file's lines together. A line in more than one file (a copy, or an older copy
    // of the same log) is kept once: as many times as the file holding it most often has it.
    public static ClipPart Collect(IReadOnlyList<LogSource> parts, DateTime start, DateTime end, CancellationToken token = default)
    {
        if (parts.Count == 0) throw new ArgumentException("Choose a log first.");
        if (parts.Count == 1) return Collect(parts[0], start, end, token);
        if (parts.Any(p => p.NeedsIdentity)) throw new ArgumentException("Choose the character who recorded this log first.");
        var lead = parts[0];
        if (parts.Any(p => !p.Character.Equals(lead.Character, StringComparison.OrdinalIgnoreCase) ||
                !p.Server.Equals(lead.Server, StringComparison.OrdinalIgnoreCase)))
            throw new ArgumentException("Those files are different characters' logs.");
        if (end < start) throw new ArgumentException("The raid ends before it starts.");
        var speakers = new MobSpeech(lead.Character);
        var found = parts.Select(p => Gather(p, lead.Character, start, end, start - Lead, end + Tail, speakers, token,
            count: true)).ToList();
        speakers.Finish();
        // The file that begins first goes first, so one second's lines on both sides of a cut stay in order.
        var ranked = found.Select((f, i) => (Found: f, Index: i)).OrderBy(f => f.Found.Began ?? DateTime.MaxValue)
            .ThenBy(f => f.Index).Select(f => f.Found).ToList();
        // A pet's report counts its fight in any of the files (a relog can come between the two).
        var fought = found.SelectMany(f => f.Fought).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var lines = Merge(ranked.Select(f => Kept(f, lead.Character, speakers, null, fought)).ToList(), l => l.Time, l => l.Line);
        // The last zone entered before the raid in any of the files, and a loading screen after it.
        var before = new List<(DateTime Time, int Rank, bool Zone, string Line)>();
        for (var rank = 0; rank < ranked.Count; rank++)
        {
            if (ranked[rank].Zone is { } entered) before.Add((entered.Time, rank, true, entered.Line));
            if (ranked[rank].Loading is { } screen) before.Add((screen.Time, rank, false, screen.Line));
        }
        string? zone = null, loading = null;
        foreach (var e in before.OrderBy(e => e.Time).ThenBy(e => e.Rank).ThenBy(e => !e.Zone))
        {
            if (e.Zone) zone = e.Line;
            loading = e.Zone ? null : e.Line;
        }
        var most = new Dictionary<ulong, int>();
        foreach (var f in found)
            foreach (var (hash, n) in f.Seen!)
                if (n > most.GetValueOrDefault(hash)) most[hash] = n;
        // Each file is judged on its own: an older clip with a raw log or a newer clip of other times would leave the
        // older clip's times without blocks, so the clip says it keeps them only when no file that doesn't covers any
        // time the others don't (an older clip beside the raw log it came from adds nothing).
        var evidence = found.Select(f => f.Evidence).ToList();
        var keeps = BlockEvidence.Judge(evidence);
        var keepsBlocks = keeps.Contains(true) && BlockEvidence.Unkept(evidence, keeps).Count == 0;
        return Part(lead, start, Name(lead, start) + ".txt", lines, most.Values.Sum(), zone, loading, sources: parts,
            keepsBlocks: keepsBlocks);
    }

    // The whole log through the same allowlist, for the shared-raid server: whatever someone uploads, only these lines
    // are kept. A clip made by Collect passes through unchanged, its Header too; an older clip gets none, and a raw log
    // gets one. entry is the file name to give it in an archive.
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
        var speakers = new MobSpeech(source.Character);
        var found = Gather(source, source.Character, start, end, from, to, speakers, token, budget);
        speakers.Finish();
        var lines = Kept(found, source.Character, speakers, budget, found.Fought);
        return Part(source, start, entry, lines, found.Scanned, found.Zone?.Line, found.Loading?.Line, budget,
            keepsBlocks: BlockEvidence.Judge([found.Evidence])[0]);
    }

    private readonly record struct Candidate(int Number, DateTime Time, string Line, bool Combat);

    // What one file holds for a clip. Lines: the lines kept as they were read, before mob speech is decided. Said:
    // lines that may be a mob speaking. Zone: the last zone entered before the window, and Loading a loading screen
    // after it (the last one, when no zone was entered). Began: the file's first stamp. Seen: how many times each line
    // of the window (by Hash) is in the file, when counted. Marked: the file begins with a clip's Header. Dropped: lines
    // of the window the allowlist does not keep, once Kept has decided mob speech and pets' reports. Covered: the times
    // the window's lines cover.
    private sealed class Gathered
    {
        public List<Candidate> Lines { get; } = [];
        public List<(int Number, DateTime Time, string Line, string Action)> Said { get; } = [];
        // Pets' reports to their owner, kept once the whole span shows whom each pet fought ("pet\nmob"; "\n" never joins
        // names), and every pair that hit or tried to hit each other, both ways round.
        public List<(int Number, DateTime Time, string Line, string Fight)> Reports { get; } = [];
        public HashSet<string> Fought { get; } = new(StringComparer.OrdinalIgnoreCase);
        public (DateTime Time, string Line)? Zone { get; set; }
        public (DateTime Time, string Line)? Loading { get; set; }
        public int Scanned { get; set; }
        public DateTime? Began { get; set; }
        public Dictionary<ulong, int>? Seen { get; init; }
        public bool Marked { get; set; }
        public int Dropped { get; set; }
        public Coverage Covered { get; } = new();
        public BlockEvidence Evidence => new(Marked, Dropped, Scanned, Covered);
    }

    private static Gathered Gather(LogSource source, string character, DateTime start, DateTime end, DateTime from,
        DateTime to, MobSpeech speakers, CancellationToken token, ClipBudget? budget = null, bool count = false)
    {
        var found = new Gathered { Seen = count ? [] : null };
        found.Marked = LogReader.ScanLines(source, token, (time, number, line, action) =>
        {
            found.Began ??= time;
            if (time < from || time > to) speakers.SeeElsewhere(time, number, action);
            if (time < from)
            {
                // The last zone entered before the raid tells the parser where the raid began.
                if (action.StartsWith("You have entered ", StringComparison.Ordinal) &&
                    EqParser.Parse(time, number, character, action.ToString()) is { Kind: EventKind.Zone })
                    (found.Zone, found.Loading) = ((time, line.ToString()), null);
                else if (action.Equals("LOADING, PLEASE WAIT...", StringComparison.OrdinalIgnoreCase))
                    found.Loading = (time, line.ToString());
                return;
            }
            if (time > to) return;
            found.Scanned++;
            found.Covered.Add(time);
            if (found.Seen != null) CollectionsMarshal.GetValueRefOrAddDefault(found.Seen, Hash(line), out _)++;
            var text = action.ToString();
            var parsed = EqParser.Parse(time, number, character, text);
            speakers.See(text, parsed);
            if (parsed == null && !SessionFinder.IsRaidNotice(action, character))
            {
                if (MobSpeech.MaybeSpeech(text)) found.Said.Add((number, time, line.ToString(), text));
                else found.Dropped++;
                return;
            }
            if (parsed is { Kind: EventKind.Damage or EventKind.Defense, Actor.Length: > 0, Target.Length: > 0 })
            {
                found.Fought.Add($"{parsed.Actor}\n{parsed.Target}");
                found.Fought.Add($"{parsed.Target}\n{parsed.Actor}");
            }
            if (parsed != null && EqParser.IsPetReport(parsed))
            {
                found.Reports.Add((number, time, line.ToString(), $"{parsed.Actor}\n{EqParser.PetReportMob(parsed)}"));
                return;
            }
            budget?.Keep(line.Length + 2);
            found.Lines.Add(new(number, time, line.ToString(), parsed is { IsCombat: true } && time >= start && time <= end));
        }, read: budget == null ? null : budget.Read);
        return found;
    }

    // A file's kept lines in its own order, with what mobs said once MobSpeech has seen everything, and each pet's report
    // when that pet fought that mob in the span (fought: Gathered.Fought of every file of the log).
    private static List<Candidate> Kept(Gathered found, string character, MobSpeech speakers, ClipBudget? budget,
        IReadOnlySet<string> fought)
    {
        var lines = found.Lines;
        var added = false;
        foreach (var (number, time, line, action) in found.Said)
            if (EqParser.Parse(time, number, character, action, speakers) is { Kind: EventKind.Speech })
            {
                budget?.Keep(line.Length + 2);
                lines.Add(new(number, time, line, false));
                added = true;
            }
            else found.Dropped++;
        foreach (var (number, time, line, fight) in found.Reports)
            if (fought.Contains(fight))
            {
                budget?.Keep(line.Length + 2);
                lines.Add(new(number, time, line, false));
                added = true;
            }
            else found.Dropped++;
        if (added) lines.Sort((a, b) => a.Number.CompareTo(b.Number));
        return lines;
    }

    private static ClipPart Part(LogSource source, DateTime start, string entry, List<Candidate> lines, int scanned,
        string? zone, string? loading, ClipBudget? budget = null, IReadOnlyList<LogSource>? sources = null,
        bool keepsBlocks = false)
    {
        keepsBlocks &= lines.Count > 0;
        using var buffer = new MemoryStream();
        using (var writer = new StreamWriter(buffer, LogReader.LegacyEncoding, leaveOpen: true) { NewLine = "\r\n" })
        {
            if (keepsBlocks)
            {
                budget?.Keep(Header.Length + 2);
                writer.WriteLine(Header);
            }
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
        return new(source, start == DateTime.MinValue ? first : start, entry, buffer.ToArray(), lines.Count, scanned,
            lines.Count(l => l.Combat), first, last, sources, keepsBlocks);
    }

    // Lists of lines, each in its own file's order, as one list in time order. A list's line waits for any earlier time
    // further down the same list (a clock set back), and ties go to the earlier list. A line (its stamp and text) in
    // more than one list is kept once, or as many times as the list holding it most often has it, so a copy of the same
    // log, or an older copy of it, adds nothing; a line repeated within the same second on both sides of where a log
    // was cut is kept once.
    internal static List<T> Merge<T>(IReadOnlyList<List<T>> lists, Func<T, DateTime> time, Func<T, string> text)
    {
        var filled = lists.Where(l => l.Count > 0).ToList();
        if (filled.Count <= 1) return filled.Count == 0 ? [] : filled[0];
        var least = filled.Select(list =>
        {
            var earliest = new DateTime[list.Count];
            var so = DateTime.MaxValue;
            for (var i = list.Count - 1; i >= 0; i--) earliest[i] = so = time(list[i]) < so ? time(list[i]) : so;
            return earliest;
        }).ToList();
        var at = new int[filled.Count];
        var counts = filled.Select(_ => new Dictionary<string, int>(StringComparer.Ordinal)).ToList();
        var written = new Dictionary<string, int>(StringComparer.Ordinal);
        var merged = new List<T>(filled.Max(l => l.Count));
        while (true)
        {
            var next = -1;
            for (var i = 0; i < filled.Count; i++)
                if (at[i] < filled[i].Count && (next < 0 || least[i][at[i]] < least[next][at[next]])) next = i;
            if (next < 0) return merged;
            var item = filled[next][at[next]++];
            var line = text(item);
            var seen = ++CollectionsMarshal.GetValueRefOrAddDefault(counts[next], line, out _);
            ref var kept = ref CollectionsMarshal.GetValueRefOrAddDefault(written, line, out _);
            if (seen <= kept) continue;
            kept = seen;
            merged.Add(item);
        }
    }

    // FNV-1a over a line's characters, to count lines without keeping them.
    private static ulong Hash(ReadOnlySpan<char> line)
    {
        var hash = 14695981039346656037UL;
        foreach (var c in line) hash = (hash ^ c) * 1099511628211UL;
        return hash;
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
