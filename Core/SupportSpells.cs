using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;

namespace Forge;

// One spell the Support tab and group finding know of (RaidGroups, RaidSupport): a group spell (Kind CasterGroup: the
// caster's own group; TargetGroup: its target's group, plus the caster), or a spell that makes the caster's next group
// spell reach everyone nearby (Mass: Tranquil Blessings, Mass Group Buff). Effects holds a letter for each kind of extra
// damage it gives (SupportSpells.MeleeCritChance ...); Procs names the spells it adds to its holder's melee, skills or
// spell casts ("Tiger Maw III"), as damage lines name them.
public sealed record SupportSource(string Name, char Kind, int? DurationSeconds, string Effects, string[] Procs)
{
    // A spell as Tools/SpellTable reads it: its target as the game's files name it ("Caster Group") and its effects as the
    // web pages' spell catalog describes them ("Add Melee Proc: Tiger Maw III with 400% Rate Mod"). Null when it's neither
    // a beneficial group spell nor a mass buff.
    public static SupportSource? From(string name, string? target, bool beneficial, int? duration, IEnumerable<string> effects)
    {
        var all = effects.ToArray();
        if (beneficial && all.Any(e => e.StartsWith("Mass Group Buff on Next Spell", StringComparison.Ordinal)))
            return new(name, SupportSpells.Mass, null, "", []);
        var kind = beneficial ? target switch
        {
            "Caster Group" => SupportSpells.CasterGroup,
            "Target Group" => SupportSpells.TargetGroup,
            _ => '\0'
        } : '\0';
        if (kind == '\0') return null;
        var letters = new SortedSet<char>();
        var procs = new List<string>();
        foreach (var effect in all)
        {
            foreach (var (pattern, letter) in SupportSpells.EffectPatterns)
                if (pattern.IsMatch(effect)) letters.Add(letter);
            if (SupportSpells.ProcPattern.Match(effect) is { Success: true } proc && !procs.Contains(proc.Groups["proc"].Value))
                procs.Add(proc.Groups["proc"].Value);
        }
        return new(name, kind, duration, string.Concat(letters), [.. procs]);
    }
}

// What the game's spell files say of group spells, for the Support tab and group finding: Daybreak Game Company's data,
// taken from a raider's own spells_us.txt by Tools/SpellTable and embedded in Core as SupportSpells.bin. Logs name a cast
// with its rank ("Talisman of the Tiger Rk. III"), a landing by its family or a numbered line's base ("Auspice of the
// Hunter"), and a landing several spells share as "A / B" (SpellMessages.cs); Find takes any of them.
public sealed class SupportSpells
{
    public const char CasterGroup = 'C', TargetGroup = 'T', Mass = 'M';
    // Effect letters: melee critical chance and damage, other melee damage (attack, accuracy, hit damage), spell critical
    // chance, spell damage (critical or not), and damage over time criticals.
    public const char MeleeCritChance = 'c', MeleeCritDamage = 'C', MeleeDamage = 'a', SpellCritChance = 's', SpellDamage = 'S',
        DotCrit = 'd';
    private const string Magic = "FSUP1";

    internal static readonly (Regex Pattern, char Letter)[] EffectPatterns =
    [
        (new(@"^Increase Chance to Critical Hit by", RegexOptions.CultureInvariant), MeleeCritChance),
        (new(@"^Increase Critical Hit Damage by", RegexOptions.CultureInvariant), MeleeCritDamage),
        (new(@"^Increase (?:ATK|Accuracy) by|^Increase (?:Min )?Hit Damage by|^Increase Hit Damage Bonus by|^Increase Base [\w ]+ Damage by|^Increase [\w ]+ Damage Bonus by|^Increase Rear Arc Melee Damage by",
            RegexOptions.CultureInvariant), MeleeDamage),
        (new(@"^Increase Chance to Critical DD by", RegexOptions.CultureInvariant), SpellCritChance),
        (new(@"^Increase Critical DD Damage by|^Increase Spell Damage by", RegexOptions.CultureInvariant), SpellDamage),
        (new(@"^Increase Chance to Critical DoT by|^Increase Critical DoT Damage by", RegexOptions.CultureInvariant), DotCrit)
    ];

    // "Add Melee Proc: Tiger Maw III with 400% Rate Mod", "Cast: Arcane Chorus Effect III on Spell Use (100% Chance)".
    internal static readonly Regex ProcPattern = new(
        @"^(?:Add (?:Melee|Skill|Range|Defensive) Proc: (?<proc>.+?)(?: with -?\d+% Rate Mod.*)?|Cast: (?<proc>.+?) on (?:Spell|Skill) Use\b.*)$",
        RegexOptions.CultureInvariant);

    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;
    private readonly Dictionary<string, SupportSource> exact = new(Names);
    // Every rank of a family, and every numbered line of a base, as one: the kind most of them have, and all they do.
    private readonly Dictionary<string, SupportSource> families = new(Names);
    private readonly Dictionary<string, List<SupportSource>> grantedBy = new(Names);

    public static SupportSpells Game { get; } = LoadEmbedded();

    public int Count => exact.Count;

    public SupportSpells(IEnumerable<SupportSource> spells)
    {
        var byFamily = new Dictionary<string, List<SupportSource>>(Names);
        foreach (var spell in spells)
        {
            if (!exact.TryAdd(spell.Name, spell)) continue;
            foreach (var proc in spell.Procs)
            {
                if (!grantedBy.TryGetValue(proc, out var list)) grantedBy[proc] = list = [];
                list.Add(spell);
            }
            var family = SpellBook.Family(spell.Name);
            foreach (var key in new[] { family, SpellTable.Base(family) }.Distinct(Names))
            {
                if (!byFamily.TryGetValue(key, out var members)) byFamily[key] = members = [];
                members.Add(spell);
            }
        }
        foreach (var (key, members) in byFamily)
        {
            var kind = members.GroupBy(m => m.Kind).OrderByDescending(g => g.Count()).ThenBy(g => g.Key).First().Key;
            families[key] = new(key, kind, members.Max(m => m.DurationSeconds),
                string.Concat(members.SelectMany(m => m.Effects).Distinct().Order()),
                [.. members.SelectMany(m => m.Procs).Distinct(Names)]);
        }
    }

    // A spell by the name a log gives it: with its rank, its family or its base. "A / B" is a group spell only when all its
    // spells are, of one kind; what they do is what any of them does.
    public SupportSource? Find(string? name)
    {
        if (string.IsNullOrWhiteSpace(name)) return null;
        if (name.Contains(" / ", StringComparison.Ordinal))
        {
            var all = name.Split(" / ", StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Select(One).ToArray();
            if (all.Length == 0 || all.Any(s => s is null) || all.Select(s => s!.Kind).Distinct().Count() != 1) return null;
            return new(name, all[0]!.Kind, all.Max(s => s!.DurationSeconds), string.Concat(all.SelectMany(s => s!.Effects).Distinct().Order()),
                [.. all.SelectMany(s => s!.Procs).Distinct(Names)]);
        }
        return One(name);
    }

    private SupportSource? One(string name) =>
        exact.GetValueOrDefault(name) ?? families.GetValueOrDefault(SpellBook.Family(name)) ??
        families.GetValueOrDefault(SpellTable.Base(SpellBook.Family(name)));

    // The group spells that add a proc to whoever holds them, each rank apart ("Tiger Maw III": Talisman of the Tiger Rk. III).
    public IReadOnlyList<SupportSource> GrantedBy(string? proc) =>
        proc is not null && grantedBy.TryGetValue(proc, out var list) ? list : [];

    public bool IsMass(string? spell) => Find(spell)?.Kind == Mass;

    public static bool IsGroup(SupportSource? spell) => spell?.Kind is CasterGroup or TargetGroup;

    public static byte[] Build(IEnumerable<SupportSource> spells)
    {
        var text = new StringBuilder(Magic).Append('\n');
        foreach (var s in spells.OrderBy(s => s.Name, StringComparer.Ordinal))
        {
            if (s.Name.Contains('\t') || s.Name.Contains('\n') || s.Procs.Any(p => p.Contains('|') || p.Contains('\t')))
                throw new ArgumentException($"A spell name can't hold a tab, a new line or '|': {s.Name}");
            text.Append(s.Name).Append('\t').Append(s.Kind).Append('\t').Append(s.DurationSeconds?.ToString(System.Globalization.CultureInfo.InvariantCulture))
                .Append('\t').Append(s.Effects).Append('\t').Append(string.Join('|', s.Procs)).Append('\n');
        }
        var output = new MemoryStream();
        using (var deflate = new DeflateStream(output, CompressionLevel.SmallestSize, leaveOpen: true))
            deflate.Write(Encoding.UTF8.GetBytes(text.ToString()));
        return output.ToArray();
    }

    public static SupportSpells Load(Stream stream)
    {
        using var inflate = new DeflateStream(stream, CompressionMode.Decompress, leaveOpen: true);
        using var reader = new StreamReader(inflate, Encoding.UTF8);
        if (reader.ReadLine() != Magic) throw new InvalidDataException("Unknown support spell table.");
        var spells = new List<SupportSource>();
        while (reader.ReadLine() is { } line)
        {
            var fields = line.Split('\t');
            if (fields.Length != 5 || fields[1].Length != 1) throw new InvalidDataException("Unknown support spell table.");
            spells.Add(new(fields[0], fields[1][0], int.TryParse(fields[2], out var seconds) ? seconds : null, fields[3],
                fields[4].Length == 0 ? [] : fields[4].Split('|')));
        }
        return new(spells);
    }

    private static SupportSpells LoadEmbedded()
    {
        using var stream = typeof(SupportSpells).Assembly.GetManifestResourceStream("Forge.SupportSpells.bin");
        return stream is null ? new([]) : Load(stream);
    }
}
