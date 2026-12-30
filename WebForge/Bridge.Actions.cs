using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;
using System.Text.Json;
using Forge;

namespace ForgeWeb;

// The Abilities and Buffs & Debuffs tabs (wwwroot/abilities.js, buffs.js): one fight's casts, abilities, interrupts and
// spell effects at a time, which the page sums for any pick. Core's RaidActions builds every fight's at once, the first
// time one is asked for after a merge; the shared-raid server stores the same JSON as actions-N.json.
[SupportedOSPlatform("browser")]
public static partial class Bridge
{
    private static (Analysis View, ActionFight[] Fights)? actions;

    [JSExport]
    public static string Actions(int number)
    {
        var view = Merged;
        if (actions is not { } built || built.View != view) actions = built = (view, RaidActions.Build(view));
        if (number < 1 || number > built.Fights.Length) throw new ArgumentOutOfRangeException(nameof(number), "No such fight.");
        return JsonSerializer.Serialize(built.Fights[number - 1], ActionsJson.Default.ActionFight);
    }
}
