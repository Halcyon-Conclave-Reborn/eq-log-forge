using System.Runtime.InteropServices.JavaScript;
using System.Text.Json;
using System.Text.Json.Serialization;
using Forge;

namespace ForgeWeb;

// "Start from my log" (raids.html's raid-start.js, and the merge page's "Start a raid page with it"): the settings a new
// shared raid page starts with, read from the clip Send my raid log just made (Bridge.Send.cs SendSave): its raid on the
// raider's clock and a name from the raids and bosses it fought. The clip is read as the raid server will read it.
public static partial class Bridge
{
    // zip: the clip's bytes. reference, start and end: the raider's character and the raid they picked.
    [JSExport]
    public static string StartView(byte[] zip, string reference, string start, string end)
    {
        const string folder = "/out/start";
        if (Directory.Exists(folder)) Directory.Delete(folder, true);
        Directory.CreateDirectory(folder);
        try
        {
            var path = Path.Combine(folder, "clip.zip");
            File.WriteAllBytes(path, zip);
            var view = RaidStart.Suggest(LogReader.DiscoverForImport([path]), reference, Parse(start), Parse(end));
            return JsonSerializer.Serialize(view, StartJson.Default.RaidStartView);
        }
        finally
        {
            Directory.Delete(folder, true);
        }
    }

    // raid.html's "Add my log": whether the clip is of the page's raid (RaidStart.Check). pageStart and pageEnd are the
    // page's merged times and pageRoster its people, comma-separated (manifest.json).
    [JSExport]
    public static string RosterCheck(byte[] zip, string reference, string start, string end, string pageStart, string pageEnd,
        string pageRoster)
    {
        const string folder = "/out/roster";
        if (Directory.Exists(folder)) Directory.Delete(folder, true);
        Directory.CreateDirectory(folder);
        try
        {
            var path = Path.Combine(folder, "clip.zip");
            File.WriteAllBytes(path, zip);
            var check = RaidStart.Check(LogReader.DiscoverForImport([path]), reference, Parse(start), Parse(end), Parse(pageStart),
                Parse(pageEnd), pageRoster.Split(',', StringSplitOptions.RemoveEmptyEntries));
            return JsonSerializer.Serialize(check, StartJson.Default.RosterCheck);
        }
        finally
        {
            Directory.Delete(folder, true);
        }
    }
}

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(RaidStartView))]
[JsonSerializable(typeof(RosterCheck))]
internal sealed partial class StartJson : JsonSerializerContext;
