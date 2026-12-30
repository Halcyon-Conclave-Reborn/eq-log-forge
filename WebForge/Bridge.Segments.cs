using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;
using System.Text.Json;
using Forge;

namespace ForgeWeb;

// The segment picker (wwwroot/segments.js): the merged raid's bosses, pulls, trash and the mobs in each, with the
// amounts the picker sums for any selection. Core's RaidSegments builds it; the shared-raid server stores the same JSON.
[SupportedOSPlatform("browser")]
public static partial class Bridge
{
    [JSExport]
    public static string Segments() => JsonSerializer.Serialize(RaidSegments.Build(Merged), SegmentJson.Default.SegmentView);
}
