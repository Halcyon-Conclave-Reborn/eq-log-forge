using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;
using System.Text.Json;
using Forge;

namespace ForgeWeb;

// The role views on the Abilities tab (wwwroot/roles.js): one fight's cast times and healing by target at a time, which the
// page sums for any pick beside the fight's actions and breakdown. Core's RaidRoles builds every fight's at once, the first
// time one is asked for after a merge; the shared-raid server stores the same JSON as roles-N.json.
[SupportedOSPlatform("browser")]
public static partial class Bridge
{
    private static (Analysis View, RoleFight[] Fights)? roles;

    [JSExport]
    public static string Roles(int number)
    {
        var view = Merged;
        if (roles is not { } built || built.View != view) roles = built = (view, RaidRoles.Build(view));
        if (number < 1 || number > built.Fights.Length) throw new ArgumentOutOfRangeException(nameof(number), "No such fight.");
        return JsonSerializer.Serialize(built.Fights[number - 1], RolesJson.Default.RoleFight);
    }
}
