using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;
using System.Text.Json;
using Forge;

namespace ForgeWeb;

// The Events tab (wwwroot/events.js): one fight's lines at a time. Core's RaidEventList builds every fight's at once, the
// first time one is asked for after a merge; the shared-raid server stores the same JSON as events-N.json.
[SupportedOSPlatform("browser")]
public static partial class Bridge
{
    private static (Analysis View, EventFight[] Fights)? eventLists;

    [JSExport]
    public static string Events(int number)
    {
        var view = Merged;
        if (eventLists is not { } built || built.View != view) eventLists = built = (view, RaidEventList.Build(view));
        if (number < 1 || number > built.Fights.Length) throw new ArgumentOutOfRangeException(nameof(number), "No such fight.");
        return JsonSerializer.Serialize(built.Fights[number - 1], EventListJson.Default.EventFight);
    }
}
