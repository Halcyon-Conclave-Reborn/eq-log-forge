using System.Diagnostics;
using System.Text.RegularExpressions;
using Forge;

// EQ Log Clipper: double-click, pick the raid, share the small zip it saves. Nothing is uploaded.
using var stop = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) => { e.Cancel = true; stop.Cancel(); };
var unattended = false;
string? output = null;
List<string> inputs = [];
for (var i = 0; i < args.Length; i++)
{
    switch (args[i])
    {
        case "--yes" or "-y":
            unattended = true;
            break;
        case "--out" when i + 1 < args.Length:
            output = args[++i];
            break;
        case "--help" or "-h" or "/?":
            Console.WriteLine("""
                EQLogClipper [LOG_OR_FOLDER ...] [--out FOLDER] [--yes]
                Saves the newest raid (or the one you choose) from an EverQuest log as a small zip.
                Without a path it looks for every EverQuest install it can find (Daybreak, Steam and
                folders holding eqgame.exe). If your other characters were in combat during the same
                raid, it offers to put their logs in the same zip. --yes picks the defaults without
                asking. The zip goes to your Desktop unless --out is given.
                """);
            return 0;
        default:
            inputs.Add(args[i]);
            break;
    }
}

Console.Title = "EQ Log Clipper";
Console.WriteLine("EQ Log Clipper");
Console.WriteLine("Saves one raid from your EverQuest log as a small zip you can send for parsing.");
Console.WriteLine("Only combat, spell casts, deaths, zoning, raid join/leave lines and pets saying \"My leader is ...\" are copied.");
Console.WriteLine("Tells, says, guild, group, raid and channel chat stay on your computer.");
Console.WriteLine();
var code = 0;
try
{
    var logs = Logs.Find(inputs);
    if (logs.Count == 0 && !unattended)
    {
        Console.WriteLine("I couldn't find your EverQuest Logs folder.");
        var typed = Ask("Drag your EverQuest Logs folder or one eqlog file into this window, then press Enter: ");
        logs = Logs.Find([typed.Trim().Trim('"')]);
    }
    if (logs.Count == 0)
        throw new FileNotFoundException("No EverQuest logs found. Turn on logging in game with /log on, then try again.");

    LogSource log;
    if (logs.Count == 1) log = logs[0];
    else
    {
        // Several installs (copies, Steam and Daybreak, one per boxed account) are listed together, labelled by folder.
        var installs = logs.Select(Logs.Install).Distinct(StringComparer.OrdinalIgnoreCase).Count();
        Console.WriteLine("Character logs, most recently played first:");
        for (var i = 0; i < logs.Count && i < 9; i++)
        {
            var file = new FileInfo(logs[i].Path);
            Console.WriteLine($"  {i + 1}) {logs[i].Character,-15} {logs[i].Server,-10} last written {file.LastWriteTime:MMM dd HH:mm}" +
                $"   {Logs.Size(file.Length),8}   {logs[i].Label}" + (installs > 1 ? $"   in {Logs.Install(logs[i])}" : ""));
        }
        if (logs.Count > 9)
            Console.WriteLine($"  ...and {logs.Count - 9} older logs. To use one of those, drag it onto EQLogClipper.exe.");
        log = logs[Pick("Which character? ", Math.Min(logs.Count, 9)) - 1];
    }
    if (log.NeedsIdentity)
    {
        if (unattended) throw new ArgumentException($"Can't tell whose log {log.Label} is. Run it without --yes.");
        var name = Ask($"Which character wrote {log.Label}? ");
        var server = Ask("Server [teek]: ");
        log = log.Identify(name, server.Length == 0 ? "teek" : server);
    }
    Console.WriteLine($"Using {log.Character} ({log.Server}): {log.Path}");
    Console.Write($"Looking for raids in {Logs.Size(new FileInfo(log.Path).Length)} of log");
    var clock = Stopwatch.StartNew();
    IReadOnlyList<LogSession> sessions;
    using (new Timer(_ => Console.Write("."), null, 1500, 1500))
        sessions = SessionFinder.Find(log, stop.Token);
    Console.WriteLine($" done in {clock.Elapsed.TotalSeconds:N0}s");

    var choices = sessions.Where(s => s.LikelyRaid).Take(9).ToList();
    if (choices.Count == 0)
    {
        choices = sessions.Take(9).ToList();
        if (choices.Count > 0) Console.WriteLine("No raid joins found, so these are your recent combat sessions.");
    }
    if (choices.Count == 0) throw new InvalidDataException("No combat found in this log.");
    Console.WriteLine();
    Console.WriteLine("Raids, newest first:");
    for (var i = 0; i < choices.Count; i++)
    {
        var s = choices[i];
        var length = s.End - s.Start;
        Console.WriteLine($"  {i + 1}) {s.Start:ddd MMM dd}  {s.Start:HH:mm} - {s.End:HH:mm}  " +
            $"({(int)length.TotalHours}h {length.Minutes:00}m)  {s.Kind}{(s.Rejoins > 0 ? $", {s.Rejoins} rejoin(s)" : "")}");
    }
    var session = choices[Pick("Which raid? ", choices.Count) - 1];

    Console.WriteLine();
    Console.WriteLine("Copying the raid...");
    List<ClipPart> parts = [RaidClip.Collect(log, session.Start, session.End, stop.Token)];
    if (parts[0].Kept == 0) throw new InvalidDataException($"No combat or raid lines for {log.Character} around that raid.");
    var boxed = Boxed(logs, log, session);
    if (boxed.Count > 0)
    {
        Console.WriteLine();
        Console.WriteLine("These characters were also in combat during this raid:");
        for (var i = 0; i < boxed.Count; i++)
            Console.WriteLine($"  {i + 1}) {boxed[i].Source.Character,-15} {boxed[i].Combat,8:N0} combat lines   {boxed[i].Source.Label}");
        parts.AddRange(Choose(boxed));
    }
    var clip = RaidClip.Save(parts, output ?? Logs.Desktop());
    Console.WriteLine();
    foreach (var part in parts)
        Console.WriteLine($"{part.Source.Character}: kept {part.Kept:N0} of {part.Scanned:N0} lines between {part.First:HH:mm} and {part.Last:HH:mm}.");
    Console.WriteLine("Everything else was left out.");
    Console.WriteLine();
    Console.WriteLine($"Saved {Path.GetFileName(clip.Path)} ({Logs.Size(new FileInfo(clip.Path).Length)})");
    Console.WriteLine($"   in {Path.GetDirectoryName(clip.Path)}");
    if (parts.Count > 1)
        Console.WriteLine($"It holds a separate log for each character: {string.Join(", ", parts.Select(p => p.Source.Character))}.");
    Console.WriteLine("Send that file to whoever runs the parse, for example by dragging it into a Discord DM.");
    Console.WriteLine("Please don't unzip or rename the logs inside; their names tell the parser whose log each one is.");
    // Show the file, unless this is a scripted run.
    if (!unattended && !Console.IsInputRedirected)
    {
        try
        {
            Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{clip.Path}\"") { UseShellExecute = false })?.Dispose();
        }
        catch (System.ComponentModel.Win32Exception)
        {
        }
    }
}
catch (OperationCanceledException)
{
    Console.WriteLine();
    Console.WriteLine("Cancelled. Nothing was saved.");
    code = 2;
}
catch (Exception ex)
{
    Console.WriteLine();
    Console.WriteLine(ex.Message);
    code = 1;
}
if (!unattended)
{
    Console.WriteLine();
    Console.Write("Press Enter to close.");
    Console.ReadLine();
}
return code;

string Ask(string prompt)
{
    Console.Write(prompt);
    return Console.ReadLine()?.Trim() ?? throw new OperationCanceledException();
}

int Pick(string prompt, int count)
{
    if (unattended || count == 1) return 1;
    while (true)
    {
        var answer = Ask($"{prompt}[1-{count}, Enter for 1]: ");
        if (answer.Length == 0) return 1;
        if (int.TryParse(answer, out var choice) && choice >= 1 && choice <= count) return choice;
    }
}

// Other characters on this computer, same server, with combat during the chosen raid: usually boxed characters.
List<ClipPart> Boxed(List<LogSource> logs, LogSource main, LogSession session)
{
    var candidates = logs.Where(other => !other.NeedsIdentity &&
        !other.Character.Equals(main.Character, StringComparison.OrdinalIgnoreCase) &&
        other.Server.Equals(main.Server, StringComparison.OrdinalIgnoreCase) &&
        File.GetLastWriteTime(other.Path) >= session.Start - RaidClip.Lead).ToList();
    if (candidates.Count == 0) return [];
    Console.Write($"Checking {candidates.Count} other character {(candidates.Count == 1 ? "log" : "logs")} for the same raid...");
    List<ClipPart> found = [];
    using (new Timer(_ => Console.Write("."), null, 1500, 1500))
        foreach (var other in candidates)
        {
            var part = RaidClip.Collect(other, session.Start, session.End, stop.Token);
            if (part.Combat >= 10) found.Add(part);
        }
    Console.WriteLine(" done");
    return found.GroupBy(p => p.Source.Character, StringComparer.OrdinalIgnoreCase).Select(g => g.MaxBy(p => p.Kept)!).ToList();
}

List<ClipPart> Choose(List<ClipPart> boxed)
{
    if (unattended) return boxed;
    while (true)
    {
        var answer = Ask("Add them to the same zip? [Enter = yes, all of them; n = no; or numbers like 1 3]: ").ToLowerInvariant();
        if (answer is "" or "y" or "yes" or "a" or "all") return boxed;
        if (answer is "n" or "no" or "none") return [];
        var picks = answer.Split([' ', ','], StringSplitOptions.RemoveEmptyEntries);
        if (picks.All(p => int.TryParse(p, out var n) && n >= 1 && n <= boxed.Count))
            return picks.Select(int.Parse).Distinct().Order().Select(n => boxed[n - 1]).ToList();
    }
}

static class Logs
{
    // Explicit paths may be renamed excerpts; automatic searches only trust EverQuest's own file names.
    public static List<LogSource> Find(IReadOnlyList<string> inputs)
    {
        IEnumerable<LogSource> found = inputs.Count > 0
            ? LogReader.DiscoverForImport(inputs.Where(p => File.Exists(p) || Directory.Exists(p)))
            : Folders().SelectMany(IEnumerable<LogSource> (folder) =>
            {
                try
                {
                    return LogReader.Discover(Directory.EnumerateFiles(folder, "eqlog_*.txt"));
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                {
                    return [];
                }
            });
        return found.DistinctBy(s => (s.Path.ToUpperInvariant(), s.Entry))
            .OrderByDescending(s => File.GetLastWriteTimeUtc(s.Path)).ToList();
    }

    private static IEnumerable<string> Folders()
    {
        List<string> folders = [];
        foreach (var root in new[] { AppContext.BaseDirectory, Environment.CurrentDirectory })
            folders.AddRange([root, Path.Combine(root, "Logs")]);
        var shared = Environment.GetEnvironmentVariable("PUBLIC") ?? @"C:\Users\Public";
        folders.Add(Path.Combine(shared, "Daybreak Game Company", "Installed Games", "EverQuest", "Logs"));
        folders.Add(Path.Combine(shared, "EverQuest", "Logs"));
        // Every EverQuest install keeps eqgame.exe beside its Logs folder. Look one level inside likely parents,
        // so copies and renamed installs (EverQuest - Copy, a second account's folder, Steam) are found too.
        List<string> parents = [shared, Path.Combine(shared, "Daybreak Game Company", "Installed Games"), .. SteamLibraries()];
        foreach (var drive in DriveInfo.GetDrives().Where(d => d.DriveType == DriveType.Fixed && d.IsReady))
        {
            var root = drive.RootDirectory.FullName;
            foreach (var path in new[]
            {
                @"EverQuest\Logs", @"Games\EverQuest\Logs", @"Daybreak Game Company\Installed Games\EverQuest\Logs",
                @"Program Files\EverQuest\Logs", @"Program Files (x86)\EverQuest\Logs",
                @"Program Files (x86)\Steam\steamapps\common\Everquest F2P\Logs",
                @"SteamLibrary\steamapps\common\Everquest F2P\Logs"
            })
                folders.Add(Path.Combine(root, path));
            parents.AddRange([root, Path.Combine(root, "Daybreak Game Company", "Installed Games"), .. Children(root)]);
        }
        foreach (var parent in parents.Distinct(StringComparer.OrdinalIgnoreCase))
            foreach (var install in Children(parent).Prepend(parent))
                if (File.Exists(Path.Combine(install, "eqgame.exe"))) folders.Add(Path.Combine(install, "Logs"));
        return folders.Select(Path.GetFullPath).Distinct(StringComparer.OrdinalIgnoreCase).Where(Directory.Exists);
    }

    private static string[] Children(string folder)
    {
        try
        {
            return Directory.Exists(folder) ? Directory.GetDirectories(folder) : [];
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.Security.SecurityException)
        {
            return [];
        }
    }

    // Steam's own folder and every library it lists, as steamapps\common parents.
    private static IEnumerable<string> SteamLibraries()
    {
        List<string> steams = [Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Steam")];
        if (OperatingSystem.IsWindows())
        {
            try
            {
                if (Microsoft.Win32.Registry.GetValue(@"HKEY_CURRENT_USER\Software\Valve\Steam", "SteamPath", null) is string path)
                    steams.Add(path);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.Security.SecurityException)
            {
            }
        }
        List<string> libraries = [];
        foreach (var steam in steams)
        {
            libraries.Add(Path.Combine(steam, "steamapps", "common"));
            string text;
            try
            {
                text = File.ReadAllText(Path.Combine(steam, "steamapps", "libraryfolders.vdf"));
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                continue;
            }
            foreach (Match match in Regex.Matches(text, "\"path\"\\s+\"([^\"]+)\""))
                libraries.Add(Path.Combine(match.Groups[1].Value.Replace(@"\\", @"\"), "steamapps", "common"));
        }
        return libraries;
    }

    // The install folder a log came from, to tell several installs apart.
    public static string Install(LogSource source)
    {
        var folder = Path.GetDirectoryName(source.Path) ?? source.Path;
        return Path.GetFileName(folder).Equals("Logs", StringComparison.OrdinalIgnoreCase)
            ? Path.GetDirectoryName(folder) ?? folder : folder;
    }

    public static string Desktop()
    {
        var desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
        return Directory.Exists(desktop) ? desktop : Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    }

    public static string Size(long bytes) => bytes switch
    {
        >= 1L << 30 => $"{bytes / (double)(1L << 30):N1} GB",
        >= 1L << 20 => $"{bytes / (double)(1L << 20):N1} MB",
        _ => $"{Math.Max(1, bytes / 1024):N0} KB"
    };
}
