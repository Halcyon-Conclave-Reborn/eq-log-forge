using Forge;

namespace ForgeServer;

// Which listed raid pages a raid someone is about to start a page for already has: the same time (the merge's whole-hour
// clock rule, RaidWindowMatch.Line) and the same people (RaidRoster). A split raid the same night, or another guild
// raiding at the same time, shares the time but not the people, so it gets its own page. Unlisted raids are never
// offered: they stay reachable only by their link.
public static class RaidMatcher
{
    public const int Most = 3;
    public const int MaxCharacters = 250;

    public static RaidMatch[] Find(IEnumerable<RaidEntity> raids, DateTime start, DateTime end, IReadOnlyCollection<string> characters) =>
    [
        .. raids
            .Where(r => r.Listed && !string.IsNullOrEmpty(r.BuiltStart) && !string.IsNullOrEmpty(r.BuiltEnd) &&
                !string.IsNullOrEmpty(r.BuiltRoster))
            .Select(r => (Raid: r, From: Rules.Time(r.BuiltStart), To: Rules.Time(r.BuiltEnd)))
            .Select(r => (r.Raid, r.From, r.To, Line: RaidWindowMatch.Line(start, end, r.From, r.To),
                Overlap: RaidRoster.Compare(characters, r.Raid.BuiltRoster!.Split(','))))
            .Where(r => r.Line != null && r.Overlap.Same)
            // Pages of the very same raid tie: the first one made comes first, the one its raiders were sent to.
            .OrderByDescending(r => r.Overlap.Shared).ThenBy(r => r.Line!.Cost).ThenBy(r => r.Raid.Created)
            .Take(Most)
            .Select(r => new RaidMatch(r.Raid.RowKey, r.Raid.Title, Rules.Stamp(r.From), Rules.Stamp(r.To), r.Overlap.Shared,
                r.Overlap.Mine, r.Overlap.Theirs, RaidState.Clock(r.Raid)))
    ];

    // Who the asker says was on their raid: real character names only, at most MaxCharacters of them.
    public static string[] Characters(MatchRequest body)
    {
        var names = (body.Characters ?? []).Append(body.Reference ?? "").Where(RaidRoster.Character)
            .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        if (names.Length > MaxCharacters) throw new RuleException($"Send up to {MaxCharacters} characters.");
        return names;
    }
}
