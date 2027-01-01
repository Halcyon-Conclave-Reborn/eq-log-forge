using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Forge;

// One raider in a raid dump: their group (1-12, 0 when in none), name, level, class and rank ("Raid Leader", "Group Leader"
// or "").
public sealed record RaidDumpRow(int Group, string Name, int Level, string Class, string Rank);

// A raid dump (EverQuest's /outputfile raid, saved as RaidRoster_<server>-<yyyyMMdd>-<HHmmss>.txt in the game's folder),
// as a raid keeps it: its rows, the file's name when it kept the game's (null when renamed), and when it was made on its
// maker's clock. Source says how that time is known: "name" (the file name, written as the dump is made), "modified" (the
// file's last change, which copies and downloads move) or "asked" (typed in by whoever added it). UtcOffset is that clock's
// time zone, in minutes east of UTC, when known.
public sealed record RaidDump(string Id, string? FileName, DateTime Stamp, int? UtcOffset, string Source, RaidDumpRow[] Rows);

// A dump on the raid's clock. How: "log" (a log in the raid has the game's note that it was saved, which pins it to the
// second), "zone" (its maker's time zone against the raid clock's) or "clock" (taken to be on the raid's clock). Dumper:
// whose log had the note. Matched: how many of its raiders are the raid's. Problem: why it isn't used, else null.
public sealed record PlacedDump(RaidDump Dump, DateTime Time, string How, string? Dumper, int Matched, string? Problem);

// The game's note in a raider's log that they saved a raid dump ("Outputfile Complete: RaidRoster_teek-20261217-170058.txt"):
// when on the raid's clock, whose log, the file's name and the time the name gives (on the dumper's clock).
public sealed record DumpNote(DateTime Time, string Dumper, string File, DateTime Stamp);

public static partial class RaidDumps
{
    public const string FromName = "name", FromModified = "modified", FromAsked = "asked";
    public const int MaxBytes = 16 * 1024, MaxRows = 72, MaxGroups = 12, GroupSize = 6;
    // A dump made this long before the raid's window or after it isn't this raid's.
    public static readonly TimeSpan Slack = TimeSpan.FromHours(1);

    public static readonly string[] Classes =
    [
        "Warrior", "Cleric", "Paladin", "Ranger", "Shadow Knight", "Druid", "Monk", "Bard", "Rogue", "Shaman", "Necromancer",
        "Wizard", "Magician", "Enchanter", "Beastlord", "Berserker"
    ];

    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    // The game's name for a dump file: the server and when it was made ("RaidRoster_teek-20260830-160329.txt"). A copy a
    // browser saved again ("... (1).txt") keeps it. Null for any other name.
    public static (string Server, DateTime Stamp)? FileName(string? name)
    {
        if (name is null) return null;
        var file = name[(name.LastIndexOfAny(['/', '\\']) + 1)..];
        var match = FilePattern().Match(file);
        if (!match.Success || !DateTime.TryParseExact(match.Groups["date"].Value + match.Groups["time"].Value, "yyyyMMddHHmmss",
                CultureInfo.InvariantCulture, DateTimeStyles.None, out var stamp)) return null;
        return (match.Groups["server"].Value.ToLowerInvariant(), stamp);
    }

    // The file name the game gave a dump, without a browser's " (1)": the name the game's note has.
    public static string? GameName(string? name) =>
        FileName(name) is { } known ? $"RaidRoster_{known.Server}-{known.Stamp:yyyyMMdd-HHmmss}.txt" : null;

    [GeneratedRegex(@"^RaidRoster_(?<server>[A-Za-z0-9]{1,32})-(?<date>[0-9]{8})-(?<time>[0-9]{6})(?: \([0-9]{1,3}\))?\.txt$",
        RegexOptions.CultureInvariant | RegexOptions.IgnoreCase)]
    private static partial Regex FilePattern();

    // A dump's rows, strictly: each line is nine tab-separated columns (group, name, level, class, rank, three short flags
    // and an empty last one), names are letters, classes are EverQuest's, no one is listed twice and no group holds more
    // than six. Anything else isn't a raid dump: FormatException says why, in words for whoever added it.
    public static RaidDumpRow[] Read(string text)
    {
        if (text.Length > MaxBytes) throw new FormatException("That file is too big for a raid dump.");
        var rows = new List<RaidDumpRow>();
        var seen = new HashSet<string>(Names);
        var lines = text.Split('\n');
        for (var i = 0; i < lines.Length; i++)
        {
            var line = lines[i].TrimEnd('\r');
            if (line.Length == 0) continue;
            var number = i + 1;
            var fields = line.Split('\t');
            if (fields.Length != 9 || fields[8].Length != 0)
                throw new FormatException($"Line {number} isn't a raid dump row: a raid dump has nine tab-separated columns.");
            if (!int.TryParse(fields[0], NumberStyles.None, CultureInfo.InvariantCulture, out var group) || group > MaxGroups ||
                fields[0].Length > 2)
                throw new FormatException($"Line {number} has no group number from 0 to {MaxGroups}.");
            var name = fields[1];
            if (name.Length is < 1 or > 24 || !name.All(char.IsAsciiLetter))
                throw new FormatException($"Line {number} has no character name.");
            if (!int.TryParse(fields[2], NumberStyles.None, CultureInfo.InvariantCulture, out var level) || level is < 1 or > 150 ||
                fields[2].Length > 3)
                throw new FormatException($"Line {number} has no level.");
            var type = Classes.FirstOrDefault(c => Names.Equals(c, fields[3]))
                ?? throw new FormatException($"Line {number} has no EverQuest class.");
            if (fields[4].Length > 24 || !fields[4].All(c => char.IsAsciiLetter(c) || c == ' '))
                throw new FormatException($"Line {number} has an unknown rank.");
            for (var f = 5; f < 8; f++)
                if (fields[f].Length > 8 || !fields[f].All(char.IsAsciiLetter))
                    throw new FormatException($"Line {number} isn't a raid dump row.");
            name = char.ToUpperInvariant(name[0]) + name[1..].ToLowerInvariant();
            if (!seen.Add(name)) throw new FormatException($"{name} is listed twice.");
            var rank = fields[4].Trim() switch
            {
                var r when Names.Equals(r, "Raid Leader") => "Raid Leader",
                var r when Names.Equals(r, "Group Leader") => "Group Leader",
                _ => ""
            };
            rows.Add(new(group, name, level, type, rank));
            if (rows.Count > MaxRows) throw new FormatException($"A raid dump lists at most {MaxRows} raiders.");
        }
        if (rows.Count == 0) throw new FormatException("That file has no raid dump rows.");
        if (rows.Where(r => r.Group > 0).GroupBy(r => r.Group).FirstOrDefault(g => g.Count() > GroupSize) is { } full)
            throw new FormatException($"Group {full.Key} lists more than {GroupSize} raiders.");
        return [.. rows];
    }

    // A dump's id: the same for the same dump made at the same time, however often it's added, and nothing else's.
    public static string Id(DateTime stamp, IEnumerable<RaidDumpRow> rows)
    {
        var text = new StringBuilder(stamp.ToString("yyyyMMddHHmmss", CultureInfo.InvariantCulture)).Append('\n');
        foreach (var r in rows)
            text.Append(CultureInfo.InvariantCulture, $"{r.Group}\t{r.Name}\t{r.Level}\t{r.Class}\t{r.Rank}\n");
        return Convert.ToBase64String(SHA256.HashData(Encoding.UTF8.GetBytes(text.ToString())))
            .Replace('+', '-').Replace('/', '_')[..22];
    }

    // A dump as someone adds it: its text read strictly (Read), and when it was made: the time its game name gives (source
    // "name"), else made, on its maker's clock ("modified": the file's last change; "asked": typed in). fileName is kept
    // only as the game's name. utcOffset: its maker's time zone, minutes east of UTC, when known. FormatException says
    // what's wrong.
    public static RaidDump Make(string text, string? fileName, DateTime? made, string source, int? utcOffset)
    {
        var rows = Read(text);
        var stamp = source switch
        {
            FromName => FileName(fileName)?.Stamp ?? throw new FormatException("That file's name doesn't say when the dump was made."),
            FromModified or FromAsked => made ?? throw new FormatException("When was the raid dump made?"),
            _ => throw new FormatException("How the raid dump's time is known must be name, modified or asked.")
        };
        if (utcOffset is < -12 * 60 or > 14 * 60) throw new FormatException("That time zone doesn't exist.");
        stamp = new DateTime(stamp.Ticks - stamp.Ticks % TimeSpan.TicksPerSecond, DateTimeKind.Unspecified);
        return new(Id(stamp, rows), GameName(fileName), stamp, utcOffset, source, rows);
    }

    // The game's notes that raiders saved a raid dump, in time order.
    public static DumpNote[] Notes(Raid raid)
    {
        var notes = new List<DumpNote>();
        foreach (var item in raid.Result.Events)
        {
            var e = item.Representative;
            if (e.Kind == EventKind.Identity && e.Text.StartsWith("Outputfile Complete: RaidRoster_", StringComparison.Ordinal) &&
                FileName(e.Target) is { } note)
                notes.Add(new(item.Time, e.Actor, e.Target, note.Stamp));
        }
        return [.. notes.OrderBy(n => n.Time)];
    }

    // Each dump on the raid's clock. raidUtcOffset: the raid clock's time zone (minutes east of UTC) when known.
    public static PlacedDump[] Place(Raid raid, IEnumerable<RaidDump> dumps, int? raidUtcOffset)
    {
        var notes = Notes(raid);
        var players = RaidSide.Of(raid).Players;
        var placed = new List<PlacedDump>();
        foreach (var dump in dumps)
        {
            var game = GameName(dump.FileName);
            var tolerance = dump.Source switch { FromName => TimeSpan.Zero, FromModified => TimeSpan.FromSeconds(5), _ => TimeSpan.FromMinutes(2) };
            var pin = notes.Where(n => game is not null ? Names.Equals(n.File, game) : (n.Stamp - dump.Stamp).Duration() <= tolerance)
                .OrderBy(n => (n.Stamp - dump.Stamp).Duration()).FirstOrDefault();
            var (time, how, dumper) = pin is { } p ? (p.Time, "log", p.Dumper)
                : dump.UtcOffset is int own && raidUtcOffset is int raidZone ? (dump.Stamp.AddMinutes(raidZone - own), "zone", (string?)null)
                : (dump.Stamp, "clock", null);
            var matched = dump.Rows.Count(r => players.Contains(r.Name));
            string? problem = null;
            if (FileName(dump.FileName) is { } named && raid.Server.Length > 0 && !Names.Equals(named.Server, raid.Server))
                problem = $"It's a raid dump from the {named.Server} server, and this raid was on {raid.Server}.";
            else if (time < raid.Start - Slack || time > raid.End + Slack)
                problem = $"It was made at {time:yyyy-MM-dd HH:mm:ss} on the raid's clock, outside the raid.";
            else if (matched * 2 < dump.Rows.Length)
                problem = $"Only {matched} of its {dump.Rows.Length} raiders are in this raid.";
            placed.Add(new(dump, time, how, dumper, matched, problem));
        }
        return [.. placed.OrderBy(p => p.Time)];
    }
}
