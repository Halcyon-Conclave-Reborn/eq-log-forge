using System.Globalization;
using System.Runtime.InteropServices.JavaScript;
using System.Text.Json;
using System.Text.Json.Serialization;
using Forge;

namespace ForgeWeb;

// "Send my raid log": the Windows clipper's steps (Clipper/Program.cs) for files the page mounted. A log's id is where
// it was chosen from plus its zip entry, so a restarted engine given the same files in the same order uses the same ids.
// Times of day are this computer's wall clock, passed in by the page because the engine has no time zone.
public static partial class Bridge
{
    // Renamed: its file name didn't say whose it is. Like the clipper, such a log is never boxed, even once identified.
    private sealed record SendLog(string Id, LogSource Source, bool Renamed, string Install, double Modified, DateTime Written);

    private static List<SendLog> sendLogs = [];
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
    // Windows clipper's own search. The same log chosen twice (by folder-relative path) keeps the copy written last.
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
                Wall(written));
            var index = sendLogs.FindIndex(l => l.Id == log.Id);
            if (index >= 0 && sendLogs[index].Modified > modified)
            {
                sendRefused.Add(new(null, source.Label, source.Character, "older", $"An older copy of {source.Label}" +
                    (install.Length > 0 ? $" in {install}" : "") + ": the copy already listed was written more recently."));
                continue;
            }
            kept++;
            if (index < 0)
            {
                sendLogs.Add(log);
                continue;
            }
            var replaced = sendLogs[index];
            sendLogs[index] = log;
            if (!sendLogs.Any(l => l.Source.Path == replaced.Source.Path)) unused.Add(replaced.Source.Path);
        }
        sendLogs = [.. sendLogs.OrderByDescending(l => l.Modified)];
        return Send(new SendAdded(kept, [.. unused.Distinct()], SendList(), [.. sendRefused]));
    }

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

    // Which of the log's sessions is the raid a shared raid page is about: start and end are its window, on its reference
    // character's clock. "null" when none fits. zone: that clock's UTC offset in minutes when the raid page knows it, and
    // local: this computer's at the raid's start (else NaN). A log written on this computer is on this computer's clock,
    // so then the difference between the two is the time zones' and no other is tried.
    [JSExport]
    public static string SendMatch(string id, string start, string end, double zone, double local)
    {
        var difference = zone - local;
        // UTC offsets run from -12 to +14 hours.
        int? hours = double.IsFinite(difference) && difference % 60 == 0 && Math.Abs(difference) <= 26 * 60 &&
            Own(SendIdentified(id)) ? (int)(difference / 60) : null;
        if (RaidWindowMatch.Find(SendSessions(id), Parse(start), Parse(end), hours: hours) is not { } match) return "null";
        return Send(new SendMatched(Listed(match.Session), match.Hours, match.Fit.ToString().ToLowerInvariant(),
            (int)match.Overlap.TotalMinutes, match.Pieces.Count > 1 ? [.. match.Pieces.Select(Listed)] : [], match.Known));
    }

    private static RaidSession Listed(LogSession s) =>
        new(Stamp(s.Start), Stamp(s.End), s.Kind, s.LikelyRaid, s.Rejoins, s.Evidence);

    // Reading a big log for its sessions takes a while, so the last one's are kept until that log changes.
    private static (SendLog Log, IReadOnlyList<LogSession> Sessions)? sendSessions;

    private static IReadOnlyList<LogSession> SendSessions(string id)
    {
        var log = SendIdentified(id);
        if (sendSessions is { } kept && ReferenceEquals(kept.Log, log)) return kept.Sessions;
        var sessions = SessionFinder.Find(log.Source);
        sendSessions = (log, sessions);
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
        var part = RaidClip.Collect(log.Source, Parse(start), Parse(end));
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
        foreach (var log in sendLogs.Where(l => l.Id != sendMainId))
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
            part = RaidClip.Collect(log.Source, main.Start, sendEnd);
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
        var found = sendLogs.Where(l => sendChecked.ContainsKey(l.Id)).ToArray();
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
    // only at the raid's own time.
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
        ClipPart? part = null;
        try
        {
            match = RaidWindowMatch.Find(SendSessions(id), sendStart, sendEnd, sameClock ? 0 : RaidWindowMatch.MaxHours);
            if (match != null) part = RaidClip.Collect(log.Source, match.Session.Start, match.Session.End);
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
            Listed(match.Session), match.Hours, match.Fit.ToString().ToLowerInvariant(), Part(part), own, match.Pieces.Count),
            null));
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

    // Whether EverQuest wrote the log on this computer (LogReader.WrittenHere). A log someone sent (downloaded, unzipped,
    // or cut down since) wasn't, so a raid page isn't told this computer's time zone for it. Read while the log is read
    // anyway (SendClip, SendOther), where the page mounts a fresh copy if EverQuest has written to it since.
    private static bool Own(SendLog log)
    {
        try
        {
            return LogReader.WrittenHere(log.Source, log.Written);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    private static BoxedVerdict? Screened(SendLog log, ClipPart main) => log.Renamed ? BoxedVerdict.Renamed
        : BoxedLogs.Screen(log.Source, main.Source, main.Start, log.Written);

    private static SendLog SendFind(string id) =>
        sendLogs.Find(l => l.Id == id) ?? throw new ArgumentException("That log isn't listed any more. Choose it again.");

    private static SendLog SendIdentified(string id)
    {
        var log = SendFind(id);
        return log.Source.NeedsIdentity ? throw new ArgumentException($"Say who wrote {log.Source.Label} first.") : log;
    }

    private static DateTime Wall(double milliseconds) =>
        DateTime.SpecifyKind(DateTime.UnixEpoch.AddMilliseconds(milliseconds), DateTimeKind.Unspecified);

    private static string Send<T>(T value) => JsonSerializer.Serialize(value, typeof(T), SendJson.Default);

    private static string At(DateTime time, string format) => time.ToString(format, CultureInfo.InvariantCulture);

    private static SendEntry[] SendList() => [.. sendLogs.Select(l => new SendEntry(l.Id, l.Source.Label, l.Source.Character,
        l.Source.Server, l.Source.NeedsIdentity, l.Install, Stamp(l.Written), l.Source.Path,
        l.Source.Entry is null && File.Exists(l.Source.Path) ? new FileInfo(l.Source.Path).Length : null))];

    private static SendPart Part(ClipPart p) => new(p.Source.Character, p.Source.Server, p.Source.Label, p.Entry, p.Kept,
        p.Scanned, p.Combat, Stamp(p.First), Stamp(p.Last));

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
    private static LeftOut Explain(SendLog log, BoxedVerdict verdict, ClipPart? part)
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

public sealed record SendEntry(string Id, string Label, string Character, string Server, bool NeedsIdentity,
    string Install, string Written, string Path, long? Size);
public sealed record LeftOut(string? Id, string Label, string Character, string Code, string Text);
public sealed record SendAdded(int Kept, string[] Unused, SendEntry[] Logs, LeftOut[] Refused);
public sealed record SendPart(string Character, string Server, string Label, string Entry, int Kept, int Scanned,
    int Combat, string First, string Last);
public sealed record SendScreened(string[] Check, LeftOut[] LeftOut);
public sealed record SendBoxedLogs(SendPart[] Boxed, LeftOut[] LeftOut);
// Own: the (chosen character's) log was written on this computer, so its time zone is this computer's.
public sealed record SendSaved(string Name, int Size, SendPart[] Parts, bool Own);
// Hours: what to add to the log's clock to read the raid page's. Fit: whole, start, end or part (Forge.WindowFit).
// Parts: the sessions Session is made of when the raider logged out or disconnected during the raid (else none).
// Known: Hours is the difference between the two clocks' time zones.
public sealed record SendMatched(RaidSession Session, int Hours, string Fit, int Overlap, RaidSession[] Parts, bool Known);
// Another raider's log of the chosen raid. Hours: what to add to its clock to read the chosen character's. Parts: how
// many sessions of the log make up Session (more than one when they logged out or disconnected during the raid).
public sealed record OtherRaider(string Id, string Label, string Character, string Server, RaidSession Session, int Hours,
    string Fit, SendPart Part, bool Own, int Parts);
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
