using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;
using System.Text.Json;
using Forge;

namespace ForgeWeb;

// The Timeline graphs (wwwroot/graphs.js): one fight's per-second amounts and marks at a time, which the page adds up for
// any pick. Core's RaidGraphs builds every fight's at once, the first time one is asked for after a merge; the shared-raid
// server stores the same JSON as graphs-N.json.
[SupportedOSPlatform("browser")]
public static partial class Bridge
{
    private static (Analysis View, GraphFight[] Fights)? graphs;

    [JSExport]
    public static string Graphs(int number)
    {
        var view = Merged;
        if (graphs is not { } built || built.View != view) graphs = built = (view, RaidGraphs.Build(view));
        if (number < 1 || number > built.Fights.Length) throw new ArgumentOutOfRangeException(nameof(number), "No such fight.");
        return JsonSerializer.Serialize(built.Fights[number - 1], GraphJson.Default.GraphFight);
    }
}
