using System.Text.Json;
using System.Text.RegularExpressions;
using Forge;
using ForgeServer;

namespace Forge.Tests;

[TestClass]
public sealed partial class SpellClassesTests
{
    [GeneratedRegex(@"^ForgeSpells\.piece\((\d+),(.*)\);\s*$", RegexOptions.Singleline)]
    private static partial Regex Piece();
    [GeneratedRegex(@"^(.+) Rk\.\s*([IVX]+)\s*\z")]
    private static partial Regex Rank();
    [GeneratedRegex(@"( [IVXLC]+)+\z")]
    private static partial Regex Numbered();

    private static string WebRoot()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
            if (File.Exists(Path.Combine(dir.FullName, "EQLogForge.slnx"))) return Path.Combine(dir.FullName, "WebForge", "wwwroot");
        throw new DirectoryNotFoundException("The repository root wasn't found.");
    }

    // The server's table (Server/SpellClasses.bin) tells every spell name just what the pages' catalog does through
    // spells.js's describe and classes.js's evidence, read here straight from the catalog without leaving anything out:
    // so it's the current catalog's, and the names it leaves out change nothing.
    [TestMethod]
    public void TheServersTableTellsWhatThePagesCatalogDoes()
    {
        var all = new Dictionary<string, (int Piece, string? Classes, string? See)>(StringComparer.Ordinal);
        var names = new List<string>();
        foreach (var file in Directory.EnumerateFiles(Path.Combine(WebRoot(), "spells"), "*.js"))
        {
            var match = Piece().Match(File.ReadAllText(file));
            using var piece = JsonDocument.Parse(match.Groups[2].Value);
            foreach (var entry in piece.RootElement.EnumerateObject())
            {
                string? Text(string key) => entry.Value.TryGetProperty(key, out var v) ? v.GetString() : null;
                all[entry.Name] = (int.Parse(match.Groups[1].Value), Text("classes"), Text("see"));
                if (Text("name") is { } name) names.Add(name);
            }
        }
        Assert.IsTrue(names.Count > 10000, "No spell catalog read.");
        (string? Classes, bool Found) Lookup(string name, int depth)
        {
            if (!all.TryGetValue(name.ToLowerInvariant(), out var e) || e.Piece != SpellClasses.PieceOf(name)) return (null, false);
            if (!string.IsNullOrEmpty(e.See)) return depth < 3 ? Lookup(e.See, depth + 1) : (null, false);
            return (e.Classes, true);
        }
        string? Describe(string name)
        {
            var trimmed = name.Trim();
            var family = Rank().Match(trimmed) is { Success: true } m ? m.Groups[1].Value : trimmed;
            var stripped = Numbered().Replace(family, "");
            foreach (var n in new[] { trimmed, family, stripped.Length > 0 ? stripped : family }.Distinct())
                if (Lookup(n, 0) is { Found: true } found) return SpellClasses.Evidence(found.Classes);
            return null;
        }

        var table = Builder.SpellClasses;
        var wrong = names.SelectMany(n => new[] { n, n.ToLowerInvariant(), $"{n} Rk. II", $"{n} X" })
            .Where(n => table.Find(n) != Describe(n)).Take(5).ToList();
        Assert.AreEqual(0, wrong.Count, "The server's table tells these otherwise; run Tools/SpellTable again: " + string.Join(", ", wrong));
        Assert.AreEqual("BRD", table.Find("Aria of the Composer Rk. III"));
    }

    // classes.js's guess: at least 3 name the class, no other as many, at least 80% of them, and one names it alone.
    [TestMethod]
    public void AGuessNeedsThreeMostlyAgreeingSpellsAndOneOfTheClassAlone()
    {
        Assert.AreEqual(new ClassGuess("BRD", 3, 3), SpellClasses.Guess(["BRD", "BRD ENC", "BRD", null, ""]));
        Assert.IsNull(SpellClasses.Guess(["BRD", "BRD"]));
        Assert.IsNull(SpellClasses.Guess(["BRD ENC", "BRD ENC", "BRD ENC"]));
        Assert.IsNull(SpellClasses.Guess(["BRD", "BRD", "BRD", "ENC", "WIZ"]));
        Assert.AreEqual(new ClassGuess("CLR", 4, 5), SpellClasses.Guess(["CLR", "CLR", "CLR DRU", "CLR SHM", "WIZ"]));
        Assert.IsNull(SpellClasses.Guess(["CLR DRU", "CLR DRU", "CLR DRU", "DRU", "CLR"]));
        Assert.AreEqual("CLR DRU", SpellClasses.Evidence("CLR/112 DRU/110 CLR/113"));
        Assert.IsNull(SpellClasses.Evidence("PAL/254"));
        Assert.IsNull(SpellClasses.Evidence("ALL/1 CLR/5"));
    }
}
