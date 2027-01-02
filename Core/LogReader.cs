using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;

namespace Forge;

// What one file's lines in a window say about whether it keeps its owner's spells that did not take hold: it is a clip
// that says so (Marked: it begins with RaidClip.Header), or it is the game's own log. A clip holds only lines Forge
// reads, so a file where a share of the Lines are ones no clip keeps (Dropped: chat, most system messages) is raw: a
// raid night's raw log drops a few in a hundred, a clip of it read again next to none. A short stretch of nothing but
// combat can't tell, and counts as not keeping them; so does a clip without the header even when it holds blocks (one
// made from an older clip and a raw log together, RaidClip.Collect). Coverage: the times the Lines cover.
internal readonly record struct BlockEvidence(bool Marked, int Dropped, int Lines, Coverage Coverage)
{
    private bool LooksRaw => Dropped > 0 && Dropped * 200L >= Lines;

    // One character's files: each is judged on its own, so an older clip beside a raw log or a newer clip keeps none,
    // except that the files which each look raw are judged together, so a log cut into small pieces still counts.
    public static bool[] Judge(IReadOnlyList<BlockEvidence> files)
    {
        var raw = files.Where(f => f.LooksRaw).Sum(f => (long)f.Dropped) >= 3;
        return [.. files.Select(f => f.Marked || raw && f.LooksRaw)];
    }

    // The times the files that don't keep blocks show and the ones that do don't: empty when every file keeps them, or
    // when the ones that don't are covered by ones that do (an older clip beside the raw log it was made from).
    public static List<(DateTime From, DateTime To)> Unkept(IReadOnlyList<BlockEvidence> files, bool[] keeps) =>
        Coverage.Except(files.Where((_, i) => !keeps[i]).Select(f => f.Coverage),
            files.Where((_, i) => keeps[i]).Select(f => f.Coverage));
}

// The stretches of time a file's lines cover: stamps at most Gap apart run together. A clip's lines are a raw log's, so
// a clip's stretches always lie within the stretches of the raw log it was made from; a quiet minute splits both. Every
// clip keeps casts, so a blocked spell's cast always lies within a stretch.
internal sealed class Coverage
{
    private static readonly TimeSpan Gap = TimeSpan.FromMinutes(1);
    private readonly List<(DateTime From, DateTime To)> spans = [];

    public void Add(DateTime time)
    {
        if (spans.Count > 0 && time >= spans[^1].From - Gap && time <= spans[^1].To + Gap)
            spans[^1] = (time < spans[^1].From ? time : spans[^1].From, time > spans[^1].To ? time : spans[^1].To);
        else spans.Add((time, time));
    }

    // Sorted, with stretches at most Gap apart joined (lines out of order: a clock set back).
    private static List<(DateTime From, DateTime To)> Join(IEnumerable<Coverage> files)
    {
        var joined = new List<(DateTime From, DateTime To)>();
        foreach (var (from, to) in files.SelectMany(f => f?.spans ?? []).OrderBy(s => s.From))
            if (joined.Count > 0 && from <= joined[^1].To + Gap)
                joined[^1] = (joined[^1].From, to > joined[^1].To ? to : joined[^1].To);
            else joined.Add((from, to));
        return joined;
    }

    // The times some of these files cover and none of those do.
    public static List<(DateTime From, DateTime To)> Except(IEnumerable<Coverage> these, IEnumerable<Coverage> those)
    {
        var covered = Join(those);
        var left = new List<(DateTime From, DateTime To)>();
        foreach (var (from, to) in Join(these))
        {
            var rest = from;
            foreach (var (a, b) in covered)
            {
                if (b < rest || a > to) continue;
                if (a > rest) left.Add((rest, a));
                if (b >= to) { rest = DateTime.MaxValue; break; }
                rest = b;
            }
            if (rest <= to) left.Add((rest, to));
        }
        return left;
    }
}

public static partial class LogReader
{
    private const long MaxInflatedBytes = 1L << 30;
    private const int MaxLineLength = 16 * 1024;
    // In the web version every read of a chosen file is a separate browser call costing about 0.7 ms, so reading a 280 MB
    // log 32 KB at a time took 6 s; 1 MB reads take 0.6 s.
    private const int FileBuffer = 1 << 20;
    internal static readonly Encoding LegacyEncoding = CodePagesEncodingProvider.Instance.GetEncoding(1252)!;

    [GeneratedRegex(@"^eqlog_([a-z]+)_([a-z0-9]+?)(?=[._ -]|(?:19|20)\d{2}[-_.]?\d{2})",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex LogName();

    public static IReadOnlyList<LogSource> Discover(IEnumerable<string> paths) => Discover(paths, false, default);

    public static IReadOnlyList<LogSource> DiscoverForImport(IEnumerable<string> paths, CancellationToken token = default)
        => Discover(paths, true, token);

    private static IReadOnlyList<LogSource> Discover(IEnumerable<string> paths, bool includeRenamed, CancellationToken token)
    {
        var sources = new List<LogSource>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var input in paths)
        {
            var path = Path.GetFullPath(input);
            IEnumerable<string> files = Directory.Exists(path)
                ? Directory.EnumerateFiles(path).Order(StringComparer.OrdinalIgnoreCase)
                : [path];
            foreach (var file in files)
            {
                token.ThrowIfCancellationRequested();
                if (!seen.Add(file) || !File.Exists(file)) continue;
                if (!file.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
                {
                    Add(file, null);
                    continue;
                }

                using var zip = ZipFile.OpenRead(file);
                var names = new HashSet<string>(StringComparer.Ordinal);
                foreach (var entry in zip.Entries)
                    if (names.Add(entry.FullName)) Add(file, entry.FullName);
            }
        }
        return sources;

        void Add(string file, string? entry)
        {
            token.ThrowIfCancellationRequested();
            var name = Path.GetFileName(entry ?? file);
            if (Path.GetExtension(name).ToLowerInvariant() is not (".txt" or ".log" or ".gz")) return;
            var match = LogName().Match(name);
            if (match.Success)
            {
                if (!match.Groups[1].Value.Equals("Raidmaster", StringComparison.OrdinalIgnoreCase))
                    sources.Add(new LogSource(file, entry, match.Groups[1].Value, match.Groups[2].Value));
                return;
            }
            if (!includeRenamed) return;
            var unknown = new LogSource(file, entry, "", "");
            bool timestamped = false;
            // Probe only the beginning; do not store text or try to infer the observer from other players.
            Scan(unknown, token, (_, _, _) => timestamped = true, 65536);
            if (timestamped) sources.Add(unknown);
        }
    }

    public static Capture Read(LogSource source, DateTime start, DateTime end, CancellationToken token)
    {
        var events = new List<Observation>();
        var speakers = new MobSpeech(source.Character);
        var said = new List<(DateTime Time, int Number, string Action, bool Notice)>();
        Observation? priorZone = null;
        DateTime? first = null, last = null;
        int lines = 0, dropped = 0;
        var covered = new Coverage();
        var marked = Scan(source, token, (time, number, action) =>
        {
            if (!first.HasValue || time < first) first = time;
            if (!last.HasValue || time > last) last = time;
            if (time < start || time > end) speakers.SeeElsewhere(time, number, action);
            if (time > end) return;
            if (time < start && (time < priorZone?.Time ||
                !(action.StartsWith("You have entered ", StringComparison.OrdinalIgnoreCase) ||
                  action.Equals("LOADING, PLEASE WAIT...", StringComparison.OrdinalIgnoreCase)))) return;
            var text = action.ToString();
            var e = EqParser.Parse(time, number, source.Character, text);
            if (time >= start)
            {
                lines++;
                covered.Add(time);
                speakers.See(text, e);
                // What a clip would leave out (RaidClip's allowlist), telling a raw log from a clip.
                var notice = e is null && SessionFinder.IsRaidNotice(action, source.Character);
                if (e is null && MobSpeech.MaybeSpeech(text)) said.Add((time, number, text, notice));
                else if (e is null && !notice) dropped++;
            }
            if (e is null) return;
            if (time >= start) events.Add(e);
            else if (e.Kind is EventKind.Zone or EventKind.Loading) priorZone = e;
        });
        SpellTable.Game.AttributeCasters(events);
        // Mob speech is decided once the whole window is known, then put back in line order.
        speakers.Finish();
        var heard = said.Select(s => (s.Notice, Speech: EqParser.Parse(s.Time, s.Number, source.Character, s.Action, speakers)))
            .ToList();
        dropped += heard.Count(h => h.Speech is null && !h.Notice);
        var speech = heard.Select(h => h.Speech).OfType<Observation>().ToList();
        if (speech.Count > 0)
        {
            var merged = new List<Observation>(events.Count + speech.Count);
            int i = 0, j = 0;
            while (i < events.Count || j < speech.Count)
                merged.Add(j == speech.Count || i < events.Count && events[i].Line < speech[j].Line ? events[i++] : speech[j++]);
            events = merged;
        }
        return new Capture(source, events)
        {
            PriorZone = priorZone, FirstStamp = first, LastStamp = last,
            BlockFiles = [new(marked, dropped, lines, covered)]
        };
    }

    internal delegate void Visit(DateTime time, int number, ReadOnlySpan<char> action);
    internal delegate void VisitLine(DateTime time, int number, ReadOnlySpan<char> line, ReadOnlySpan<char> action);

    // Both return whether the file begins with a clip's header (RaidClip.Header, version 2 or later).
    internal static bool Scan(LogSource source, CancellationToken token, Visit visit, long remaining = long.MaxValue) =>
        ScanLines(source, token, (time, number, _, action) => visit(time, number, action), remaining);

    // Same records as Scan, plus the verbatim timestamped line for callers that copy it unchanged.
    internal static bool ScanLines(LogSource source, CancellationToken token, VisitLine visit, long remaining = long.MaxValue,
        Action<int>? read = null)
    {
        token.ThrowIfCancellationRequested();
        using var file = new FileStream(source.Path, new FileStreamOptions { Mode = FileMode.Open, Access = FileAccess.Read,
            Share = FileShare.ReadWrite | FileShare.Delete, BufferSize = FileBuffer });
        using var zip = source.Entry is null ? null : new ZipArchive(file, ZipArchiveMode.Read);
        var entry = source.Entry is null ? null : zip!.GetEntry(source.Entry)
            ?? throw new InvalidDataException($"Missing archive entry: {source.Label}");
        if (entry?.Length > MaxInflatedBytes) throw TooLarge(source);
        using var member = entry?.Open();
        using var gzip = (source.Entry ?? source.Path).EndsWith(".gz", StringComparison.OrdinalIgnoreCase)
            ? new GZipStream(member ?? file, CompressionMode.Decompress) : null;
        Stream data = gzip ?? member ?? file;
        using var reader = new StreamReader(zip is null && gzip is null ? data : new LimitedStream(data, source),
            LegacyEncoding, detectEncodingFromByteOrderMarks: true, bufferSize: 32768);

        var buffer = new char[32768];
        var line = new char[MaxLineLength];
        var stamp = new char[26];
        int stampLength = 0;
        DateTime time = default;
        int length = 0, number = 0;
        bool previousCr = false, marked = false;
        while (remaining > 0)
        {
            token.ThrowIfCancellationRequested();
            int count = reader.Read(buffer, 0, (int)Math.Min(remaining, buffer.Length));
            if (count == 0) break;
            remaining -= count;
            read?.Invoke(count);
            foreach (char c in buffer.AsSpan(0, count))
            {
                if (c is '\r' or '\n')
                {
                    if (c != '\n' || !previousCr) FinishLine();
                }
                else if (length < line.Length) line[length++] = c;
                else length = line.Length + 1; // Discard the entire oversized record, not just its tail.
                previousCr = c == '\r';
            }
        }
        if (length != 0) FinishLine();
        return marked;

        void FinishLine()
        {
            token.ThrowIfCancellationRequested();
            number++;
            int size = length;
            length = 0;
            if (number == 1 && size <= line.Length && RaidClip.IsHeader(line.AsSpan(0, size))) marked = true;
            if (size < 27 || size > line.Length || line[0] != '[') return;
            ReadOnlySpan<char> text = line.AsSpan(0, size);
            int close = text.IndexOf(']');
            if (close is not (24 or 25) || text[close + 1] != ' ' || text.Contains('\0')) return;
            var date = text[1..close];
            if (!date.SequenceEqual(stamp.AsSpan(0, stampLength)))
            {
                if (!DateTime.TryParseExact(date, "ddd MMM d HH:mm:ss yyyy", CultureInfo.InvariantCulture,
                        DateTimeStyles.AllowInnerWhite, out var parsed)) return;
                time = parsed;
                date.CopyTo(stamp);
                stampLength = date.Length;
            }
            var action = text[(close + 2)..];
            if (!action.IsWhiteSpace()) visit(time, number, text, action);
        }
    }

    private static InvalidDataException TooLarge(LogSource source) =>
        new($"Expanded log exceeds 1 GiB: {source.Label}");

    // Gzip has no trustworthy expanded length; limit actual bytes before decoding for both formats.
    private sealed class LimitedStream(Stream input, LogSource source) : Stream
    {
        private long remaining = MaxInflatedBytes;
        public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));
        public override int Read(Span<byte> buffer)
        {
            int count = input.Read(buffer);
            remaining -= count;
            return remaining < 0 ? throw TooLarge(source) : count;
        }

        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
