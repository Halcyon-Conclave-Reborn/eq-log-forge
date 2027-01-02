using System.Globalization;
using System.IO.Compression;
using System.Text.Json;
using Azure.Storage.Blobs.Models;
using ForgeServer;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;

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
    public void OnlyTheGuildCodeWhoseHashIsSetStartsARaid()
    {
        var hash = Tokens.Hash("Hate on Thursdays");
        Assert.IsTrue(Tokens.CodeMatches("Hate on Thursdays", hash));
        Assert.IsTrue(Tokens.CodeMatches(" Hate on Thursdays ", " " + hash.ToUpperInvariant()));
        Assert.IsFalse(Tokens.CodeMatches("hate on thursdays", hash));
        Assert.IsFalse(Tokens.CodeMatches("", Tokens.Hash("")));
        Assert.IsFalse(Tokens.CodeMatches(null, hash));
        Assert.IsFalse(Tokens.CodeMatches("Hate on Thursdays", ""));
        Assert.IsFalse(Tokens.CodeMatches("Hate on Thursdays", null));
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
        // A browser's time zone: whole quarter hours from 12 behind UTC to 14 ahead, anything else ignored.
        CollectionAssert.AreEqual(new int?[] { -480, 330, 840, -720, null, null, null, null },
            new int?[] { -480, 330, 840, -720, 845, -721, 7, null }.Select(Rules.UtcOffset).ToArray());
    }

    // A raid's clock is in the time zone its senders' browsers read it in, each through how far their log's clock is from it.
    [TestMethod]
    public void ARaidsClockIsTheTimeZoneMostSendersReadItIn()
    {
        UploadEntity Sent(string characters, int? utcOffset) => new() { Characters = characters, UtcOffset = utcOffset };
        // Linar keeps the raid's clock (Pacific); Vespyr's log is on Eastern time, three hours (and a second) ahead of it.
        var shifts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase)
            { ["Linar"] = 0, ["Cerindar"] = 0, ["Vespyr"] = -10_801, ["Borin"] = 1 };
        Assert.AreEqual(-480, RaidTimeZone.Offset([Sent("Cerindar,Linar", -480)], shifts, "Linar"));
        Assert.AreEqual(-480, RaidTimeZone.Offset([Sent("Vespyr", -300)], shifts, "Linar"));
        // Borin sent his Pacific log from a computer on Central time: outvoted, and outweighed by the reference's own sender.
        Assert.AreEqual(-480, RaidTimeZone.Offset([Sent("Borin", -360), Sent("Vespyr", -300), Sent("Cerindar", -480), Sent("Linar", null)],
            shifts, "Linar"));
        Assert.AreEqual(-480, RaidTimeZone.Offset([Sent("Borin", -360), Sent("linar", -480)], shifts, "Linar"));
        Assert.AreEqual(-360, RaidTimeZone.Offset([Sent("Borin", -360), Sent("Vespyr", -300)], shifts, "Borin"));
        // No sender said, or none of their logs was merged, or what they said can't be one: unknown.
        Assert.IsNull(RaidTimeZone.Offset([Sent("Linar", null), Sent("Paek", -300)], shifts, "Linar"));
        Assert.IsNull(RaidTimeZone.Offset([Sent("Vespyr", -720)], shifts, "Linar"));
        Assert.IsNull(RaidTimeZone.Offset([], shifts, "Linar"));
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
        // So Aria's times are a second behind his (what RaidTimeZone reads the raid's time zone through); manifest.json leaves
        // that out.
        Assert.AreEqual((0, 1), (manifest.Shifts["Borin"], manifest.Shifts["aria"]));
        var manifestText = File.ReadAllText(Path.Combine(output, Builder.ManifestFile));
        Assert.IsFalse(manifestText.Contains("shift", StringComparison.OrdinalIgnoreCase));
        // What `Forge.Cli Borin <start> <end> <out> <clips...>` writes for the same window.
        var cli = Forge.Raid.Build(LogReader.Discover(clips), "Borin", Rules.Time(manifest.Start), Rules.Time(manifest.End));
        var expected = Path.Combine(folder, cli.FileName);
        cli.Export(expected, true);
        CollectionAssert.AreEqual(File.ReadAllBytes(expected), File.ReadAllBytes(Path.Combine(output, manifest.FileName!)));

        var files = Directory.EnumerateFiles(output).Select(Path.GetFileName).ToHashSet();
        foreach (var name in new[] { Builder.Describe, Builder.Note, Builder.Fights, Builder.Loot, Builder.Encounters, Builder.ManifestFile, Builder.Fight(0) }
                     .Concat(Builder.TimelineBins.Select(Builder.Timeline)).Concat(Enumerable.Range(1, manifest.Fights).Select(Builder.Fight)))
            Assert.IsTrue(files.Remove(name), name);
        Assert.IsTrue(files.Remove(Builder.Segments) && manifest.Segments, Builder.Segments);
        Assert.IsTrue(manifest.Breakdown);
        foreach (var name in Enumerable.Range(1, manifest.Fights).Select(Builder.Breakdown)) Assert.IsTrue(files.Remove(name), name);
        Assert.IsTrue(manifest.Events);
        foreach (var name in Enumerable.Range(1, manifest.Fights).Select(Builder.Events)) Assert.IsTrue(files.Remove(name), name);
        Assert.IsTrue(manifest.Deaths);
        foreach (var name in Enumerable.Range(1, manifest.Fights).Select(Builder.Deaths)) Assert.IsTrue(files.Remove(name), name);
        Assert.IsTrue(manifest.Graphs);
        foreach (var name in Enumerable.Range(1, manifest.Fights).Select(Builder.Graph)) Assert.IsTrue(files.Remove(name), name);
        Assert.IsTrue(manifest.Actions);
        foreach (var name in Enumerable.Range(1, manifest.Fights).Select(Builder.Actions)) Assert.IsTrue(files.Remove(name), name);
        Assert.IsTrue(manifest.Cc);
        foreach (var name in Enumerable.Range(1, manifest.Fights).Select(Builder.Cc)) Assert.IsTrue(files.Remove(name), name);
        Assert.IsTrue(manifest.Tanking);
        foreach (var name in Enumerable.Range(1, manifest.Fights).Select(Builder.Tanking)) Assert.IsTrue(files.Remove(name), name);
        Assert.IsTrue(manifest.Roles);
        foreach (var name in Enumerable.Range(1, manifest.Fights).Select(Builder.Roles)) Assert.IsTrue(files.Remove(name), name);
        Assert.IsTrue(manifest.Support);
        foreach (var name in Enumerable.Range(1, manifest.Fights).Select(Builder.Support).Append(Builder.SupportFile))
            Assert.IsTrue(files.Remove(name), name);
        Assert.IsTrue(files.Remove(Builder.ClassesFile) && manifest.Classes, Builder.ClassesFile);
        CollectionAssert.AreEqual(new[] { manifest.FileName }, files.ToArray());
        Assert.IsTrue(manifest.Fights >= 1);
        Assert.IsFalse(File.ReadAllText(Path.Combine(output, Builder.Note)).Contains('\r'));
        using var loot = JsonDocument.Parse(File.ReadAllText(Path.Combine(output, Builder.Loot)));
        Assert.IsTrue(loot.RootElement.GetProperty("settings").GetProperty("everything").GetBoolean());
        using var encounters = JsonDocument.Parse(File.ReadAllText(Path.Combine(output, Builder.Encounters)));
        Assert.AreEqual(manifest.Title, encounters.RootElement.GetProperty("title").GetString());
        Assert.AreEqual(manifest.Fought, encounters.RootElement.GetProperty("fought").GetString());
        StringAssert.Contains(manifest.Title, "Sun Dec 27");
        // Who was on the raid, for matching a new raid page to this one: the two raiders, never the giant they fought.
        CollectionAssert.AreEqual(new[] { "Aria", "Borin" }, manifest.Roster);
        using var stored = JsonDocument.Parse(File.ReadAllText(Path.Combine(output, Builder.ManifestFile)));
        Assert.AreEqual(2, stored.RootElement.GetProperty("roster").GetArrayLength());
    }

    // A raid page found for a raid someone is about to start one for (POST raids/match): the same time, allowing for
    // their clock being whole hours off, and enough of the same people. Never an unlisted page.
    [TestMethod]
    public void ARaidPageIsMatchedByItsTimeAndPeopleAndNeverWhenUnlisted()
    {
        string[] Names(string prefix, int count) =>
            [.. Enumerable.Range(0, count).Select(i => prefix + (char)('a' + i / 26) + (char)('a' + i % 26))];
        var east = Names("East", 30);
        RaidEntity Page(string id, string[] roster, int hours = 0, bool listed = true, int minutes = 0) => new()
        {
            RowKey = id, Title = id, Listed = listed, BuiltStart = Rules.Stamp(Start.AddHours(hours)),
            BuiltEnd = Rules.Stamp(Start.AddHours(hours + 3)), BuiltRoster = string.Join(",", roster),
            Created = DateTimeOffset.UnixEpoch.AddMinutes(minutes), BuiltUtcOffset = hours == -3 ? "-480" : ""
        };
        // The raider's log: most of the east-coast guild's raid, on their own clock.
        var mine = east[..20];

        // Started on a west-coast raider's clock, three hours behind: still the same raid, offered in the asker's own time.
        var found = RaidMatcher.Find([Page("west", east, hours: -3)], Start, Start.AddHours(3), mine);
        Assert.AreEqual(1, found.Length);
        Assert.AreEqual(("west", 20, 20, 30, -480), (found[0].Id, found[0].Shared, found[0].Mine, found[0].Raiders, found[0].UtcOffset));
        // The same people unlisted: link-only, never offered. Another guild (or the other half of a split raid) at the
        // same time: not the same people. The same people the next night: not the same time.
        Assert.AreEqual(0, RaidMatcher.Find([
            Page("unlisted", east, listed: false),
            Page("split", [.. east[..3], .. Names("Split", 25)]),
            Page("tomorrow", east, hours: 24)], Start, Start.AddHours(3), mine).Length);
        // The best few, most shared first.
        found = RaidMatcher.Find([Page("a", east[..10]), Page("b", east), Page("c", east[..15]), Page("d", east[..12])],
            Start, Start.AddHours(3), mine);
        CollectionAssert.AreEqual(new[] { "b", "c", "d" }, found.Select(m => m.Id).ToArray());
        // Pages of the very same raid (one started again by mistake) tie: the first made comes first.
        found = RaidMatcher.Find([Page("third", east, minutes: 30), Page("first", east), Page("fourth", east, minutes: 60),
            Page("second", east, minutes: 10)], Start, Start.AddHours(3), mine);
        CollectionAssert.AreEqual(new[] { "first", "second", "third" }, found.Select(m => m.Id).ToArray());

        Assert.AreEqual(3, RaidMatcher.Characters(new(null, null, "Aria", ["Borin", "a rotdog", "BORIN", "Cyke`s pet", "Dorn"])).Length);
        Assert.AreEqual(1, RaidMatcher.Characters(new(null, null, null, [null!, "Borin"])).Length);
        Assert.ThrowsExactly<RuleException>(() => RaidMatcher.Characters(new(null, null, null, Names("Raider", 251))));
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
        // Raid dumps added change it, in any order; a raid without any keeps the signature it had before they were kept.
        Assert.AreEqual(first, Builder.Signature(["a", "b"], none, []));
        var dumped = Builder.Signature(["a", "b"], none, ["d1", "d2"]);
        Assert.AreNotEqual(first, dumped);
        Assert.AreEqual(dumped, Builder.Signature(["a", "b"], none, ["d2", "d1"]));
        Assert.AreNotEqual(dumped, Builder.Signature(["a", "b"], none, ["d1"]));
        // Each Merge again changes it; a raid never merged again keeps the signature it had before they were counted.
        Assert.AreEqual(first, Builder.Signature(["a", "b"], none, null, 0));
        var again = Builder.Signature(["a", "b"], none, null, 1);
        Assert.AreNotEqual(first, again);
        Assert.AreNotEqual(again, Builder.Signature(["a", "b"], none, null, 2));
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

    [TestMethod]
    public void AZipThatExpandsFarBeyondWhatItClaimsIsRefusedWhileReading()
    {
        // A .gz inside the zip: the zip only knows the compressed size, so the quick check passes.
        var line = System.Text.Encoding.ASCII.GetBytes(Line(0, "You hit a giant for 505 points of damage.") + "\r\n");
        var path = Path.Combine(folder, "bomb.zip");
        using (var zip = ZipFile.Open(path, ZipArchiveMode.Create))
        using (var gzip = new GZipStream(zip.CreateEntry("eqlog_Aria_teek.txt.gz").Open(), CompressionLevel.SmallestSize))
            for (var kept = 0L; kept <= Clips.MaxKept; kept += line.Length) gzip.Write(line);
        Assert.IsTrue(new FileInfo(path).Length < 1 << 20);
        Assert.AreEqual(1, Clips.Inspect(path).Count);

        var refused = Assert.ThrowsExactly<RuleException>(() => Clips.Clean(path, Path.Combine(folder, "clean")));
        StringAssert.Contains(refused.Message, "too big");
        Assert.ThrowsExactly<RuleException>(() => Clips.Clean(path, Path.Combine(folder, "clean"), default, new ClipBudget(1 << 20, long.MaxValue)));
    }

    [TestMethod]
    public void UnconfirmedUploadLinksExpireAndCantFillARaid()
    {
        var now = DateTimeOffset.UtcNow;
        UploadEntity Upload(string state, double minutesAgo) => new() { State = state, Created = now.AddMinutes(-minutesAgo) };
        var abandoned = Enumerable.Range(0, 100).Select(_ => Upload(UploadState.Waiting, 60)).ToList();
        Assert.IsTrue(abandoned.All(u => RaidState.Abandoned(u, now)));
        Assert.IsFalse(RaidState.Abandoned(Upload(UploadState.Waiting, 5), now));
        Assert.IsFalse(RaidState.Abandoned(Upload(UploadState.Ready, 600), now));
        Assert.IsNull(RaidState.Full(abandoned, now));

        var sending = Enumerable.Range(0, Rules.MaxWaitingPerRaid).Select(_ => Upload(UploadState.Waiting, 1)).ToList();
        Assert.IsNotNull(RaidState.Full(sending, now));
        Assert.IsNull(RaidState.Full(sending.Skip(1), now));
        var full = Enumerable.Range(0, Rules.MaxUploadsPerRaid).Select(_ => Upload(UploadState.Ready, 60)).ToList();
        Assert.IsNotNull(RaidState.Full(full, now));
        Assert.IsNull(RaidState.Full(full.Skip(1).Append(Upload(UploadState.Rejected, 1)), now));

        // One address asking for links it never uses holds only a few, and everyone else can still send.
        var hoarded = Enumerable.Range(0, Rules.MaxWaitingPerSender)
            .Select(_ => new UploadEntity { State = UploadState.Waiting, Created = now.AddMinutes(-1), Sender = "a" }).ToList();
        Assert.IsNotNull(RaidState.Full(hoarded, now, "a"));
        Assert.IsNull(RaidState.Full(hoarded, now, "b"));
    }

    [TestMethod]
    public async Task ARaidLockThatCantBeRenewedForAnyReasonStopsTheJob()
    {
        // Azure.Core gives up on a network failure with an AggregateException, not a RequestFailedException.
        await using var held = new RaidLock(new FailingLease(), CancellationToken.None, TimeSpan.FromMilliseconds(10));
        await Task.Delay(TimeSpan.FromSeconds(5), held.Token).ContinueWith(_ => { });
        Assert.IsTrue(held.Token.IsCancellationRequested);
    }

    private sealed class FailingLease : Azure.Storage.Blobs.Specialized.BlobLeaseClient
    {
        public override Task<Azure.Response<BlobLease>> RenewAsync(Azure.RequestConditions? conditions = null,
            CancellationToken cancellationToken = default) =>
            throw new AggregateException("Retry failed after 4 tries.", new IOException("The connection was reset."));

        public override Task<Azure.Response<ReleasedObjectInfo>> ReleaseAsync(Azure.RequestConditions? conditions = null,
            CancellationToken cancellationToken = default) =>
            throw new AggregateException("Retry failed after 4 tries.", new IOException("The connection was reset."));
    }

    // The job against storage. These run when FORGE_AZURITE holds a connection string (UseDevelopmentStorage=true with
    // Azurite running and no Functions host using it); otherwise they're skipped.
    private static async Task<Storage> Azurite()
    {
        var connection = Environment.GetEnvironmentVariable("FORGE_AZURITE");
        if (string.IsNullOrEmpty(connection)) Assert.Inconclusive("Set FORGE_AZURITE to run the job against Azurite.");
        var storage = new Storage(new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["AzureWebJobsStorage"] = connection }).Build());
        await storage.Ready();
        await storage.Queue.ClearMessagesAsync();
        return storage;
    }

    private static async Task<RaidEntity> NewRaid(Storage storage)
    {
        var raid = new RaidEntity { RowKey = Tokens.NewId(), Title = "Hate", EditHash = "-", Created = DateTimeOffset.UtcNow };
        await storage.Raids.AddEntityAsync(raid);
        return raid;
    }

    private int sent;

    private async Task<UploadEntity> Send(Storage storage, RaidEntity raid, string zip, int attempts = 0, int? utcOffset = null)
    {
        var upload = new UploadEntity
        {
            PartitionKey = raid.RowKey, RowKey = Tokens.NewId(), Name = "Someone", FileName = "clip.zip", Size = new FileInfo(zip).Length,
            State = UploadState.Checking, Created = DateTimeOffset.UtcNow.AddSeconds(sent++), Attempts = attempts, UtcOffset = utcOffset
        };
        var blob = storage.Clips.GetBlobClient(Storage.Incoming(raid.RowKey, upload.RowKey));
        upload.BlobETag = (await blob.UploadAsync(zip, overwrite: true)).Value.ETag.ToString();
        await storage.Uploads.AddEntityAsync(upload);
        return upload;
    }

    private static async Task<bool> Queued(Storage storage, string raid) =>
        (await storage.Queue.PeekMessagesAsync(32)).Value.Any(m => m.MessageText == raid);

    private static async Task<List<string>> Results(Storage storage, string raid)
    {
        var names = new List<string>();
        await foreach (var blob in storage.Results.GetBlobsAsync(new GetBlobsOptions { Prefix = raid + "/" })) names.Add(blob.Name);
        return names;
    }

    private (string Aria, string Borin) RaidZips()
    {
        var (aria, borin) = Raid();
        return (Zip("aria.zip", ("eqlog_Aria_teek.txt", File.ReadAllText(aria))), Zip("borin.zip", ("eqlog_Borin_teek.txt", File.ReadAllText(borin))));
    }

    [TestMethod]
    public async Task AMergeOvertakenByARemovalIsDroppedAndTheRaidMergedAgain()
    {
        var storage = await Azurite();
        var raid = await NewRaid(storage);
        var (aria, borin) = RaidZips();
        var first = await Send(storage, raid, aria);
        var second = await Send(storage, raid, borin);
        var job = new Rebuild(storage, NullLogger<Rebuild>.Instance);
        // What RemoveUpload does, while the job is merging both clips.
        job.BeforeCommit = async () =>
        {
            await storage.Clips.DeleteBlobIfExistsAsync(Storage.Clean(raid.RowKey, second.RowKey));
            await storage.Uploads.DeleteEntityAsync(raid.RowKey, second.RowKey);
        };

        await job.Process(raid.RowKey, 1, default);

        var after = (await storage.Raid(raid.RowKey, default))!;
        Assert.IsTrue(string.IsNullOrEmpty(after.BuiltSignature));
        Assert.AreEqual(0, (await Results(storage, raid.RowKey)).Count);
        Assert.IsTrue(await Queued(storage, raid.RowKey));

        job.BeforeCommit = null;
        await job.Process(raid.RowKey, 1, default);
        after = (await storage.Raid(raid.RowKey, default))!;
        var uploads = await storage.UploadsOf(raid.RowKey, default);
        Assert.AreEqual(Builder.Signature([first.RowKey], new BuildSettings(null, null, null)), after.BuiltSignature);
        // The suggested name is kept beside the creator's, never over it.
        StringAssert.Contains(after.BuiltTitle, "Dec 27");
        Assert.AreEqual(raid.Title, after.Title);
        var results = await Results(storage, raid.RowKey);
        Assert.IsTrue(results.Count > 0);
        Assert.IsTrue(results.All(n => n.StartsWith($"{raid.RowKey}/{after.BuiltSignature}/", StringComparison.Ordinal)));
    }

    [TestMethod]
    public async Task ARaidAnotherJobHoldsIsLeftAloneAndQueuedAgain()
    {
        var storage = await Azurite();
        var raid = await NewRaid(storage);
        var upload = await Send(storage, raid, RaidZips().Aria);
        await using (var held = await RaidLock.Take(storage.Clips, raid.RowKey, default))
        {
            Assert.IsNotNull(held);
            Assert.IsNull(await RaidLock.Take(storage.Clips, raid.RowKey, default));
            await new Rebuild(storage, NullLogger<Rebuild>.Instance).Process(raid.RowKey, 1, default);
        }
        Assert.AreEqual(UploadState.Checking, (await storage.Uploads.GetEntityAsync<UploadEntity>(raid.RowKey, upload.RowKey)).Value.State);
        // Queued again, out of sight for a while.
        Assert.IsFalse(await Queued(storage, raid.RowKey));
        Assert.AreEqual(1, (await storage.Queue.GetPropertiesAsync()).Value.ApproximateMessagesCount);
        await using var again = await RaidLock.Take(storage.Clips, raid.RowKey, default);
        Assert.IsNotNull(again);
    }

    [TestMethod]
    public async Task AReplacedOrRepeatedlyFailingUploadIsRejectedAndTheRestStillMerge()
    {
        var storage = await Azurite();
        var raid = await NewRaid(storage);
        var (aria, borin) = RaidZips();
        var replaced = await Send(storage, raid, aria);
        // The upload link is still valid after confirming; whatever is put there later is refused unread.
        await storage.Clips.GetBlobClient(Storage.Incoming(raid.RowKey, replaced.RowKey)).UploadAsync(borin, overwrite: true);
        var crashing = await Send(storage, raid, aria, attempts: Rebuild.MaxAttempts);
        var good = await Send(storage, raid, borin);

        await new Rebuild(storage, NullLogger<Rebuild>.Instance).Process(raid.RowKey, 1, default);

        var uploads = (await storage.UploadsOf(raid.RowKey, default)).ToDictionary(u => u.RowKey);
        Assert.AreEqual((UploadState.Rejected, "The upload changed after it was sent. Send it again."),
            (uploads[replaced.RowKey].State, uploads[replaced.RowKey].Message));
        Assert.AreEqual(UploadState.Rejected, uploads[crashing.RowKey].State);
        Assert.AreEqual((UploadState.Ready, 1), (uploads[good.RowKey].State, uploads[good.RowKey].Attempts));
        Assert.AreEqual(Builder.Signature([good.RowKey], new BuildSettings(null, null, null)),
            (await storage.Raid(raid.RowKey, default))!.BuiltSignature);
    }

    // A merged raid's clock gets the time zone its senders' browsers gave (RaidTimeZone), for the list, the raid and matches.
    [TestMethod]
    public async Task AMergedRaidKnowsItsClocksTimeZoneFromItsSenders()
    {
        var storage = await Azurite();
        var raid = await NewRaid(storage);
        var (aria, borin) = RaidZips();
        await Send(storage, raid, aria, utcOffset: -300);
        await Send(storage, raid, borin);

        await new Rebuild(storage, NullLogger<Rebuild>.Instance).Process(raid.RowKey, 1, default);

        var after = (await storage.Raid(raid.RowKey, default))!;
        Assert.AreEqual("-300", after.BuiltUtcOffset);
        Assert.AreEqual(-300, RaidState.Item(after).UtcOffset);
        Assert.AreEqual(-300, RaidState.View(after, await storage.UploadsOf(raid.RowKey, default), false, storage).Results!.UtcOffset);
    }

    [TestMethod]
    public async Task AMergeThatKeepsStoppingEndsUpFailedInsteadOfRetryingForever()
    {
        var storage = await Azurite();
        var raid = await NewRaid(storage);
        var upload = await Send(storage, raid, RaidZips().Aria);

        await new Rebuild(storage, NullLogger<Rebuild>.Instance).Process(raid.RowKey, Rebuild.MaxAttempts + 1, default);

        var after = (await storage.Raid(raid.RowKey, default))!;
        var uploads = await storage.UploadsOf(raid.RowKey, default);
        Assert.AreEqual(UploadState.Ready, uploads.Single().State);
        Assert.AreEqual(("failed", RaidState.Signature(after, uploads)), (RaidState.Status(after, uploads).Status, after.FailedSignature));
        Assert.AreEqual(0, (await Results(storage, raid.RowKey)).Count);
    }

    private static HttpRequest Request(string? editToken = null, string? code = null, string body = "")
    {
        var context = new DefaultHttpContext();
        context.Request.Headers["X-Forwarded-For"] = $"10.{Random.Shared.Next(256)}.{Random.Shared.Next(256)}.{Random.Shared.Next(1, 255)}";
        if (editToken != null) context.Request.Headers["X-Edit-Token"] = editToken;
        if (code != null) context.Request.Headers["X-Create-Code"] = code;
        context.Request.Body = new MemoryStream(System.Text.Encoding.UTF8.GetBytes(body));
        context.Request.ContentLength = context.Request.Body.Length;
        return context.Request;
    }

    private static RaidApi Api(Storage storage, string? codeHash) => new(storage, new Limiter(storage),
        new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["RaidCreateCodeHash"] = codeHash }).Build(),
        NullLogger<RaidApi>.Instance);

    private static int Status(IActionResult result) => result switch
    {
        ContentResult content => content.StatusCode ?? 200,
        IStatusCodeActionResult coded => coded.StatusCode ?? 200,
        _ => 0
    };

    [TestMethod]
    public async Task StartingARaidTakesTheGuildCode()
    {
        var storage = await Azurite();
        const string body = """{"title":"Hate","listed":false}""";
        Assert.AreEqual(503, Status(await Api(storage, null).Create(Request(code: "anything", body: body), default)));
        var api = Api(storage, Tokens.Hash("Hate on Thursdays"));
        Assert.AreEqual(403, Status(await api.Create(Request(body: body), default)));
        Assert.AreEqual(403, Status(await api.Create(Request(code: "Hate on Fridays", body: body), default)));
        var made = await api.Create(Request(code: "Hate on Thursdays", body: body), default);
        Assert.AreEqual(201, Status(made));
        var id = JsonDocument.Parse(((ContentResult)made).Content!).RootElement.GetProperty("id").GetString()!;
        Assert.IsNotNull(await storage.Raid(id, default));
    }

    [TestMethod]
    public async Task DeletingARaidTakesItsEditLinkAndRemovesEverything()
    {
        var storage = await Azurite();
        var editToken = Tokens.NewEditToken();
        var raid = new RaidEntity { RowKey = Tokens.NewId(), Title = "Hate", EditHash = Tokens.Hash(editToken), Created = DateTimeOffset.UtcNow };
        await storage.Raids.AddEntityAsync(raid);
        var (aria, borin) = RaidZips();
        await Send(storage, raid, aria);
        await new Rebuild(storage, NullLogger<Rebuild>.Instance).Process(raid.RowKey, 1, default);
        var waiting = await Send(storage, raid, borin);
        Assert.AreEqual(201, Status(await Api(storage, null).AddDump(Request(body: DumpBody()), raid.RowKey, default)));
        Assert.IsTrue((await Results(storage, raid.RowKey)).Count > 0);

        var api = Api(storage, null);
        Assert.AreEqual(403, Status(await api.Delete(Request(Tokens.NewEditToken()), raid.RowKey, default)));
        Assert.IsNotNull(await storage.Raid(raid.RowKey, default));
        Assert.AreEqual(204, Status(await api.Delete(Request(editToken), raid.RowKey, default)));

        Assert.IsNull(await storage.Raid(raid.RowKey, default));
        Assert.AreEqual(0, (await storage.UploadsOf(raid.RowKey, default)).Count);
        Assert.AreEqual(0, (await Results(storage, raid.RowKey)).Count);
        Assert.AreEqual(0, (await Blobs(storage, raid.RowKey)).Count);
        Assert.AreEqual(404, Status(await api.Get(Request(), raid.RowKey, default)));
        Assert.AreEqual(404, Status(await api.Delete(Request(editToken), raid.RowKey, default)));
    }

    // Merge again (POST raids/{id}/rebuild) merges the same clips once more, as the server is now, into a new results folder
    // (the old one is cached for good, so it's never rewritten); only the raid's creator can ask.
    [TestMethod]
    public async Task MergeAgainMergesTheSameClipsAgainIntoNewResults()
    {
        var storage = await Azurite();
        var editToken = Tokens.NewEditToken();
        var raid = new RaidEntity { RowKey = Tokens.NewId(), Title = "Hate", EditHash = Tokens.Hash(editToken), Created = DateTimeOffset.UtcNow };
        await storage.Raids.AddEntityAsync(raid);
        var (aria, _) = RaidZips();
        await Send(storage, raid, aria);
        var job = new Rebuild(storage, NullLogger<Rebuild>.Instance);
        await job.Process(raid.RowKey, 1, default);
        await storage.Queue.ClearMessagesAsync();
        var before = (await storage.Raid(raid.RowKey, default))!.BuiltSignature!;
        Assert.IsFalse(string.IsNullOrEmpty(before));
        var api = Api(storage, null);

        Assert.AreEqual(403, Status(await api.Rebuild(Request(Tokens.NewEditToken()), raid.RowKey, default)));
        Assert.IsFalse(await Queued(storage, raid.RowKey));
        var asked = await api.Rebuild(Request(editToken), raid.RowKey, default);
        Assert.AreEqual(202, Status(asked));
        using (var view = JsonDocument.Parse(((ContentResult)asked).Content!))
            Assert.AreEqual("queued", view.RootElement.GetProperty("status").GetString());
        Assert.IsTrue(await Queued(storage, raid.RowKey));

        await job.Process(raid.RowKey, 1, default);
        var after = (await storage.Raid(raid.RowKey, default))!;
        var uploads = await storage.UploadsOf(raid.RowKey, default);
        Assert.AreNotEqual(before, after.BuiltSignature);
        Assert.AreEqual(("ready", RaidState.Signature(after, uploads)), (RaidState.Status(after, uploads).Status, after.BuiltSignature));
        var results = await Results(storage, raid.RowKey);
        Assert.IsTrue(results.Count > 0);
        Assert.IsTrue(results.All(n => n.StartsWith($"{raid.RowKey}/{after.BuiltSignature}/", StringComparison.Ordinal)));
    }

    private static async Task<List<string>> Blobs(Storage storage, string raid)
    {
        var names = new List<string>();
        foreach (var prefix in new[] { $"incoming/{raid}/", $"clean/{raid}/", $"dumps/{raid}/" })
            await foreach (var blob in storage.Clips.GetBlobsAsync(new GetBlobsOptions { Prefix = prefix })) names.Add(blob.Name);
        return names;
    }

    // A raid dump of the test raid (Aria and Borin in group 1), named as the game names it.
    private static string DumpBody(string fileName = "RaidRoster_teek-20261227-190200.txt", string? text = null) =>
        JsonSerializer.Serialize(new
        {
            fileName, source = "name",
            text = text ?? "1\tAria\t125\tCleric\tGroup Leader\t\t\tYes\t\r\n1\tBorin\t125\tWarrior\tRaid Leader\t\t\tYes\t\r\n"
        });

    private static async Task<int> DumpBlobs(Storage storage, string raid) =>
        (await Blobs(storage, raid)).Count(b => b.StartsWith("dumps/", StringComparison.Ordinal));

    // Anyone may add a raid dump (POST raids/{id}/dumps): only its rows are kept, one that can't be the raid's is refused,
    // and adding or removing one merges the raid again with its groups. Only the raid's creator removes one.
    [TestMethod]
    public async Task ARaidDumpKeepsOnlyItsRowsMergesTheRaidAgainAndOnlyItsCreatorRemovesIt()
    {
        var storage = await Azurite();
        var editToken = Tokens.NewEditToken();
        var raid = new RaidEntity { RowKey = Tokens.NewId(), Title = "Hate", EditHash = Tokens.Hash(editToken), Created = DateTimeOffset.UtcNow };
        await storage.Raids.AddEntityAsync(raid);
        var (aria, borin) = RaidZips();
        await Send(storage, raid, aria);
        await Send(storage, raid, borin);
        var job = new Rebuild(storage, NullLogger<Rebuild>.Instance);
        await job.Process(raid.RowKey, 1, default);
        await storage.Queue.ClearMessagesAsync();
        var api = Api(storage, null);

        // Not a raid dump, another server's, made two days later, or far too big: refused, and nothing kept.
        foreach (var refused in new[]
                 {
                     DumpBody(text: "1\tAria\t125\tCleric\t\t\t\tYes\tsecret"), DumpBody("RaidRoster_other-20261227-190200.txt"),
                     DumpBody("RaidRoster_teek-20261229-190200.txt"), DumpBody(text: new string('x', 40 * 1024)),
                     DumpBody("renamed.txt")
                 })
            Assert.AreEqual(400, Status(await api.AddDump(Request(body: refused), raid.RowKey, default)), refused[..60]);
        Assert.AreEqual(0, await DumpBlobs(storage, raid.RowKey));
        Assert.IsFalse(await Queued(storage, raid.RowKey));

        var added = await api.AddDump(Request(body: DumpBody()), raid.RowKey, default);
        Assert.AreEqual(201, Status(added));
        using (var view = JsonDocument.Parse(((ContentResult)added).Content!))
        {
            var dump = view.RootElement.GetProperty("dumps").EnumerateArray().Single();
            Assert.AreEqual(("RaidRoster_teek-20261227-190200.txt", "2026-12-27 19:02:00", "name", 2, 1),
                (dump.GetProperty("fileName").GetString(), dump.GetProperty("made").GetString(), dump.GetProperty("source").GetString(),
                    dump.GetProperty("raiders").GetInt32(), dump.GetProperty("groups").GetInt32()));
        }
        var id = RaidState.Dumps((await storage.Raid(raid.RowKey, default))!).Single().Id;
        var stored = (await storage.Clips.GetBlobClient(Storage.Dump(raid.RowKey, id)).DownloadContentAsync()).Value.Content;
        var rows = JsonSerializer.Deserialize(stored.ToMemory().Span, SupportJson.Default.RaidDump)!.Rows;
        CollectionAssert.AreEqual(new RaidDumpRow[] { new(1, "Aria", 125, "Cleric", "Group Leader"), new(1, "Borin", 125, "Warrior", "Raid Leader") }, rows);
        Assert.IsTrue(await Queued(storage, raid.RowKey));
        // The same dump again changes nothing.
        Assert.AreEqual(200, Status(await api.AddDump(Request(body: DumpBody()), raid.RowKey, default)));
        Assert.AreEqual(1, RaidState.Dumps((await storage.Raid(raid.RowKey, default))!).Length);

        // The merge places it on the raid's clock and takes the raid's groups from it.
        await job.Process(raid.RowKey, 1, default);
        var after = (await storage.Raid(raid.RowKey, default))!;
        Assert.AreEqual(("ready", RaidState.Signature(after, await storage.UploadsOf(raid.RowKey, default))),
            (RaidState.Status(after, await storage.UploadsOf(raid.RowKey, default)).Status, after.BuiltSignature));
        var support = (await storage.Results.GetBlobClient($"{raid.RowKey}/{after.BuiltSignature}/{Builder.SupportFile}")
            .DownloadContentAsync()).Value.Content.ToString();
        using (var overview = JsonDocument.Parse(support))
        {
            var placed = overview.RootElement.GetProperty("dumps").EnumerateArray().Single();
            Assert.AreEqual((id, 2), (placed.GetProperty("id").GetString(), placed.GetProperty("matched").GetInt32()));
            Assert.IsFalse(placed.TryGetProperty("problem", out _));
            Assert.AreEqual("Warrior", overview.RootElement.GetProperty("classes").GetProperty("Borin").GetString());
            // From the dump on, both are in group 1 as it says (before it, that's taken as an estimate).
            var stints = overview.RootElement.GetProperty("stints").EnumerateArray()
                .Select(s => (Name: s[0].GetInt32(), Group: s[1].GetInt32(), Source: s[4].GetInt32())).ToArray();
            Assert.IsTrue(stints.All(s => s.Group == 1));
            Assert.AreEqual(2, stints.Where(s => s.Source == 0).Select(s => s.Name).Distinct().Count());
        }
        // classes.json takes their classes from it too, for loot.html.
        var classes = (await storage.Results.GetBlobClient($"{raid.RowKey}/{after.BuiltSignature}/{Builder.ClassesFile}")
            .DownloadContentAsync()).Value.Content.ToString();
        using (var told = JsonDocument.Parse(classes))
        {
            var raiders = told.RootElement.GetProperty("raiders");
            Assert.AreEqual(("WAR", "dump", "CLR"), (raiders.GetProperty("Borin").GetProperty("code").GetString(),
                raiders.GetProperty("Borin").GetProperty("source").GetString(), raiders.GetProperty("Aria").GetProperty("code").GetString()));
        }

        // Removing it takes the raid's edit link.
        await storage.Queue.ClearMessagesAsync();
        Assert.AreEqual(403, Status(await api.RemoveDump(Request(), raid.RowKey, id, default)));
        Assert.AreEqual(403, Status(await api.RemoveDump(Request(Tokens.NewEditToken()), raid.RowKey, id, default)));
        Assert.AreEqual(1, await DumpBlobs(storage, raid.RowKey));
        var removed = await api.RemoveDump(Request(editToken), raid.RowKey, id, default);
        Assert.AreEqual(200, Status(removed));
        using (var view = JsonDocument.Parse(((ContentResult)removed).Content!))
            Assert.AreEqual(0, view.RootElement.GetProperty("dumps").GetArrayLength());
        Assert.AreEqual(0, await DumpBlobs(storage, raid.RowKey));
        Assert.IsTrue(await Queued(storage, raid.RowKey));
        Assert.AreEqual(200, Status(await api.RemoveDump(Request(editToken), raid.RowKey, id, default)));
        Assert.AreEqual(404, Status(await api.RemoveDump(Request(editToken), raid.RowKey, "not-an-id", default)));

        // A raid holding as many as it takes refuses another.
        after = (await storage.Raid(raid.RowKey, default))!;
        after.Dumps = JsonSerializer.Serialize(Enumerable.Range(0, RaidApi.MaxDumps)
            .Select(_ => new DumpView(Tokens.NewId(), null, "2026-12-27 19:00:00", "asked", null, 2, 1, "")).ToArray(),
            new JsonSerializerOptions(JsonSerializerDefaults.Web));
        await storage.Raids.UpdateEntityAsync(after, Azure.ETag.All, Azure.Data.Tables.TableUpdateMode.Replace);
        Assert.AreEqual(400, Status(await api.AddDump(Request(body: DumpBody()), raid.RowKey, default)));
        Assert.AreEqual(0, await DumpBlobs(storage, raid.RowKey));
        Assert.AreEqual(404, Status(await api.AddDump(Request(body: DumpBody()), Tokens.NewId(), default)));
    }

    [TestMethod]
    public async Task AMergeFinishingAfterItsRaidWasDeletedLeavesNothingBehind()
    {
        var storage = await Azurite();
        var raid = await NewRaid(storage);
        var (aria, borin) = RaidZips();
        await Send(storage, raid, aria);
        await Send(storage, raid, borin);
        var job = new Rebuild(storage, NullLogger<Rebuild>.Instance);
        // The raid's rows go while the job is merging (its blobs were deleted earlier, before the job wrote its own).
        job.BeforeCommit = async () =>
        {
            await storage.Raids.DeleteEntityAsync(RaidEntity.Partition, raid.RowKey);
            foreach (var upload in await storage.UploadsOf(raid.RowKey, default))
                await storage.Uploads.DeleteEntityAsync(raid.RowKey, upload.RowKey);
        };

        await job.Process(raid.RowKey, 1, default);

        Assert.AreEqual(0, (await Results(storage, raid.RowKey)).Count);
        Assert.AreEqual(0, (await Blobs(storage, raid.RowKey)).Count);
        Assert.IsFalse(await Queued(storage, raid.RowKey));
    }
}
