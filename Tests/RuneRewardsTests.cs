using System.Text.Json;
using System.Text.RegularExpressions;
using Forge;

namespace Forge.Tests;

[TestClass]
public sealed partial class RuneRewardsTests
{
    private static readonly Dictionary<string, string> Codes = new()
    {
        ["WAR"] = "Warrior", ["CLR"] = "Cleric", ["PAL"] = "Paladin", ["RNG"] = "Ranger", ["SHD"] = "Shadow Knight",
        ["DRU"] = "Druid", ["MNK"] = "Monk", ["BRD"] = "Bard", ["ROG"] = "Rogue", ["SHM"] = "Shaman", ["NEC"] = "Necromancer",
        ["WIZ"] = "Wizard", ["MAG"] = "Magician", ["ENC"] = "Enchanter", ["BST"] = "Beastlord", ["BER"] = "Berserker"
    };

    private static string WebRoot()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
            if (File.Exists(Path.Combine(dir.FullName, "EQLogForge.slnx"))) return Path.Combine(dir.FullName, "WebForge", "wwwroot");
        throw new DirectoryNotFoundException("The repository root wasn't found.");
    }

    [GeneratedRegex(@"^ForgeSpells\.piece\(\d+,(.*)\);\s*$", RegexOptions.Singleline)]
    private static partial Regex Piece();

    // Every class, one count per spell rune (lowest level first), none of them zero.
    [TestMethod]
    public void EveryClassHasAPositiveCountForEachSpellRune()
    {
        var rewards = LootKinds.Current.RuneRewards!;
        CollectionAssert.AreEqual(new[] { 86, 87, 88, 89, 90 }, rewards.Levels.ToArray());
        CollectionAssert.AreEqual(new[] { 5137, 5138, 5139, 5140, 5141 }, rewards.Quests.ToArray());
        Assert.AreEqual(LootKinds.Current.SpellRunes.Count, rewards.Levels.Count);
        CollectionAssert.AreEquivalent(Codes.Values.ToArray(), rewards.Lines.Keys.ToArray());
        foreach (var (name, lines) in rewards.Lines)
        {
            Assert.AreEqual(5, lines.Count, name);
            Assert.IsTrue(lines.All(n => n is > 0 and <= 12), name);
        }
        // Where a class has fewer reward lines than six, as the Spensur quests list them.
        Assert.AreEqual(4, rewards.Lines["Bard"][3]);
        Assert.AreEqual(2, rewards.Lines["Monk"][1]);
        Assert.AreEqual(2, rewards.Lines["Warrior"][2]);
        Assert.AreEqual(5, rewards.Lines["Beastlord"][4]);
        Assert.AreEqual(5, rewards.Lines["Shadow Knight"][1]);
    }

    // A mistyped count shows against the spell catalog: a line buys one or two rank 3 spells of its class and level, so no
    // class has more lines than it has those spells, and classes whose lines are one spell each (the melee) have as many.
    [TestMethod]
    public void NoCountIsAboveTheClassesRank3SpellsInTheCatalog()
    {
        var spells = new Dictionary<(string Class, int Level), int>();
        foreach (var file in Directory.EnumerateFiles(Path.Combine(WebRoot(), "spells"), "*.js"))
        {
            using var piece = JsonDocument.Parse(Piece().Match(File.ReadAllText(file)).Groups[1].Value);
            foreach (var entry in piece.RootElement.EnumerateObject())
            {
                var e = entry.Value;
                if (!e.TryGetProperty("name", out var name) || !name.GetString()!.EndsWith(" Rk. III", StringComparison.Ordinal) ||
                    !e.TryGetProperty("classes", out var classes)) continue;
                foreach (var token in classes.GetString()!.Split(' ', StringSplitOptions.RemoveEmptyEntries))
                {
                    var parts = token.Split('/');
                    if (parts.Length == 2 && Codes.TryGetValue(parts[0], out var c) && int.TryParse(parts[1], out var level))
                        spells[(c, level)] = spells.GetValueOrDefault((c, level)) + 1;
                }
            }
        }
        Assert.IsTrue(spells.Count > 0, "No spell catalog read.");
        var rewards = LootKinds.Current.RuneRewards!;
        string[] melee = ["Berserker", "Monk", "Rogue", "Warrior"];
        foreach (var (c, lines) in rewards.Lines)
            for (var i = 0; i < lines.Count; i++)
            {
                var have = spells.GetValueOrDefault((c, rewards.Levels[i]));
                Assert.IsTrue(lines[i] <= have, $"{c} {rewards.Levels[i]}: {lines[i]} lines but {have} rank 3 spells");
                if (melee.Contains(c)) Assert.AreEqual(have, lines[i], $"{c} {rewards.Levels[i]}");
            }
    }

    // The table travels with the Loot view (loot.json), class names as they are.
    [TestMethod]
    public void TheLootViewCarriesTheTable()
    {
        var view = LootLedger.Build("Aria", new(2026, 1, 1), new(2026, 1, 1, 1, 0, 0), []).View(new(1));
        using var json = JsonDocument.Parse(JsonSerializer.Serialize(view, LootViewJson.Default.LootView));
        var rewards = json.RootElement.GetProperty("kinds").GetProperty("runeRewards");
        Assert.AreEqual(89, rewards.GetProperty("levels")[3].GetInt32());
        Assert.AreEqual(5, rewards.GetProperty("lines").GetProperty("Shadow Knight")[1].GetInt32());
    }

    // What classes.json keeps: the raid dumps' classes, and for everyone else the spells they used, one per family, named as
    // first used, over the fights in order; never a mob's, nor anyone a dump names.
    [TestMethod]
    public void ClassEvidenceKeepsDumpsAndEachRaidersFirstSpellOfAFamily()
    {
        // Names: 0 Quillmere, 1 Brightwing, 2 a dream snare, 3 Mistbloom, then spells.
        string[] names = ["Quillmere", "Brightwing", "a dream snare", "Mistbloom", "Glimmer Ward Rk. III", "Glimmer Ward",
            "Glimmer Ward Rk. II", "Dusk Chant", "Pounce", ""];
        int[][] spells = [[4, 5, -1, 1], [6, 5, -1, 1], [7, 7, 30, 0]];
        ActionFight Fight(int number, int[] raid, params int[][] uses) =>
            new(number, "2026-01-01 20:00:00", 60, names, raid, spells, uses, [], [], [], [], []);
        var first = Fight(1, [0, 1, 3, 9],
            [1, 0, 4, 0], [2, 0, 6, 0], [3, 2, 7, 0], [4, 1, 7, 0], [5, 3, -1, 1], [6, 9, 7, 0], [7, 3, 8, 1]);
        var second = Fight(2, [0, 1, 3], [1, 0, 7, 0], [2, 3, 7, 0], [3, 0, 6, 0]);

        var evidence = RaidClasses.Build([first, second], new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["brightwing"] = "Shadow Knight", ["Tosswick"] = "", ["Farhollow"] = "Druid"
        });

        CollectionAssert.AreEqual(new[] { "brightwing", "Farhollow" }, evidence.Dumps.Keys.ToArray());
        Assert.AreEqual("Shadow Knight", evidence.Dumps["brightwing"]);
        CollectionAssert.AreEqual(new[] { "Pounce", "Dusk Chant", "Glimmer Ward Rk. III" }, evidence.Spells.ToArray());
        CollectionAssert.AreEqual(new[] { "Mistbloom", "Quillmere" }, evidence.Used.Keys.ToArray());
        CollectionAssert.AreEqual(new[] { 2, 1 }, evidence.Used["Quillmere"]);
        CollectionAssert.AreEqual(new[] { 0, 1 }, evidence.Used["Mistbloom"]);
        var json = JsonSerializer.Serialize(evidence, RaidClassesJson.Default.RaidClassEvidence);
        StringAssert.StartsWith(json, """{"dumps":{"brightwing":"Shadow Knight","Farhollow":"Druid"},"spells":["Pounce",""");
    }
}
