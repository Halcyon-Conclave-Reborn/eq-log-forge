using System.Globalization;

namespace Forge;

public static partial class LogReader
{
    // The first and last timestamps in a log, by its own clock, or null when it has none.
    public static FileSpan? Span(LogSource source, CancellationToken token = default)
    {
        DateTime? first = null, last = null;
        Scan(source, token, (time, _, _) =>
        {
            if (first is null || time < first) first = time;
            if (last is null || time > last) last = time;
        });
        return first is { } from && last is { } to ? new FileSpan(from, to) : null;
    }

    // The last timestamp of a plain log file, read from its end only, or null when the last 64 KB hold none or it's a
    // compressed or archived log. EverQuest writes each line as it happens, so in a log still where EverQuest left it
    // this is about when the file was last written.
    public static DateTime? LastStamp(LogSource source)
    {
        if (source.Entry is not null || source.Path.EndsWith(".gz", StringComparison.OrdinalIgnoreCase)) return null;
        const int Tail = 65536;
        using var file = new FileStream(source.Path, new FileStreamOptions { Mode = FileMode.Open, Access = FileAccess.Read,
            Share = FileShare.ReadWrite | FileShare.Delete });
        var from = Math.Max(0, file.Length - Tail);
        file.Seek(from, SeekOrigin.Begin);
        var bytes = new byte[file.Length - from];
        file.ReadExactly(bytes);
        var text = LegacyEncoding.GetString(bytes);
        DateTime? last = null;
        foreach (var line in text.Split('\n'))
        {
            var close = line.IndexOf(']');
            if (!line.StartsWith('[') || close is not (24 or 25)) continue;
            if (DateTime.TryParseExact(line.AsSpan(1, close - 1), "ddd MMM d HH:mm:ss yyyy", CultureInfo.InvariantCulture,
                    DateTimeStyles.AllowInnerWhite, out var time) && (last is null || time > last))
                last = time;
        }
        return last;
    }

    // How long after its last line EverQuest may have last written a log (camping out, closing the game).
    public static readonly TimeSpan WrittenSlack = TimeSpan.FromMinutes(5);

    // Whether EverQuest wrote the log on this computer, given when the file was last written by this computer's clock:
    // then it was last written within the second its last line is stamped with, or a little after (WrittenSlack). A copy
    // of someone else's log was last written when it was downloaded or cut down, and one unzipped got the zip's time:
    // its last line's time of day to the whole (even) second, whatever time zone it was zipped in. So a time on a whole
    // second never counts (EverQuest's own fall on one about once in a thousand: those logs just don't say their zone).
    public static bool WrittenHere(LogSource source, DateTime written)
    {
        if (written.Ticks % TimeSpan.TicksPerSecond == 0 || LastStamp(source) is not { } last) return false;
        var gap = written - last;
        return gap >= TimeSpan.Zero && gap <= WrittenSlack;
    }
}
