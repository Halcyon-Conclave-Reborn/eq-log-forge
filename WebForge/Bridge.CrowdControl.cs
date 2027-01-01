using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;
using System.Text.Json;
using Forge;

namespace ForgeWeb;

// The Crowd Control tab (wwwroot/cc.js): one fight's mez breaks and mez landings at a time. Core's CrowdControl builds
// every fight's at once, the first time one is asked for after a merge; the shared-raid server stores the same JSON as
// cc-N.json.
[SupportedOSPlatform("browser")]
public static partial class Bridge
{
    private static (Analysis View, CcFight[] Fights)? crowdControl;

    [JSExport]
    public static string CrowdControl(int number)
    {
        var view = Merged;
        if (crowdControl is not { } built || built.View != view) crowdControl = built = (view, Forge.CrowdControl.Build(view));
        if (number < 1 || number > built.Fights.Length) throw new ArgumentOutOfRangeException(nameof(number), "No such fight.");
        return JsonSerializer.Serialize(built.Fights[number - 1], CrowdControlJson.Default.CcFight);
    }
}
