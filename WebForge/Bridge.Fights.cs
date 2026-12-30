using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;
using System.Text.Json;
using Forge;

namespace ForgeWeb;

// The Fights view (wwwroot/fights.js): the merged raid's activity periods and, for one of them or any other range,
// the Windows app's damage and healing comparison and its "What differed?" breakdown. Core's FightViews builds them.
[SupportedOSPlatform("browser")]
public static partial class Bridge
{
    [JSExport]
    public static string Fights() => JsonSerializer.Serialize(FightViews.List(Merged), ViewJson.Default.FightList);

    [JSExport]
    public static string Fight(string start, string end) =>
        JsonSerializer.Serialize(FightViews.Detail(Merged, Parse(start), Parse(end)), ViewJson.Default.FightDetail);

    // query: a FightQuery as JSON.
    [JSExport]
    public static string WhatDiffered(string query) =>
        JsonSerializer.Serialize(FightViews.Differences(Merged, Query(query)), ViewJson.Default.FightDifferences);

    [JSExport]
    public static string WhatDifferedEvent(string query, int index) =>
        JsonSerializer.Serialize(FightViews.Evidence(Merged, Query(query), index), ViewJson.Default.FightEvidence);

    private static FightQuery Query(string json) =>
        JsonSerializer.Deserialize(json, ViewJson.Default.FightQuery) ?? throw new ArgumentException("No query.");
}
