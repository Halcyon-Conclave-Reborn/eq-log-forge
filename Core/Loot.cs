using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Forge;

// How an item reached the player. Transfer is a later correction by an officer ("this now belongs to X").
[JsonConverter(typeof(JsonStringEnumConverter<LootMethod>))]
public enum LootMethod { Need, Greed, Random, Given, Grabbed, Looted, Unclaimed, Transfer }

[JsonConverter(typeof(JsonStringEnumConverter<LootPlace>))]
public enum LootPlace { Chest, Boss, Corpse, Unknown }

public sealed record LootRoll(string Player, int Value);

// One item, or a stack of Count copies, and who got it. Unclaimed means no one rolled and no one took it. An Id stays
// the same when the same raid is rebuilt with the same reference clock, so stored corrections can point at it. An
// officer's transfer uses this same shape: Method Transfer, TransferOf naming the award it moves, From the previous
// holder and Player the new one.
public sealed record LootAward(string Id, DateTime Time, string Item, int Count, string Player, LootMethod Method)
{
    public int? Roll { get; init; }
    // Every roll seen for it, highest first. Need and greed rolls are never mixed in one roll.
    public IReadOnlyList<LootRoll> Rolls { get; init; } = [];
    // A /random's range, such as "0-1000".
    public string? Range { get; init; }
    // The corpse or chest from the looted line that joined it; empty when none did, as when its copies were looted too late
    // (see Settles).
    public string Source { get; init; } = "";
    public DateTime? LootedAt { get; init; }
    public int LootedCount { get; init; }
    public string? TransferOf { get; init; }
    public string? From { get; init; }
    public string? Note { get; init; }
    // Copies won, handed out or grabbed that the winner never looted: no looted line for them, by them, followed in
    // the raid. Copies looted too late to join this award still count as looted (their looted line is its own award).
    public int NeverLooted { get; init; }
    // Copies of this looted line that complete an earlier award of the same item to the same player, looted too late to
    // join it. They are that award's copies, so counts leave them out.
    public int Settles { get; init; }
}

// A /random round that no hand-out could be tied to. The item is only ever named in chat, which logs keep private.
public sealed record LootRandom(DateTime Time, string Range, IReadOnlyList<LootRoll> Rolls)
{
    public string Winner => Rolls[0].Player;
}

// One chest, boss or corpse visit. Boss is the raid's own "has been defeated" announcement that this loot follows.
public sealed record LootGroup(string Id, DateTime Start, DateTime End, string Title, string Source, LootPlace Place,
    string? Boss, IReadOnlyList<LootAward> Items, IReadOnlyList<LootRandom> Randoms)
{
    // Boss loot is kept in chests; ordinary corpses are trash and hidden unless the reader asks for everything.
    public bool Wanted => Place is LootPlace.Chest or LootPlace.Boss;
    // Trash may be won freely, but with greed: a need win on it is usually a slip worth seeing.
    public bool Trash => Place == LootPlace.Corpse;
}

public sealed record LootMasterLooter(DateTime Time, string Player, bool Delegated);

// Ignore holds item names, case-insensitive, where * stands for any text. Plain data so a raid page can store it later.
public sealed record LootSettings(int NeedLimit = 0, string[]? Ignore = null, bool Everything = false)
{
    public static LootSettings Default { get; } = new();

    internal Func<string, bool> Ignores()
    {
        var patterns = (Ignore ?? []).Select(p => p.Trim()).Where(p => p.Length > 0).Select(p => Pattern(p, false)).ToArray();
        return item => patterns.Any(p => p.IsMatch(item));
    }

    internal static Regex Pattern(string text, bool partial)
    {
        var body = Regex.Escape(text).Replace(@"\*", ".*");
        return new(partial && !text.Contains('*') ? body : $"^{body}$",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1));
    }
}

// Need counts need wins on chest and boss loot only, the loot the need limit is about, and never spell runes (the guild's
// rule); TrashNeed counts need wins on trash, shown or not. Runes and Keys count the copies of spell runes and keys among
// the shown items; NotLooted counts the copies in the missing-loot notice. A copy looted too late to join its win or
// hand-out counts once, with that award (LootAward.Settles).
public sealed record LootPlayer(string Player, int Need, int Greed, int Random, int HandedOut, int Looted, int Items, bool OverLimit,
    int TrashNeed = 0, int Runes = 0, int Keys = 0, int NotLooted = 0);

// A need win on a trash corpse. Source is its corpse's title.
public sealed record LootTrashNeed(string Id, DateTime Time, string Item, int Count, string Player, string Source);

// An award with copies never looted (LootAward.NeverLooted, here Count). Source is its group's title.
public sealed record LootNotLooted(string Id, DateTime Time, string Item, int Count, string Player, LootMethod Method,
    string Source);

// What the Loot view shows for one raid with the reader's settings. Ignored lists the shown items that match the
// ignore list, which only happens when everything is shown. TrashNeeds lists every need win on trash, even hidden or
// ignored ones. HiddenGroups counts every hidden chest-less group: trash corpses and, HiddenUnseen of them, loot whose
// source no log saw. Kinds are the spell runes and keys it was made with; NotLooted leaves ordinary trash out of the
// notice, without changing the pickup status of the individual awards.
public sealed record LootView(string Id, string Reference, DateTime Start, DateTime End, LootSettings Settings,
    IReadOnlyList<LootGroup> Groups, IReadOnlyList<LootPlayer> Players, IReadOnlyList<string> Ignored,
    int HiddenGroups, int HiddenItems, int IgnoredItems, IReadOnlyList<LootMasterLooter> MasterLooters,
    IReadOnlyList<LootTrashNeed> TrashNeeds, int HiddenUnseen, LootKinds Kinds, IReadOnlyList<LootNotLooted> NotLooted);

public sealed record LootHolder(string Item, string Player, int Count, LootMethod Method, DateTime Time, string Source,
    string Raid, string AwardId)
{
    // The original winner when an officer moved the item.
    public string? Via { get; init; }
    public string? Note { get; init; }
}

public sealed partial record LootLedger(string Id, string Reference, DateTime Start, DateTime End,
    IReadOnlyList<LootGroup> Groups, IReadOnlyList<LootMasterLooter> MasterLooters)
{
    // Rolls left open this long belonged to an item whose result was never seen.
    private static readonly TimeSpan Stale = TimeSpan.FromMinutes(10);
    // The bugged "X rolled a N on ." belongs to the next result a moment later.
    private static readonly TimeSpan Blank = TimeSpan.FromSeconds(5);
    // Another log's looted line can land a few seconds before the roll result or hand-out it completes.
    private static readonly TimeSpan Settle = TimeSpan.FromSeconds(5);
    // How long a won, handed-out or unwanted item waits to be looted.
    private static readonly TimeSpan Hold = TimeSpan.FromMinutes(15);
    private static readonly TimeSpan RoundGap = TimeSpan.FromSeconds(60);
    private static readonly TimeSpan RandomToHandOut = TimeSpan.FromMinutes(3);
    // A second chest of the same name more than this long after the last one is another visit.
    private static readonly TimeSpan Visit = TimeSpan.FromMinutes(20);
    // Rolls and hand-outs with no looted line join a chest or corpse being looted this close in time.
    private static readonly TimeSpan Near = TimeSpan.FromMinutes(2);
    // A chest is named after the boss the raid killed at most this long before its first loot.
    private static readonly TimeSpan BossToChest = TimeSpan.FromMinutes(20);
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    public string Label => $"{Start:yyyy-MM-dd HH:mm} ({Reference})";
    public IEnumerable<LootAward> Awards => Groups.SelectMany(g => g.Items);

    [GeneratedRegex(@"\b(?:chest|treasures?|hoard|trunk|coffer|cache|strongbox)\b", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex ChestWords();

    [GeneratedRegex("^[A-Za-z]{2,24}$")]
    private static partial Regex PersonName();

    public static LootLedger Build(Raid raid) => Build(raid.Reference, raid.Start, raid.End, raid.Result.Events);

    // Events must be in merged time order. Announcements are server-wide, so one counts only when it congratulates
    // someone seen in this raid. A chest the announcements don't name takes the name of the boss killed before it: a raid
    // boss RaidNames knows before named trash, then the named NPC that took the most damage from the raid.
    public static LootLedger Build(string reference, DateTime start, DateTime end, IEnumerable<UnionEvent> events)
    {
        var rows = events as IReadOnlyList<UnionEvent> ?? events.ToArray();
        var raiders = new HashSet<string>(Names);
        foreach (var row in rows)
        {
            foreach (var w in row.Witnesses) raiders.Add(w.Character);
            if (row.Representative.Loot is { Action: not LootAction.Defeated } line) raiders.Add(line.Player);
        }
        var sessions = new Dictionary<string, (DateTime Last, List<LootRoll> Rolls)>(Names);
        var blanks = new List<(DateTime Time, LootRoll Roll)>();
        var drafts = new List<Draft>();
        var rounds = new List<Round>();
        var announcements = new List<(DateTime Time, string Name, string Player)>();
        var masters = new List<LootMasterLooter>();
        var people = new HashSet<string>(Names);
        var objects = new HashSet<string>(Names);
        var damage = new Dictionary<string, long>(Names);
        var kills = new List<(DateTime Time, string Name, long Damage)>();
        Round? round = null;

        void Person(string name)
        {
            if (PersonName().IsMatch(name)) people.Add(name);
        }

        foreach (var row in rows)
        {
            var e = row.Representative;
            var time = row.Time;
            if (e.Loot is not { } loot)
            {
                Person(e.Actor);
                Person(e.Target);
                if (e.Kind == EventKind.Damage && raiders.Contains(e.Actor) && !raiders.Contains(e.Target) && Named(e.Target))
                    damage[e.Target] = damage.GetValueOrDefault(e.Target) + e.Amount;
                else if (e.Kind == EventKind.Death && damage.Remove(e.Target, out var taken))
                    kills.Add((time, e.Target, taken));
                continue;
            }
            if (loot.Action != LootAction.Defeated) Person(loot.Player);
            if (loot.IsObject) objects.Add(loot.Source.Trim());
            switch (loot.Action)
            {
                case LootAction.Roll when loot.Item.Length == 0:
                    blanks.Add((time, new(loot.Player, loot.Roll)));
                    break;
                case LootAction.Roll:
                    if (!sessions.TryGetValue(loot.Item, out var open) || time - open.Last > Stale) open = (time, []);
                    if (!open.Rolls.Any(r => Names.Equals(r.Player, loot.Player))) open.Rolls.Add(new(loot.Player, loot.Roll));
                    sessions[loot.Item] = (time, open.Rolls);
                    break;
                case LootAction.Win or LootAction.NoOne:
                    var rolls = sessions.Remove(loot.Item, out var session) && time - session.Last <= Stale ? session.Rolls : [];
                    foreach (var (at, roll) in blanks)
                        if (time - at <= Blank && !rolls.Any(r => Names.Equals(r.Player, roll.Player))) rolls.Add(roll);
                    blanks.Clear();
                    if (loot.Action == LootAction.NoOne)
                    {
                        // Offering it again ("These items can be randomed again") is the same item, not another one.
                        var again = drafts.LastOrDefault(d => d.Method == LootMethod.Unclaimed && Names.Equals(d.Item, loot.Item) &&
                            time - d.Time <= Hold);
                        if (again != null)
                        {
                            again.Count = Math.Max(again.Count, loot.Count);
                            if (again.Rolls.Count == 0) again.Rolls = Ranked(rolls);
                            break;
                        }
                        drafts.Add(new(time, loot.Item, loot.Count, "", LootMethod.Unclaimed) { Rolls = Ranked(rolls) });
                        break;
                    }
                    if (!rolls.Any(r => Names.Equals(r.Player, loot.Player))) rolls.Add(new(loot.Player, loot.Roll));
                    Claim(time, loot, loot.Need ? LootMethod.Need : LootMethod.Greed, loot.Roll, Ranked(rolls));
                    break;
                case LootAction.Given:
                    Claim(time, loot, LootMethod.Given, null, []);
                    break;
                case LootAction.Grabbed:
                    Claim(time, loot, LootMethod.Grabbed, null, []);
                    break;
                case LootAction.Looted:
                    Looted(time, loot);
                    break;
                case LootAction.Random:
                    if (round == null || round.Low != loot.Low || round.High != loot.High || time - round.Last > RoundGap ||
                        round.Rolls.Any(r => Names.Equals(r.Player, loot.Player)))
                        rounds.Add(round = new() { Start = time, Low = loot.Low, High = loot.High });
                    round.Rolls.Add(new(loot.Player, loot.Roll));
                    round.Last = time;
                    break;
                case LootAction.Defeated:
                    announcements.Add((time, loot.Source.Trim(), loot.Player));
                    break;
                case LootAction.MasterLooter or LootAction.MasterLooterEnd:
                    masters.Add(new(time, loot.Player, loot.Action == LootAction.MasterLooter));
                    break;
            }
        }

        void Claim(DateTime time, LootLine loot, LootMethod method, int? roll, List<LootRoll> rolls)
        {
            // Another log's looted line can arrive a moment before the result it completes.
            var early = drafts.LastOrDefault(d => d is { Method: LootMethod.Looted, Claimed: false } &&
                Names.Equals(d.Player, loot.Player) && Names.Equals(d.Item, loot.Item) && time - d.Time <= Settle);
            if (early != null)
            {
                early.Method = method;
                early.Roll = roll;
                early.Rolls = rolls;
                early.Claimed = true;
                return;
            }
            // An item no one wanted can be rolled again, handed out or taken; that is the same item, not another.
            TakeUnclaimed(time, loot.Item, loot.Count);
            drafts.Add(new(time, loot.Item, loot.Count, loot.Player, method)
            {
                Roll = roll,
                Rolls = rolls,
                Source = loot.Source,
                Claimed = true
            });
        }

        void Looted(DateTime time, LootLine loot)
        {
            var claim = drafts.FirstOrDefault(d => d.Claimed && d.Method != LootMethod.Unclaimed && d.Looted < d.Count &&
                Names.Equals(d.Player, loot.Player) && Names.Equals(d.Item, loot.Item) && time - d.Time <= Hold);
            if (claim != null)
            {
                claim.Looted += loot.Count;
                claim.LootedAt ??= time;
                if (claim.Source.Length == 0) claim.Source = loot.Source;
                return;
            }
            TakeUnclaimed(time, loot.Item, loot.Count);
            drafts.Add(new(time, loot.Item, loot.Count, loot.Player, LootMethod.Looted)
            {
                Source = loot.Source,
                LootedAt = time,
                Looted = loot.Count
            });
        }

        void TakeUnclaimed(DateTime time, string item, int count)
        {
            var unclaimed = drafts.FirstOrDefault(d => d.Method == LootMethod.Unclaimed && Names.Equals(d.Item, item) &&
                time - d.Time <= Hold);
            if (unclaimed == null) return;
            if (unclaimed.Count > count) unclaimed.Count -= count;
            else drafts.Remove(unclaimed);
        }

        // The highest /random wins; a hand-out or roll-free loot to the winner soon after is what it was for.
        var loose = new List<LootRandom>();
        foreach (var r in rounds.Where(r => r.Rolls.Count >= 2))
        {
            var ranked = Ranked(r.Rolls);
            var range = $"{r.Low}-{r.High}";
            var award = drafts.FirstOrDefault(d => d.Method is LootMethod.Given or LootMethod.Grabbed or LootMethod.Looted &&
                d.Range == null && Names.Equals(d.Player, ranked[0].Player) && d.Time >= r.Start && d.Time - r.Last <= RandomToHandOut);
            if (award == null)
            {
                loose.Add(new(r.Start, range, ranked));
                continue;
            }
            award.Method = LootMethod.Random;
            award.Roll = ranked[0].Value;
            award.Rolls = ranked;
            award.Range = range;
        }

        // A won, handed-out or grabbed item looted too late to complete its award still shows a looted line of its own:
        // each such line, by the same player for the same item, settles that player's oldest copies left waiting before it.
        // The copies it settles are counted with their award, wherever that is placed below.
        var waiting = drafts.Where(d => d.Claimed && d.Method is not (LootMethod.Looted or LootMethod.Unclaimed) &&
            d.Looted < d.Count).OrderBy(d => d.Time).ToList();
        foreach (var d in waiting) d.Missing = d.Count - d.Looted;
        foreach (var late in drafts.Where(d => d.Method == LootMethod.Looted).OrderBy(d => d.Time))
        {
            var left = late.Count;
            foreach (var d in waiting.Where(d => d.Missing > 0 && d.Time <= late.Time &&
                         Names.Equals(d.Player, late.Player) && Names.Equals(d.Item, late.Item)))
            {
                var settled = Math.Min(left, d.Missing);
                d.Missing -= settled;
                left -= settled;
                if (d.LateSource.Length == 0) d.LateSource = late.Source;
                if (left == 0) break;
            }
            late.Settles = late.Count - left;
        }

        var ours = announcements.Where(a => people.Contains(a.Player)).ToList();
        var groups = new List<GroupDraft>();
        var visits = new Dictionary<string, GroupDraft>(Names);
        foreach (var d in drafts.Where(d => d.Source.Length > 0).OrderBy(d => d.When))
        {
            var key = d.Source.Trim();
            if (!visits.TryGetValue(key, out var group) || d.When - group.End > Visit ||
                ours.Any(a => Names.Equals(a.Name, key) && a.Time > group.End && a.Time <= d.When))
            {
                groups.Add(group = new(key) { Start = d.When });
                visits[key] = group;
            }
            group.Items.Add(d);
            if (d.When > group.End) group.End = d.When;
        }
        var located = groups.ToArray();
        GroupDraft? unknown = null;
        static TimeSpan Gap(GroupDraft g, DateTime time) => time < g.Start ? g.Start - time : time > g.End ? time - g.End : TimeSpan.Zero;
        GroupDraft? Nearby(DateTime time) => located.Where(g => Gap(g, time) <= Near).MinBy(g => Gap(g, time));
        GroupDraft Place(DateTime time)
        {
            if (Nearby(time) is { } near) return near;
            if (unknown == null || time - unknown.End > Visit) groups.Add(unknown = new("") { Start = time });
            if (time > unknown.End) unknown.End = time;
            return unknown;
        }
        // The visit to the chest or corpse named key that a line looted from it at this time would join, by the rules above.
        GroupDraft Join(string key, DateTime time)
        {
            bool Announced(DateTime from, DateTime to) => ours.Any(a => Names.Equals(a.Name, key) && a.Time > from && a.Time <= to);
            var group = groups.Where(g => Names.Equals(g.Source, key) && Gap(g, time) <= Visit && !Announced(g.End, time) &&
                !Announced(time, g.Start)).MinBy(g => Gap(g, time));
            if (group == null) groups.Add(group = new(key) { Start = time, End = time });
            if (time < group.Start) group.Start = time;
            if (time > group.End) group.End = time;
            return group;
        }
        // A win or hand-out that no looted line joined goes with the loot looted near it. Only with none near does a late
        // looted line of its copies place it, at the chest or corpse that line names, so loot handed out at a boss's chest
        // stays there however much later, and from wherever, the same item is looted.
        var sourceless = drafts.Where(d => d.Source.Length == 0).OrderBy(d => d.Time).ToArray();
        var borrowed = sourceless.Where(d => d.LateSource.Length > 0 && Nearby(d.Time) == null).ToArray();
        foreach (var d in borrowed) Join(d.LateSource.Trim(), d.Time).Items.Add(d);
        // What those placed was loot there too, for the rest to be near.
        located = groups.ToArray();
        foreach (var d in sourceless.Except(borrowed)) Place(d.Time).Items.Add(d);
        foreach (var r in loose) Place(r.Time).Randoms.Add(r);

        foreach (var g in groups)
            g.Place = g.Source.Length == 0 ? LootPlace.Unknown :
                objects.Contains(g.Source) || IsChestName(g.Source) ? LootPlace.Chest : LootPlace.Corpse;
        bool IsChestName(string name) => objects.Contains(name) ||
            ChestWords().IsMatch(name) && !name.EndsWith("'s corpse", StringComparison.OrdinalIgnoreCase);
        foreach (var a in ours.Where(x => !IsChestName(x.Name)))
        {
            var corpse = groups.FirstOrDefault(g => g.Boss == null && g.Place == LootPlace.Corpse &&
                (Names.Equals(g.Source, a.Name) || Names.Equals(g.Source, a.Name + "'s corpse")) &&
                g.Start >= a.Time - Near && g.Start - a.Time <= Visit);
            var chest = corpse ?? groups.Where(g => g.Boss == null && g.Place == LootPlace.Chest &&
                g.Start >= a.Time - TimeSpan.FromMinutes(1) && g.Start - a.Time <= Hold).MinBy(g => g.Start);
            if (chest == null) continue;
            chest.Boss = a.Name;
            if (chest == corpse) chest.Place = LootPlace.Boss;
        }
        // Today's announcements name the chest itself, so the boss comes from the kills before the chest's first loot: a raid
        // boss RaidNames knows before named trash (Princess Klaknak in the open zone Al'Kabor's Nightmare), then the one hit
        // hardest.
        DateTime First(GroupDraft g) => g.Items.Select(d => d.Time).Concat(g.Randoms.Select(r => r.Time)).DefaultIfEmpty(g.Start).Min();
        DateTime? previous = null;
        foreach (var g in groups.Where(g => g.Place is LootPlace.Chest or LootPlace.Boss).OrderBy(First))
        {
            var first = First(g);
            var from = previous is { } p && p > first - BossToChest ? p : first - BossToChest;
            previous = first;
            if (g.Boss != null) continue;
            g.Boss = kills.Where(k => k.Time > from && k.Time <= first).OrderByDescending(k => RaidNames.Find(k.Name) != null)
                .ThenByDescending(k => k.Damage).Select(k => k.Name).FirstOrDefault();
        }

        var ids = new Dictionary<string, int>();
        string Id(string id) => (ids[id] = ids.GetValueOrDefault(id) + 1) == 1 ? id : $"{id}#{ids[id]}";
        var output = new List<LootGroup>();
        foreach (var g in groups.Where(g => g.Items.Count + g.Randoms.Count > 0)
                     .OrderBy(g => g.Items.Select(d => d.Time).Concat(g.Randoms.Select(r => r.Time)).Min()))
        {
            var items = g.Items.OrderBy(d => d.Time).Select(d => new LootAward(
                Id(FormattableString.Invariant($"{d.Time:yyyyMMdd'T'HHmmss}|{d.Player}|{d.Item}")),
                d.Time, d.Item, d.Count, d.Player, d.Method)
            {
                Roll = d.Roll,
                Rolls = d.Rolls,
                Range = d.Range,
                Source = d.Source.Trim(),
                LootedAt = d.LootedAt,
                LootedCount = d.Looted,
                NeverLooted = d.Missing,
                Settles = d.Settles
            }).ToArray();
            var randoms = g.Randoms.OrderBy(r => r.Time).ToArray();
            var times = items.Select(i => i.Time).Concat(randoms.Select(r => r.Time)).ToArray();
            var first = times.Min();
            var last = items.Select(i => i.LootedAt ?? i.Time).Concat(randoms.Select(r => r.Time)).Max();
            var source = g.Source.Length == 0 ? "" : char.ToUpperInvariant(g.Source[0]) + g.Source[1..];
            var title = g.Place switch
            {
                LootPlace.Unknown => "Source not seen",
                LootPlace.Boss => g.Boss!,
                _ when g.Boss != null => $"{g.Boss} · {source}",
                _ => source
            };
            output.Add(new(Id(FormattableString.Invariant($"{first:yyyyMMdd'T'HHmmss}|{g.Source}")), first, last, title,
                g.Source, g.Place, g.Boss, items, randoms));
        }
        return new(FormattableString.Invariant($"{reference}|{start:yyyy-MM-dd HH:mm:ss}|{end:yyyy-MM-dd HH:mm:ss}"),
            reference, start, end, output, masters);
    }

    private static List<LootRoll> Ranked(IEnumerable<LootRoll> rolls) => rolls.OrderByDescending(r => r.Value).ToList();

    // An award's own copies: not those its late looted line settles for an earlier award.
    private static int Own(LootAward award) => award.Count - award.Settles;

    // A named NPC, not "a dragon", "an ogre" or someone's pet.
    internal static bool Named(string name) =>
        name.Length > 0 && char.IsUpper(name[0]) && !name.Contains('`') && !name.Contains("'s ", StringComparison.Ordinal) &&
        !name.StartsWith("a ", StringComparison.OrdinalIgnoreCase) && !name.StartsWith("an ", StringComparison.OrdinalIgnoreCase);

    // Kinds picks out spell runes and keys; LootKinds.Current unless given.
    public LootView View(LootSettings? settings, LootKinds? kinds = null)
    {
        settings ??= LootSettings.Default;
        kinds ??= LootKinds.Current;
        var ignores = settings.Ignores();
        List<LootGroup> shown = [];
        List<string> ignored = [];
        int hiddenGroups = 0, hiddenItems = 0, ignoredItems = 0, hiddenUnseen = 0;
        foreach (var group in Groups)
        {
            if (!settings.Everything && !group.Wanted)
            {
                hiddenGroups++;
                if (group.Place == LootPlace.Unknown) hiddenUnseen++;
                hiddenItems += group.Items.Count;
                continue;
            }
            List<LootAward> items = [];
            foreach (var award in group.Items)
            {
                if (ignores(award.Item))
                {
                    ignoredItems++;
                    if (!settings.Everything) continue;
                    ignored.Add(award.Id);
                }
                items.Add(award);
            }
            if (items.Count + group.Randoms.Count > 0) shown.Add(group with { Items = items });
        }
        var skip = ignored.ToHashSet();
        var trashNeeds = Groups.Where(g => g.Trash).SelectMany(g => g.Items
                .Where(a => a.Method == LootMethod.Need && a.Player.Length > 0)
                .Select(a => new LootTrashNeed(a.Id, a.Time, a.Item, a.Count, a.Player, g.Title)))
            .OrderBy(t => t.Time).ToArray();
        var counted = shown.SelectMany(g => g.Items.Select(a => (Award: a, g.Wanted)))
            .Where(x => x.Award.Method != LootMethod.Unclaimed && x.Award.Player.Length > 0 && !skip.Contains(x.Award.Id) &&
                Own(x.Award) > 0)
            .ToArray();
        // A roll or hand-out with no source borrows a nearby group. Don't dismiss a key or spell rune on timing alone.
        var notLooted = Groups.SelectMany(g => g.Items.Where(a => a.NeverLooted > 0 &&
                (!g.Trash || a.Source.Length == 0 && (kinds.IsKey(a.Item) || kinds.IsRune(a.Item))))
                .Select(a => new LootNotLooted(a.Id, a.Time, a.Item, a.NeverLooted, a.Player, a.Method, g.Title)))
            .OrderBy(n => n.Time).ToArray();
        var players = counted.Select(x => x.Award.Player).Concat(trashNeeds.Select(t => t.Player))
            .Concat(notLooted.Select(n => n.Player))
            .Distinct(Names)
            .Select(name =>
            {
                var mine = counted.Where(x => Names.Equals(x.Award.Player, name)).ToArray();
                int Count(params LootMethod[] methods) => mine.Count(x => methods.Contains(x.Award.Method));
                int Copies(Func<string, bool> kind) => mine.Where(x => kind(x.Award.Item)).Sum(x => Own(x.Award));
                var need = mine.Count(x => x.Wanted && x.Award.Method == LootMethod.Need && !kinds.IsRune(x.Award.Item));
                return new LootPlayer(name, need, Count(LootMethod.Greed), Count(LootMethod.Random),
                    Count(LootMethod.Given, LootMethod.Grabbed), Count(LootMethod.Looted), mine.Sum(x => Own(x.Award)),
                    settings.NeedLimit > 0 && need > settings.NeedLimit, trashNeeds.Count(t => Names.Equals(t.Player, name)),
                    Copies(kinds.IsRune), Copies(kinds.IsKey),
                    notLooted.Where(n => Names.Equals(n.Player, name)).Sum(n => n.Count));
            })
            .OrderByDescending(p => p.Need).ThenByDescending(p => p.Items).ThenBy(p => p.Player, Names).ToArray();
        return new(Id, Reference, Start, End, settings, shown, players, ignored, hiddenGroups, hiddenItems, ignoredItems,
            MasterLooters, trashNeeds, hiddenUnseen, kinds, notLooted);
    }

    // Who has an item, across several raids. The query matches part of a name, or a whole name with * wildcards.
    // Transfers (Method Transfer, TransferOf an award id) move an award to its new holder; the latest one wins.
    public static IReadOnlyList<LootHolder> Holders(IEnumerable<LootLedger> ledgers, string query,
        IEnumerable<LootAward>? transfers = null)
    {
        query = query.Trim();
        if (query.Length == 0) return [];
        var match = LootSettings.Pattern(query, true);
        var moves = (transfers ?? []).Where(t => t is { Method: LootMethod.Transfer, TransferOf: not null })
            .OrderBy(t => t.Time).GroupBy(t => t.TransferOf!).ToDictionary(g => g.Key, g => g.Last());
        var seen = new HashSet<string>();
        List<LootHolder> holders = [];
        foreach (var ledger in ledgers)
            foreach (var group in ledger.Groups)
                foreach (var award in group.Items)
                {
                    if (award.Method == LootMethod.Unclaimed || Own(award) <= 0 || !match.IsMatch(award.Item) || !seen.Add(award.Id))
                        continue;
                    var holder = new LootHolder(award.Item, award.Player, Own(award), award.Method, award.Time, group.Title,
                        ledger.Label, award.Id);
                    if (moves.TryGetValue(award.Id, out var move))
                        holder = holder with { Player = move.Player, Method = LootMethod.Transfer, Via = award.Player, Note = move.Note };
                    holders.Add(holder);
                }
        return holders.OrderBy(h => h.Item, Names).ThenBy(h => h.Time).ToArray();
    }

    // Loot for each session from one character's own logs, without merging anyone else's: quick enough to look through
    // every raid in a long log for "who has this". A hand-out that only another raider's log recorded is missing.
    public static IReadOnlyList<LootLedger> Scan(IReadOnlyCollection<LogSource> logs, IEnumerable<LogSession> sessions,
        CancellationToken token = default)
    {
        var windows = sessions.OrderBy(s => s.Start).Select(s => (s.Start, s.End)).ToArray();
        if (windows.Length == 0 || logs.Count == 0) return [];
        var reference = logs.First().Character;
        // Copies of one log hold the same lines, so each raid takes the file that recorded the most of its loot.
        var best = new List<Observation>[windows.Length];
        foreach (var log in logs)
        {
            var found = windows.Select(_ => new List<Observation>()).ToArray();
            LogReader.Scan(log, token, (time, number, action) =>
            {
                if (!EqParser.MaybeLoot(action)) return;
                var index = Array.FindLastIndex(windows, w => w.Start <= time);
                if (index < 0 || time > windows[index].End + RaidClip.Tail) return;
                if (EqParser.Parse(time, number, log.Character, action.ToString()) is { Loot: not null } e) found[index].Add(e);
            });
            for (var i = 0; i < windows.Length; i++)
                if (found[i].Count > (best[i]?.Count ?? 0)) best[i] = found[i];
        }
        return windows.Select((w, i) => best[i] is { } lines
                ? Build(reference, w.Start, w.End,
                    lines.OrderBy(e => e.Time).Select(e => new UnionEvent(e.Time, [new(reference, e)], false)))
                : null)
            .OfType<LootLedger>().Where(l => l.Groups.Count > 0).ToArray();
    }

    private sealed class Draft(DateTime time, string item, int count, string player, LootMethod method)
    {
        public DateTime Time { get; } = time;
        public string Item { get; } = item;
        public int Count { get; set; } = count;
        public string Player { get; } = player;
        public LootMethod Method { get; set; } = method;
        public int? Roll { get; set; }
        public List<LootRoll> Rolls { get; set; } = [];
        public string? Range { get; set; }
        public string Source { get; set; } = "";
        // Where the first late looted line that settled its copies was looted from.
        public string LateSource { get; set; } = "";
        public DateTime? LootedAt { get; set; }
        public int Looted { get; set; }
        // Copies never looted, once every looted line is placed.
        public int Missing { get; set; }
        // A late looted line's copies that settle an earlier award's Missing ones.
        public int Settles { get; set; }
        // Tied to a roll result or hand-out, so a looted line completes it.
        public bool Claimed { get; set; }
        public DateTime When => LootedAt ?? Time;
    }

    private sealed class Round
    {
        public DateTime Start { get; init; }
        public DateTime Last { get; set; }
        public int Low { get; init; }
        public int High { get; init; }
        public List<LootRoll> Rolls { get; } = [];
    }

    private sealed class GroupDraft(string source)
    {
        public string Source { get; } = source;
        public DateTime Start { get; set; }
        public DateTime End { get; set; }
        public LootPlace Place { get; set; }
        public string? Boss { get; set; }
        public List<Draft> Items { get; } = [];
        public List<LootRandom> Randoms { get; } = [];
    }
}
