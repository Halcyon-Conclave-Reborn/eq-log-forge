using System.Globalization;
using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;
using System.Text.Json;
using System.Text.Json.Serialization;
using Forge;

namespace ForgeWeb;

// The Loot view (wwwroot/loot.js). Every raid merged since the page opened stays here, so "who has this" can look
// across them, along with any raids found by looking through the reference character's whole logs.
[SupportedOSPlatform("browser")]
public static partial class Bridge
{
    private static readonly List<LootLedger> mergedLoot = [];
    private static List<LootLedger> scannedLoot = [];
    private static (Analysis Analysis, LootLedger Ledger)? currentLoot;

    private static LootLedger CurrentLoot()
    {
        var view = Merged;
        if (currentLoot is { } cached && ReferenceEquals(cached.Analysis, view)) return cached.Ledger;
        var ledger = LootLedger.Build(view.Raid);
        mergedLoot.RemoveAll(l => Overlaps(l, ledger));
        mergedLoot.Add(ledger);
        currentLoot = (view, ledger);
        return ledger;
    }

    // A merged raid replaces what one log alone said about the same raid.
    private static bool Overlaps(LootLedger a, LootLedger b) =>
        a.Reference.Equals(b.Reference, StringComparison.OrdinalIgnoreCase) && a.Start < b.End && b.Start < a.End;

    private static IEnumerable<LootLedger> AllLoot() =>
        mergedLoot.Concat(scannedLoot.Where(s => !mergedLoot.Any(m => Overlaps(m, s)))).OrderBy(l => l.Start);

    // settings: LootSettings as JSON, as loot.js keeps it in localStorage. Bad or missing settings mean the defaults.
    [JSExport]
    public static string Loot(string settings)
    {
        LootSettings? chosen = null;
        try { chosen = JsonSerializer.Deserialize(settings, LootJson.Default.LootSettings); }
        catch (JsonException) { }
        return JsonSerializer.Serialize(CurrentLoot().View(chosen), LootJson.Default.LootView);
    }

    [JSExport]
    public static string LootHolders(string query)
    {
        if (analysis != null) CurrentLoot();
        var raids = AllLoot().ToArray();
        return JsonSerializer.Serialize(new LootSearch(query.Trim(), LootLedger.Holders(raids, query).ToArray(),
            raids.Length, scannedLoot.Count > 0 ? scannedLoot[0].Reference : null), LootJson.Default.LootSearch);
    }

    // Finds loot in every raid in the reference character's logs, from that log alone, for "who has this".
    [JSExport]
    public static string LootScan(string reference)
    {
        var logs = sources.Where(s => !s.NeedsIdentity && s.Character.Equals(reference, StringComparison.OrdinalIgnoreCase))
            .ToArray();
        if (logs.Length == 0) throw new ArgumentException($"None of the logs are {reference}'s any more.");
        Progress($"Finding {logs[0].Character}'s raids...");
        var sessions = SessionFinder.Find(logs).Where(s => s.LikelyRaid).ToArray();
        Progress($"Reading loot from {sessions.Length} raids...");
        scannedLoot = [.. LootLedger.Scan(logs, sessions)];
        return JsonSerializer.Serialize(new LootScanned(sessions.Length, scannedLoot.Count,
            scannedLoot.Sum(l => l.Awards.Count())), LootJson.Default.LootScanned);
    }
}

public sealed record LootSearch(string Query, LootHolder[] Holders, int Raids, string? Scanned);
public sealed record LootScanned(int Raids, int WithLoot, int Items);

// Times as 'yyyy-MM-dd HH:mm:ss' on the reference clock, like the rest of the page.
internal sealed class LootTime : JsonConverter<DateTime>
{
    private const string Format = "yyyy-MM-dd HH:mm:ss";

    public override DateTime Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) =>
        DateTime.ParseExact(reader.GetString()!, Format, CultureInfo.InvariantCulture);

    public override void Write(Utf8JsonWriter writer, DateTime value, JsonSerializerOptions options) =>
        writer.WriteStringValue(value.ToString(Format, CultureInfo.InvariantCulture));
}

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, Converters = [typeof(LootTime)])]
[JsonSerializable(typeof(LootSettings))]
[JsonSerializable(typeof(LootView))]
[JsonSerializable(typeof(LootSearch))]
[JsonSerializable(typeof(LootScanned))]
internal sealed partial class LootJson : JsonSerializerContext;
