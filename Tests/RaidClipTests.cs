using System.Globalization;
using System.IO.Compression;

namespace Forge.Tests;

[TestClass]
public sealed class RaidClipTests
{
    private readonly string folder = Directory.CreateTempSubdirectory("forge-clip-").FullName;
    private static readonly DateTime Start = new(2026, 12, 27, 19, 0, 0);

    [TestCleanup]
    public void Clean() => Directory.Delete(folder, true);

    private static string Line(int seconds, string action) =>
        Start.AddSeconds(seconds).ToString("[ddd MMM dd HH:mm:ss yyyy] ", CultureInfo.InvariantCulture) + action;

    [TestMethod]
    public void ClipKeepsRaidCombatVerbatimAndLeavesEveryKindOfChatBehind()
    {
        string[] kept =
        [
            Line(-3600, "You have entered Plane of Hate."),
            Line(-5, "Bob invites you to join a raid.  Would you like to join?  If you have a mercenary, it will automatically be suspended."),
            Line(0, "You have joined the raid."),
            Line(2, "You hit a giant for 505 points of damage. (Critical)"),
            Line(3, "Bob hits a giant for 77 points of damage."),
            Line(4, "Cleric begins casting Complete Heal."),
            Line(5, "Cleric healed you for 9000 hit points by Complete Heal."),
            Line(6, "LOADING, PLEASE WAIT..."),
            Line(7, "Fennix says, 'My leader is Aria.'"),
            Line(8, "A giant has been awakened by Bob."),
            Line(8, "Your Mesmerize spell has worn off of a giant."),
            Line(9, "You have entered Plane of Fear."),
            Line(10, "Returning to Bind Location. Please wait..."),
            Line(11, "You have been removed from the group."),
            Line(12, "You are now the leader of your group."),
            Line(13, "A hired Pyrilen has joined the group."),
            Line(14, "Outputfile Complete: RaidRoster_teek-20261227-190014.txt"),
            Line(299, "A fiery chest has been defeated by a group of hardy adventurers! Please join us in congratulating Bob " +
                "along with everyone else who participated in this achievement!"),
            Line(300, "Bob rolled a 812 on Ring of the Bat."),
            Line(301, "Bob won the need roll on 1 item(s): Ring of the Bat with a roll of 812."),
            Line(302, "--You have looted a Ring of the Bat from an ornate chest .--"),
            Line(303, "A Brass Key was given to Bob."),
            Line(304, "**A Magic Die is rolled by Bob. It could have been any number from 0 to 100, but this time it turned up a 7."),
            Line(305, "You have been assigned the task 'Tick Tock'."),
            Line(306, "You have received a replay timer for 'Tick Tock': 0d:5h:0m:0s remaining."),
            Line(307, "As Miragul loses interest in you, the scene before you fades."),
            Line(308, "The Queen grows bored. You have failed."),
            Line(600, "You were removed from the raid.")
        ];
        string[] dropped =
        [
            Line(-1200, "You hit a rat for 1 points of damage."),
            Line(1, "Bob tells you, 'secret one'"),
            Line(1, "Bob has been removed from your shared task, 'Tick Tock'."),
            Line(1, "Bob tells the raid,  'As Miragul loses interest in you, the scene before you fades.'"),
            Line(1, "Bob tells the group, 'The Queen grows bored. You have failed.'"),
            Line(1, "Bob has asked you to join the shared task 'secret fifteen'.        Would you like to join?"),
            Line(1, "Bob tells the raid,  'You hit a giant for 505 points of damage.'"),
            Line(1, "Bob tells the group, 'You have joined the raid.'"),
            Line(1, "Outputfile Complete: Aria_teek-Inventory.txt"),
            Line(1, "Candlefolk Mender has joined the group."),
            Line(1, ":~ Bob Outputfile Complete: RaidRoster_teek-20261227-190014.txt"),
            Line(1, "Bob tells the raid,  'A giant has been awakened by Bob.'"),
            Line(1, "You say, 'secret two'"),
            Line(1, "Bob tells General:1, 'secret three'"),
            Line(1, "Bob says out of character, 'secret four'"),
            Line(1, "Bob tells the guild, 'secret five'"),
            Line(1, "You told Bob, 'secret six'"),
            Line(1, "Bob auctions, 'WTS secret seven'"),
            Line(1, "Bob says, 'My leader is Aria, secret eight'"),
            // The game marks /em text with a leading ":" (":~ " since November 2026), so an emote never passes.
            Line(1, ":~ Bob secret nine says, 'My leader is Aria.'"),
            Line(1, ":Bob secret ten died."),
            Line(1, ":~ Bob invites you to join a raid. Would you like to join? secret eleven"),
            Line(1, "Your faction standing with Secret Society got better."),
            Line(1, "Bob tells the raid, 'Al rolled a 5 on secret twelve.'"),
            Line(1, ":~ Bob secret thirteen has been defeated by a group of hardy adventurers! Please join us in congratulating " +
                "Bob along with everyone else who participated in this achievement!"),
            Line(1, "GUILD MOTD: Bob - secret fourteen has been defeated by a group of hardy adventurers! Please join us in " +
                "congratulating Bob along with everyone else who participated in this achievement!"),
            Line(2000, "You hit a giant for 999 points of damage.")
        ];
        var path = Path.Combine(folder, "eqlog_Aria_teek.txt");
        File.WriteAllLines(path, kept.Concat(dropped).OrderBy(line => line[..26]));
        var source = LogReader.Discover([path]).Single();

        var clip = RaidClip.Write(source, Start, Start.AddSeconds(600), folder);

        Assert.AreEqual(Path.Combine(folder, "eqlog_Aria_teek_raid_2026-12-27_1900.zip"), clip.Path);
        Assert.AreEqual(kept.Length - 1, clip.Kept);
        using (var zip = ZipFile.OpenRead(clip.Path))
        {
            var entry = zip.Entries.Single();
            using var reader = new StreamReader(entry.Open());
            // A raw log keeps the spells that did not take hold, so the clip says it does.
            CollectionAssert.AreEqual(new[] { RaidClip.Header }.Concat(kept).ToArray(),
                reader.ReadToEnd().Split("\r\n", StringSplitOptions.RemoveEmptyEntries));
        }
        // The archive is recognized by name and its raid is found again.
        var shared = LogReader.Discover([clip.Path]).Single();
        Assert.AreEqual(("Aria", "teek"), (shared.Character, shared.Server));
        var session = SessionFinder.Find(shared).Single();
        Assert.IsTrue(session.Joined && session.Left);
        Assert.AreEqual(Start, session.Start);

        var again = RaidClip.Write(source, Start, Start.AddSeconds(600), folder);
        Assert.AreEqual(Path.Combine(folder, "eqlog_Aria_teek_raid_2026-12-27_1900 (2).zip"), again.Path);
        Assert.AreEqual(2, Directory.EnumerateFiles(folder, "*.zip").Count());
    }

    [TestMethod]
    public void APetsReportToItsOwnerIsKeptOnlyWhenThatPetFoughtThatMob()
    {
        string[] kept =
        [
            Line(0, "You have joined the raid."),
            Line(2, "Fennix told you, 'Attacking a giant Master.'"),
            Line(3, "Fennix hits a giant for 40 points of damage."),
            Line(5, "Aria`s warder told you, 'Attacking a gnoll Master.'"),
            Line(6, "A gnoll tries to hit Aria`s warder, but misses!")
        ];
        string[] dropped =
        [
            Line(4, "Fennix told you, 'Attacking a secret Master.'"),
            Line(4, "Orlen told you, 'Attacking a giant Master.'"),
            Line(4, "Bob tells you, 'Attacking a giant Master.'"),
            Line(4, "Fennix told you, 'Attacking a giant Master. secret'")
        ];
        var path = Path.Combine(folder, "eqlog_Aria_teek.txt");
        File.WriteAllLines(path, kept.Concat(dropped).OrderBy(line => line[..26]));

        var part = RaidClip.Collect(LogReader.Discover([path]).Single(), Start, Start.AddMinutes(1));

        CollectionAssert.AreEqual(new[] { RaidClip.Header }.Concat(kept).ToArray(),
            LogReader.LegacyEncoding.GetString(part.Text).Split("\r\n", StringSplitOptions.RemoveEmptyEntries));
        // The server's filter keeps the clip as it is.
        var clip = RaidClip.Save([part], folder);
        var shared = LogReader.Discover([clip.Path]).Single();
        Assert.AreEqual(kept.Length, RaidClip.Filter(shared, "a.txt").Kept);
        // The report names the pet's owner, though only the owner's log has it.
        var raid = Raid.Build([shared], "Aria", Start, Start.AddMinutes(1));
        Assert.AreEqual("Aria`s warder Aria 1, Fennix Aria 1", string.Join(", ", raid.PetOwners.Select(p => $"{p.Pet} {p.Owner} {p.Reports}")));
    }

    [TestMethod]
    public void BoxedCharactersShareOneArchiveWithAFilePerCharacter()
    {
        LogSource Log(string name, params string[] lines)
        {
            var path = Path.Combine(folder, $"eqlog_{name}_teek.txt");
            File.WriteAllLines(path, lines);
            return LogReader.Discover([path]).Single();
        }
        var aria = Log("Aria", Line(-300, "You hit a rat for 1 points of damage."), Line(0, "You have joined the raid."),
            Line(5, "You hit a giant for 505 points of damage."));
        var borin = Log("Borin", Line(5, "Aria hits a giant for 505 points of damage."), Line(6, "You slash a giant for 33 points of damage."));
        var parts = new[] { RaidClip.Collect(aria, Start, Start.AddMinutes(1)), RaidClip.Collect(borin, Start, Start.AddMinutes(1)) };
        // The lead-in rat is kept for context but is not combat during the raid.
        Assert.AreEqual((3, 1, 2), (parts[0].Kept, parts[0].Combat, parts[1].Combat));

        var clip = RaidClip.Save(parts, folder);

        Assert.AreEqual("eqlog_Aria+Borin_teek_raid_2026-12-27_1900.zip", Path.GetFileName(clip.Path));
        var shared = LogReader.Discover([clip.Path]);
        CollectionAssert.AreEqual(new[] { ("Aria", "teek"), ("Borin", "teek") }, shared.Select(s => (s.Character, s.Server)).ToArray());
        Assert.AreEqual(2, Raid.Build(shared, "Aria", Start, Start.AddMinutes(1)).Observers);
    }

    [TestMethod]
    public void TheSamePartsAlwaysGiveTheSameArchive()
    {
        var path = Path.Combine(folder, "eqlog_Aria_teek.txt");
        File.WriteAllLines(path, [Line(0, "You have joined the raid."), Line(38, "You hit a giant for 505 points of damage.")]);
        var part = RaidClip.Collect(LogReader.Discover([path]).Single(), Start, Start.AddMinutes(1));

        var first = RaidClip.Save([part], folder);
        var second = RaidClip.Save([part], folder);

        CollectionAssert.AreEqual(File.ReadAllBytes(first.Path), File.ReadAllBytes(second.Path));
        using var zip = ZipFile.OpenRead(first.Path);
        var entry = zip.Entries.Single();
        Assert.AreEqual((Start.AddSeconds(38), 0), (entry.LastWriteTime.DateTime, entry.ExternalAttributes));
    }

    [TestMethod]
    public void EmptyWindowWritesNothing()
    {
        var path = Path.Combine(folder, "eqlog_Aria_teek.txt");
        File.WriteAllLines(path, [Line(0, "Bob tells you, 'hi'")]);
        var source = LogReader.Discover([path]).Single();
        Assert.ThrowsExactly<InvalidDataException>(() => RaidClip.Write(source, Start, Start.AddMinutes(1), folder));
        Assert.AreEqual(1, Directory.EnumerateFiles(folder).Count());
    }

    [TestMethod]
    public void ABudgetLimitsWhatFilteringReadsAndKeepsAndChangesNothingElse()
    {
        var path = Path.Combine(folder, "eqlog_Aria_teek.txt");
        var chat = Enumerable.Range(0, 2000).Select(i => Line(i, "Bob tells you, 'a long and boring story'")).ToList();
        var combat = Enumerable.Range(0, 2000).Select(i => Line(i, $"You hit a giant for {i} points of damage.")).ToList();
        File.WriteAllLines(path, [.. chat, .. combat]);
        var source = LogReader.Discover([path]).Single();
        var size = new FileInfo(path).Length;

        var plain = RaidClip.Filter(source, "a.txt");
        var kept = RaidClip.Header.Length + 2 + combat.Sum(l => l.Length + 2);
        var exact = RaidClip.Filter(source, "a.txt", default, new ClipBudget(size, kept));
        CollectionAssert.AreEqual(File.ReadAllBytes(RaidClip.Save([plain], Path.Combine(folder, "plain")).Path),
            File.ReadAllBytes(RaidClip.Save([exact], Path.Combine(folder, "exact")).Path));

        // Reading counts even when nothing is kept, and kept lines count against their own limit.
        Assert.ThrowsExactly<ClipTooLargeException>(() => RaidClip.Filter(source, "a.txt", default, new ClipBudget(size / 3, size)));
        Assert.ThrowsExactly<ClipTooLargeException>(() =>
            RaidClip.Filter(source, "a.txt", default, new ClipBudget(size, kept - 1)));
        // One budget covers every log of an upload.
        var shared = new ClipBudget(size * 3 / 2, size);
        RaidClip.Filter(source, "a.txt", default, shared);
        Assert.ThrowsExactly<ClipTooLargeException>(() => RaidClip.Filter(source, "b.txt", default, shared));
    }
}
