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
public sealed partial class ViewJson : JsonSerializerContext;
