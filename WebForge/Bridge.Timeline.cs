using System.Runtime.InteropServices.JavaScript;
using System.Text.Json;
using System.Text.Json.Serialization;
using Forge;

namespace ForgeWeb;

public static partial class Bridge
{
    // The coverage timeline of the merged raid (wwwroot/timeline.js draws it), in up to maxBins time buckets.
    [JSExport]
    public static string Timeline(int maxBins) =>
        JsonSerializer.Serialize(CoverageTimeline.Create(Merged(), maxBins), TimelineJson.Default.CoverageTimeline);

    // The Windows timeline's hover text for one log from start through end (seconds after the raid's start).
    [JSExport]
    public static string TimelineDetail(string name, int start, int end)
    {
        var view = Merged();
        return view.Timeline.Describe(name, view.Raid.Start.AddSeconds(start), view.Raid.Start.AddSeconds(end))
            .ReplaceLineEndings("\n");
    }

    private static Analysis Merged() => analysis ?? throw new InvalidOperationException("Merge the logs first.");
}

// Its own context: the JSON source generator fails when [JsonSerializable] is spread over partial BridgeJson
// declarations in several files.
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(CoverageTimeline))]
internal sealed partial class TimelineJson : JsonSerializerContext;
