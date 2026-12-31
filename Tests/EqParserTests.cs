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
    [DataRow("--You have looted a Gem of Ages from an ornate chest .--", "--Aria has looted a Gem of Ages from an ornate chest .--")]
    [DataRow("A Brass Key was given to you.", "A Brass Key was given to Aria.")]
    [DataRow("You grabbed a Brass Key from an ornate chest .", "Aria grabbed a Brass Key from an ornate chest .")]
    [DataRow("You have been delegated Raid Master Looter.", "Aria has been delegated Raid Master Looter.")]
    [DataRow("You activate Shield Topple Rk. III.", "Aria activates Shield Topple Rk. III.")]
    [DataRow("Your Fire Bolt Rk. II spell is interrupted.", "Aria's Fire Bolt Rk. II spell is interrupted.")]
    [DataRow("Your Qirik's Recourse spell is interrupted.", "Aria's Qirik's Recourse spell is interrupted.")]
    [DataRow("Your Bazu Roar combat ability is interrupted.", "Aria's Bazu Roar combat ability is interrupted.")]
    [DataRow("You have been knocked unconscious!", "Aria has been knocked unconscious!")]
    [DataRow("You are conscious again!", "Aria is conscious again!")]
    [DataRow("You have failed to taunt a giant.", "Aria failed to taunt a giant.")]
    [DataRow("A giant is focused on attacking you due to an improved taunt.", "A giant is focused on attacking Aria due to an improved taunt.")]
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
    public void GameMessagesNameWhoAndWhat()
    {
        var fall = EqParser.Parse(default, 1, "Aria", "A giant falls unconscious.")!;
        Assert.AreEqual((EventKind.Unconscious, "", "A giant", 1L), (fall.Kind, fall.Actor, fall.Target, fall.Amount));
        Assert.AreEqual(fall.Signature, EqParser.Parse(default, 2, "Cal", "A giant has been knocked unconscious!")?.Signature);

        var interrupt = EqParser.Parse(default, 1, "Aria", "A servant of Fear's Blast of Venom spell is interrupted.")!;
        Assert.AreEqual((EventKind.Interrupt, "A servant of Fear", "Blast of Venom"), (interrupt.Kind, interrupt.Actor, interrupt.Spell));
        Assert.AreNotEqual(interrupt.Signature,
            EqParser.Parse(default, 1, "Aria", "A servant of Fear's Blast of Venom combat ability is interrupted.")!.Signature);

        var taunt = EqParser.Parse(default, 1, "Aria", "Bob failed to taunt a giant.")!;
        Assert.AreEqual((EventKind.Taunt, "Bob", "a giant", 0L), (taunt.Kind, taunt.Actor, taunt.Target, taunt.Amount));
        var ability = EqParser.Parse(default, 1, "Aria", "A goblin defender activates Shield Bash.")!;
        Assert.AreEqual((EventKind.Ability, "A goblin defender", "Shield Bash"), (ability.Kind, ability.Actor, ability.Spell));
        // A mob's speech needs to know who else is in the log, so it never parses on its own.
        Assert.IsNull(EqParser.Parse(default, 1, "Aria", "A giant says, 'You will not evade me, Bob!'"));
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
    [DataRow("Bob tells the raid, 'Al rolled a 5 on Sword.'")]
    [DataRow("Bob tells the raid,  '--Al has looted a Sword from a bat's corpse.--'")]
    [DataRow("Bob says, 'A Sword was given to Al.'")]
    [DataRow("Bob rolled a 5 on Sword. secret")]
    [DataRow("--Al has looted a Sword.--")]
    [DataRow("Bob tells the guild, 'Aria failed to taunt a giant.'")]
    [DataRow("Bob says, 'Your Heal spell is interrupted.'")]
    [DataRow("Bob activates his charm.")]
    [DataRow("Failed to taunt my target, Master.")]
    [DataRow("Al won the need roll on 0 item(s): Sword with a roll of 5.")]
    public void UnknownOrPrivateLinesAreNotRetained(string action) =>
        Assert.IsNull(EqParser.Parse(default, 1, "Aria", action));

    [TestMethod]
    public void MetadataIsNotExportableButIdentityIs()
    {
        var zone = EqParser.Parse(default, 1, "Aria", "You have entered The Plane of Fear.");
        Assert.AreEqual("The Plane of Fear", zone?.Target);
        Assert.IsFalse(zone!.Exportable);
        // A raid instance names its raid after a colon.
        Assert.AreEqual("The Well: Terror in the Dark", EqParser.Parse(default, 1, "Aria", "You have entered The Well: Terror in the Dark.")?.Target);
        Assert.IsFalse(EqParser.Parse(default, 2, "Aria", "LOADING, PLEASE WAIT...")!.Exportable);
        Assert.AreEqual("Targeted (Player): Ben", EqParser.Parse(default, 3, "Aria", "Targeted (Player)  Ben")?.Text);
        Assert.IsFalse(EqParser.Parse(default, 4, "Aria", "Targeted (NPC): a bat")!.Exportable);
        Assert.IsTrue(EqParser.Parse(default, 5, "Aria", "Aria has joined the group.")!.Exportable);
    }

    [TestMethod]
    [DataRow("You have been assigned the task 'Don't Fear the Destroyer'.", "Don't Fear the Destroyer")]
    [DataRow("You have been removed from the shared task 'What Could Go Wrong?'.", "What Could Go Wrong?")]
    [DataRow("Aria has been removed from your shared task, 'The Spirit Fades'.", "The Spirit Fades")]
    [DataRow("Your shared task, 'Kill the Hatchlings', has ended.", "Kill the Hatchlings")]
    [DataRow("You have received a replay timer for 'Hippity Hoppity Kill': 0d:5h:0m:0s remaining.", "Hippity Hoppity Kill")]
    [DataRow("Bob has been removed from your shared task, 'The Spirit Fades'.", null)]
    [DataRow("Your task 'Hippity Hoppity Kill' has been updated.", null)]
    [DataRow("Bob has asked you to join the shared task 'Hippity Hoppity Kill'.        Would you like to join?", null)]
    [DataRow("Bob tells the guild, '4 TAs for Hippity Hoppity Kill'", null)]
    [DataRow("Bob tells the group, 'You have been assigned the task 'Tick Tock'.'", null)]
    [DataRow(":~ Bob You have been assigned the task 'Tick Tock'.", null)]
    public void OwnTaskLinesAreReadButNeverExported(string action, string? task)
    {
        var parsed = EqParser.Parse(default, 1, "Aria", action);
        if (task == null)
        {
            Assert.AreNotEqual(EventKind.Task, parsed?.Kind, action);
            return;
        }
        Assert.AreEqual((EventKind.Task, "Aria", task, action), (parsed?.Kind, parsed?.Actor, parsed?.Target, parsed?.Text));
        Assert.IsFalse(parsed!.Exportable);
    }

    [TestMethod]
    [DataRow("As Miragul loses interest in you, the scene before you fades.", "The Force of Eternity")]
    [DataRow("The Queen grows bored. You have failed.", "Queen Velazul Di`Zok")]
    [DataRow("Alas, time is against you and you have failed.", "Tick Tock")]
    [DataRow("Bob tells the raid,  'Alas, time is against you and you have failed.'", null)]
    [DataRow("Bob tells the raid,  'As Miragul loses interest in you, the scene before you fades.'", null)]
    [DataRow(":~ Bob As Miragul loses interest in you, the scene before you fades.", null)]
    [DataRow("As Miragul loses interest in you, the scene before you fades. ", null)]
    [DataRow("Bob tells the guild, 'The Queen grows bored. You have failed.'", null)]
    // Its trigger matches this text anywhere in a line, so the game's whole line isn't known.
    [DataRow("Your lack of attention to the battle gives the enemy a chance to recover and reset their defenses.", null)]
    public void RaidResetLinesAreReadButNeverExported(string action, string? raid)
    {
        var parsed = EqParser.Parse(default, 1, "Aria", action);
        if (raid == null)
        {
            Assert.AreNotEqual(EventKind.Reset, parsed?.Kind, action);
            return;
        }
        Assert.AreEqual((EventKind.Reset, "Aria", raid, action), (parsed?.Kind, parsed?.Actor, parsed?.Target, parsed?.Text));
        Assert.IsFalse(parsed!.Exportable);
    }

    [TestMethod]
    public void LootLinesKeepTheirFields()
    {
        (string Action, LootLine Loot)[] cases =
        [
            ("Bob rolled a 812 on Ring of the Bat.", new(LootAction.Roll, "Bob", "Ring of the Bat", 1, 812, false, "")),
            ("Bob rolled a 3 on .", new(LootAction.Roll, "Bob", "", 1, 3, false, "")),
            ("Cal won the greed roll on 2 item(s): Bat's Wing with a roll of 640.",
                new(LootAction.Win, "Cal", "Bat's Wing", 2, 640, false, "")),
            ("Dee won the need roll on 1 item(s): Blade, Edge of Night with a roll of 999.",
                new(LootAction.Win, "Dee", "Blade, Edge of Night", 1, 999, true, "")),
            ("No one was interested in the 3 item(s): Spider Silk. These items can be randomed again or will be available " +
                "to everyone after the corpse unlocks.", new(LootAction.NoOne, "", "Spider Silk", 3, 0, false, "")),
            ("--You have looted 2 Spider Silk from Fippy`s Treasures .--",
                new(LootAction.Looted, "Aria", "Spider Silk", 2, 0, false, "Fippy`s Treasures ")),
            ("--Bob has looted an Ember from a fire beetle's corpse.--",
                new(LootAction.Looted, "Bob", "Ember", 1, 0, false, "a fire beetle's corpse")),
            ("2 Brass Keys were given to Cal.", new(LootAction.Given, "Cal", "Brass Keys", 2, 0, false, "")),
            ("Dee grabbed a Brass Key from an ornate chest .", new(LootAction.Grabbed, "Dee", "Brass Key", 1, 0, false, "an ornate chest ")),
            ("**A Magic Die is rolled by Bob. It could have been any number from 0 to 1000, but this time it turned up a 77.",
                new(LootAction.Random, "Bob", "", 1, 77, false, "") { Low = 0, High = 1000 }),
            ("A fiery chest has been defeated by a group of hardy adventurers! Please join us in congratulating Bob along " +
                "with everyone else who participated in this achievement!", new(LootAction.Defeated, "Bob", "", 0, 0, false, "A fiery chest")),
            ("Cal has been delegated Raid Master Looter.", new(LootAction.MasterLooter, "Cal", "", 0, 0, false, "")),
            ("Cal is no longer delegated Raid Master Looter. ", new(LootAction.MasterLooterEnd, "Cal", "", 0, 0, false, ""))
        ];
        foreach (var (action, loot) in cases)
        {
            var parsed = EqParser.Parse(default, 1, "Aria", action);
            Assert.AreEqual(EventKind.Loot, parsed?.Kind, action);
            Assert.AreEqual(loot, parsed!.Loot, action);
            Assert.IsTrue(parsed.Exportable && !parsed.IsCombat, action);
            // The rewritten text reads back as the same line.
            Assert.AreEqual(parsed.Signature, EqParser.Parse(default, 2, "Cal", parsed.Text)?.Signature, action);
        }
        var chest = EqParser.Parse(default, 1, "Aria", cases[5].Action)!;
        Assert.IsTrue(chest.Loot!.IsObject);
        Assert.AreEqual("--Aria has looted 2 Spider Silk from Fippy`s Treasures .--", chest.Text);
    }

    [TestMethod]
    public void CastsNameTheirSpellAndRanksShareOneEntry()
    {
        Assert.AreEqual("Shield Topple Rk. III", EqParser.Parse(default, 1, "Aria", "Borin begins casting Shield Topple Rk. III.")?.Spell);
        Assert.AreEqual("Light", EqParser.Parse(default, 2, "Aria", "You begin casting Light.")?.Spell);
        Assert.AreEqual("Shield Topple", SpellBook.Family("Shield Topple Rk. III"));
        Assert.AreEqual("Battle Leap IV", SpellBook.Family("Battle Leap IV"));
        var book = new SpellBook([new("Stone Balm", 60, true)]);
        Assert.AreEqual(60, book.Find("Stone Balm Rk. II")?.DurationSeconds);
        Assert.IsNull(book.Find("Light"));
    }
}
