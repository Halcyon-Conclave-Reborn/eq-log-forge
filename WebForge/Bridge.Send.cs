using System.Globalization;
using System.Runtime.InteropServices.JavaScript;
using System.Text.Json;
using System.Text.Json.Serialization;
using Forge;

namespace ForgeWeb;

// "Send my raid log": the Windows clipper's steps (Clipper/Program.cs) for files the page mounted. A file's id is where
// it was chosen from plus its zip entry, so a restarted engine given the same files in the same order uses the same ids.
// One character's files on one server are one log (SendGroup), listed once under its first file's id: EverQuest may
// have started a new file after a relog on another install or computer, or a log archiver (EQLogParser's log
// archiving) moved the older part away. Times of day are this computer's wall clock, passed in by the page because the
// engine has no time zone.
public static partial class Bridge
{
    // Renamed: its file name didn't say whose it is. Like the clipper, such a log is never boxed, even once identified,
    // and it stays a log of its own. Added: the order the files were listed in.
    private sealed record SendLog(string Id, LogSource Source, bool Renamed, string Install, double Modified, DateTime Written,
        long Added);

    // One character's log: its files, first listed first. Written: when the last of them was.
    private sealed record SendGroup(string Id, SendLog[] Files)
    {
        public SendLog Lead => Files[0];
        public LogSource Source => Lead.Source;
        public bool Renamed => Lead.Renamed;
        public DateTime Written => Files.Max(f => f.Written);
        public LogSource[] Sources => [.. Files.Select(f => f.Source)];
    }

    private static List<SendLog> sendLogs = [];
    private static long sendAdded;
    private static readonly List<LeftOut> sendRefused = [];
    private static readonly Dictionary<string, ClipPart> sendChecked = [];
    private static List<ClipPart> sendBoxed = [];
    private static ClipPart? sendMain;
    private static string sendMainId = "";
    private static DateTime sendStart;
    private static DateTime sendEnd;
    private static byte[]? sendZip;
    // Other raiders' logs of the chosen raid, each clipped over its own session (SendOther), and whether it was written
    // on this computer.
    private static readonly Dictionary<string, (ClipPart Part, bool Own)> sendOthers = [];
    // Whether the chosen character's log was written on this computer, worked out when it's clipped (SendClip).
    private static bool sendMainOwn;

    // Adds the logs in one mounted file. named: from a folder, where only EverQuest's own file names count, as in the
    // Windows clipper's own search. A file of a character already listed adds to that character's log, unless it's a
    // copy of one of its files (LogParts.Compare): then the fuller copy stays. The same file chosen twice (by
    // folder-relative path, or file name when chosen without a folder) keeps the copy written last.
    [JSExport]
    public static string SendAdd(string path, string origin, string install, double modified, double written, bool named)
    {
        var name = Path.GetFileName(origin);
        IReadOnlyList<LogSource> found;
        try
        {
            found = named ? LogReader.Discover([path]) : LogReader.DiscoverForImport([path]);
        }
        catch (Exception ex)
        {
            sendRefused.Add(new(null, name, "", "unreadable", path.EndsWith(".zip", StringComparison.OrdinalIgnoreCase) &&
                ex is InvalidDataException ? "It couldn't be opened as a zip. It may be damaged or not fully downloaded."
                    : $"It couldn't be read ({ex.Message.TrimEnd('.')}). Choose it again to try once more."));
            return Send(new SendAdded(0, [], SendList(), [.. sendRefused]));
        }
        if (found.Count == 0) sendRefused.Add(NotALog(name, named));
        List<string> unused = [];
        var kept = 0;
        foreach (var source in found)
        {
            var log = new SendLog($"{origin.ToUpperInvariant()}|{source.Entry}", source, source.NeedsIdentity, install, modified,
                Wall(written), ++sendAdded);
            if (Listing(log, unused) is { } refused) sendRefused.Add(refused);
            else kept++;
        }
        sendLogs = [.. sendLogs.OrderByDescending(l => l.Modified)];
        return Send(new SendAdded(kept, [.. unused.Distinct()], SendList(), [.. sendRefused]));
    }

    // Lists one log file just chosen, or says why it isn't. unused: the mounted files no longer listed.
    private static LeftOut? Listing(SendLog log, List<string> unused)
    {
        var index = sendLogs.FindIndex(l => l.Id == log.Id);
        var where = log.Install.Length > 0 ? $" in {log.Install}" : "";
        var older = new LeftOut(null, log.Source.Label, log.Source.Character, "older",
            $"Left out the copy of {log.Source.Label}{where} just chosen: the one already listed was written more recently.");
        List<(int Index, LogCopy? Copy)> copies = [];
        if (!log.Renamed)
            for (var i = 0; i < sendLogs.Count; i++)
                if (Key(sendLogs[i]) == Key(log)) copies.Add((i, Compare(log, sendLogs[i])));
        // The same file chosen again, when it can't be told from the copy listed (a renamed log, or EverQuest wrote to
        // the file since that copy was chosen, so it can't be read any more): the copy written last stays.
        if (index >= 0 && (log.Renamed || copies.Find(c => c.Index == index).Copy is null or LogCopy.Same))
        {
            if (sendLogs[index].Modified > log.Modified) return older;
            Put(log, index, unused);
            return null;
        }
        if (copies.FirstOrDefault(c => c.Copy is LogCopy.Same or LogCopy.Within) is ({ } at, { } copy))
        {
            var listed = sendLogs[at];
            var other = listed.Source.Label == log.Source.Label && listed.Install == log.Install ? "the one already listed"
                : listed.Source.Label + (listed.Install.Length > 0 ? $" in {listed.Install}" : "") + ", which is listed already";
            return new(null, log.Source.Label, log.Source.Character, "older", copy == LogCopy.Same
                ? $"Left out {log.Source.Label}{where} just chosen: it's the same log as {other}."
                : $"Left out the copy of {log.Source.Label}{where} just chosen: it's an older copy of {other}.");
        }
        // It holds all of an older copy listed: it takes that copy's place and id (and any other such copy goes).
        var contained = copies.Where(c => c.Copy == LogCopy.Contains).Select(c => c.Index).ToArray();
        if (contained.Length > 0)
        {
            Put(log with { Id = sendLogs[contained[0]].Id }, contained[0], unused);
            foreach (var i in contained.Skip(1).OrderDescending()) Drop(i, unused);
            return null;
        }
        // Another file of the character's log, under an id no other file has.
        var id = log.Id;
        for (var n = 2; sendLogs.Any(l => l.Id == log.Id); n++) log = log with { Id = $"{id}|{n}" };
        Put(log, -1, unused);
        return null;
    }

    // Lists a file, or puts it in place of the one at index (keeping that one's place in its log).
    private static void Put(SendLog log, int index, List<string> unused)
    {
        if (index < 0)
        {
            sendLogs.Add(log);
            return;
        }
        var replaced = sendLogs[index];
        sendLogs[index] = log with { Added = replaced.Added };
        sendChecked.Remove(replaced.Id);
        if (!sendLogs.Any(l => l.Source.Path == replaced.Source.Path)) unused.Add(replaced.Source.Path);
    }

    private static void Drop(int index, List<string> unused)
    {
        var dropped = sendLogs[index];
        sendLogs.RemoveAt(index);
        sendChecked.Remove(dropped.Id);
        if (!sendLogs.Any(l => l.Source.Path == dropped.Source.Path)) unused.Add(dropped.Source.Path);
    }

    // Whether two files of one character are copies of one log, or null when the one listed can't be read any more.
    private static LogCopy? Compare(SendLog log, SendLog listed)
    {
        try
        {
            return LogParts.Compare(log.Source, listed.Source);
        }
        catch (Exception ex) when (ex is IOException or InvalidDataException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    // Which log a file is part of: its character's on its server, or its own when it's renamed.
    private static string Key(SendLog log) => (log.Renamed ? null : LogParts.Key(log.Source)) ?? "id:" + log.Id;

    // The logs, each with its files, in the order of their files' last changes (most recent first).
    private static List<SendGroup> SendGroups() => [.. sendLogs.GroupBy(Key).Select(g =>
    {
        var files = g.OrderBy(l => l.Added).ToArray();
        return new SendGroup(files[0].Id, files);
    })];

    [JSExport]
    public static string SendLogs() => Send(SendList());

    // The page mounted a fresh copy of a file EverQuest has written to since.
    [JSExport]
    public static string SendTouch(string path, double modified, double written)
    {
        for (var i = 0; i < sendLogs.Count; i++)
            if (sendLogs[i].Source.Path == path) sendLogs[i] = sendLogs[i] with { Modified = modified, Written = Wall(written) };
        sendLogs = [.. sendLogs.OrderByDescending(l => l.Modified)];
        return Send(SendList());
    }

    [JSExport]
    public static string SendIdentify(string id, string character, string server)
    {
        var index = sendLogs.FindIndex(l => l.Id == id);
        if (index < 0) throw new ArgumentException("That log isn't listed any more.");
        sendLogs[index] = sendLogs[index] with { Source = sendLogs[index].Source.Identify(character, server) };
        sendChecked.Remove(id);
        return Send(SendList());
    }

    // Who probably recorded a renamed log, from its own actions ("You hit…") that logs written around then also saw.
    [JSExport]
    public static string SendSuggest(string id)
    {
        var log = SendFind(id);
        if (LogReader.Span(log.Source) is not { } span) return Send(Array.Empty<Hint>());
        var peers = sendLogs.Where(l => !l.Source.NeedsIdentity && l.Written >= span.First.AddDays(-1))
            .Select(l => l.Source).ToArray();
        return Send(ObserverFinder.Suggest([log.Source], peers)
            .Select(p => new Hint(id, p.Value.Character, p.Value.Matches)).ToArray());
    }

    // The log's raids and combat sessions, newest first. The page offers the likely raids, or all of them when none is.
    [JSExport]
    public static string SendRaids(string id) => Send(SendSessions(id).Select(Listed).ToArray());

    // Which of the log's sessions is the raid a shared raid page is about: start and end are its window, on its
    // reference character's clock. "null" when none fits. zone: that clock's UTC offset in minutes when the raid page
    // knows it, and local: this computer's at the raid's start (else NaN). A log written on this computer is on this
    // computer's clock, so then the difference between the two is the time zones' and no other is tried. Cut: the log's
    // files begin or end inside the raid, where the raider didn't join or leave it (LogCut), so the rest may be in
    // another file.
    [JSExport]
    public static string SendMatch(string id, string start, string end, double zone, double local)
    {
        var difference = zone - local;
        // UTC offsets run from -12 to +14 hours.
        int? hours = double.IsFinite(difference) && difference % 60 == 0 && Math.Abs(difference) <= 26 * 60 &&
            Own(SendIdentified(id)) ? (int)(difference / 60) : null;
        var sessions = SendSessions(id, out var extent);
        if (RaidWindowMatch.Find(sessions, Parse(start), Parse(end), hours: hours) is not { } match) return "null";
        return Send(new SendMatched(Listed(match.Session), match.Hours, match.Fit.ToString().ToLowerInvariant(),
            (int)match.Overlap.TotalMinutes, match.Pieces.Count > 1 ? [.. match.Pieces.Select(Listed)] : [], match.Known,
            Cut(match, extent, Parse(start), Parse(end))));
    }

    // Where a log's files (extent) begin or end inside a raid that ran from `from` to `to` on the clock match.Hours from
    // the log's: the times on the log's clock, and how many minutes after the raid began and before it ended.
    private static SendCut? Cut(WindowMatch match, LogExtent? extent, DateTime from, DateTime to)
    {
        (from, to) = (from.AddHours(-match.Hours), to.AddHours(-match.Hours));
        if (LogCut.Find(match.Session, extent, from, to) is not { } cut) return null;
        return new(cut.Begins is { } begins ? Stamp(begins) : null, (int)Math.Round((cut.Begins - from)?.TotalMinutes ?? 0),
            cut.Ends is { } ends ? Stamp(ends) : null, (int)Math.Round((to - cut.Ends)?.TotalMinutes ?? 0));
    }

    private static RaidSession Listed(LogSession s) =>
        new(Stamp(s.Start), Stamp(s.End), s.Kind, s.LikelyRaid, s.Rejoins, s.Evidence);

    // Reading a big log for its sessions takes a while, so the last one's are kept until one of its files changes.
    // Extent: its files' earliest and latest stamps, and whether they end camping out.
    private static (SendLog[] Files, IReadOnlyList<LogSession> Sessions, LogExtent? Extent)? sendSessions;

    private static IReadOnlyList<LogSession> SendSessions(string id) => SendSessions(id, out _);

    private static IReadOnlyList<LogSession> SendSessions(string id, out LogExtent? extent)
    {
        var log = SendIdentified(id);
        if (sendSessions is { } kept && kept.Files.SequenceEqual(log.Files, ReferenceEqualityComparer.Instance))
        {
            extent = kept.Extent;
            return kept.Sessions;
        }
        var sessions = SessionFinder.Find(log.Sources, out extent);
        sendSessions = (log.Files, sessions, extent);
        return sessions;
    }

    // The chosen character's lines for the raid, kept until the zip is saved.
    [JSExport]
    public static string SendClip(string id, string start, string end)
    {
        sendMain = null;
        sendChecked.Clear();
        sendOthers.Clear();
        sendBoxed = [];
        var log = SendIdentified(id);
        var part = RaidClip.Collect(log.Sources, Parse(start), Parse(end));
        if (part.Kept == 0)
            throw new InvalidDataException($"No combat or raid lines for {log.Source.Character} around that raid.");
        (sendMain, sendMainId, sendStart, sendEnd) = (part, id, Parse(start), Parse(end));
        sendMainOwn = Own(log);
        return Send(Part(part));
    }

    // Every other log: the ones that have to be read to tell whether they hold a boxed character, and why the rest don't.
    [JSExport]
    public static string SendScreen()
    {
        var main = sendMain ?? throw new InvalidOperationException("Pick the raid first.");
        sendChecked.Clear();
        List<string> check = [];
        List<LeftOut> leftOut = [];
        foreach (var log in SendGroups().Where(l => l.Id != sendMainId))
        {
            if (Screened(log, main) is { } verdict) leftOut.Add(Explain(log, verdict, null));
            else check.Add(log.Id);
        }
        return Send(new SendScreened([.. check], [.. leftOut]));
    }

    // Reads one other log over the raid. Code "boxed" when it can go in the zip.
    [JSExport]
    public static string SendCheck(string id)
    {
        var main = sendMain ?? throw new InvalidOperationException("Pick the raid first.");
        var log = SendFind(id);
        sendChecked.Remove(id);
        if (Screened(log, main) is { } screened) return Send(Explain(log, screened, null));
        ClipPart part;
        try
        {
            part = RaidClip.Collect(log.Sources, main.Start, sendEnd);
        }
        catch (Exception ex) when (ex is IOException or InvalidDataException or UnauthorizedAccessException)
        {
            return Send(new LeftOut(id, log.Source.Label, log.Source.Character, "unreadable",
                $"It couldn't be read ({ex.Message.TrimEnd('.')}). Choose it again to try once more."));
        }
        var verdict = BoxedLogs.Judge(part);
        if (verdict != BoxedVerdict.Boxed) return Send(Explain(log, verdict, part));
        sendChecked[id] = part;
        return Send(new LeftOut(id, log.Source.Label, log.Source.Character, "boxed", ""));
    }

    // The boxed characters, in the clipper's order, and the smaller copies of any character found twice.
    [JSExport]
    public static string SendBoxed()
    {
        var found = SendGroups().Where(l => sendChecked.ContainsKey(l.Id)).ToArray();
        sendBoxed = BoxedLogs.Best(found.Select(l => sendChecked[l.Id]));
        var smaller = found.Where(l => !sendBoxed.Contains(sendChecked[l.Id]))
            .Select(l => Explain(l, BoxedVerdict.SmallerCopy, sendChecked[l.Id])).ToArray();
        return Send(new SendBoxedLogs([.. sendBoxed.Select(Part)], smaller));
    }

    // Writes the zip as the Windows clipper does: the chosen character first, then the boxed characters kept.
    // characters: the boxed characters to include, comma-separated. The bytes come from SendZip.
    [JSExport]
    public static string SendSave(string characters)
    {
        var main = sendMain ?? throw new InvalidOperationException("Pick the raid first.");
        var chosen = characters.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        List<ClipPart> parts = [main, .. sendBoxed.Where(p => chosen.Contains(p.Source.Character))];
        const string folder = "/out/send";
        if (Directory.Exists(folder)) Directory.Delete(folder, true);
        var clip = RaidClip.Save(parts, folder);
        try { sendZip = File.ReadAllBytes(clip.Path); }
        finally { Directory.Delete(folder, true); }
        return Send(new SendSaved(Path.GetFileName(clip.Path), sendZip.Length, [.. parts.Select(Part)], sendMainOwn));
    }

    [JSExport]
    public static byte[] SendZip()
    {
        var bytes = sendZip ?? throw new InvalidOperationException("Save the zip first.");
        sendZip = null;
        return bytes;
    }

    // Another raider's log of the chosen raid, written on their own computer's clock: the session in it that lines up
    // with the raid at a whole number of hours (RaidWindowMatch, as a raid page finds a raider's raid), clipped to go to a
    // raid page as its own log. Or why it can't be one: it's the chosen character's, from another server, or has no raid
    // that lines up. When it and the chosen character's log were both written on this computer they're on one clock, so
    // it's another of the raider's characters: one named by EverQuest was checked as a boxed character already, so what
    // that found stands (neither an other nor a left-out is returned); a renamed one, never boxed, can go as its own log
    // only at the raid's own time. Cut: its files begin or end inside the raid (LogCut).
    [JSExport]
    public static string SendOther(string id)
    {
        var main = sendMain ?? throw new InvalidOperationException("Pick the raid first.");
        var log = SendIdentified(id);
        sendOthers.Remove(id);
        if (log.Source.Character.Equals(main.Source.Character, StringComparison.OrdinalIgnoreCase))
            return Send(new SendOtherLog(null, Explain(log, BoxedVerdict.SameCharacter, null)));
        if (!log.Source.Server.Equals(main.Source.Server, StringComparison.OrdinalIgnoreCase))
            return Send(new SendOtherLog(null, Explain(log, BoxedVerdict.OtherServer, null)));
        var own = Own(log);
        var sameClock = own && sendMainOwn;
        if (sameClock && !log.Renamed) return Send(new SendOtherLog(null, null));
        WindowMatch? match;
        LogExtent? extent;
        ClipPart? part = null;
        try
        {
            match = RaidWindowMatch.Find(SendSessions(id, out extent), sendStart, sendEnd,
                sameClock ? 0 : RaidWindowMatch.MaxHours);
            if (match != null) part = RaidClip.Collect(log.Sources, match.Session.Start, match.Session.End);
        }
        catch (Exception ex) when (ex is IOException or InvalidDataException or UnauthorizedAccessException)
        {
            return Send(new SendOtherLog(null, new LeftOut(id, log.Source.Label, log.Source.Character, "unreadable",
                $"It couldn't be read ({ex.Message.TrimEnd('.')}). Choose it again to try once more.")));
        }
        if (match == null || part is not { Kept: > 0 })
        {
            var raid = $"{Day(sendStart, sendStart)}, {At(sendStart, "HH:mm")} – {At(sendEnd, "HH:mm")}";
            return Send(new SendOtherLog(null, new LeftOut(id, log.Source.Label, log.Source.Character, "nomatch", sameClock
                ? $"{log.Source.Character}'s log was written on this computer, on {main.Source.Character}'s clock, and " +
                  $"has nothing from this raid ({raid})."
                : $"{log.Source.Character}'s log has no raid that lines up with this one ({raid} on " +
                  $"{main.Source.Character}'s clock), even on a clock set to another time zone.")));
        }
        sendOthers[id] = (part, own);
        return Send(new SendOtherLog(new OtherRaider(id, log.Source.Label, log.Source.Character, log.Source.Server,
            Listed(match.Session), match.Hours, match.Fit.ToString().ToLowerInvariant(), Part(part), own, match.Pieces.Count,
            Cut(match, extent, sendStart, sendEnd), Files(log)), null));
    }

    // Another raider's clip (SendOther) as its own zip, named as the clipper names one. The bytes come from SendZip.
    [JSExport]
    public static string SendSaveOther(string id)
    {
        if (!sendOthers.TryGetValue(id, out var other))
            throw new InvalidOperationException("That log isn't ready to send any more. Pick the raid again.");
        const string folder = "/out/send-other";
        if (Directory.Exists(folder)) Directory.Delete(folder, true);
        var clip = RaidClip.Save([other.Part], folder);
        try { sendZip = File.ReadAllBytes(clip.Path); }
        finally { Directory.Delete(folder, true); }
        return Send(new SendSaved(Path.GetFileName(clip.Path), sendZip.Length, [Part(other.Part)], other.Own));
    }

    // Whether EverQuest wrote the log (any file of it) on this computer (LogReader.WrittenHere). A log someone sent
    // (downloaded, unzipped, or cut down since) wasn't, so a raid page isn't told this computer's time zone for it.
    // Read while the log is read anyway (SendClip, SendOther), where the page mounts a fresh copy if EverQuest has
    // written to it since.
    private static bool Own(SendGroup log) => log.Files.Any(file =>
    {
        try
        {
            return LogReader.WrittenHere(file.Source, file.Written);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    });

    private static BoxedVerdict? Screened(SendGroup log, ClipPart main) => log.Renamed ? BoxedVerdict.Renamed
        : BoxedLogs.Screen(log.Source, main.Source, main.Start, log.Written);

    private static SendGroup SendFind(string id) =>
        SendGroups().Find(l => l.Id == id) ?? throw new ArgumentException("That log isn't listed any more. Choose it again.");

    private static SendGroup SendIdentified(string id)
    {
        var log = SendFind(id);
        return log.Source.NeedsIdentity ? throw new ArgumentException($"Say who wrote {log.Source.Label} first.") : log;
    }

    private static DateTime Wall(double milliseconds) =>
        DateTime.SpecifyKind(DateTime.UnixEpoch.AddMilliseconds(milliseconds), DateTimeKind.Unspecified);

    private static string Send<T>(T value) => JsonSerializer.Serialize(value, typeof(T), SendJson.Default);

    private static string At(DateTime time, string format) => time.ToString(format, CultureInfo.InvariantCulture);

    // One entry per log, under its first file's label, install and path. Size: its files' total on disk, when none is
    // inside a zip.
    private static SendEntry[] SendList() => [.. SendGroups().Select(l => new SendEntry(l.Id, l.Source.Label,
        l.Source.Character, l.Source.Server, l.Source.NeedsIdentity, l.Lead.Install, Stamp(l.Written), l.Source.Path,
        l.Files.All(f => f.Source.Entry is null && File.Exists(f.Source.Path))
            ? l.Files.Sum(f => new FileInfo(f.Source.Path).Length) : null, Files(l)))];

    private static SendFile[] Files(SendGroup log) => [.. log.Files.Select(f => new SendFile(f.Source.Label, f.Install))];

    private static SendPart Part(ClipPart p) => new(p.Source.Character, p.Source.Server, p.Source.Label, p.Entry, p.Kept,
        p.Scanned, p.Combat, Stamp(p.First), Stamp(p.Last), [.. p.Sources.Select(s => s.Label)]);

    // named: chosen through a folder, where only EverQuest's own file names are read.
    private static LeftOut NotALog(string name, bool named)
    {
        var extension = Path.GetExtension(name).ToLowerInvariant();
        var (code, text) =
            name.StartsWith("eqlog_raidmaster_", StringComparison.OrdinalIgnoreCase)
                ? ("master", "It's a master log merged by EQ Log Forge, not one character's own log.")
            : named ? ("notlog", "Its name isn't the eqlog_Name_server.txt that EverQuest gives a character's log.")
            : extension == ".zip" ? ("notlog", "There's no EverQuest log in this zip.")
            : extension is not (".txt" or ".log" or ".gz")
                ? ("notlog", "It isn't an EverQuest log. Those are .txt files named like eqlog_Name_server.txt.")
            : ("notlog", "It isn't an EverQuest log: it doesn't start with EverQuest's time stamps.");
        return new(null, name, "", code, text);
    }

    // Why a log isn't in the zip, in the words the page shows.
    private static LeftOut Explain(SendGroup log, BoxedVerdict verdict, ClipPart? part)
    {
        var main = sendMain!.Source;
        var raid = sendMain.Start;
        var who = log.Source.Character;
        var text = verdict switch
        {
            BoxedVerdict.Renamed => $"Its file name doesn't say whose log it is, so it can't go in beside {main.Character}'s. " +
                "If it's yours, pick it in step 2 to save it on its own. If someone sent it to you, add it on your guild's " +
                "raid page instead: there you can say whose it is, and it's sent as their own log.",
            BoxedVerdict.SameCharacter => $"It's another log of {main.Character}. The zip holds one log per character: " +
                "the one you picked in step 2.",
            BoxedVerdict.OtherServer => $"It was recorded on {log.Source.Server}, and this raid was on {main.Server}.",
            BoxedVerdict.NotWrittenSince => $"EverQuest last wrote to it on {Day(log.Written, raid)}, before this raid began.",
            BoxedVerdict.NoLines => $"It has nothing between {At(raid - RaidClip.Lead, "HH:mm")} and " +
                $"{At(sendEnd + RaidClip.Tail, "HH:mm")} on {Day(raid, raid)}, so {who} wasn't logged in during this raid.",
            BoxedVerdict.LittleCombat when part!.Combat == 0 => $"{who} was logged in but didn't fight during this raid.",
            BoxedVerdict.LittleCombat => $"{who} has only {part!.Combat} combat {(part.Combat == 1 ? "line" : "lines")} " +
                $"during this raid. A character you boxed would have at least {BoxedLogs.MinimumCombat}.",
            BoxedVerdict.SmallerCopy => $"Another copy of {who}'s log has more of this raid, so that copy goes in the zip.",
            _ => ""
        };
        return new(log.Id, log.Source.Label, who, verdict.ToString().ToLowerInvariant(), text);
    }

    // "Thu Dec 17", with the year when it isn't the raid's.
    private static string Day(DateTime time, DateTime raid) =>
        At(time, time.Year == raid.Year ? "ddd MMM d" : "ddd MMM d yyyy");
}

// Files: every file of the log (one character's on one server), first chosen first.
public sealed record SendEntry(string Id, string Label, string Character, string Server, bool NeedsIdentity,
    string Install, string Written, string Path, long? Size, SendFile[] Files);
public sealed record SendFile(string Label, string Install);
public sealed record LeftOut(string? Id, string Label, string Character, string Code, string Text);
public sealed record SendAdded(int Kept, string[] Unused, SendEntry[] Logs, LeftOut[] Refused);
// Files: the files the lines came from.
public sealed record SendPart(string Character, string Server, string Label, string Entry, int Kept, int Scanned,
    int Combat, string First, string Last, string[] Files);
public sealed record SendScreened(string[] Check, LeftOut[] LeftOut);
public sealed record SendBoxedLogs(SendPart[] Boxed, LeftOut[] LeftOut);
// Own: the (chosen character's) log was written on this computer, so its time zone is this computer's.
public sealed record SendSaved(string Name, int Size, SendPart[] Parts, bool Own);
// Hours: what to add to the log's clock to read the raid page's. Fit: whole, start, end or part (Forge.WindowFit).
// Parts: the sessions Session is made of when the raider logged out or disconnected during the raid (else none).
// Known: Hours is the difference between the two clocks' time zones. Cut: where the log's files begin or end inside the
// raid, when they do (else null).
public sealed record SendMatched(RaidSession Session, int Hours, string Fit, int Overlap, RaidSession[] Parts, bool Known,
    SendCut? Cut);
// Begins, Ends: the log's first or last stamp, on its own clock, when the raid starts or stops there for that reason
// (else null). Late: minutes from the raid's start to Begins. Early: from Ends to the raid's end.
public sealed record SendCut(string? Begins, int Late, string? Ends, int Early);
// Another raider's log of the chosen raid. Hours: what to add to its clock to read the chosen character's. Parts: how
// many sessions of the log make up Session (more than one when they logged out or disconnected during the raid). Cut:
// where its files begin or end inside the raid (else null). Files: the log's files.
public sealed record OtherRaider(string Id, string Label, string Character, string Server, RaidSession Session, int Hours,
    string Fit, SendPart Part, bool Own, int Parts, SendCut? Cut, SendFile[] Files);
public sealed record SendOtherLog(OtherRaider? Other, LeftOut? LeftOut);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(SendEntry[]))]
[JsonSerializable(typeof(Hint[]))]
[JsonSerializable(typeof(RaidSession[]))]
[JsonSerializable(typeof(SendAdded))]
[JsonSerializable(typeof(SendPart))]
[JsonSerializable(typeof(SendScreened))]
[JsonSerializable(typeof(LeftOut))]
[JsonSerializable(typeof(SendBoxedLogs))]
[JsonSerializable(typeof(SendSaved))]
[JsonSerializable(typeof(SendMatched))]
[JsonSerializable(typeof(SendOtherLog))]
internal sealed partial class SendJson : JsonSerializerContext;
