using Forge;

namespace Forge.Tests;

[TestClass]
public sealed class LootTests
{
    private static readonly DateTime Zero = new(2026, 1, 1);
    private const string NoOne = "No one was interested in the 1 item(s): {0}. These items can be randomed again or will be " +
        "available to everyone after the corpse unlocks.";

    private static string Die(string who, int roll) =>
        $"**A Magic Die is rolled by {who}. It could have been any number from 0 to 100, but this time it turned up a {roll}.";

    private static string Defeated(string name, string who) =>
        $"{name} has been defeated by a group of hardy adventurers! Please join us in congratulating {who} along with " +
        "everyone else who participated in this achievement!";

    private static LootLedger Build(DateTime start, params (int Second, string Action)[] rows) =>
        LootLedger.Build("Aria", start, start.AddHours(1), rows.OrderBy(r => r.Second).Select(r =>
        {
            var e = EqParser.Parse(start.AddSeconds(r.Second), 0, "Aria", r.Action)!;
            return new UnionEvent(e.Time, [new("Aria", e)], false);
        }));

    [TestMethod]
    public void ChestLootShowsRollsHandOutsAndWhoWonTooMuch()
    {
        var ledger = Build(Zero,
            (0, "Bob rolled a 500 on Ring."), (0, "Cal rolled a 900 on Ring."), (1, "Dee rolled a 3 on ."),
            (1, "Cal won the need roll on 1 item(s): Ring with a roll of 900."),
            (2, "--Cal has looted a Ring from an ornate chest .--"),
            (10, "Dee won the greed roll on 2 item(s): Silk with a roll of 40."),
            (11, "--Dee has looted a Silk from an ornate chest .--"), (12, "--Dee has looted a Silk from an ornate chest .--"),
            // Another log's looted line can land before the hand-out it completes.
            (20, "--Eve has looted a Brass Key from an ornate chest .--"), (22, "A Brass Key was given to Eve."),
            (30, string.Format(NoOne, "Spider Silk")), (40, "--Bob has looted a Spider Silk from an ornate chest .--"),
            (50, Die("Bob", 40)), (51, Die("Cal", 90)), (60, "A Gem was given to Cal."),
            (65, "--Cal has looted a Gem from an ornate chest .--"),
            (70, "Cal won the need roll on 1 item(s): Cloak with a roll of 50."),
            (71, "--Cal has looted a Cloak from an ornate chest .--"),
            (100, "--Bob has looted a Rat Tail from a rat's corpse.--"));

        Assert.AreEqual(2, ledger.Groups.Count);
        var chest = ledger.Groups[0];
        Assert.AreEqual(("An ornate chest", LootPlace.Chest, true), (chest.Title, chest.Place, chest.Wanted));
        Assert.AreEqual((LootPlace.Corpse, false), (ledger.Groups[1].Place, ledger.Groups[1].Wanted));
        var items = chest.Items.ToDictionary(i => i.Item);
        Assert.AreEqual(6, items.Count);
        var ring = items["Ring"];
        Assert.AreEqual(("Cal", LootMethod.Need, 900, 1), (ring.Player, ring.Method, ring.Roll, ring.LootedCount));
        CollectionAssert.AreEqual(new LootRoll[] { new("Cal", 900), new("Bob", 500), new("Dee", 3) }, ring.Rolls.ToArray());
        Assert.AreEqual(("Dee", LootMethod.Greed, 2, 2), (items["Silk"].Player, items["Silk"].Method, items["Silk"].Count,
            items["Silk"].LootedCount));
        Assert.AreEqual(("Eve", LootMethod.Given, 1), (items["Brass Key"].Player, items["Brass Key"].Method, items["Brass Key"].LootedCount));
        // No one rolled, then Bob took it: one item, not an unclaimed one and a looted one.
        Assert.AreEqual(("Bob", LootMethod.Looted), (items["Spider Silk"].Player, items["Spider Silk"].Method));
        var gem = items["Gem"];
        Assert.AreEqual(("Cal", LootMethod.Random, 90, "0-100"), (gem.Player, gem.Method, gem.Roll, gem.Range));
        CollectionAssert.AreEqual(new LootRoll[] { new("Cal", 90), new("Bob", 40) }, gem.Rolls.ToArray());

        var view = ledger.View(new(1, ["spider*"]));
        Assert.AreEqual((1, 1, 1, 1), (view.Groups.Count, view.HiddenGroups, view.HiddenItems, view.IgnoredItems));
        Assert.IsFalse(view.Groups[0].Items.Any(i => i.Item == "Spider Silk"));
        CollectionAssert.AreEqual(new LootPlayer[]
        {
            new("Cal", 2, 0, 1, 0, 0, 3, true),
            new("Dee", 0, 1, 0, 0, 0, 2, false),
            new("Eve", 0, 0, 0, 1, 0, 1, false, Keys: 1)
        }, view.Players.ToArray());

        // Everything shows trash and ignored items, marks the ignored ones and still leaves them out of the counts.
        var all = ledger.View(new(1, ["spider*"], true));
        Assert.AreEqual((2, 0, 1), (all.Groups.Count, all.HiddenGroups, all.IgnoredItems));
        CollectionAssert.AreEqual(new[] { items["Spider Silk"].Id }, all.Ignored.ToArray());
        Assert.AreEqual(new LootPlayer("Bob", 0, 0, 0, 0, 1, 1, false), all.Players.Single(p => p.Player == "Bob"));
    }

    [TestMethod]
    public void TheNeedLimitCountsBossLootAndNeedOnTrashIsFlagged()
    {
        var ledger = Build(Zero,
            (0, "Cal won the need roll on 1 item(s): Ring with a roll of 900."),
            (1, "--Cal has looted a Ring from an ornate chest .--"),
            (300, "Cal won the need roll on 1 item(s): Rat Tail with a roll of 50."),
            (301, "--Cal has looted a Rat Tail from a rat's corpse.--"),
            (310, "Dee won the need roll on 2 item(s): Spider Leg with a roll of 70."),
            (311, "--Dee has looted a Spider Leg from a spider's corpse.--"),
            (320, "Dee won the greed roll on 1 item(s): Rat Whisker with a roll of 20."),
            (321, "--Dee has looted a Rat Whisker from a rat's corpse.--"),
            // No looted line anywhere near: the source is unknown, so it is neither boss loot nor trash.
            (3000, "Eve won the need roll on 1 item(s): Odd Stone with a roll of 10."));
        Assert.AreEqual(4, ledger.Groups.Count);
        var tail = ledger.Awards.Single(a => a.Item == "Rat Tail");
        var leg = ledger.Awards.Single(a => a.Item == "Spider Leg");

        // Trash is hidden, yet its need wins are listed and counted, and an ignored item is still flagged.
        var view = ledger.View(new(1, ["spider*"]));
        Assert.AreEqual(1, view.Groups.Count);
        // Eve's need win was never seen looted, so its group is hidden but isn't counted as a trash corpse.
        Assert.AreEqual((3, 1, 4), (view.HiddenGroups, view.HiddenUnseen, view.HiddenItems));
        Assert.AreEqual("Odd Stone", view.NotLooted.Single().Item);
        CollectionAssert.AreEqual(new[]
        {
            new LootTrashNeed(tail.Id, tail.Time, "Rat Tail", 1, "Cal", "A rat's corpse"),
            new LootTrashNeed(leg.Id, leg.Time, "Spider Leg", 2, "Dee", "A spider's corpse")
        }, view.TrashNeeds.ToArray());
        CollectionAssert.AreEqual(new LootPlayer[]
        {
            new("Cal", 1, 0, 0, 0, 0, 1, false, 1),
            // Dee looted one of her two spider legs. Only the need on trash is flagged.
            new("Dee", 0, 0, 0, 0, 0, 0, false, 1),
            // Never seen looting her win, which is hidden with its group.
            new("Eve", 0, 0, 0, 0, 0, 0, false, 0, NotLooted: 1)
        }, view.Players.ToArray());

        // Showing everything adds trash items but never trash need wins to the limit.
        var all = ledger.View(new(1, [], true));
        Assert.AreEqual(2, all.TrashNeeds.Count);
        Assert.AreEqual("Odd Stone", all.NotLooted.Single().Item);
        Assert.AreEqual(1, all.Groups.SelectMany(g => g.Items).Single(a => a.Id == leg.Id).NeverLooted);
        CollectionAssert.AreEqual(new LootPlayer[]
        {
            new("Cal", 1, 0, 0, 0, 0, 2, false, 1),
            new("Dee", 0, 1, 0, 0, 0, 3, false, 1),
            new("Eve", 0, 0, 0, 0, 0, 1, false, 0, NotLooted: 1)
        }, all.Players.ToArray());
    }

    [TestMethod]
    public void MissingLootSkipsTrashButKeepsBossCorpsesAndRaidRewardsWithNoDirectSource()
    {
        var ledger = Build(Zero,
            (0, Defeated("Lord Bat", "Bob")), (5, "--Bob has looted a Fang from Lord Bat's corpse.--"),
            (6, "A Crown was given to Bob."),
            (240, "--Bob has looted a Tooth from a goblin's corpse.--"),
            (300, "--Bob has looted a Ring from an ornate chest .--"),
            // The goblin visit spans the hand-outs. Timing alone doesn't prove the key and rune were trash.
            (500, "A Sanctum Key was given to Cal."),
            (501, "A Minor Tangible Dream Fragment was given to Cal."),
            (502, "Dee won the greed roll on 1 item(s): Greater Nebulous Dream Fragment with a roll of 20."),
            (600, "--Bob has looted a Tooth from a goblin's corpse.--"));

        CollectionAssert.AreEqual(new[] { "Crown", "Sanctum Key", "Minor Tangible Dream Fragment" },
            ledger.View(null).NotLooted.Select(n => n.Item).ToArray());
        Assert.IsFalse(ledger.View(null).Players.Any(p => p.Player == "Dee"));
    }

    [TestMethod]
    public void SpellRunesDontCountTowardTheNeedLimitAndKeysAreCounted()
    {
        var ledger = Build(Zero,
            (0, "Cal won the need roll on 1 item(s): Ring with a roll of 900."),
            (1, "--Cal has looted a Ring from an ornate chest .--"),
            (10, "Cal won the need roll on 1 item(s): Greater Tangible Dream Fragment with a roll of 80."),
            (11, "--Cal has looted a Greater Tangible Dream Fragment from an ornate chest .--"),
            (20, "Cal won the need roll on 2 item(s): Minor Tangible Dream Fragment with a roll of 70."),
            (21, "--Cal has looted 2 Minor Tangible Dream Fragment from an ornate chest .--"),
            // Nebulous Dream Fragments are ordinary loot.
            (30, "Dee won the need roll on 1 item(s): Greater Nebulous Dream Fragment with a roll of 60."),
            (31, "--Dee has looted a Greater Nebulous Dream Fragment from an ornate chest .--"),
            (40, "A Sanctum Key was given to Dee."), (41, "--Dee has looted a Sanctum Key from an ornate chest .--"),
            (50, "Eve grabbed a Moss Key from an ornate chest ."), (51, "--Eve has looted a Moss Key from an ornate chest .--"));

        CollectionAssert.AreEqual(new LootPlayer[]
        {
            new("Cal", 1, 0, 0, 0, 0, 4, false, Runes: 3),
            new("Dee", 1, 0, 0, 1, 0, 2, false, Keys: 1),
            new("Eve", 0, 0, 0, 1, 0, 1, false, Keys: 1)
        }, ledger.View(new(1)).Players.ToArray());
        // The lists decide: with no spell runes, Cal's runes are needs like any other.
        var plain = ledger.View(new(1), new LootKinds([], ["Sanctum Key"], ""));
        Assert.AreEqual(new LootPlayer("Cal", 3, 0, 0, 0, 0, 4, true), plain.Players[0]);
        Assert.AreEqual((1, 0), (plain.Players.Single(p => p.Player == "Dee").Keys, plain.Players.Single(p => p.Player == "Eve").Keys));
    }

    [TestMethod]
    public void ItemsHandedOutOrWonButNeverLootedAreListed()
    {
        var ledger = Build(Zero,
            (0, "A Sanctum Key was given to Bob."), (2, "--Bob has looted a Sanctum Key from an ornate chest .--"),
            // Two handed out, one looted.
            (10, "A Greater Tangible Dream Fragment was given to Cal."), (11, "A Greater Tangible Dream Fragment was given to Cal."),
            (12, "--Cal has looted a Greater Tangible Dream Fragment from an ornate chest .--"),
            // Looted twenty minutes after winning it: late, but looted.
            (20, "Dee won the need roll on 1 item(s): Ring with a roll of 50."),
            (1220, "--Dee has looted a Ring from an ornate chest .--"),
            // A key looted before this one was grabbed doesn't settle it.
            (30, "--Eve has looted a Rusty Gate Key from an ornate chest .--"),
            (60, "Eve grabbed a Rusty Gate Key from an ornate chest ."),
            (70, "Fay won the greed roll on 2 item(s): Silk with a roll of 40."),
            (71, "--Fay has looted a Silk from an ornate chest .--"));

        var ring = ledger.Awards.Single(a => a.Item == "Ring" && a.Method == LootMethod.Need);
        Assert.AreEqual((0, 0), (ring.LootedCount, ring.NeverLooted));
        var view = ledger.View(null);
        CollectionAssert.AreEqual(new[]
        {
            ("Cal", "Greater Tangible Dream Fragment", 1, LootMethod.Given, "An ornate chest"),
            ("Eve", "Rusty Gate Key", 1, LootMethod.Grabbed, "An ornate chest"),
            ("Fay", "Silk", 1, LootMethod.Greed, "An ornate chest")
        }, view.NotLooted.Select(n => (n.Player, n.Item, n.Count, n.Method, n.Source)).ToArray());
        CollectionAssert.AreEqual(new[] { ("Bob", 0), ("Cal", 1), ("Dee", 0), ("Eve", 1), ("Fay", 1) },
            view.Players.Select(p => (p.Player, p.NotLooted)).OrderBy(p => p.Player).ToArray());
    }

    [TestMethod]
    public void CopiesLootedLateAreCountedOnce()
    {
        // Each looted line comes more than fifteen minutes after its win or hand-out, so it is a row of its own.
        var ledger = Build(Zero,
            (0, "--Bob has looted a Ring from an ornate chest .--"),
            (20, "Dee won the need roll on 1 item(s): Greater Tangible Dream Fragment with a roll of 50."),
            (30, "A Sanctum Key was given to Dee."),
            (1220, "--Dee has looted a Greater Tangible Dream Fragment from an ornate chest .--"),
            (1230, "--Dee has looted a Sanctum Key from an ornate chest .--"),
            // Handed out with nothing looted near it: the late looted line names the chest it came from.
            (3000, "A Rusty Gate Key was given to Eve."),
            (4000, "--Eve has looted a Rusty Gate Key from an ornate chest .--"));

        var view = ledger.View(null);
        CollectionAssert.AreEqual(new LootPlayer[]
        {
            new("Dee", 0, 0, 0, 1, 0, 2, false, Runes: 1, Keys: 1),
            new("Bob", 0, 0, 0, 0, 1, 1, false),
            new("Eve", 0, 0, 0, 1, 0, 1, false, Keys: 1)
        }, view.Players.ToArray());
        Assert.AreEqual(0, view.NotLooted.Count);
        CollectionAssert.AreEqual(new[] { ("Rusty Gate Key", "Eve", 1, LootMethod.Given), ("Sanctum Key", "Dee", 1, LootMethod.Given) },
            LootLedger.Holders([ledger], "key").Select(h => (h.Item, h.Player, h.Count, h.Method)).ToArray());
        // Dee's win and hand-out stay with Bob's ring, looted near them, and their looted lines make a later visit. Nothing was
        // looted near Eve's hand-out, so it goes with the chest its late looted line names, not to loot whose source no log saw.
        CollectionAssert.AreEqual(new[] { ("An ornate chest", 3), ("An ornate chest", 2), ("An ornate chest", 2) },
            ledger.Groups.Select(g => (g.Title, g.Items.Count)).ToArray());
        CollectionAssert.AreEqual(new[] { ("Eve", LootMethod.Given), ("Eve", LootMethod.Looted) },
            ledger.Groups[2].Items.Select(i => (i.Player, i.Method)).ToArray());
        CollectionAssert.AreEqual(new[] { ("Greater Tangible Dream Fragment", 1), ("Sanctum Key", 1), ("Rusty Gate Key", 1) },
            ledger.Awards.Where(a => a.Method == LootMethod.Looted && a.Player != "Bob").Select(a => (a.Item, a.Settles)).ToArray());
    }

    [TestMethod]
    public void AnAwardLootedLateFromTrashStaysWithTheChestItCameFrom()
    {
        var ledger = Build(Zero,
            (0, "--Bob has looted a Ring from an ornate chest .--"),
            // Handed out and won at the chest, but no one looted them there.
            (10, "A Tremulous Key was given to Dee."),
            (20, "Dee won the need roll on 1 item(s): Greater Tangible Dream Fragment with a roll of 50."),
            (30, "Eve won the need roll on 1 item(s): Cloak with a roll of 60."),
            // Forty minutes on, the same items from a trash corpse.
            (2400, "--Dee has looted a Tremulous Key from a goblin's corpse.--"),
            (2410, "--Dee has looted a Greater Tangible Dream Fragment from a goblin's corpse.--"),
            (2420, "--Eve has looted a Cloak from a goblin's corpse.--"));

        var view = ledger.View(null);
        CollectionAssert.AreEqual(new LootPlayer[]
        {
            new("Eve", 1, 0, 0, 0, 0, 1, false),
            new("Dee", 0, 0, 0, 1, 0, 2, false, Runes: 1, Keys: 1),
            new("Bob", 0, 0, 0, 0, 1, 1, false)
        }, view.Players.ToArray());
        Assert.AreEqual((0, 0), (view.TrashNeeds.Count, view.NotLooted.Count));
        CollectionAssert.AreEqual(new[] { ("An ornate chest", 4), ("A goblin's corpse", 3) },
            ledger.Groups.Select(g => (g.Title, g.Items.Count)).ToArray());
    }

    [TestMethod]
    public void AnnouncementsNameTheBossOnlyForThisRaid()
    {
        var ledger = Build(Zero,
            (0, Defeated("Lord Bat", "Bob")), (0, Defeated("Queen Moth", "Zed")),
            (5, "--Bob has looted a Fang from Lord Bat's corpse.--"), (10, "--Cal has looted a Wing from Queen Moth's corpse.--"),
            (100, Defeated("Lord Wolf", "Cal")), (200, "--Bob has looted a Pelt from an ornate chest .--"));
        CollectionAssert.AreEqual(new[]
        {
            ("Lord Bat", LootPlace.Boss, true),
            ("Queen Moth's corpse", LootPlace.Corpse, false),
            ("Lord Wolf · An ornate chest", LootPlace.Chest, true)
        }, ledger.Groups.Select(g => (g.Title, g.Place, g.Wanted)).ToArray());
    }

    [TestMethod]
    public void AChestTakesTheNameOfTheBossKilledBeforeIt()
    {
        var ledger = Build(Zero,
            (0, "Aria slashes Lady Moth for 2000 points of damage."), (1, "Lady Moth was slain by Aria!"),
            (10, "Aria slashes a spider for 5000000 points of damage."), (11, "A spider was slain by Aria!"),
            (20, "Lord Spider bites Bob for 90000 points of damage."), (21, "Bob has been slain by Lord Spider!"),
            (30, "Aria slashes Lord Spider for 900000 points of damage."), (40, "Lord Spider was slain by Aria!"),
            (100, Defeated("An ornate chest", "Bob")),
            (120, "--Bob has looted a Fang from an ornate chest .--"),
            // Offered again after no one wanted it, then handed out: one item.
            (125, string.Format(NoOne, "Silk")), (140, string.Format(NoOne, "Silk")), (150, "A Silk was given to Cal."),
            // Nothing was killed between the first chest and this one.
            (2500, "--Bob has looted a Pelt from an ornate chest .--"));
        CollectionAssert.AreEqual(new[] { ("Lord Spider · An ornate chest", "Lord Spider"), ("An ornate chest", null) },
            ledger.Groups.Select(g => (g.Title, g.Boss)).ToArray());
        CollectionAssert.AreEqual(new[] { ("Fang", "Bob", LootMethod.Looted), ("Silk", "Cal", LootMethod.Given) },
            ledger.Groups[0].Items.Select(i => (i.Item, i.Player, i.Method)).ToArray());
    }

    [TestMethod]
    public void AChestIsNamedAfterARaidBossBeforeNamedTrash()
    {
        // Princess Pinchy is named trash: hit harder than Lord Nagafen, a raid boss RaidNames knows, and her corpse's loot
        // is trash loot.
        var ledger = Build(Zero,
            (0, "Aria slashes Lord Nagafen for 900000 points of damage."), (10, "Lord Nagafen was slain by Aria!"),
            (20, "Aria slashes Princess Pinchy for 5000000 points of damage."), (30, "Princess Pinchy was slain by Aria!"),
            (40, "--Bob has looted a Claw from Princess Pinchy's corpse.--"),
            (100, Defeated("An ornate chest", "Bob")), (120, "--Bob has looted a Fang from an ornate chest .--"));
        CollectionAssert.AreEqual(new[]
        {
            ("Princess Pinchy's corpse", LootPlace.Corpse, (string?)null),
            ("Lord Nagafen · An ornate chest", LootPlace.Chest, "Lord Nagafen")
        }, ledger.Groups.Select(g => (g.Title, g.Place, g.Boss)).ToArray());
    }

    [TestMethod]
    public void WhoHasAnItemFollowsHandOutsAcrossRaidsAndTransfers()
    {
        (int, string)[] first =
        [
            (20, "--Eve has looted a Brass Key from an ornate chest .--"), (22, "A Brass Key was given to Eve."),
            (30, "Bob grabbed a Silver Key from an ornate chest ."), (31, "--Bob has looted a Silver Key from an ornate chest .--"),
            (40, "Cal won the need roll on 1 item(s): Keystone Ring with a roll of 50.")
        ];
        var early = Build(Zero, first);
        var late = Build(Zero.AddDays(7), (0, "A Brass Key was given to Dee."), (2, "--Dee has looted a Brass Key from an ornate chest .--"));
        // Rebuilding a raid keeps its ids, so stored corrections still point at the right item.
        CollectionAssert.AreEqual(early.Awards.Select(a => a.Id).ToArray(), Build(Zero, first).Awards.Select(a => a.Id).ToArray());

        CollectionAssert.AreEqual(new[] { ("Brass Key", "Eve"), ("Brass Key", "Dee"), ("Keystone Ring", "Cal"), ("Silver Key", "Bob") },
            LootLedger.Holders([early, late, early], "key").Select(h => (h.Item, h.Player)).ToArray());
        Assert.AreEqual(3, LootLedger.Holders([early, late], "* key").Count);

        var key = early.Awards.Single(a => a.Player == "Eve");
        var move = new LootAward("move-1", Zero.AddDays(1), key.Item, 1, "Fay", LootMethod.Transfer)
        {
            TransferOf = key.Id, From = "Eve", Note = "Eve left the guild"
        };
        var holder = LootLedger.Holders([early], "brass key", [move]).Single();
        Assert.AreEqual(("Fay", LootMethod.Transfer, "Eve", "Eve left the guild"), (holder.Player, holder.Method, holder.Via, holder.Note));
    }

    [TestMethod]
    public void ScanFindsLootInEveryRaidOfALog()
    {
        var folder = Directory.CreateTempSubdirectory("forge-loot-").FullName;
        try
        {
            var path = Path.Combine(folder, "eqlog_Aria_teek.txt");
            string Line(DateTime time, string action) =>
                time.ToString("[ddd MMM dd HH:mm:ss yyyy] ", System.Globalization.CultureInfo.InvariantCulture) + action;
            var later = Zero.AddDays(3);
            File.WriteAllLines(path,
            [
                Line(Zero, "You have joined the raid."), Line(Zero.AddSeconds(5), "You slash a bat for 15 points of damage."),
                Line(Zero.AddSeconds(60), "A Brass Key was given to Bob."),
                Line(Zero.AddSeconds(62), "--Bob has looted a Brass Key from an ornate chest .--"),
                Line(Zero.AddSeconds(90), "You have left the raid."),
                Line(later, "You have joined the raid."), Line(later.AddSeconds(5), "You slash a bat for 15 points of damage."),
                Line(later.AddSeconds(30), "--You have looted a Brass Key from an ornate chest .--"),
                Line(later.AddSeconds(90), "You have left the raid.")
            ]);
            var log = LogReader.Discover([path]).Single();
            var ledgers = LootLedger.Scan([log], SessionFinder.Find(log));
            Assert.AreEqual(2, ledgers.Count);
            CollectionAssert.AreEqual(new[] { ("Bob", LootMethod.Given), ("Aria", LootMethod.Looted) },
                LootLedger.Holders(ledgers, "brass key").Select(h => (h.Player, h.Method)).ToArray());
        }
        finally
        {
            Directory.Delete(folder, true);
        }
    }
}
