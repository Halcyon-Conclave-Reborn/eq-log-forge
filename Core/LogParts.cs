using System.Buffers.Binary;
using System.IO.Compression;

namespace Forge;

// Where a raider's log files begin or end inside the raid a raid page is about, when that is why the raid matched in
// them (RaidWindowMatch) starts late or stops early: the rest may be in another file, from another EverQuest install or
// computer, or in the folder a log archiver (EQLogParser's log archiving) moved the older part to. Begins: the files'
// first stamp, when the raid starts within RaidWindowMatch.Edge of it, well after the page's raid began, and without a
// raid join of the raider's own there, or only one soon after the files begin (SessionFinder.Reinvite: a raid invites a
// raider back after a relog, and a log archiver starts the new file at the login). Ends: the files' last stamp, when
// the raid stops within Edge of it, well before the page's raid ended, and the raider neither left it nor camped out
// there (LogExtent.Camped). All times are on the log's own clock.
public sealed record LogCut(DateTime? Begins, DateTime? Ends)
{
    // raid: the session matched to the page's raid, which ran from `from` to `to` (on the log's clock). extent: the
    // raider's files together (SessionFinder.Find).
    public static LogCut? Find(LogSession raid, LogExtent? extent, DateTime from, DateTime to)
    {
        if (extent is null) return null;
        var (span, edge) = (extent.Span, RaidWindowMatch.Edge);
        DateTime? begins = span.First > from + edge && raid.Start - span.First <= edge &&
            (!raid.Joined || raid.Start - span.First <= SessionFinder.Reinvite) ? span.First : null;
        DateTime? ends = span.Last < to - edge && span.Last - raid.End <= edge && !raid.Left && !extent.Camped
            ? span.Last : null;
        return begins is null && ends is null ? null : new(begins, ends);
    }
}

// A raider's log files together: their earliest and latest stamps, and whether the file with the latest one ends with
// the raider camping out. Camping writes no raid leave line and the game writes nothing after it, so a raid that stops
// there stops because the raider left, not because the file does.
public sealed record LogExtent(FileSpan Span, bool Camped);

public enum LogCopy
{
    Different,  // not copies of one log
    Same,       // the same lines
    Contains,   // the first holds all of the second and more: the second is an older copy of it
    Within      // the second holds all of the first and more
}

// One character's log in several files: EverQuest started a new file on another install or computer, or a log archiver
// (EQLogParser's log archiving) moved the older part away as eqlog_Name_server_yyyyMMddHHmm_ssfff.txt, gzipped by
// default. Files of the same character on the same server are one log, whatever else their names say.
public static class LogParts
{
    private const int Sample = 65536;

    // Which log a file is part of, or null when its name doesn't say whose it is (a log of its own).
    public static string? Key(LogSource file) => file.NeedsIdentity ? null
        : $"{file.Character.ToLowerInvariant()}|{file.Server.ToLowerInvariant()}";

    // Whether two of one character's log files are copies of the same log. EverQuest only ever adds to a log, so an
    // older copy is the start of a newer one: the two begin the same, and the shorter one's last bytes are where they
    // are in the longer. Told from the first 64 KB of each and, for plain files, the last 64 KB of the shorter (a
    // compressed log's length is what its archive or gzip trailer says). An empty file is no copy.
    public static LogCopy Compare(LogSource a, LogSource b)
    {
        var (headA, lengthA) = Head(a);
        var (headB, lengthB) = Head(b);
        var shared = Math.Min(headA.Length, headB.Length);
        if (shared == 0 || !headA.AsSpan(0, shared).SequenceEqual(headB.AsSpan(0, shared))) return LogCopy.Different;
        if (lengthA is not { } la || lengthB is not { } lb)
            return Order(headA.Length.CompareTo(headB.Length));
        var (longer, shorter, length) = la >= lb ? (a, b, lb) : (b, a, la);
        if (Plain(a) && Plain(b) && length > Sample)
        {
            var from = length - Sample;
            if (!Read(shorter, from).AsSpan().SequenceEqual(Read(longer, from))) return LogCopy.Different;
        }
        return Order(la.CompareTo(lb));
    }

    private static LogCopy Order(int longer) =>
        longer switch { > 0 => LogCopy.Contains, < 0 => LogCopy.Within, _ => LogCopy.Same };

    private static bool Plain(LogSource source) =>
        source.Entry is null && !source.Path.EndsWith(".gz", StringComparison.OrdinalIgnoreCase);

    private static FileStream Open(LogSource source) => new(source.Path, new FileStreamOptions
    {
        Mode = FileMode.Open, Access = FileAccess.Read, Share = FileShare.ReadWrite | FileShare.Delete
    });

    // The first bytes of the log as EverQuest wrote it, and its whole length when known.
    private static (byte[] Head, long? Length) Head(LogSource source)
    {
        using var file = Open(source);
        var gzipped = (source.Entry ?? source.Path).EndsWith(".gz", StringComparison.OrdinalIgnoreCase);
        long? length = gzipped && source.Entry is null ? GzipLength(file) : null;
        using var zip = source.Entry is null ? null : new ZipArchive(file, ZipArchiveMode.Read);
        var entry = source.Entry is null ? null : zip!.GetEntry(source.Entry)
            ?? throw new InvalidDataException($"Missing archive entry: {source.Label}");
        if (!gzipped) length = entry?.Length ?? file.Length;
        using var member = entry?.Open();
        using var gzip = gzipped ? new GZipStream(member ?? file, CompressionMode.Decompress) : null;
        Stream data = gzip ?? member ?? file;
        var head = new byte[Sample];
        var read = data.ReadAtLeast(head, Sample, throwOnEndOfStream: false);
        return (head[..read], length);
    }

    // A gzip file ends with its contents' length (modulo 4 GB).
    private static long? GzipLength(FileStream file)
    {
        if (file.Length < 18) return null;
        Span<byte> size = stackalloc byte[4];
        file.Seek(-4, SeekOrigin.End);
        file.ReadExactly(size);
        file.Seek(0, SeekOrigin.Begin);
        return BinaryPrimitives.ReadUInt32LittleEndian(size);
    }

    private static byte[] Read(LogSource source, long from)
    {
        using var file = Open(source);
        file.Seek(from, SeekOrigin.Begin);
        var bytes = new byte[Sample];
        return bytes[..file.ReadAtLeast(bytes, Sample, throwOnEndOfStream: false)];
    }
}
