using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;
using System.Text.Json;
using Forge;

namespace ForgeWeb;

// The Encounters view (wwwroot/encounters.js): the bosses and raids the merged raid fought, from Core's RaidViews, as the
// shared raid pages store it in encounters.json (Server/Builder.cs).
[SupportedOSPlatform("browser")]
public static partial class Bridge
{
    [JSExport]
    public static string Encounters() => JsonSerializer.Serialize(RaidViews.Encounters(Merged), ViewJson.Default.RaidEncounterView);
}
