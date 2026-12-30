using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Forge;

// The JSON of the web result views. WebForge's Bridge and the shared-raid server both serialize with it, so a raid
// page shows exactly what the merge page would.
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(RaidSession[]))]
[JsonSerializable(typeof(RaidResult))]
[JsonSerializable(typeof(CoverageTimeline))]
[JsonSerializable(typeof(FightList))]
[JsonSerializable(typeof(FightDetail))]
[JsonSerializable(typeof(FightQuery))]
[JsonSerializable(typeof(FightDifferences))]
[JsonSerializable(typeof(FightEvidence))]
[JsonSerializable(typeof(RaidEncounterView))]
[JsonSerializable(typeof(BreakdownFight))]
public sealed partial class ViewJson : JsonSerializerContext;

// The Loot view's JSON: times as 'yyyy-MM-dd HH:mm:ss' on the reference clock, like the rest of the page.
public sealed class LootTime : JsonConverter<DateTime>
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
public sealed partial class LootViewJson : JsonSerializerContext;
