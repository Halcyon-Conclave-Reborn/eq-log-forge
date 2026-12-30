using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;
using System.Text.Json;
using Forge;

namespace ForgeWeb;

// The drill-downs the segment picker's Summary opens (wwwroot/breakdown.js): one fight's rows at a time, which the page
// sums for any pick. Core's Breakdowns builds every fight's at once, the first time one is asked for after a merge; the
// shared-raid server stores the same JSON as breakdown-N.json.
[SupportedOSPlatform("browser")]
public static partial class Bridge
{
    private static (Analysis View, BreakdownFight[] Fights)? breakdowns;

    [JSExport]
    public static string Breakdown(int number)
    {
        var view = Merged;
        if (breakdowns is not { } built || built.View != view) breakdowns = built = (view, Breakdowns.Build(view));
        if (number < 1 || number > built.Fights.Length) throw new ArgumentOutOfRangeException(nameof(number), "No such fight.");
        return JsonSerializer.Serialize(built.Fights[number - 1], ViewJson.Default.BreakdownFight);
    }
}
