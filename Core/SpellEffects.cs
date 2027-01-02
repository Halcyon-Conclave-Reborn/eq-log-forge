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

    public static byte[] Build(IEnumerable<BuffSpell> spells) => throw new NotImplementedException();

    public static SpellEffects Load(Stream stream) => throw new NotImplementedException();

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
    // beyond other's (AddsUp); or no rule says (Unknown).
    public static StackAnswer Compare(BuffSpell other, BuffSpell buff, BuffComponent component) =>
        new(StackVerdict.Unknown, StackConfidence.None, "Not built yet.");

    // The measured components buff has effects for.
    public static IReadOnlyList<BuffComponent> Components(BuffSpell buff) => [];
}
