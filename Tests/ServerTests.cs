using System.Globalization;
using System.IO.Compression;
using System.Text.Json;
using ForgeServer;

namespace Forge.Tests;

[TestClass]
public sealed class ServerTests
{
    private readonly string folder = Directory.CreateTempSubdirectory("forge-server-").FullName;
    private static readonly DateTime Start = new(2026, 12, 27, 19, 0, 0);

    [TestCleanup]
    public void Clean() => Directory.Delete(folder, true);

    private static string Line(int seconds, string action) =>
        Start.AddSeconds(seconds).ToString("[ddd MMM dd HH:mm:ss yyyy] ", CultureInfo.InvariantCulture) + action;

    private string Log(string name, params string[] lines)
    {
        var path = Path.Combine(folder, $"eqlog_{name}_teek.txt");
        File.WriteAllLines(path, lines);
        return path;
    }

    private string Zip(string name, params (string Entry, string Text)[] entries)
    {
        var path = Path.Combine(folder, name);
        using var zip = ZipFile.Open(path, ZipArchiveMode.Create);
        foreach (var (entry, text) in entries)
        {
            using var writer = new StreamWriter(zip.CreateEntry(entry).Open());
            writer.Write(text);
        }
        return path;
    }

    private static string[] Entries(string zip)
    {
        using var archive = ZipFile.OpenRead(zip);
        return archive.Entries.Select(e => new StreamReader(e.Open()).ReadToEnd()).ToArray();
    }

    // A raid two characters saw, with a fight in it that both logs recorded, a second apart.
    private (string Aria, string Borin) Raid()
    {
        string[] Saw(string me, string other, int shift)
        {
            List<string> lines = [Line(-10 + shift, "You have entered Plane of Hate."), Line(shift, "You have joined the raid.")];
            for (var i = 0; i < 60; i++)
            {
                lines.Add(Line(10 + i * 3 + shift, $"You hit a giant for {500 + i} points of damage."));
                lines.Add(Line(11 + i * 3 + shift, $"{other} slashes a giant for {30 + i} points of damage."));
            }
            for (var i = 0; i < 60; i++)
            {
                lines.Add(Line(10 + i * 3 + shift, $"{other} hits a giant for {500 + i} points of damage."));
                lines.Add(Line(11 + i * 3 + shift, $"You slash a giant for {30 + i} points of damage."));
            }
            lines.Add(Line(200 + shift, $"{other} tells you, 'secret'"));
            lines.Add(Line(600 + shift, "You were removed from the raid."));
            return [.. lines.OrderBy(l => l[..26], StringComparer.Ordinal)];
        }
        // Each log sees both characters' hits: Aria's as "You hit" in hers and "Aria hits" in Borin's.
        var aria = Log("Aria", Saw("Aria", "Borin", 0).Where(l => !l.Contains("You slash") && !l.Contains("Borin hits")).ToArray());
        var borin = Log("Borin", Saw("Borin", "Aria", 1).Where(l => !l.Contains("You hit") && !l.Contains("Aria slashes")).ToArray());
        return (aria, borin);
    }

    [TestMethod]
    public void IdsAndEditTokensAreRandomAndOnlyTheirHashIsCompared()
    {
        var ids = Enumerable.Range(0, 50).Select(_ => Tokens.NewId()).ToHashSet();
        Assert.AreEqual(50, ids.Count);
        Assert.IsTrue(ids.All(Tokens.IsId));
        Assert.IsFalse(Tokens.IsId("../raids"));
        Assert.IsFalse(Tokens.IsId(null));

        var token = Tokens.NewEditToken();
        Assert.AreEqual(43, token.Length);
        var hash = Tokens.Hash(token);
        Assert.AreNotEqual(token, hash);
        Assert.IsTrue(Tokens.Matches(token, hash));
        Assert.IsFalse(Tokens.Matches(Tokens.NewEditToken(), hash));
        Assert.IsFalse(Tokens.Matches(null, hash));
        Assert.IsFalse(Tokens.Matches("", hash));
    }

    [TestMethod]
    public void RulesTidyWhatPeopleTypeAndRefuseTheRest()
    {
        Assert.AreEqual("Plane of Hate night", Rules.Title("  Plane of\t Hate\nnight "));
        Assert.ThrowsExactly<RuleException>(() => Rules.Title("   "));
        Assert.ThrowsExactly<RuleException>(() => Rules.Title(new string('a', 81)));
        Assert.ThrowsExactly<RuleException>(() => Rules.Uploader(null));
        Assert.AreEqual("clip.zip", Rules.FileName(@"C:\Users\someone\clip.zip"));
        Assert.ThrowsExactly<RuleException>(() => Rules.FileName("eqlog_Aria_teek.txt"));
        Assert.ThrowsExactly<RuleException>(() => Rules.Size(0));
        Assert.ThrowsExactly<RuleException>(() => Rules.Size(Rules.MaxUploadBytes + 1));
        Assert.AreEqual(Rules.MaxUploadBytes, Rules.Size(Rules.MaxUploadBytes));
        Assert.AreEqual("Aria", Rules.Character(" aRIA "));
        Assert.IsNull(Rules.Character(""));
        Assert.ThrowsExactly<RuleException>(() => Rules.Character("Aria'); drop"));
        Assert.IsNull(Rules.Window(null, " "));
        Assert.AreEqual((Start, Start.AddHours(3)), Rules.Window("2026-12-27 19:00", "2026-12-27T22:00:00"));
        Assert.ThrowsExactly<RuleException>(() => Rules.Window("2026-12-27 19:00", null));
        Assert.ThrowsExactly<RuleException>(() => Rules.Window("2026-12-27 19:00", "2026-12-27 18:00"));
        Assert.ThrowsExactly<RuleException>(() => Rules.Window("2026-12-27 19:00", "2026-12-28 19:01"));
    }

    [TestMethod]
    public void UploadsThatAreNotClipsAreRefused()
    {
        var text = Path.Combine(folder, "notes.zip");
        File.WriteAllText(text, "not a zip");
        Assert.ThrowsExactly<RuleException>(() => Clips.Inspect(text));
        Assert.ThrowsExactly<RuleException>(() => Clips.Inspect(Zip("readme.zip", ("readme.txt", "hello"))));
        var mixed = Zip("mixed.zip", ("eqlog_Aria_teek.txt", Line(0, "You hit a giant for 5 points of damage.") + "\n"),
            ("eqlog_Borin_vaniki.txt", Line(0, "You hit a giant for 5 points of damage.") + "\n"));
        Assert.ThrowsExactly<RuleException>(() => Clips.Inspect(mixed));
        var chat = Zip("chat.zip", ("eqlog_Aria_teek.txt", Line(0, "Borin tells you, 'hi'") + "\n"));
        Assert.ThrowsExactly<RuleException>(() => Clips.Clean(chat, Path.Combine(folder, "clean")));
    }

    [TestMethod]
    public void CleaningARawLogKeepsOnlyTheAllowlistAndAClipPassesUnchanged()
    {
        var (aria, _) = Raid();
        var raw = Zip("raw.zip", ("eqlog_Aria_teek.txt", File.ReadAllText(aria)));
        var cleaned = Clips.Clean(raw, Path.Combine(folder, "raw-clean"));
        Assert.AreEqual(("teek", 123), (cleaned.Server, cleaned.Lines));
        CollectionAssert.AreEqual(new[] { "Aria" }, cleaned.Characters);
        var text = Entries(cleaned.Path).Single();
        Assert.IsFalse(text.Contains("secret"));
        StringAssert.Contains(text, "You hit a giant for 505 points of damage.");

        var clip = RaidClip.Write(LogReader.Discover([aria]).Single(), Start, Start.AddMinutes(10), Path.Combine(folder, "clips"));
        var again = Clips.Clean(clip.Path, Path.Combine(folder, "clip-clean"));
        CollectionAssert.AreEqual(Entries(clip.Path), Entries(again.Path));
    }

    [TestMethod]
    public void RebuildWritesTheCommandLineMasterLogAndTheBridgeViews()
    {
        var (aria, borin) = Raid();
        var clips = new[] { aria, borin }.Select((log, i) => Clips.Clean(
            Zip($"up{i}.zip", ($"eqlog_{(i == 0 ? "Aria" : "Borin")}_teek.txt", File.ReadAllText(log))),
            Path.Combine(folder, $"clean{i}")).Path).ToArray();
        var output = Path.Combine(folder, "out");

        var manifest = Builder.Run(clips, new BuildSettings("Borin", null, null), output);

        // Borin's clock runs a second ahead, and his raid begins when he joined.
        Assert.AreEqual(("Borin", "2026-12-27 19:00:01", false, true), (manifest.Reference, manifest.Start, manifest.ChosenWindow,
            manifest.Exportable));
        // What `Forge.Cli Borin <start> <end> <out> <clips...>` writes for the same window.
        var cli = Forge.Raid.Build(LogReader.Discover(clips), "Borin", Rules.Time(manifest.Start), Rules.Time(manifest.End));
        var expected = Path.Combine(folder, cli.FileName);
        cli.Export(expected, true);
        CollectionAssert.AreEqual(File.ReadAllBytes(expected), File.ReadAllBytes(Path.Combine(output, manifest.FileName!)));

        var files = Directory.EnumerateFiles(output).Select(Path.GetFileName).ToHashSet();
        foreach (var name in new[] { Builder.Describe, Builder.Note, Builder.Fights, Builder.Loot, Builder.ManifestFile, Builder.Fight(0) }
                     .Concat(Builder.TimelineBins.Select(Builder.Timeline)).Concat(Enumerable.Range(1, manifest.Fights).Select(Builder.Fight)))
            Assert.IsTrue(files.Remove(name), name);
        CollectionAssert.AreEqual(new[] { manifest.FileName }, files.ToArray());
        Assert.IsTrue(manifest.Fights >= 1);
        Assert.IsFalse(File.ReadAllText(Path.Combine(output, Builder.Note)).Contains('\r'));
        using var loot = JsonDocument.Parse(File.ReadAllText(Path.Combine(output, Builder.Loot)));
        Assert.IsTrue(loot.RootElement.GetProperty("settings").GetProperty("everything").GetBoolean());
    }

    [TestMethod]
    public void SignatureFollowsTheClipsTheirOrderAndTheCreatorsChoices()
    {
        var none = new BuildSettings(null, null, null);
        var first = Builder.Signature(["a", "b"], none);
        Assert.AreEqual(first, Builder.Signature(["a", "b"], none));
        Assert.AreNotEqual(first, Builder.Signature(["b", "a"], none));
        Assert.AreNotEqual(first, Builder.Signature(["a"], none));
        Assert.AreNotEqual(first, Builder.Signature(["a", "b"], none with { Reference = "Aria" }));
        Assert.AreNotEqual(first, Builder.Signature(["a", "b"], new BuildSettings(null, Start, Start.AddHours(1))));
    }

    [TestMethod]
    public void StatusComesFromTheRowsAndAStuckMergeEndsUpFailed()
    {
        var raid = new RaidEntity { RowKey = Tokens.NewId(), Title = "Hate" };
        UploadEntity Upload(string id, string state) => new() { PartitionKey = raid.RowKey, RowKey = id, State = state };
        Assert.AreEqual("empty", RaidState.Status(raid, [Upload("a", UploadState.Rejected)]).Status);
        Assert.AreEqual("checking", RaidState.Status(raid, [Upload("a", UploadState.Ready), Upload("b", UploadState.Checking)]).Status);
        List<UploadEntity> ready = [Upload("a", UploadState.Ready), Upload("b", UploadState.Ready), Upload("c", UploadState.Rejected)];
        Assert.AreEqual("queued", RaidState.Status(raid, ready).Status);
        var signature = RaidState.Signature(raid, ready);
        Assert.AreEqual(Builder.Signature(["a", "b"], new BuildSettings(null, null, null)), signature);
        raid.Building = signature;
        raid.BuildingSince = DateTimeOffset.UtcNow;
        Assert.AreEqual("building", RaidState.Status(raid, ready).Status);
        raid.BuildingSince = DateTimeOffset.UtcNow.AddHours(-1);
        Assert.AreEqual("failed", RaidState.Status(raid, ready).Status);
        raid.BuiltSignature = signature;
        Assert.AreEqual("ready", RaidState.Status(raid, ready).Status);
    }
}
