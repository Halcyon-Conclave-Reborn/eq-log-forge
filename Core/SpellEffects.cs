using System.Globalization;
using System.IO.Compression;
using System.Text;

namespace Forge;

// Where a bonus counts. The game keeps worn (item), AA and spell bonuses apart, so an item's worn effect never covers a
// spell buff. Buffs a log shows landing (spells, AA activations, item clicks) are all Spell.
public enum BonusBucket { Spell, AA, Worn }

// What the Support tab measures a buff by.
public enum BuffComponent { CritChance, CritDamage, MeleeDamage, SpellDamage, Haste, DoubleAttack }

public enum StackVerdict { Covered, AddsUp, Unknown }

public enum StackConfidence { None, Likely, Sure }

// Stacking.Compare's answer for one component: Verdict, how sure the rule is (None for Unknown), and Source, the rule in
// words with where it comes from.
public sealed record StackAnswer(StackVerdict Verdict, StackConfidence Confidence, string Source);

// One effect slot of a buff as spells_us.txt stores it: Slot (1-based), Spa (the effect), Base1, Base2, Max and Calc (how
// Base1 scales with level). Value is Base1 worked out at the level Tools/SpellTable built the table for, within Max.
public sealed record BuffEffect(int Slot, int Spa, int Base1, int Base2, int Max, int Calc)
{
    public int Value { get; init; }
}

// One row of SpellStackingGroups.txt for a spell: its Group, Rank in it and the game's stacking Type. It tells which
// spells conflict when landing, not which effect wins once both are held: landing evidence only, never a predicted block.
public sealed record StackingGroup(int Group, int Rank, int Type);

// A beneficial buff with effects the Support tab measures: Id and Name as the game's files have them (rank included),
// Rank (SPELL_GROUP_RANK, 0 when none), Bucket, Effects (only those SPAs), Groups (SpellStackingGroups.txt), and Grants:
// the buffs it puts on its receivers when it isn't the buff itself (Summon Stoic Wolf Familiar 11517 grants Stoic Wolf
// Familiar 50616, an aura's invoke its effect).
public sealed record BuffSpell(int Id, string Name, int Rank, BonusBucket Bucket, IReadOnlyList<BuffEffect> Effects,
    IReadOnlyList<StackingGroup> Groups, IReadOnlyList<int> Grants);

// Structured effects of the buffs the Support tab cares about: Daybreak Game Company's data, taken from a raider's own
// spells_us.txt and Resources/SpellStackingGroups.txt by Tools/SpellTable and embedded in Core as SpellEffects.bin.
public sealed class SpellEffects
{
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;
    private readonly Dictionary<int, BuffSpell> byId = [];
    private readonly Dictionary<string, BuffSpell> byName = new(Names);

    public static SpellEffects Game { get; } = LoadEmbedded();

    public int Count => byId.Count;

    // Spells sharing a name: the first one given keeps it (Tools/SpellTable gives the one SpellTable.bin picks first).
    public SpellEffects(IEnumerable<BuffSpell> spells)
    {
        foreach (var spell in spells)
            if (byId.TryAdd(spell.Id, spell)) byName.TryAdd(spell.Name, spell);
    }

    public BuffSpell? Of(int id) => byId.GetValueOrDefault(id);

    // By spell id ("50616") or by the name a cast or block line gives it, rank included ("Mammoth's Force Rk. III").
    public BuffSpell? Of(string? nameOrId) =>
        string.IsNullOrWhiteSpace(nameOrId) ? null :
        int.TryParse(nameOrId, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture,
            out var id) ? Of(id) : byName.GetValueOrDefault(nameOrId.Trim());

    // What a receiver ends up holding from it: the buff itself when it has measured effects, and what it grants.
    public IReadOnlyList<BuffSpell> Held(string? nameOrId)
    {
        if (Of(nameOrId) is not { } spell) return [];
        var held = spell.Effects.Count > 0 ? new List<BuffSpell> { spell } : [];
        held.AddRange(spell.Grants.Select(Of).OfType<BuffSpell>());
        return held;
    }

    private const string Magic = "FSEF1";

    // One line per spell, in the order given (the first of a name keeps it):
    // id, name, rank, bucket (S, A or W), effects ("slot,spa,base1,base2,max,calc,value" joined by ';'), groups
    // ("group,rank,type" joined by ';') and grants (ids joined by ','), tab-separated, deflated.
    public static byte[] Build(IEnumerable<BuffSpell> spells)
    {
        var text = new StringBuilder(Magic).Append('\n');
        foreach (var s in spells)
        {
            if (s.Name.Length == 0 || s.Name.Contains('\t') || s.Name.Contains('\n') || s.Name.Contains('\r'))
                throw new ArgumentException($"A spell name can't be empty or hold a tab or a new line: {s.Name}");
            text.Append(CultureInfo.InvariantCulture, $"{s.Id}\t{s.Name}\t{s.Rank}\t{BucketLetter(s.Bucket)}\t");
            text.AppendJoin(';', s.Effects.Select(e =>
                string.Create(CultureInfo.InvariantCulture, $"{e.Slot},{e.Spa},{e.Base1},{e.Base2},{e.Max},{e.Calc},{e.Value}")));
            text.Append('\t').AppendJoin(';', s.Groups.Select(g =>
                string.Create(CultureInfo.InvariantCulture, $"{g.Group},{g.Rank},{g.Type}")));
            text.Append('\t').AppendJoin(',', s.Grants.Select(id => id.ToString(CultureInfo.InvariantCulture))).Append('\n');
        }
        var output = new MemoryStream();
        using (var deflate = new DeflateStream(output, CompressionLevel.SmallestSize, leaveOpen: true))
            deflate.Write(Encoding.UTF8.GetBytes(text.ToString()));
        return output.ToArray();
    }

    public static SpellEffects Load(Stream stream)
    {
        using var inflate = new DeflateStream(stream, CompressionMode.Decompress, leaveOpen: true);
        using var reader = new StreamReader(inflate, Encoding.UTF8);
        if (reader.ReadLine() != Magic) throw Unknown();
        var spells = new List<BuffSpell>();
        while (reader.ReadLine() is { } line)
        {
            var fields = line.Split('\t');
            if (fields.Length != 7 || fields[1].Length == 0 || fields[3].Length != 1) throw Unknown();
            var effects = Rows(fields[4], ';', 7).Select(v => new BuffEffect(v[0], v[1], v[2], v[3], v[4], v[5]) { Value = v[6] });
            var groups = Rows(fields[5], ';', 3).Select(v => new StackingGroup(v[0], v[1], v[2]));
            var grants = fields[6].Length == 0 ? [] : fields[6].Split(',').Select(Number).ToArray();
            spells.Add(new(Number(fields[0]), fields[1], Number(fields[2]), BucketOf(fields[3][0]), [.. effects], [.. groups],
                grants));
        }
        return new(spells);

        static IEnumerable<int[]> Rows(string field, char separator, int count) =>
            field.Length == 0 ? [] : field.Split(separator).Select(row => row.Split(',') is { } values && values.Length == count
                ? values.Select(Number).ToArray() : throw Unknown()).ToArray();
        static int Number(string value) =>
            int.TryParse(value, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var n) ? n : throw Unknown();
        static BonusBucket BucketOf(char letter) => letter switch
        {
            'S' => BonusBucket.Spell, 'A' => BonusBucket.AA, 'W' => BonusBucket.Worn, _ => throw Unknown()
        };
        static InvalidDataException Unknown() => new("Unknown spell effects table.");
    }

    private static char BucketLetter(BonusBucket bucket) => bucket switch
    {
        BonusBucket.Spell => 'S', BonusBucket.AA => 'A', BonusBucket.Worn => 'W',
        _ => throw new ArgumentOutOfRangeException(nameof(bucket))
    };

    private static SpellEffects LoadEmbedded()
    {
        using var stream = typeof(SpellEffects).Assembly.GetManifestResourceStream("Forge.SpellEffects.bin");
        return stream is null ? new([]) : Load(stream);
    }
}

// Whether two buffs on one receiver both count, per measured component:
// - sure: haste is best-only within its category (SPA 11, 98 or 119); SPA 496 critical damage is "non-cumulative";
// - likely: SPA 169 critical hit chance and SPA 177 double attack are best-only;
// - ATK (SPA 2) and other effects reported cumulative add up;
// - anything else is Unknown, which never covers. Different buckets never cover each other.
// Stacking groups say what conflicts when landing, not what counts after: they never make an answer here.
public static class Stacking
{
    // Whether `other`, held by the same receiver, covers buff's part of component: other gives the same best-only effect
    // at a value at least as high, in the spell bucket (Covered); buff's part counts on top, whole or by what it has
    // beyond other's (AddsUp); or no rule says (Unknown). A buff with several effects in component is covered only when
    // every one is; it adds up when any does.
    public static StackAnswer Compare(BuffSpell other, BuffSpell buff, BuffComponent component)
    {
        var mine = Parts(buff, component);
        if (mine.Count == 0)
            return new(StackVerdict.Unknown, StackConfidence.None, $"{buff.Name} has no {Words(component)} effect.");
        if (other.Id == buff.Id)
            return new(StackVerdict.Covered, StackConfidence.Sure, "The same spell: a receiver holds it once.");
        if (other.Bucket != buff.Bucket)
            return new(StackVerdict.AddsUp, StackConfidence.Likely,
                "Worn, AA and spell bonuses are kept apart, each its own best (as the EQEmu server code does).");
        var theirs = Parts(other, component);
        if (theirs.Count == 0)
            return new(StackVerdict.AddsUp, StackConfidence.Sure, $"{other.Name} has no {Words(component)} effect.");
        var answers = mine.Select(part => One(part, theirs)).ToList();
        if (answers.All(a => a.Verdict == StackVerdict.Covered)) return answers.MinBy(a => a.Confidence)!;
        return answers.Where(a => a.Verdict == StackVerdict.AddsUp).MaxBy(a => a.Confidence) ??
            answers.First(a => a.Verdict == StackVerdict.Unknown);
    }

    // The measured components buff has effects for, in BuffComponent's order.
    public static IReadOnlyList<BuffComponent> Components(BuffSpell buff) =>
        [.. buff.Effects.SelectMany(Measures).Select(m => m.Component).Distinct().Order()];

    // The components an effect counts in, with its amount in each: haste is the part above normal speed (SPA 11 and 98
    // store 100 plus it), SPA 294 gives critical spell chance and, in Base2, critical spell damage. An effect worth
    // nothing here (a slow, a penalty) counts in none. Tools/SpellTable keeps the effects this measures.
    public static IEnumerable<(BuffComponent Component, int Amount)> Measures(BuffEffect effect)
    {
        (BuffComponent Component, int Amount)? main = effect.Spa switch
        {
            169 or 212 or 273 or 294 => (BuffComponent.CritChance, effect.Value),
            170 or 330 or 375 or 496 => (BuffComponent.CritDamage, effect.Value),
            2 or 184 or 185 or 186 or 216 or 220 or 418 or 482 or 503 => (BuffComponent.MeleeDamage, effect.Value),
            124 or 286 or 302 or 303 or 461 or 462 or 507 => (BuffComponent.SpellDamage, effect.Value),
            11 or 98 => (BuffComponent.Haste, effect.Value - 100),
            119 => (BuffComponent.Haste, effect.Value),
            177 => (BuffComponent.DoubleAttack, effect.Value),
            _ => null
        };
        if (main is { Amount: > 0 } counted) yield return counted;
        if (effect.Spa == 294 && effect.Base2 > 0) yield return (BuffComponent.CritDamage, effect.Base2);
    }

    private static List<(BuffEffect Effect, int Amount)> Parts(BuffSpell buff, BuffComponent component) =>
        [.. buff.Effects.SelectMany(e => Measures(e).Where(m => m.Component == component).Select(m => (e, m.Amount)))];

    private static StackAnswer One((BuffEffect Effect, int Amount) mine, List<(BuffEffect Effect, int Amount)> theirs)
    {
        var spa = mine.Effect.Spa;
        var same = theirs.Where(t => t.Effect.Spa == spa).ToList();
        if (same.Count == 0)
            return new(StackVerdict.AddsUp, StackConfidence.Likely, spa is 11 or 98 or 119
                ? $"Haste of another kind (SPA {spa}) counts on top, up to the game's caps (EverQuest haste guide)."
                : $"A different effect (SPA {spa}) counts on its own.");
        // Effects for one skill (Base2) cover only that skill's, or all skills' when Base2 is -1.
        var covering = same.Where(t => t.Effect.Base2 == -1 || t.Effect.Base2 == mine.Effect.Base2).Select(t => t.Amount);
        return spa switch
        {
            11 or 98 or 119 => Best(mine.Amount, same.Select(t => t.Amount), StackConfidence.Sure,
                $"Only the best haste of one kind (SPA {spa}) counts (EverQuest haste guide)."),
            496 => Best(mine.Amount, covering, StackConfidence.Sure,
                "Critical melee damage (SPA 496) is non-cumulative, the game's own description: only the best counts."),
            169 => Best(mine.Amount, covering, StackConfidence.Likely,
                "Only the best chance to critically hit (SPA 169) counts, as a player guide and the EQEmu server code say."),
            177 => Best(mine.Amount, same.Select(t => t.Amount), StackConfidence.Likely,
                "Only the best double attack (SPA 177) counts, as the EQEmu server code and a player report say."),
            2 => new(StackVerdict.AddsUp, StackConfidence.Likely, "ATK (SPA 2) from different spells adds up, as a player guide says."),
            170 or 375 => new(StackVerdict.AddsUp, StackConfidence.Likely,
                $"Critical damage (SPA {spa}) adds up with the same effect in other spells (eqspellparser's notes)."),
            _ => new(StackVerdict.Unknown, StackConfidence.None, $"No rule says whether SPA {spa} from two spells both count.")
        };
    }

    private static StackAnswer Best(int amount, IEnumerable<int> theirs, StackConfidence confidence, string rule) =>
        theirs.DefaultIfEmpty(int.MinValue).Max() is var best && best >= amount
            ? new(StackVerdict.Covered, confidence, rule)
            : new(StackVerdict.AddsUp, confidence, best == int.MinValue ? $"{rule} The other's is for another skill."
                : $"{rule} This one is higher, so it counts by what it has beyond.");

    private static string Words(BuffComponent component) => component switch
    {
        BuffComponent.CritChance => "critical chance",
        BuffComponent.CritDamage => "critical damage",
        BuffComponent.MeleeDamage => "melee damage",
        BuffComponent.SpellDamage => "spell damage",
        BuffComponent.Haste => "haste",
        BuffComponent.DoubleAttack => "double attack",
        _ => component.ToString()
    };
}