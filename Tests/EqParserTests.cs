namespace Forge;

[TestClass]
public class EqParserTests
{
    [TestMethod]
    [DataRow("You slash a goblin for 42 points of damage. (Critical)", "Aria slashes A goblin for 42 points of damage.")]
    [DataRow("You hit a goblin for 1 point of damage.", "Aria hits a goblin for 1 point of damage.")]
    [DataRow("A bat has taken 100 damage from your Venom Rk.II.", "A bat has taken 100 damage from Venom Rk.II by Aria.")]
    [DataRow("A bat bites YOU for 3 points of damage.", "A bat bites Aria for 3 points of damage.")]
    [DataRow("You frenzy on a bat for 3 points of damage.", "Aria frenzies on a bat for 3 points of damage.")]
    [DataRow("You hit a bat for 100 points of fire damage by Flame Rk. II. (Lucky Critical)", "Aria hit a bat for 100 points of fire damage by Flame Rk. II.")]
    [DataRow("A bat has taken 87 damage from your Venom.", "A bat has taken 87 damage from Venom by Aria.")]
    [DataRow("You have taken 87 damage from Venom by a snake.", "Aria has taken 87 damage from Venom by A snake.")]
    [DataRow("A bat is pierced by YOUR thorns for 9 points of non-melee damage.", "A bat is pierced by Aria's thorns for 9 points of non-melee damage.")]
    [DataRow("You healed yourself for 25 (50) hit points by Remedy.", "Aria healed herself for 25 hit points by remedy.")]
    [DataRow("Your pet healed itself for 25 hit points.", "Aria`s pet healed Aria`s pet for 25 hit points.")]
    [DataRow("Your ward heals you as it breaks! You healed yourself for 25 hit points by Healing Ward.", "Aria healed herself for 25 hit points by Healing Ward.")]
    [DataRow("Ben healed you over time for -25 hit points by Regen.", "Ben healed Aria over time for 25 (40) hit points by Regen.")]
    [DataRow("A bat tries to bite YOU, but YOU parry!", "A bat tries to bite Aria, but Aria parries! (Strikethrough)")]
    [DataRow("A bat tries to bite YOU, but YOUR magical skin absorbs the blow!", "A bat tries to bite Aria, but Aria's magical skin absorbs the blow!")]
    [DataRow("A bat tries to bite YOU, but YOU block with your shield!", "A bat tries to bite Aria, but Aria blocks with her shield!")]
    [DataRow("YOUR magical skin absorbs the damage of Ben's thorns.", "Aria's magical skin absorbs the damage of Ben's thorns.")]
    [DataRow("You try to hit a bat, but miss!", "Aria tries to hit a bat, but misses!")]
    [DataRow("You have slain a bat!", "A bat was slain by Aria!")]
    [DataRow("You have been slain by a bat!", "Aria has been slain by a bat!")]
    [DataRow("You begin casting Light.", "Aria begins to cast a spell. <Light>")]
    [DataRow("You begin singing Wind.", "Aria begins singing Wind.")]
    [DataRow("You have joined the raid.", "Aria joined the raid.")]
    [DataRow("Zuvoltik says, 'My leader is Sylvara.'", "Zuvoltik says 'My leader is Sylvara'")]
    [DataRow("Orlen`s warder says, 'My leader is Orlen.'", "orlen`s warder says, 'my leader is ORLEN.'")]
    public void ObserversAgreeAndExportDoesNotDependOnReader(string local, string remote)
    {
        var first = EqParser.Parse(default, 1, "Aria", local);
        var second = EqParser.Parse(default, 2, "Cal", remote);
        Assert.IsNotNull(first);
        Assert.IsNotNull(second);
        Assert.AreEqual(first.Signature, second.Signature);
        Assert.AreEqual(first.Signature, EqParser.Parse(default, 3, "Donna", first.Text)?.Signature);
        Assert.IsFalse(System.Text.RegularExpressions.Regex.IsMatch(first.Text.ToLowerInvariant(), @"\b(?:you|your|yourself)\b"));
    }

    [TestMethod]
    public void SpellDamageHasDistinctElementSpellAmountAndDirection()
    {
        string[] actions =
        [
            "You hit a bat for 12 points of fire damage by Flame.",
            "You hit a bat for 12 points of cold damage by Flame.",
            "You hit a bat for 12 points of fire damage by Blast.",
            "You hit a bat for 13 points of fire damage by Flame.",
            "A bat hit YOU for 12 points of fire damage by Flame.",
            "A bat has taken 12 damage from your Flame."
        ];
        var observations = actions.Select(x => EqParser.Parse(default, 1, "Aria", x)!).ToList();
        Assert.AreEqual(actions.Length, observations.Select(o => o.Signature).Distinct().Count());
        Assert.AreEqual("Aria hit a bat for 12 points of fire damage by Flame.", observations[0].Text);
        Assert.AreEqual("A bat has taken 12 damage from Flame by Aria.", observations[^1].Text);
    }

    [TestMethod]
    [DataRow("You tell your raid, 'You have slain a bat!'")]
    [DataRow("Bob tells you, 'private You hit a bat for 82 points of damage.")]
    [DataRow("Bob says Aria hits a bat for 82 points of damage.")]
    [DataRow("Bob tells General:1, 'You begin casting Heal.'")]
    [DataRow("Aria hits a bat for 82 points of damage. (secret)")]
    [DataRow("Aria hits a bat for 82 points of damage.\nBob died.")]
    [DataRow("Aria hits a bat for 281474976710656 points of damage.")]
    [DataRow("You have looted a bat wing.")]
    [DataRow("Aria has been healed for 10 hit points by Remedy.")]
    [DataRow("You have been healed over time for 10 hit points by Regen.")]
    [DataRow("Aria is healed by a reflected flame for 10 hit points by Reflection.")]
    [DataRow("You try to hit a bat, but private text dodges!")]
    [DataRow("Bob says, 'My leader is Orlen. Meet at the bank.'")]
    [DataRow("Bob says, 'My leader is Orlen and Brannoc.'")]
    [DataRow("Bob tells you, 'My leader is Orlen.'")]
    [DataRow("Bob tells the guild, 'My leader is Orlen.'")]
    [DataRow("Bob says out of character, 'My leader is Orlen.'")]
    [DataRow("Bob says, 'secret', Fennix says, 'My leader is Orlen.'")]
    [DataRow("You say, 'My leader is Orlen.'")]
    public void UnknownOrPrivateLinesAreNotRetained(string action) =>
        Assert.IsNull(EqParser.Parse(default, 1, "Aria", action));

    [TestMethod]
    public void MetadataIsNotExportableButIdentityIs()
    {
        var zone = EqParser.Parse(default, 1, "Aria", "You have entered The Plane of Fear.");
        Assert.AreEqual("The Plane of Fear", zone?.Target);
        Assert.IsFalse(zone!.Exportable);
        Assert.IsFalse(EqParser.Parse(default, 2, "Aria", "LOADING, PLEASE WAIT...")!.Exportable);
        Assert.AreEqual("Targeted (Player): Ben", EqParser.Parse(default, 3, "Aria", "Targeted (Player)  Ben")?.Text);
        Assert.IsFalse(EqParser.Parse(default, 4, "Aria", "Targeted (NPC): a bat")!.Exportable);
        Assert.IsTrue(EqParser.Parse(default, 5, "Aria", "Aria has joined the group.")!.Exportable);
    }
}
