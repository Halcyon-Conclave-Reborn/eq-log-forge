using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;

namespace Forge;

// Which classes can use each spell, as the web pages' spell catalog says (WebForge/wwwroot/spells/*.js, read by spells.js),
// so the server infers a raider's class exactly as classes.js does on the raid's own pages (RaidClasses) and stores it in
// classes.json: loot.html then needs no catalog. Daybreak Game Company's data, written by Tools/SpellTable with the
// catalog and embedded in the Server (Server/SpellClasses.bin), not in Core, so the web page's engine doesn't grow.
// It holds each name the catalog has, lower-cased, with the catalog piece it's in (spells.js finds a name only in the
// piece its own spelling hashes to) and the class codes that are evidence of a class ("CLR DRU", classes.js's evidence)
// or none. Names with none are left out unless a later name describe tries could find evidence: finding them stops there.
public sealed partial class SpellClasses
{
    private const string Magic = "FCLS1";
    private const int Pieces = 256;
    private readonly Dictionary<string, (int Piece, string Codes)> table;

    public static SpellClasses Empty { get; } = new([]);

    private SpellClasses(Dictionary<string, (int Piece, string Codes)> table) => this.table = table;

    public int Count => table.Count;

    [GeneratedRegex(@"^(.+) Rk\.\s*([IVX]+)\s*\z")]
    private static partial Regex RankPattern();
    [GeneratedRegex(@"( [IVXLC]+)+\z")]
    private static partial Regex NumberedPattern();
    // The same, either case, only to decide which names without evidence to keep.
    [GeneratedRegex(@"^(.+) rk\.\s*[ivx]+\s*\z", RegexOptions.IgnoreCase)]
    private static partial Regex AnyRankPattern();
    [GeneratedRegex(@" [ivxlc]+\z", RegexOptions.IgnoreCase)]
    private static partial Regex AnyNumberPattern();

    // spells.js's family and base: "Shield Topple Rk. III" -> "Shield Topple"; "Abundant Healing VII" -> "Abundant Healing".
    private static string Family(string name) => RankPattern().Match(name) is { Success: true } m ? m.Groups[1].Value : name;
    private static string Base(string name) => NumberedPattern().Replace(name, "") is { Length: > 0 } stripped ? stripped : name;

    // spells.js's pieceOf: FNV-1a over the lower-cased family, the piece the page looks a name up in.
    internal static int PieceOf(string name)
    {
        var hash = 2166136261u;
        foreach (var c in Family(name).ToLowerInvariant()) hash = unchecked((hash ^ c) * 16777619u);
        return (int)(hash % Pieces);
    }

    // classes.js's evidence: the classes a catalog entry's list ("CLR/112 DRU/110": class/level) names, level 254 left out
    // (alternate abilities, whose lists don't hold); none for what every class has ("ALL/…") or no list. "CLR DRU", or null.
    public static string? Evidence(string? classes)
    {
        if (string.IsNullOrEmpty(classes)) return null;
        var codes = new List<string>();
        foreach (var token in classes.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries))
        {
            var parts = token.Split('/');
            if (parts[0].Length > 0 && (parts.Length < 2 || parts[1] != "254") && !codes.Contains(parts[0])) codes.Add(parts[0]);
        }
        return codes.Count == 0 || codes.Contains("ALL") ? null : string.Join(' ', codes);
    }

    // spells.js's describe, then classes.js's evidence: the name as given, without its rank, then without its numbered
    // line's number; the first the catalog has decides. The codes of the classes it names, or null.
    public string? Find(string? name)
    {
        if (string.IsNullOrWhiteSpace(name)) return null;
        var trimmed = name.Trim();
        var family = Family(trimmed);
        foreach (var n in new[] { trimmed, family, Base(family) }.Distinct(StringComparer.Ordinal))
            if (table.TryGetValue(n.ToLowerInvariant(), out var found) && found.Piece == PieceOf(n))
                return found.Codes.Length > 0 ? found.Codes : null;
        return null;
    }

    // classes.js's guess, from the evidence of the spells a raider used (one per family; null or empty for none): the class
    // most of them name, if it's the only one on top, at least 3 name it, they're at least 80% of them and at least one names
    // it alone. Otherwise null.
    public static ClassGuess? Guess(IEnumerable<string?> evidence)
    {
        var sets = evidence.Where(e => !string.IsNullOrEmpty(e))
            .Select(e => e!.Split(' ', StringSplitOptions.RemoveEmptyEntries).Distinct(StringComparer.Ordinal).ToArray()).ToList();
        var tally = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var code in sets.SelectMany(s => s)) tally[code] = tally.GetValueOrDefault(code) + 1;
        var ranked = tally.OrderByDescending(p => p.Value).ToList();
        if (ranked.Count == 0) return null;
        var best = ranked[0];
        if (best.Value < 3 || (ranked.Count > 1 && ranked[1].Value == best.Value) || best.Value < 0.8 * sets.Count) return null;
        return sets.Any(s => s.Length == 1 && s[0] == best.Key) ? new(best.Key, best.Value, sets.Count) : null;
    }

    // The table from the catalog's entries: each with its piece, and either its class list or the name it stands for (an
    // alias, followed as spells.js does, at most three deep).
    public static byte[] Build(IEnumerable<(string Name, int Piece, string? Classes, string? See)> entries)
    {
        var all = new Dictionary<string, (int Piece, string? Classes, string? See)>(StringComparer.Ordinal);
        foreach (var (name, piece, classes, see) in entries) all[name.ToLowerInvariant()] = (piece, classes, see);
        string? Resolve(string name, int depth)
        {
            if (!all.TryGetValue(name.ToLowerInvariant(), out var e) || e.Piece != PieceOf(name)) return null;
            if (!string.IsNullOrEmpty(e.See)) return depth < 3 ? Resolve(e.See, depth + 1) : null;
            return Evidence(e.Classes) ?? "";
        }
        // A key found stands for what its alias leads to; an alias leading nowhere is as if it weren't there.
        var found = new Dictionary<string, (int Piece, string Codes)>(StringComparer.Ordinal);
        foreach (var (key, e) in all)
            if ((string.IsNullOrEmpty(e.See) ? Evidence(e.Classes) ?? "" : Resolve(e.See, 1)) is { } codes) found[key] = (e.Piece, codes);
        var text = new StringBuilder(Magic).Append('\n');
        foreach (var (key, (piece, codes)) in found.OrderBy(p => p.Key, StringComparer.Ordinal))
        {
            if (codes.Length == 0 && !Later(key).Any(n => found.TryGetValue(n, out var later) && later.Codes.Length > 0)) continue;
            if (key.Contains('\t') || key.Contains('\n') || codes.Contains('\t') || codes.Contains('\n'))
                throw new ArgumentException($"A spell name or class code can't hold a tab or a new line: {key}");
            text.Append(key).Append('\t').Append(piece.ToString("x2", System.Globalization.CultureInfo.InvariantCulture))
                .Append('\t').Append(codes).Append('\n');
        }
        var output = new MemoryStream();
        using (var deflate = new DeflateStream(output, CompressionLevel.SmallestSize, leaveOpen: true))
            deflate.Write(Encoding.UTF8.GetBytes(text.ToString()));
        return output.ToArray();
    }

    // Every name describe could try after this one, whatever its case: without a rank, then without any of its numbers.
    private static IEnumerable<string> Later(string key)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal) { key };
        var starts = AnyRankPattern().Match(key) is { Success: true } m ? new[] { key, m.Groups[1].Value } : [key];
        foreach (var start in starts)
            for (var n = start; n.Length > 0; n = AnyNumberPattern().Replace(n, ""))
            {
                if (seen.Add(n)) yield return n;
                if (!AnyNumberPattern().IsMatch(n)) break;
            }
    }

    public static SpellClasses Load(Stream stream)
    {
        using var inflate = new DeflateStream(stream, CompressionMode.Decompress, leaveOpen: true);
        using var reader = new StreamReader(inflate, Encoding.UTF8);
        if (reader.ReadLine() != Magic) throw new InvalidDataException("Unknown spell class table.");
        var table = new Dictionary<string, (int Piece, string Codes)>(StringComparer.Ordinal);
        while (reader.ReadLine() is { } line)
        {
            var fields = line.Split('\t');
            if (fields.Length != 3 || !int.TryParse(fields[1], System.Globalization.NumberStyles.HexNumber,
                    System.Globalization.CultureInfo.InvariantCulture, out var piece))
                throw new InvalidDataException("Unknown spell class table.");
            table[fields[0]] = (piece, fields[2]);
        }
        return new(table);
    }
}

// A raider's class from the spells they used: its code, how many of their spells with a class list name it, out of how many.
public sealed record ClassGuess(string Code, int Votes, int Of);
