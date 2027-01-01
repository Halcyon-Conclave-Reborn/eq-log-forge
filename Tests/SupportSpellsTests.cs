namespace Forge.Tests;

[TestClass]
public sealed class SupportSpellsTests
{
    [TestMethod]
    public void GroupSpellsAreReadWithTheirKindEffectsAndProcs()
    {
        var talisman = SupportSource.From("Spirit Claws Rk. III", "Target Group", true, 30,
            ["Add Melee Proc: Spirit Rake III with 400% Rate Mod", "Increase ATK by 50"])!;
        Assert.AreEqual((SupportSpells.TargetGroup, 30, "a"), (talisman.Kind, talisman.DurationSeconds, talisman.Effects));
        CollectionAssert.AreEqual(new[] { "Spirit Rake III" }, talisman.Procs);
        var gift = SupportSource.From("Gift of Embers", "Caster Group", true, 60,
            ["Increase Chance to Critical Hit by 65%", "Increase Critical Hit Damage by 110% of Base Damage (Non Stacking)",
             "Increase Current HP by 500 per tick", "Cast: Ember Burst II on Spell Use (100% Chance)"])!;
        Assert.AreEqual((SupportSpells.CasterGroup, "Cc"), (gift.Kind, gift.Effects));
        CollectionAssert.AreEqual(new[] { "Ember Burst II" }, gift.Procs);
        Assert.AreEqual(SupportSpells.Mass, SupportSource.From("Calm Blessings", "Self", true, null, ["Mass Group Buff on Next Spell"])!.Kind);
        Assert.IsNull(SupportSource.From("Ember Bolt", "Single", false, null, ["Decrease Current HP by 900"]));
        Assert.IsNull(SupportSource.From("Cursed Chorus", "Caster Group", false, 18, ["Decrease ATK by 50"]));
    }

    [TestMethod]
    public void TheTableRoundTripsAndFindsASpellByRankFamilyBaseOrSharedMessage()
    {
        var spells = SupportSpells.Load(new MemoryStream(SupportSpells.Build([
            new("Spirit Claws Rk. II", SupportSpells.TargetGroup, 30, "", ["Spirit Rake II"]),
            new("Spirit Claws Rk. III", SupportSpells.TargetGroup, 30, "a", ["Spirit Rake III"]),
            new("Seeker's Eye XV", SupportSpells.TargetGroup, 48, "cC", []),
            new("Seeker's Eye XVI", SupportSpells.TargetGroup, 60, "c", []),
            new("Chorus of Embers", SupportSpells.CasterGroup, 18, "a", []),
            new("Aria of Embers", SupportSpells.CasterGroup, 18, "S", []),
            new("Lone Ward", SupportSpells.TargetGroup, 30, "", []),
            new("Calm Blessings", SupportSpells.Mass, null, "", [])
        ])));
        Assert.AreEqual(8, spells.Count);
        Assert.AreEqual("Spirit Rake II", spells.Find("Spirit Claws Rk. II")!.Procs.Single());
        var family = spells.Find("Spirit Claws")!;
        Assert.AreEqual((SupportSpells.TargetGroup, "a"), (family.Kind, family.Effects));
        CollectionAssert.AreEquivalent(new[] { "Spirit Rake II", "Spirit Rake III" }, family.Procs);
        var seeker = spells.Find("Seeker's Eye")!;
        Assert.AreEqual((60, "Cc"), (seeker.DurationSeconds, seeker.Effects));
        var shared = spells.Find("Aria of Embers / Chorus of Embers")!;
        Assert.AreEqual((SupportSpells.CasterGroup, "Sa"), (shared.Kind, shared.Effects));
        Assert.IsNull(spells.Find("Chorus of Embers / Lone Ward"));
        Assert.IsNull(spells.Find("Chorus of Ice"));
        Assert.AreEqual("Spirit Claws Rk. III", spells.GrantedBy("Spirit Rake III").Single().Name);
        Assert.AreEqual(0, spells.GrantedBy("Spirit Rake IV").Count);
        Assert.IsTrue(spells.IsMass("Calm Blessings"));
        Assert.IsTrue(SupportSpells.IsGroup(spells.Find("Lone Ward")));
        Assert.IsFalse(SupportSpells.IsGroup(spells.Find("Calm Blessings")));
    }

    // The guild's questions are about these; the table must know them as the logs name them.
    [TestMethod]
    public void TheGameTableKnowsTheGuildsGroupBuffs()
    {
        var game = SupportSpells.Game;
        var talisman = game.Find("Talisman of the Tiger Rk. III")!;
        Assert.AreEqual(SupportSpells.TargetGroup, talisman.Kind);
        CollectionAssert.Contains(talisman.Procs, "Tiger Maw III");
        CollectionAssert.Contains(game.GrantedBy("Tiger Maw III").Select(s => s.Name).ToArray(), "Talisman of the Tiger Rk. III");
        var ruchu = game.Find("Prophet's Gift of the Ruchu")!;
        Assert.AreEqual((SupportSpells.CasterGroup, 60), (ruchu.Kind, ruchu.DurationSeconds));
        StringAssert.Contains(ruchu.Effects, "c");
        StringAssert.Contains(ruchu.Effects, "C");
        var auspice = game.Find("Auspice of the Hunter")!;
        Assert.AreEqual(SupportSpells.TargetGroup, auspice.Kind);
        StringAssert.Contains(auspice.Effects, "c");
        Assert.IsTrue(game.IsMass("Tranquil Blessings"));
        Assert.IsTrue(game.IsMass("Mass Group Buff"));
        Assert.AreEqual(SupportSpells.CasterGroup, game.Find("Word of Resurgence")!.Kind);
    }
}
