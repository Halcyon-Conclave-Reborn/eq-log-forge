using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;
using System.Text.Json;
using Forge;

namespace ForgeWeb;

// The Tanking tab (wwwroot/tanking.js): one fight's swings at the raid, aggro abilities, taunts, aggro pulls and early
// deaths at a time, which the page sums for any pick. Core's Tanking builds every fight's at once, the first time one is
// asked for after a merge; the shared-raid server stores the same JSON as tanking-N.json.
[SupportedOSPlatform("browser")]
public static partial class Bridge
{
    private static (Analysis View, TankingFight[] Fights)? tanking;

    [JSExport]
    public static string Tanking(int number)
    {
        var view = Merged;
        if (tanking is not { } built || built.View != view) tanking = built = (view, Forge.Tanking.Build(view));
        if (number < 1 || number > built.Fights.Length) throw new ArgumentOutOfRangeException(nameof(number), "No such fight.");
        return JsonSerializer.Serialize(built.Fights[number - 1], TankingJson.Default.TankingFight);
    }
}
