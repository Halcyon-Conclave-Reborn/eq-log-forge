using System.Globalization;
using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;
using System.Text.Json;
using System.Text.Json.Serialization;
using Forge;

namespace ForgeWeb;

// Called from wwwroot/worker.js. Logs are files the worker mounted read-only; the merged raid stays here so later views
// can ask about it without merging again. Results go back as JSON.
[SupportedOSPlatform("browser")]
public static partial class Bridge
{
    private const string Format = "yyyy-MM-dd HH:mm:ss";
    private static readonly List<LogSource> sources = [];
    private static Analysis? analysis;

    // The last merge, for the result views (timeline, fights, ...).
    private static Analysis Merged => analysis ?? throw new InvalidOperationException("Merge the logs first.");

    [JSImport("progress", "forge")]
    private static partial void Progress(string text);

    // Adds the logs in one mounted file (a log, or a zip of clips). Returns how many were found and the full list.
    [JSExport]
    public static string Add(string path)
    {
        var found = LogReader.DiscoverForImport([path]).Where(f => !sources.Any(s => s.SameFile(f))).ToArray();
        sources.AddRange(found);
        analysis = null;
        return Json(new Added(found.Length, List()));
    }

    [JSExport]
    public static string Sources() => Json(List());

    [JSExport]
    public static string Remove(string path)
    {
        sources.RemoveAll(s => s.Path == path);
        analysis = null;
        return Json(List());
    }

    [JSExport]
    public static string Identify(string key, string character, string server)
    {
        var index = sources.FindIndex(s => Key(s) == key);
        if (index < 0) throw new ArgumentException("That log was removed.");
        sources[index] = sources[index].Identify(character, server);
        analysis = null;
        return Json(List());
    }

    // Who probably recorded each renamed log, from first-person actions that other logs saw.
    [JSExport]
    public static string Suggest()
    {
        var unknown = sources.Where(s => s.NeedsIdentity).ToArray();
        var hints = ObserverFinder.Suggest(unknown, sources.Where(s => !s.NeedsIdentity).ToArray());
        return Json(hints.Select(p => new Hint(Key(p.Key), p.Value.Character, p.Value.Matches)).ToArray());
    }

    // Raids and combat sessions in the reference character's logs, likely raids first, newest first.
    [JSExport]
    public static string Sessions(string reference) => JsonSerializer.Serialize(RaidViews.Sessions(sources
        .Where(s => !s.NeedsIdentity && s.Character.Equals(reference, StringComparison.OrdinalIgnoreCase)).ToArray()),
        ViewJson.Default.RaidSessionArray);

    [JSExport]
    public static string Build(string reference, string start, string end)
    {
        analysis = null;
        var raid = Raid.Build(sources.ToArray(), reference, Parse(start), Parse(end), default, new Reporter());
        Progress("Summarizing...");
        analysis = new Analysis(raid);
        return JsonSerializer.Serialize(RaidViews.Describe(analysis), ViewJson.Default.RaidResult);
    }

    // The master log for EQLogParser, written the same way the Windows app writes it.
    [JSExport]
    public static byte[] Export()
    {
        var raid = (analysis ?? throw new InvalidOperationException("Reconstruct the raid first.")).Raid;
        Directory.CreateDirectory("/out");
        var path = Path.Combine("/out", raid.FileName);
        File.Delete(path);
        raid.Export(path, false);
        try { return File.ReadAllBytes(path); }
        finally { File.Delete(path); }
    }

    [JSExport]
    public static string Summary() =>
        CoverageNote.Create(analysis ?? throw new InvalidOperationException("Reconstruct the raid first."));

    private static string Key(LogSource source) => $"{source.Path}|{source.Entry}";
    private static string Stamp(DateTime time) => time.ToString(Format, CultureInfo.InvariantCulture);

    private static DateTime Parse(string value) =>
        DateTime.TryParseExact(value.Trim(), [Format, "yyyy-MM-dd HH:mm"], CultureInfo.InvariantCulture, DateTimeStyles.None,
            out var time) ? time : throw new ArgumentException("Use yyyy-MM-dd HH:mm or yyyy-MM-dd HH:mm:ss.");

    private static Source[] List() => sources.Select(s => new Source(Key(s), s.Path, s.Entry, s.Label, s.Character, s.Server,
        s.NeedsIdentity, s.Entry is null && File.Exists(s.Path) ? new FileInfo(s.Path).Length : null)).ToArray();

    private static string Json<T>(T value) => JsonSerializer.Serialize(value, typeof(T), BridgeJson.Default);

    private sealed class Reporter : IProgress<string>
    {
        public void Report(string value) => Progress(value);
    }
}

public sealed record Source(string Key, string Path, string? Entry, string Label, string Character, string Server,
    bool NeedsIdentity, long? Size);
public sealed record Added(int Found, Source[] Sources);
public sealed record Hint(string Key, string Character, int Matches);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(Source[]))]
[JsonSerializable(typeof(Added))]
[JsonSerializable(typeof(Hint[]))]
internal sealed partial class BridgeJson : JsonSerializerContext;
