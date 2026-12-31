using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;
using System.Text.Json;
using Forge;

namespace ForgeWeb;

// The Deaths tab (wwwroot/deaths.js): one fight's death timelines at a time. Core's DeathTimelines builds every fight's at
// once, the first time one is asked for after a merge; the shared-raid server stores the same JSON as deaths-N.json.
[SupportedOSPlatform("browser")]
public static partial class Bridge
{
    private static (Analysis View, DeathFight[] Fights)? deaths;

    [JSExport]
    public static string Deaths(int number)
    {
        var view = Merged;
        if (deaths is not { } built || built.View != view) deaths = built = (view, DeathTimelines.Build(view, SpellBook.Game));
        if (number < 1 || number > built.Fights.Length) throw new ArgumentOutOfRangeException(nameof(number), "No such fight.");
        return JsonSerializer.Serialize(built.Fights[number - 1], DeathJson.Default.DeathFight);
    }
}
