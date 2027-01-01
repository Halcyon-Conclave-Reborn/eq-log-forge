using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;
using System.Text.Json;
using Forge;

namespace ForgeWeb;

// The Support tab (wwwroot/support.js) and the merge page's raid dumps (wwwroot/dumps.js). A raid dump is read and checked
// as it's added (ReadDump); the page keeps the dumps and passes them with each call, so starting the engine again loses
// none. The raid's groups (RaidGroups, quick) are worked out the first time they're asked for after a merge or a change of
// dumps, and every fight's support (RaidSupport, slower) the first time a fight's is, with the dumps on the merged raid's
// clock: a dump the logs' notes don't pin is taken to be on it (the page's time zone, the raid clock's too). The
// shared-raid server stores the same JSON as support-N.json and support.json.
[SupportedOSPlatform("browser")]
public static partial class Bridge
{
    private static (Analysis View, string Dumps, GroupTimeline Groups, SupportRaid Raid)? supportGroups;
    private static (Analysis View, string Dumps, SupportFight[] Fights)? support;

    // A raid dump's file as RaidDumps.Make reads it: fileName and made ('yyyy-MM-dd HH:mm:ss' on its maker's clock) may be
    // "", utcOffset is the page's time zone. Throws, saying what's wrong, when it isn't a raid dump.
    [JSExport]
    public static string ReadDump(string text, string fileName, string made, string source, int utcOffset)
    {
        var dump = RaidDumps.Make(text, fileName.Length == 0 ? null : fileName, made.Length == 0 ? null : Parse(made), source, utcOffset);
        return JsonSerializer.Serialize(dump, SupportJson.Default.RaidDump);
    }

    // dumps: the JSON array of the dumps ReadDump made that the page keeps ("" or "[]" for none).
    [JSExport]
    public static string Support(int number, string dumps)
    {
        var groups = Grouped(dumps);
        if (support is not { } built || built.View != groups.View || built.Dumps != groups.Dumps)
            support = built = (groups.View, groups.Dumps, RaidSupport.Build(groups.View, groups.Groups, SupportSpells.Game));
        if (number < 1 || number > built.Fights.Length) throw new ArgumentOutOfRangeException(nameof(number), "No such fight.");
        return JsonSerializer.Serialize(built.Fights[number - 1], SupportJson.Default.SupportFight);
    }

    [JSExport]
    public static string SupportRaid(string dumps) => JsonSerializer.Serialize(Grouped(dumps).Raid, SupportJson.Default.SupportRaid);

    private static (Analysis View, string Dumps, GroupTimeline Groups, SupportRaid Raid) Grouped(string dumps)
    {
        var view = Merged;
        dumps = dumps.Trim();
        if (dumps == "[]") dumps = "";
        if (supportGroups is { } known && known.View == view && known.Dumps == dumps) return known;
        var list = dumps.Length == 0 ? [] : JsonSerializer.Deserialize(dumps, SupportJson.Default.RaidDumpArray) ?? [];
        var groups = RaidGroups.Build(view.Raid, RaidDumps.Place(view.Raid, list, null));
        supportGroups = known = (view, dumps, groups, RaidSupport.Overview(view.Raid, groups));
        return known;
    }
}
