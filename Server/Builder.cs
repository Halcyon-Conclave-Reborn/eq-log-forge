using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Forge;

namespace ForgeServer;

// What the raid's creator chose. Unset parts are picked the way the merge page picks them by default.
public sealed record BuildSettings(string? Reference, DateTime? Start, DateTime? End);

// The results of one rebuild, as files for the page. The view files hold exactly the JSON WebForge's Bridge returns for
// the same merge, so raid.html draws them with the merge page's own timeline.js, fights.js, loot.js and encounters.js.
// Title is the raid page name the raids fought suggest (else the zones) and Fought the raids it lists (RaidEncounterView);
// the creator's own title is never changed. Roster is who was on the raid (RaidRoster), so a raider starting a page for it
// is pointed here.
public sealed record Manifest(string Reference, string Start, string End, bool ChosenWindow, int Aligned, bool Exportable,
    string? FileName, int[] Timelines, int Fights, string Title, string Fought, string[] Roster)
{
    // segments.json is stored too: not for raids built before the segment picker, nor when the picker's data failed (the
    // rest of the raid is still published; raid.js then leaves the picker hidden).
    public bool Segments { get; init; }
    // And every fight's breakdown-N.json, the player breakdowns that add up to the segments: not for raids built before
    // them, nor when the segments or the breakdowns failed.
    public bool Breakdown { get; init; }
    // And every fight's events-N.json, the Events tab's lines: not for raids built before it, nor when they failed.
    public bool Events { get; init; }
    // And every fight's deaths-N.json, the Deaths tab's timelines: not for raids built before it (their Summary still
    // opens the breakdowns' recap), nor when the segments or the timelines failed.
    public bool Deaths { get; init; }
    // And every fight's graphs-N.json, the Timeline graphs: not for raids built before them, nor when the segments or the
    // graphs failed.
    public bool Graphs { get; init; }
    // And every fight's actions-N.json, the Abilities and Buffs & Debuffs tabs' casts and effects: not for raids built
    // before them, nor when they failed.
    public bool Actions { get; init; }
    // And every fight's cc-N.json, the Crowd Control tab's mez breaks and landings: not for raids built before it, nor when
    // they failed.
    public bool Cc { get; init; }
    // And every fight's tanking-N.json, the Tanking tab's swings, aggro abilities, aggro pulls and early deaths: not for
    // raids built before it, nor when the segments or it failed.
    public bool Tanking { get; init; }
    // And every fight's roles-N.json, the cast times and healing by target of the role views on the Abilities tab: not for
    // raids built before them, nor when they failed.
    public bool Roles { get; init; }
    // And every fight's support-N.json and the raid's support.json, the Support tab's buffs, groups and raid dumps: not for
    // raids built before it, nor when they failed.
    public bool Support { get; init; }
    // And the raid's classes.json, its raiders' classes (RaidClasses), for loot.html's spell runes by class: not for raids
    // built before it, nor when the casts or it failed.
    public bool Classes { get; init; }
    // How far each merged log's clock is from the reference's, in seconds to add to its times (Alignment.Offset), by
    // character: what RaidTimeZone reads the raid's time zone from. Not stored in manifest.json.
    [JsonIgnore]
    public IReadOnlyDictionary<string, int> Shifts { get; init; } = new Dictionary<string, int>();
}

public static class Builder
{
    // The coverage timeline is stored at these widths; the page takes the one that fits (timeline.js asks for 24 to 400).
    public static readonly int[] TimelineBins = [100, 200, 300, 400];
    public const string Describe = "describe.json", Note = "note.txt", Fights = "fights.json", Loot = "loot.json",
        Encounters = "encounters.json", ManifestFile = "manifest.json";
    // The Loot view is stored with everything shown and nothing ignored; raid.js narrows it to the reader's settings
    // the way LootLedger.View does.
    public static readonly LootSettings LootStored = new(Everything: true);
    public static string Timeline(int bins) => $"timeline-{bins}.json";
    // Fight 0 is the whole raid.
    public static string Fight(int number) => $"fight-{number}.json";
    // The segment picker's bosses, pulls, trash and mobs (RaidSegments).
    public const string Segments = "segments.json";
    // A fight's ability rows and death recaps (Breakdowns), numbered like fight-N.json.
    public static string Breakdown(int number) => $"breakdown-{number}.json";
    // A fight's lines for the Events tab (RaidEventList), numbered like fight-N.json.
    public static string Events(int number) => $"events-{number}.json";
    // A fight's death timelines (DeathTimelines), numbered like fight-N.json.
    public static string Deaths(int number) => $"deaths-{number}.json";
    // A fight's Timeline graphs (RaidGraphs), numbered like fight-N.json.
    public static string Graph(int number) => $"graphs-{number}.json";
    // A fight's casts, abilities, interrupts and spell effects (RaidActions), numbered like fight-N.json.
    public static string Actions(int number) => $"actions-{number}.json";
    // A fight's mez breaks and mez landings (CrowdControl), numbered like fight-N.json.
    public static string Cc(int number) => $"cc-{number}.json";
    // A fight's swings at the raid, aggro abilities, aggro pulls and early deaths (Forge.Tanking), numbered like fight-N.json.
    public static string Tanking(int number) => $"tanking-{number}.json";
    // A fight's cast times and healing by target (RaidRoles), numbered like fight-N.json.
    public static string Roles(int number) => $"roles-{number}.json";
    // A fight's group buffs, what they added and its groups (RaidSupport), numbered like fight-N.json; and the raid's groups
    // over the night and its raid dumps (RaidSupport.Overview).
    public static string Support(int number) => $"support-{number}.json";
    public const string SupportFile = "support.json";
    // Every raider's class, from the raid dumps or inferred from the spells they used (RaidClasses).
    public const string ClassesFile = "classes.json";
    // Which classes can use each spell, as the pages' spell catalog says (SpellClasses.bin, written by Tools/SpellTable).
    internal static SpellClasses SpellClasses => spellClasses.Value;
    private static readonly Lazy<SpellClasses> spellClasses = new(() =>
    {
        using var stream = typeof(Builder).Assembly.GetManifestResourceStream("ForgeServer.SpellClasses.bin");
        return stream is null ? SpellClasses.Empty : SpellClasses.Load(stream);
    });

    private static readonly UTF8Encoding Utf8 = new(false);

    // Merges the clips, in this order, exactly as the command-line Forge would (Raid.Build, then Raid.Export for the
    // master log), and writes the view files into output. Skipped hears of an optional view that failed and was left out.
    // Dumps: the raid dumps added to the raid, for the Support tab's groups; zone gives the raid clock's time zone from the
    // logs' shifts and the reference (RaidTimeZone), which places a dump no log's note pins.
    public static Manifest Run(IReadOnlyList<string> clips, BuildSettings settings, string output, CancellationToken token = default,
        Action<string, Exception>? skipped = null, IReadOnlyList<RaidDump>? dumps = null,
        Func<IReadOnlyDictionary<string, int>, string, int?>? zone = null)
    {
        var sources = LogReader.Discover(clips);
        if (sources.Count == 0) throw new RuleException("No logs to merge yet.");
        var names = StringComparer.OrdinalIgnoreCase;
        var reference = sources.FirstOrDefault(s => names.Equals(s.Character, settings.Reference))?.Character ?? sources[0].Character;
        DateTime start, end;
        var chosen = settings is { Start: not null, End: not null };
        if (chosen) (start, end) = (settings.Start!.Value, settings.End!.Value);
        else
        {
            // The merge page's default: the first raid it suggests in the reference character's logs.
            var session = RaidViews.Sessions(sources.Where(s => names.Equals(s.Character, reference)).ToArray(), token).FirstOrDefault()
                ?? throw new RuleException($"No raid or combat found in {reference}'s log. The raid's creator can set the times.");
            (start, end) = (Rules.Time(session.Start), Rules.Time(session.End));
        }

        var raid = Raid.Build(sources, reference, start, end, token);
        var view = new Analysis(raid);
        Directory.CreateDirectory(output);
        void Write(string file, string text) => File.WriteAllText(Path.Combine(output, file), text, Utf8);

        var result = RaidViews.Describe(view);
        Write(Describe, JsonSerializer.Serialize(result, ViewJson.Default.RaidResult));
        var (found, zones) = RaidEncounters.Fought(view);
        var encounters = RaidViews.Encounters(raid.Start, found, zones);
        Write(Encounters, JsonSerializer.Serialize(encounters, ViewJson.Default.RaidEncounterView));
        if (result.Exportable)
        {
            // The browser's engine writes "\n" between the note's lines; Environment.NewLine is "\r\n" on Windows.
            Write(Note, CoverageNote.Create(view, found).ReplaceLineEndings("\n"));
            raid.Export(Path.Combine(output, raid.FileName), false, token);
        }
        foreach (var bins in TimelineBins)
            Write(Timeline(bins), JsonSerializer.Serialize(CoverageTimeline.Create(view, bins), ViewJson.Default.CoverageTimeline));
        var list = FightViews.List(view);
        Write(Fights, JsonSerializer.Serialize(list, ViewJson.Default.FightList));
        Write(Fight(0), JsonSerializer.Serialize(FightViews.Detail(view, raid.Start, raid.End), ViewJson.Default.FightDetail));
        foreach (var fight in list.Fights)
        {
            token.ThrowIfCancellationRequested();
            Write(Fight(fight.Number), JsonSerializer.Serialize(FightViews.Detail(view, Rules.Time(fight.Start), Rules.Time(fight.End)),
                ViewJson.Default.FightDetail));
        }
        Write(Loot, JsonSerializer.Serialize(LootLedger.Build(raid).View(LootStored), LootViewJson.Default.LootView));
        SegmentView? segments = null;
        try
        {
            segments = RaidSegments.Build(view);
            Write(Segments, JsonSerializer.Serialize(segments, SegmentJson.Default.SegmentView));
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            segments = null;
            skipped?.Invoke(Segments, e);
        }
        var breakdowns = false;
        if (segments is not null)
        {
            try
            {
                foreach (var fight in Breakdowns.Build(view, segments))
                {
                    token.ThrowIfCancellationRequested();
                    Write(Breakdown(fight.Number), JsonSerializer.Serialize(fight, ViewJson.Default.BreakdownFight));
                }
                breakdowns = true;
            }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                foreach (var file in Directory.EnumerateFiles(output, "breakdown-*.json")) File.Delete(file);
                skipped?.Invoke("breakdown-N.json", e);
            }
        }
        var events = false;
        try
        {
            foreach (var fight in RaidEventList.Build(view))
            {
                token.ThrowIfCancellationRequested();
                Write(Events(fight.Number), JsonSerializer.Serialize(fight, EventListJson.Default.EventFight));
            }
            events = true;
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            foreach (var file in Directory.EnumerateFiles(output, "events-*.json")) File.Delete(file);
            skipped?.Invoke("events-N.json", e);
        }
        var deaths = false;
        if (segments is not null)
        {
            try
            {
                foreach (var fight in DeathTimelines.Build(view, segments, SpellBook.Game))
                {
                    token.ThrowIfCancellationRequested();
                    Write(Deaths(fight.Number), JsonSerializer.Serialize(fight, DeathJson.Default.DeathFight));
                }
                deaths = true;
            }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                foreach (var file in Directory.EnumerateFiles(output, "deaths-*.json")) File.Delete(file);
                skipped?.Invoke("deaths-N.json", e);
            }
        }
        var graphs = false;
        if (segments is not null)
        {
            try
            {
                foreach (var fight in RaidGraphs.Build(view, segments))
                {
                    token.ThrowIfCancellationRequested();
                    Write(Graph(fight.Number), JsonSerializer.Serialize(fight, GraphJson.Default.GraphFight));
                }
                graphs = true;
            }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                foreach (var file in Directory.EnumerateFiles(output, "graphs-*.json")) File.Delete(file);
                skipped?.Invoke("graphs-N.json", e);
            }
        }
        var actions = false;
        ActionFight[]? casts = null;
        try
        {
            casts = RaidActions.Build(view);
            foreach (var fight in casts)
            {
                token.ThrowIfCancellationRequested();
                Write(Actions(fight.Number), JsonSerializer.Serialize(fight, ActionsJson.Default.ActionFight));
            }
            actions = true;
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            casts = null;
            foreach (var file in Directory.EnumerateFiles(output, "actions-*.json")) File.Delete(file);
            skipped?.Invoke("actions-N.json", e);
        }
        var cc = false;
        try
        {
            foreach (var fight in CrowdControl.Build(view))
            {
                token.ThrowIfCancellationRequested();
                Write(Cc(fight.Number), JsonSerializer.Serialize(fight, CrowdControlJson.Default.CcFight));
            }
            cc = true;
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            foreach (var file in Directory.EnumerateFiles(output, "cc-*.json")) File.Delete(file);
            skipped?.Invoke("cc-N.json", e);
        }
        var tanking = false;
        if (segments is not null)
        {
            try
            {
                foreach (var fight in Forge.Tanking.Build(view, segments))
                {
                    token.ThrowIfCancellationRequested();
                    Write(Tanking(fight.Number), JsonSerializer.Serialize(fight, TankingJson.Default.TankingFight));
                }
                tanking = true;
            }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                foreach (var file in Directory.EnumerateFiles(output, "tanking-*.json")) File.Delete(file);
                skipped?.Invoke("tanking-N.json", e);
            }
        }
        var roles = false;
        try
        {
            foreach (var fight in RaidRoles.Build(view))
            {
                token.ThrowIfCancellationRequested();
                Write(Roles(fight.Number), JsonSerializer.Serialize(fight, RolesJson.Default.RoleFight));
            }
            roles = true;
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            foreach (var file in Directory.EnumerateFiles(output, "roles-*.json")) File.Delete(file);
            skipped?.Invoke("roles-N.json", e);
        }
        var shifts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
        foreach (var alignment in raid.Result.Alignments)
            if (alignment.Offset is int shift) shifts[alignment.Character] = shift;
        var support = false;
        IReadOnlyDictionary<string, string> dumped = new Dictionary<string, string>();
        try
        {
            var groups = RaidGroups.Build(raid, RaidDumps.Place(raid, dumps ?? [], zone?.Invoke(shifts, raid.Reference)));
            dumped = groups.Classes;
            foreach (var fight in RaidSupport.Build(view, groups, SupportSpells.Game))
            {
                token.ThrowIfCancellationRequested();
                Write(Support(fight.Number), JsonSerializer.Serialize(fight, SupportJson.Default.SupportFight));
            }
            Write(SupportFile, JsonSerializer.Serialize(RaidSupport.Overview(raid, groups), SupportJson.Default.SupportRaid));
            support = true;
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            foreach (var file in Directory.EnumerateFiles(output, "support*.json")) File.Delete(file);
            skipped?.Invoke("support-N.json", e);
        }
        var classes = false;
        if (casts is not null)
        {
            try
            {
                Write(ClassesFile, JsonSerializer.Serialize(RaidClasses.Build(casts, dumped, SpellClasses),
                    RaidClassesJson.Default.RaidClassEvidence));
                classes = true;
            }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                File.Delete(Path.Combine(output, ClassesFile));
                skipped?.Invoke(ClassesFile, e);
            }
        }
        var manifest = new Manifest(raid.Reference, Rules.Stamp(raid.Start), Rules.Stamp(raid.End), chosen, result.Aligned,
            result.Exportable, result.Exportable ? raid.FileName : null, TimelineBins, list.Fights.Length, encounters.Title,
            encounters.Fought, RaidRoster.Of(raid))
        {
            Segments = segments is not null, Breakdown = breakdowns, Events = events, Deaths = deaths, Graphs = graphs,
            Actions = actions, Cc = cc, Tanking = tanking, Roles = roles, Support = support, Classes = classes,
            Shifts = shifts
        };
        Write(ManifestFile, JsonSerializer.Serialize(manifest, ApiJson.Default.Manifest));
        return manifest;
    }

    // Changes whenever the merge's inputs do: the clips (in upload order), the creator's choices and the raid dumps added
    // (in any order; a raid without any keeps the signature it had before raid dumps were kept), and with every Merge again
    // (RaidApi.Rebuild; a raid never merged again keeps the signature it had before it was counted).
    public static string Signature(IEnumerable<string> uploads, BuildSettings settings, IEnumerable<string>? dumps = null,
        int mergedAgain = 0)
    {
        var text = string.Join("\n", uploads) + "\n" + settings.Reference + "\n" +
            (settings.Start is { } s ? Rules.Stamp(s) : "") + "\n" + (settings.End is { } e ? Rules.Stamp(e) : "");
        var added = (dumps ?? []).Order(StringComparer.Ordinal).ToArray();
        if (added.Length > 0) text += "\n" + string.Join("\n", added);
        if (mergedAgain > 0) text += "\nmerged again " + mergedAgain;
        return Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(Utf8.GetBytes(text)))[..20];
    }
}
