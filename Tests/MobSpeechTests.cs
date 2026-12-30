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
        "Vorak shows its fangs as it leaps to the attack!"
    ];

    private LogSource Raid(string owner) => Log(owner,
        Line(0, "You have joined the raid."),
        Line(1, "Brakk has joined the raid."),
        Line(1, "Sorna has joined the raid."),
        Line(2, "Vorak hits Brakk for 100 points of damage."),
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
        Line(19, "Vorak has been slain by Brakk!"));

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
        Assert.IsFalse(text.Contains("quivers", StringComparison.Ordinal), text);

        var shared = LogReader.Discover([clip.Path]).Single();
        var again = RaidClip.Save([RaidClip.Filter(shared, shared.Entry!)], Path.Combine(folder, "again"));
        Assert.AreEqual(text, Text(again.Path));
    }
}
