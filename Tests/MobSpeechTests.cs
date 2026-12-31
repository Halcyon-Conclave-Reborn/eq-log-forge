using System.Globalization;
using System.IO.Compression;

namespace Forge.Tests;

[TestClass]
public sealed class MobSpeechTests
{
    private readonly string folder = Directory.CreateTempSubdirectory("forge-speech-").FullName;
    private static readonly DateTime Start = new(2026, 12, 27, 19, 0, 0);

    [TestCleanup]
    public void Clean() => Directory.Delete(folder, true);

    private static string Line(int seconds, string action) =>
        Start.AddSeconds(seconds).ToString("[ddd MMM dd HH:mm:ss yyyy] ", CultureInfo.InvariantCulture) + action;

    private LogSource Log(string name, params string[] lines)
    {
        var path = Path.Combine(folder, $"eqlog_{name}_teek.txt");
        File.WriteAllLines(path, lines);
        return LogReader.Discover([path]).Single();
    }

    private static readonly string[] Kept =
    [
        "Vorak says, 'You will not evade me, Brakk!'",
        "A goblin warder shouts, 'Intruders!'",
        "Vorak shows its fangs as it leaps to the attack!",
        "Innoruuk says, 'Kneel before me.'"
    ];

    private LogSource Raid(string owner) => Log(owner,
        Line(0, "You have joined the raid."),
        Line(1, "Brakk has joined the raid."),
        Line(1, "Sorna has joined the raid."),
        // Only a monster rends, so Vorak is surely one.
        Line(2, "Vorak rends Brakk for 100 points of damage."),
        Line(3, "You slash Vorak for 50 points of damage."),
        Line(4, Kept[0]),
        // Brakk is charmed and fights the raid, then speaks.
        Line(5, "Brakk hits Sorna for 300 points of damage."),
        Line(6, "Brakk says, 'secret brakk'"),
        // Tilda is never seen joining, but a raider heals her while she is charmed.
        Line(7, "Sorna healed Tilda for 500 hit points."),
        Line(8, "Tilda hits Sorna for 100 points of damage."),
        Line(9, "Tilda shouts, 'secret tilda'"),
        // A raider whose name matches no mob, and a stranger.
        Line(10, "Sorna says, 'secret sorna'"),
        Line(11, "Quill says, 'secret quill'"),
        Line(12, "Quill tells you, 'secret tell'"),
        Line(13, "Sorna the Brave says, 'secret crafted'"),
        Line(14, Kept[1]),
        Line(15, Kept[2]),
        // A spell's message lands on raiders too, so it is no emote.
        Line(16, "Vorak quivers as a bolt of energy surges through them."),
        Line(17, "Sorna quivers as a bolt of energy surges through them."),
        Line(18, ":~ Sorna secret emote."),
        Line(19, "Vorak has been slain by Brakk!"),
        // A boss mauls a raider and speaks; a quest NPC that never fights, or a name that is also a raider's, never does.
        Line(20, "Innoruuk mauls Sorna for 100 points of damage."),
        Line(20, Kept[3]),
        Line(20, "Mortimer says, 'secret mortimer'"),
        Line(21, "Lodizal has joined the raid."),
        Line(22, "Lodizal says, 'secret lodizal'"));

    private List<string> Speech(params string[] lines)
    {
        var log = Log("Aria", [.. lines.Select((line, i) => Line(i, line))]);
        return [.. LogReader.Read(log, Start, Start.AddMinutes(1), default).Events.Where(e => e.Kind == EventKind.Speech).Select(e => e.Text)];
    }

    [TestMethod]
    public void AOneWordNameThatFightsTheRaidIsAMob()
    {
        // A boss that only hits raiders is a mob.
        CollectionAssert.AreEqual(new[] { "Anagorn says, 'You will not evade me, Sorna!'" }, Speech(
            "Sorna has joined the raid.",
            "Anagorn hits Sorna for 900 points of damage.",
            "Anagorn says, 'You will not evade me, Sorna!'"));
        // A raider in the raid stays a player while charmed.
        CollectionAssert.AreEqual(Array.Empty<string>(), Speech(
            "Brakk has joined the raid.",
            "Brakk hits YOU for 300 points of damage.",
            "Brakk says, 'secret three'"));
        // Looting a corpse names the looter, not the mob, and a nuke's few-point "heal" on the mob proves nothing.
        var log = Log("Aria",
            Start.AddHours(-3).ToString("[ddd MMM dd HH:mm:ss yyyy] ", CultureInfo.InvariantCulture) + "--Sorna has looted a Thorn from Thornbustle's corpse.--",
            Line(0, "Sorna healed Thornbustle for 3 hit points by Kron's Maelstrom."),
            Line(1, "Sorna hits Thornbustle for 300 points of damage."),
            Line(2, "Thornbustle says, 'Grow, my children.'"));
        CollectionAssert.AreEqual(new[] { "Thornbustle says, 'Grow, my children.'" },
            LogReader.Read(log, Start, Start.AddMinutes(1), default).Events.Where(e => e.Kind == EventKind.Speech).Select(e => e.Text).ToList());
    }

    [TestMethod]
    public void ACharmedRaiderTheLogNeverShowsAsAPlayerSpeaksAsAMob()
    {
        // The accepted gap: nothing in this file shows Raven as a player, and she fights the owner like a mob.
        CollectionAssert.AreEqual(new[] { "Raven says, 'omw'" }, Speech(
            "Anagorn hits YOU for 900 points of damage.",
            "Raven hits YOU for 300 points of damage.",
            "Raven says, 'omw'"));
        // Tells and chat channels never are, whoever sends them.
        CollectionAssert.AreEqual(Array.Empty<string>(), Speech(
            "Raven hits YOU for 300 points of damage.",
            "Raven tells you, 'secret tell'",
            "Raven tells the raid,  'secret raid'"));
    }
    [TestMethod]
    public void APlayerAnywhereInTheLogIsNoMob()
    {
        // The file shows each as a player hours before the window or after it, or in a tell the owner sent.
        var log = Log("Aria",
            Start.AddHours(-3).ToString("[ddd MMM dd HH:mm:ss yyyy] ", CultureInfo.InvariantCulture) + "Raven has joined the raid.",
            Start.AddHours(-2).ToString("[ddd MMM dd HH:mm:ss yyyy] ", CultureInfo.InvariantCulture) + "Luna tells the raid,  'inc'",
            Line(0, "You have joined the raid."),
            Line(1, "Sorna has joined the raid."),
            Line(2, "Raven says, 'secret raven'"),
            Line(3, "Raven shouts, 'secret omw, brb dog'"),
            // Charmed, both fight the raid and speak.
            Line(4, "Raven hits Sorna for 300 points of damage."),
            Line(5, "You hit Raven for 100 points of damage."),
            Line(6, "Raven says, 'secret charmed'"),
            Line(7, "Luna hits YOU for 300 points of damage."),
            Line(8, "Luna says, 'secret luna'"),
            Line(9, "Jinx hits Sorna for 300 points of damage."),
            Line(10, "Jinx says, 'secret jinx'"),
            Line(11, "Innoruuk gores Sorna for 300 points of damage."),
            Line(11, "Crow rends Sorna for 300 points of damage."),
            Line(11, "Crow says, 'secret crow'"),
            Line(12, "Innoruuk says, 'Die.'"),
            Start.AddHours(2).ToString("[ddd MMM dd HH:mm:ss yyyy] ", CultureInfo.InvariantCulture) + "[115 Cleric] Jinx (Halfling) <Guild>",
            Start.AddHours(3).ToString("[ddd MMM dd HH:mm:ss yyyy] ", CultureInfo.InvariantCulture) + "You told crow, 'secret tell'");
        var speech = LogReader.Read(log, Start, Start.AddMinutes(1), default).Events.Where(e => e.Kind == EventKind.Speech);
        CollectionAssert.AreEqual(new[] { "Innoruuk says, 'Die.'" }, speech.Select(e => e.Text).ToList());

        var clip = RaidClip.Write(log, Start, Start.AddMinutes(1), folder);
        using var zip = ZipFile.OpenRead(clip.Path);
        using var reader = new StreamReader(zip.Entries.Single().Open());
        var text = reader.ReadToEnd();
        Assert.IsFalse(text.Contains("secret", StringComparison.Ordinal), text);
        StringAssert.Contains(text, "Innoruuk says, 'Die.'");
    }
    [TestMethod]
    public void OnlyMobsSpeakAndRaidersNeverDo()
    {
        var events = LogReader.Read(Raid("Aria"), Start, Start.AddMinutes(1), default).Events;
        var speech = events.Where(e => e.Kind == EventKind.Speech).ToList();
        CollectionAssert.AreEqual(Kept, speech.Select(e => e.Text).ToList());
        Assert.AreEqual(("Vorak", "Brakk"), (speech[0].Actor, speech[0].Target));
        Assert.AreEqual("", speech[1].Target);
        // In line order among the other events.
        CollectionAssert.AreEqual(events.OrderBy(e => e.Line).ToList(), events.ToList());

        // Another raider's log hears the same words.
        var other = LogReader.Read(Raid("Cal"), Start, Start.AddMinutes(1), default).Events.Where(e => e.Kind == EventKind.Speech);
        CollectionAssert.AreEqual(speech.Select(e => e.Signature).ToList(), other.Select(e => e.Signature).ToList());
    }

    [TestMethod]
    public void ClipKeepsMobSpeechAndFilteringTheClipChangesNothing()
    {
        var clip = RaidClip.Write(Raid("Aria"), Start, Start.AddMinutes(1), folder);
        string Text(string path)
        {
            using var zip = ZipFile.OpenRead(path);
            using var reader = new StreamReader(zip.Entries.Single().Open());
            return reader.ReadToEnd();
        }
        var text = Text(clip.Path);
        foreach (var line in Kept) StringAssert.Contains(text, line);
        Assert.IsFalse(text.Contains("secret", StringComparison.Ordinal), text);
        // The game's own spell message (Core/SpellMessages.cs): kept as a landing on each, never read as an emote.
        StringAssert.Contains(text, "Vorak quivers as a bolt of energy surges through them.");
        StringAssert.Contains(text, "Sorna quivers as a bolt of energy surges through them.");
        var quivers = LogReader.Read(Raid("Aria"), Start, Start.AddMinutes(1), default).Events
            .Where(e => e.Text.Contains("quivers", StringComparison.Ordinal)).ToList();
        Assert.AreEqual(2, quivers.Count);
        Assert.IsTrue(quivers.All(e => e.Kind == EventKind.Effect), string.Join(", ", quivers.Select(e => e.Kind)));

        var shared = LogReader.Discover([clip.Path]).Single();
        var again = RaidClip.Save([RaidClip.Filter(shared, shared.Entry!)], Path.Combine(folder, "again"));
        Assert.AreEqual(text, Text(again.Path));
    }

    [TestMethod]
    public void AHealOutsideTheWindowShowsAPlayerWhetherParsedOrReadFromItsWording()
    {
        string Before(int hours, string action) =>
            Start.AddHours(-hours).ToString("[ddd MMM dd HH:mm:ss yyyy] ", CultureInfo.InvariantCulture) + action;
        var log = Log("Aria",
            Before(5, "Sorna has joined the raid."),
            // The first heal worded so is parsed, too small to count; the next is read from its wording.
            Before(4, "Sorna healed Raven for 5 hit points by Kron's Maelstrom."),
            Before(3, "Sorna healed Raven for 700 hit points by Elixir."),
            // No healer, so no player.
            Before(2, "Jinx has been healed for 900 hit points by Aura of Renewal."),
            Before(2, "Jinx is healed by the preservation of Marr."),
            Line(0, "Raven hits Sorna for 300 points of damage."),
            Line(1, "Raven says, 'secret raven'"),
            Line(2, "Jinx hits Sorna for 300 points of damage."),
            Line(3, "Jinx says, 'Die.'"));
        CollectionAssert.AreEqual(new[] { "Jinx says, 'Die.'" },
            LogReader.Read(log, Start, Start.AddMinutes(1), default).Events.Where(e => e.Kind == EventKind.Speech).Select(e => e.Text).ToList());
    }

    [TestMethod]
    public void MaybeShownFindsWhatEachWordFinds()
    {
        var words = MobSpeech.Signs.Select(s => s.Word).Concat(EqParser.LootWords).ToList();
        foreach (var word in words) Assert.IsTrue(MobSpeech.MaybeShown($"Bob {word} end"), word);
        var lines = new List<string> { "--Bob has looted a Gem.--", "--Bob has looted a Gem.", "No one was interested in the 1 item(s): Gem.",
            "**A Magic Die is rolled by Bob.", "Bob hits a bat for 5 points of damage.", "" };
        foreach (var word in words)
            foreach (var form in new[] { word, word.ToUpperInvariant(), word.ToLowerInvariant(), word[..^1], word[1..] })
                foreach (var (before, after) in new[] { ("", ""), ("Bob", "x"), ("a ", " b."), ("\u0131", "\u017F") })
                    lines.Add(before + form + after);
        // Lines of pieces of the words, other text and letters beyond ASCII, in mixed case.
        var pieces = words.SelectMany(w => new[] { w, w[..(w.Length / 2)], w[(w.Length / 2)..] })
            .Concat([" ", "a", "Bob", "for 5", "'", "]", "`", "\u0131nvite", "\u212A", "\u00E9"]).ToArray();
        var random = new Random(7);
        for (var i = 0; i < 20000; i++)
        {
            var line = string.Concat(Enumerable.Range(0, random.Next(1, 8)).Select(_ => pieces[random.Next(pieces.Length)]));
            lines.Add(string.Concat(line.Select(c => random.Next(4) == 0 && char.IsAsciiLetter(c) ? (char)(c ^ 0x20) : c)));
        }
        foreach (var line in lines) Assert.AreEqual(MobSpeech.Shown(line), MobSpeech.MaybeShown(line), line);
    }
}
