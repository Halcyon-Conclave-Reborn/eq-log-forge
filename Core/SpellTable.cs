using System.IO.Compression;
using System.Text;

namespace Forge;

// One spell as Tools/SpellTable reads it from the game's files: its messages for landing on you (Self), on someone else
// (Other, starting with the space or apostrophe that follows the name) and for wearing off (Gone).
public sealed record SpellSource(int Id, string Name, int? DurationSeconds, bool Beneficial, int CastSeconds,
    string? Self, string? Other, string? Gone)
{
    // A class can cast it, so the table names its family even when no message does.
    public bool PlayerSpell { get; init; }
    // Its cast time to the millisecond; 0 takes CastSeconds.
    public int CastMilliseconds { get; init; }
}

// The game's spell messages as Forge reads logs with them: each message and the spell families that use it, and per
// family its name, longest duration, longest cast (to the millisecond too, a class's own version's when it has one) and
// whether it helps. This is Daybreak Game Company's data, taken from a raider's own spells_us.txt and spells_us_str.txt
// by Tools/SpellTable and embedded in Core as SpellTable.bin.
public sealed partial class SpellTable
{
    // A message shared by more families than this names no spell ("X staggers." is hundreds of stuns) unless a cast of
    // one of them comes just before it (AttributeCasters).
    public const int MaxFamiliesPerMessage = 3;
    private const string Magic = "FSPL";
    private const byte Version = 5;

    private readonly string[] names;
    private readonly byte[] castSeconds;
    private readonly string[] others, selves, gones;
    private readonly string?[] otherLabels, selfLabels, goneLabels;
    // Every family that uses each message, so a cast can name a landing whose message too many share.
    private readonly int[][] otherFamilies, selfFamilies;
    // The message others see for each message its target sees, -1 when its spells don't share one.
    private readonly int[] selfOther;
    // When its spells' messages for others differ (or some have none): every message others may see instead, so the
    // owner's landing can join the line another observer wrote for it (Raid.Build).
    private readonly int[][] selfSeen;
    private readonly Dictionary<ulong, int> otherByHash;
    private readonly Dictionary<string, int> selfByText = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, int> goneByText = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, int>.AlternateLookup<ReadOnlySpan<char>> selfLookup, goneLookup;
    private readonly Dictionary<string, int> byName = new(StringComparer.OrdinalIgnoreCase);
    // One bit per low 20 bits of a known hash: most split points of a line are ruled out without a dictionary lookup.
    private readonly ulong[] filter = new ulong[1 << 14];

    public static SpellTable Game { get; } = LoadEmbedded();

    // Built on first use: reading logs needs only the messages.
    private readonly Lazy<SpellBook> book;
    public SpellBook Book => book.Value;
    public int MessageCount => others.Length + selves.Length + gones.Length;
    public int FamilyCount => names.Length;

    private sealed record Group(string[] Texts, int[][] Families);

    private SpellTable(string[] names, int[] durations, byte[] beneficial, byte[] castSeconds, int[] castMilliseconds, int[] ids,
        Group other, Group self, int[] selfOther, int[][] selfSeen, Group gone)
    {
        this.selfSeen = selfSeen;
        this.names = names;
        this.castSeconds = castSeconds;
        this.selfOther = selfOther;
        for (var i = 0; i < names.Length; i++) byName.TryAdd(names[i], i);
        string?[] Labels(Group group) =>
            [.. group.Families.Select(f => f.Length switch
            {
                0 or > MaxFamiliesPerMessage => null,
                1 => names[f[0]],
                _ => string.Join(" / ", f.Select(i => names[i]))
            })];
        (otherFamilies, selfFamilies) = (other.Families, self.Families);
        (others, otherLabels) = (other.Texts, Labels(other));
        (selves, selfLabels) = (self.Texts, Labels(self));
        (gones, goneLabels) = (gone.Texts, Labels(gone));
        otherByHash = new(others.Length);
        for (var i = 0; i < others.Length; i++)
        {
            var hash = Hash(others[i]);
            otherByHash[hash] = i;
            filter[(hash >> 6) & (ulong)(filter.Length - 1)] |= 1UL << (int)(hash & 63);
        }
        for (var i = 0; i < selves.Length; i++) selfByText.TryAdd(selves[i], i);
        for (var i = 0; i < gones.Length; i++) goneByText.TryAdd(gones[i], i);
        selfLookup = selfByText.GetAlternateLookup<ReadOnlySpan<char>>();
        goneLookup = goneByText.GetAlternateLookup<ReadOnlySpan<char>>();
        book = new(() => new(names.Select((name, i) => new SpellInfo(name, durations[i] > 0 ? durations[i] : null,
            beneficial[i] switch { 0 => false, 1 => true, _ => null })
            { Id = ids[i] > 0 ? ids[i] : null, CastMilliseconds = castMilliseconds[i] })));
    }

    private static SpellTable LoadEmbedded()
    {
        using var stream = typeof(SpellTable).Assembly.GetManifestResourceStream("Forge.SpellTable.bin");
        Group none = new([], []);
        return stream is null ? new([], [], [], [], [], [], none, none, [], [], none) : Load(stream);
    }

    public static SpellTable Load(Stream stream)
    {
        // Inflated in one go: BinaryReader reads a byte at a time, slow straight from a DeflateStream.
        var bytes = new MemoryStream();
        using (var inflate = new DeflateStream(stream, CompressionMode.Decompress, leaveOpen: true)) inflate.CopyTo(bytes);
        bytes.Position = 0;
        using var reader = new BinaryReader(bytes, Encoding.UTF8);
        if (Encoding.ASCII.GetString(reader.ReadBytes(4)) != Magic || reader.ReadByte() != Version)
            throw new InvalidDataException("Unknown spell table.");
        var count = reader.Read7BitEncodedInt();
        var names = new string[count];
        for (var i = 0; i < count; i++) names[i] = reader.ReadString();
        int[] Numbers(int n)
        {
            var values = new int[n];
            for (var i = 0; i < n; i++) values[i] = reader.Read7BitEncodedInt();
            return values;
        }
        var durations = Numbers(count);
        var beneficial = reader.ReadBytes(count);
        var cast = reader.ReadBytes(count);
        var castMilliseconds = Numbers(count);
        var ids = Numbers(count);
        Group Read()
        {
            var n = reader.Read7BitEncodedInt();
            var texts = new string[n];
            for (var i = 0; i < n; i++) texts[i] = reader.ReadString();
            var sizes = Numbers(n);
            return new(texts, [.. sizes.Select(size => Numbers(size))]);
        }
        var other = Read();
        var self = Read();
        var selfOther = Numbers(self.Texts.Length).Select(i => i - 1).ToArray();
        var selfSeen = Numbers(self.Texts.Length).Select(n => Numbers(n)).ToArray();
        return new(names, durations, beneficial, cast, castMilliseconds, ids, other, self, selfOther, selfSeen, Read());
    }

    // FNV-1a over the lower-cased message read from its last character back to its first, so one backward pass over a
    // log line gives the hash of every ending it could have.
    private const ulong Seed = 14695981039346656037UL;
    private static ulong Step(ulong hash, char c) =>
        (hash ^ (c is >= 'A' and <= 'Z' ? (char)(c + 32) : c < 128 ? c : char.ToLowerInvariant(c))) * 1099511628211UL;

    private static ulong Hash(ReadOnlySpan<char> message)
    {
        var hash = Seed;
        for (var i = message.Length - 1; i >= 0; i--) hash = Step(hash, message[i]);
        return hash;
    }

    // The table for these spells. Ranks are one family ("Shield Topple Rk. III" -> "Shield Topple"), and numbered lines
    // sharing a message are named once by their base ("Abundant Healing I" .. "L" -> "Abundant Healing").
    public static byte[] Build(IEnumerable<SpellSource> spells)
    {
        var names = StringComparer.OrdinalIgnoreCase;
        // Ms: the longest cast to the millisecond; PlayerMs: the longest of a class's own versions, -1 without one.
        var stats = new Dictionary<string, (int Duration, int Beneficial, int Cast, int Id, int Ms, int PlayerMs)>(names);
        var known = new List<(string Family, SpellSource Spell)>();
        foreach (var spell in spells)
        {
            var name = spell.Name.Trim();
            if (name.Length == 0 || name.Contains(" / ", StringComparison.Ordinal)) continue;
            var family = SpellBook.Family(name);
            if (Junk(family)) continue;
            var (seconds, helps, cast) = (spell.DurationSeconds ?? 0, spell.Beneficial ? 1 : 0, Math.Clamp(spell.CastSeconds, 0, 255));
            var ms = Math.Max(0, spell.CastMilliseconds > 0 ? spell.CastMilliseconds : spell.CastSeconds * 1000);
            var playerMs = spell.PlayerSpell ? ms : -1;
            stats[family] = stats.TryGetValue(family, out var seen)
                ? (Math.Max(seen.Duration, seconds), seen.Beneficial == helps ? helps : 2, Math.Max(seen.Cast, cast), Math.Min(seen.Id, spell.Id),
                    Math.Max(seen.Ms, ms), Math.Max(seen.PlayerMs, playerMs))
                : (seconds, helps, cast, spell.Id, ms, playerMs);
            known.Add((family, spell));
        }
        var members = known.Where(k => k.Spell.PlayerSpell).Select(k => k.Family).Distinct(names)
            .ToDictionary(f => f, f => new HashSet<string>(names) { f }, names);

        // Others see the target's name and then the message, so theirs starts where a name ends; the target's own and
        // the wear-off messages are whole lines.
        static string? Other(string? text) => text?.TrimEnd() is { Length: >= 6 } t && t[0] is ' ' or '\'' && t.Any(char.IsLetter) ? t : null;
        static string? Whole(string? text) => text?.Trim() is { Length: >= 4 } t && char.IsLetter(t[0]) ? t : null;
        (string Text, string[] Labels)[] Collect(Func<SpellSource, string?> message)
        {
            var byText = new Dictionary<string, SortedSet<string>>(names);
            foreach (var (family, spell) in known)
                if (message(spell) is { } text)
                {
                    if (!byText.TryGetValue(text, out var set)) byText[text] = set = new(names);
                    set.Add(family);
                }
            return [.. byText.OrderBy(p => p.Key, StringComparer.Ordinal).Select(p =>
            {
                var labels = p.Value.GroupBy(Base, names)
                    .Select(g => (Label: g.Count() > 1 || p.Value.Contains(g.Key) ? g.Key : g.First(), Members: g.ToArray())).ToArray();
                foreach (var (label, group) in labels)
                {
                    if (!members.TryGetValue(label, out var set)) members[label] = set = new(names);
                    set.UnionWith(group);
                }
                return (p.Key, labels.Select(l => l.Label).Order(names).ToArray());
            })];
        }
        var other = Collect(s => Other(s.Other));
        var self = Collect(s => Whole(s.Self));
        var gone = Collect(s => Whole(s.Gone));
        var otherIndex = other.Select((m, i) => (m.Text, i)).ToDictionary(p => p.Text, p => p.i, names);
        var seenBy = new Dictionary<string, HashSet<string>>(names);
        foreach (var (_, spell) in known)
            if (Whole(spell.Self) is { } text)
            {
                if (!seenBy.TryGetValue(text, out var set)) seenBy[text] = set = new(names);
                set.Add(Other(spell.Other) ?? "");
            }
        var selfOther = self.Select(m => seenBy[m.Text] is { Count: 1 } set && set.First() is { Length: > 0 } o ? otherIndex[o] : -1).ToArray();
        var selfSeen = self.Select((m, i) => selfOther[i] >= 0 ? [] :
            seenBy[m.Text].Where(o => o.Length > 0).Select(o => otherIndex[o]).Order().ToArray()).ToArray();

        var list = members.Keys.Order(StringComparer.Ordinal).ToArray();
        var index = list.Select((n, i) => (n, i)).ToDictionary(p => p.n, p => p.i, names);
        var merged = list.Select(name => members[name].Select(m => stats[m]).Aggregate((a, b) =>
            (Math.Max(a.Duration, b.Duration), a.Beneficial == b.Beneficial ? a.Beneficial : 2, Math.Max(a.Cast, b.Cast),
                Math.Min(a.Id, b.Id), Math.Max(a.Ms, b.Ms), Math.Max(a.PlayerMs, b.PlayerMs)))).ToArray();

        using var output = new MemoryStream();
        using (var deflate = new DeflateStream(output, CompressionLevel.SmallestSize, leaveOpen: true))
        using (var writer = new BinaryWriter(deflate, Encoding.UTF8))
        {
            writer.Write(Encoding.ASCII.GetBytes(Magic));
            writer.Write(Version);
            writer.Write7BitEncodedInt(list.Length);
            foreach (var name in list) writer.Write(name);
            foreach (var stat in merged) writer.Write7BitEncodedInt(stat.Duration);
            foreach (var stat in merged) writer.Write((byte)stat.Beneficial);
            foreach (var stat in merged) writer.Write((byte)stat.Cast);
            foreach (var stat in merged) writer.Write7BitEncodedInt(stat.PlayerMs >= 0 ? stat.PlayerMs : stat.Ms);
            foreach (var stat in merged) writer.Write7BitEncodedInt(stat.Id);
            void Write((string Text, string[] Labels)[] group)
            {
                writer.Write7BitEncodedInt(group.Length);
                foreach (var (text, _) in group) writer.Write(text);
                foreach (var (_, labels) in group) writer.Write7BitEncodedInt(labels.Length);
                foreach (var (_, labels) in group)
                    foreach (var label in labels) writer.Write7BitEncodedInt(index[label]);
            }
            Write(other);
            Write(self);
            foreach (var i in selfOther) writer.Write7BitEncodedInt(i + 1);
            foreach (var seen in selfSeen) writer.Write7BitEncodedInt(seen.Length);
            foreach (var seen in selfSeen)
                foreach (var i in seen) writer.Write7BitEncodedInt(i);
            Write(gone);
        }
        return output.ToArray();
    }

    // "Abundant Healing VII" -> "Abundant Healing": a family without the numerals that end it.
    internal static string Base(string family)
    {
        var end = family.Length;
        while (end > 0)
        {
            var space = family.LastIndexOf(' ', end - 1);
            if (space <= 0 || end - space < 2 || family.AsSpan(space + 1, end - space - 1).ContainsAnyExcept("IVXLC")) break;
            end = space;
        }
        return family[..end];
    }

    // The developers' test and placeholder spells.
    private static bool Junk(string family) =>
        family.StartsWith("N/A", StringComparison.Ordinal) || family.StartsWith("NA ", StringComparison.Ordinal) ||
        family.Split(' ').Any(word => word.Equals("Test", StringComparison.OrdinalIgnoreCase));
}
