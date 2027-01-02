namespace Forge.Tests;

// Structured buff effects (SpellEffects) and whether two buffs on one receiver both count (Stacking).
[TestClass]
public sealed class StackingTests
{
    private static BuffSpell Buff(int id, params BuffEffect[] effects) =>
        new(id, $"Buff {id}", 0, BonusBucket.Spell, effects, [], []);

    private static BuffEffect Effect(int spa, int value, int base2 = 0) => new(1, spa, value, base2, 0, 100) { Value = value };

    private static void Verdict(StackVerdict verdict, StackConfidence confidence, StackAnswer answer)
    {
        Assert.AreEqual(verdict, answer.Verdict, answer.Source);
        Assert.AreEqual(confidence, answer.Confidence, answer.Source);
    }

    [TestMethod]
    public void HasteIsBestOnlyWithinItsKindAndAddsUpAcrossKinds()
    {
        BuffSpell fast = Buff(1, Effect(11, 168)), slower = Buff(2, Effect(11, 150)), overhaste = Buff(3, Effect(119, 25));

        Verdict(StackVerdict.Covered, StackConfidence.Sure, Stacking.Compare(fast, slower, BuffComponent.Haste));
        Verdict(StackVerdict.AddsUp, StackConfidence.Sure, Stacking.Compare(slower, fast, BuffComponent.Haste));
        Verdict(StackVerdict.AddsUp, StackConfidence.Likely, Stacking.Compare(fast, overhaste, BuffComponent.Haste));
        // A slow is no haste: it counts in no component.
        Assert.IsEmpty(Stacking.Components(Buff(4, Effect(11, 65))));
        CollectionAssert.AreEqual(new[] { (BuffComponent.Haste, 68) }, Stacking.Measures(Effect(11, 168)).ToArray());
    }

    [TestMethod]
    public void CriticalDamageIsSureAndCriticalChanceAndDoubleAttackLikelyEachForItsSkill()
    {
        BuffSpell allSkills = Buff(1, Effect(496, 115, -1)), oneSkill = Buff(2, Effect(496, 200, 1)), lower = Buff(3, Effect(496, 110, -1));

        Verdict(StackVerdict.Covered, StackConfidence.Sure, Stacking.Compare(allSkills, lower, BuffComponent.CritDamage));
        Verdict(StackVerdict.Covered, StackConfidence.Sure, Stacking.Compare(allSkills, oneSkill with { Id = 4, Effects = [Effect(496, 100, 1)] },
            BuffComponent.CritDamage));
        // One skill's bonus never covers one for every skill, however high.
        Verdict(StackVerdict.AddsUp, StackConfidence.Sure, Stacking.Compare(oneSkill, lower, BuffComponent.CritDamage));
        Verdict(StackVerdict.Covered, StackConfidence.Likely,
            Stacking.Compare(Buff(5, Effect(169, 180, -1)), Buff(6, Effect(169, 65, -1)), BuffComponent.CritChance));
        Verdict(StackVerdict.Covered, StackConfidence.Likely,
            Stacking.Compare(Buff(7, Effect(177, 6)), Buff(8, Effect(177, 6)), BuffComponent.DoubleAttack));
    }

    [TestMethod]
    public void AttackAddsUpAndUnknownRulesNeverCover()
    {
        Verdict(StackVerdict.AddsUp, StackConfidence.Likely,
            Stacking.Compare(Buff(1, Effect(2, 165)), Buff(2, Effect(2, 15)), BuffComponent.MeleeDamage));
        Verdict(StackVerdict.Unknown, StackConfidence.None,
            Stacking.Compare(Buff(3, Effect(185, 15, -1)), Buff(4, Effect(185, 11, -1)), BuffComponent.MeleeDamage));
        // Covered in one effect but unknown in another is unknown; adding up in any effect adds up.
        var both = Buff(5, Effect(169, 65, -1), Effect(294, 20));
        Verdict(StackVerdict.Unknown, StackConfidence.None,
            Stacking.Compare(Buff(6, Effect(169, 180, -1), Effect(294, 24)), both, BuffComponent.CritChance));
        Verdict(StackVerdict.AddsUp, StackConfidence.Likely,
            Stacking.Compare(Buff(7, Effect(169, 180, -1)), both, BuffComponent.CritChance));
    }

    [TestMethod]
    public void BucketsComponentsAndTheSameSpellDecideFirst()
    {
        var wu = Buff(1, Effect(177, 6));
        var worn = Buff(2, Effect(177, 18)) with { Bucket = BonusBucket.Worn };

        Verdict(StackVerdict.AddsUp, StackConfidence.Likely, Stacking.Compare(worn, wu, BuffComponent.DoubleAttack));
        Verdict(StackVerdict.Covered, StackConfidence.Sure, Stacking.Compare(wu, wu, BuffComponent.DoubleAttack));
        Verdict(StackVerdict.Unknown, StackConfidence.None, Stacking.Compare(wu, wu, BuffComponent.Haste));
        Verdict(StackVerdict.AddsUp, StackConfidence.Sure, Stacking.Compare(Buff(3, Effect(11, 168)), wu, BuffComponent.DoubleAttack));
        CollectionAssert.AreEqual(new[] { BuffComponent.CritChance, BuffComponent.CritDamage },
            Stacking.Components(Buff(4, Effect(496, 110, -1), Effect(294, 20, 50))).ToArray());
    }

    [TestMethod]
    public void TheTableReadsBackWhatWasBuiltAndTheFirstOfANameKeepsIt()
    {
        BuffSpell[] spells =
        [
            new(11, "Summon Brisk Familiar", 0, BonusBucket.Spell, [], [], [12]),
            new(12, "Brisk Familiar", 5, BonusBucket.Spell, [new BuffEffect(11, 177, 6, -1, 0, 100) { Value = 6 }], [new(71, 1, 8)], []),
            new(13, "brisk familiar", 0, BonusBucket.Worn, [new BuffEffect(2, 11, 110, 0, 160, 102) { Value = 152 }], [], []),
        ];

        var table = SpellEffects.Load(new MemoryStream(SpellEffects.Build(spells)));

        Assert.AreEqual(3, table.Count);
        foreach (var spell in spells)
        {
            var read = table.Of(spell.Id)!;
            Assert.AreEqual((spell.Name, spell.Rank, spell.Bucket), (read.Name, read.Rank, read.Bucket));
            CollectionAssert.AreEqual(spell.Effects.ToArray(), read.Effects.ToArray());
            CollectionAssert.AreEqual(spell.Groups.ToArray(), read.Groups.ToArray());
            CollectionAssert.AreEqual(spell.Grants.ToArray(), read.Grants.ToArray());
        }
        Assert.AreEqual(12, table.Of("BRISK FAMILIAR")!.Id);
        CollectionAssert.AreEqual(new[] { 12 }, table.Held("Summon Brisk Familiar").Select(s => s.Id).ToArray());
        Assert.ThrowsExactly<InvalidDataException>(() => SpellEffects.Load(new MemoryStream(SupportSpells.Build([]))));
    }

    [TestMethod]
    public void TheGameTableHoldsTheBuffsRaidersAskAbout()
    {
        var game = SpellEffects.Game;
        var wu = game.Of("Fists of Wu")!;
        var stoic = game.Held("Summon Stoic Wolf Familiar").Single();

        Assert.AreEqual((8002, new BuffEffect(4, 177, 6, 0, 0, 100) { Value = 6 }), (wu.Id, wu.Effects.Single()));
        Assert.AreEqual((50616, 11, 177, 6), (stoic.Id, stoic.Effects.Single().Slot, stoic.Effects.Single().Spa, stoic.Effects.Single().Value));
        CollectionAssert.AreEqual(new[] { new StackingGroup(71, 1, 8) }, stoic.Groups.ToArray());
        Verdict(StackVerdict.Covered, StackConfidence.Likely, Stacking.Compare(stoic, wu, BuffComponent.DoubleAttack));

        // Invoke Pact of the Wolf puts its self and group haste on; Hastening of Novak's is higher than either.
        var pact = game.Held("4527");
        CollectionAssert.AreEqual(new[] { (27502, 60), (30884, 50) },
            pact.Select(p => (p.Id, Stacking.Measures(p.Effects.Single()).Single().Amount)).ToArray());
        var novak = game.Of(27030)!;
        Verdict(StackVerdict.Covered, StackConfidence.Sure, Stacking.Compare(novak, pact[1], BuffComponent.Haste));
        Verdict(StackVerdict.AddsUp, StackConfidence.Sure, Stacking.Compare(pact[1], novak, BuffComponent.Haste));

        var ruchu = game.Of("Prophet's Gift of the Ruchu")!;
        Verdict(StackVerdict.Covered, StackConfidence.Sure, Stacking.Compare(game.Of("Savage Spirit III")!, ruchu, BuffComponent.CritDamage));
        Verdict(StackVerdict.Covered, StackConfidence.Likely, Stacking.Compare(game.Of(23554)!, ruchu, BuffComponent.CritChance));
        Verdict(StackVerdict.AddsUp, StackConfidence.Likely,
            Stacking.Compare(game.Of("Auspice of the Hunter XV")!, game.Of("Spirit of Bih`Li")!, BuffComponent.MeleeDamage));
        // An aura is held as its effect.
        Assert.AreEqual("Arcane Distillect Effect", game.Held("Arcane Distillect Rk. III").Single().Name);
    }
}
