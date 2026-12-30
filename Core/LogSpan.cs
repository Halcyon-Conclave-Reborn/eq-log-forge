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
}
