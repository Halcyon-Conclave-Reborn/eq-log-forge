using System.Text.RegularExpressions;

namespace Forge;

// Zone names shortened for showing. The game names a house or guild hall in a housing neighborhood by its address
// ("Sunrise Village, 12 Lantern Way, Palatial Guild Hall"): that shows as its building ("Guild Hall" for any guild hall,
// else "Three Room House" and so on). Other zones keep their names, commas and all ("Temple of Vorn, Upper Floors").
// Pages shorten them the same way (zones.js).
public static partial class ZoneNames
{
    // Neighborhood, number and street, building.
    [GeneratedRegex(@"^[^,]+, \d+[^,]*, ([^,]+)$")]
    private static partial Regex Address();

    public static string Short(string zone)
    {
        var match = Address().Match(zone.Trim());
        if (!match.Success) return zone;
        var building = match.Groups[1].Value.Trim();
        return building.EndsWith("Guild Hall", StringComparison.OrdinalIgnoreCase) ? "Guild Hall" : building;
    }
}
