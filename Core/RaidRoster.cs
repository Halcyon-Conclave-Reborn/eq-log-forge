namespace Forge;

// Who was on a raid: the characters in it, never their pets or the NPCs they fought. A raid page is matched by its people
// as well as its time, so a second raid the same night with other characters (a split raid), or another guild raiding at
// the same time, isn't taken for it.
//   - the logs' own characters;
//   - everyone the logs saw join, leave or lead the raid, targeted as a player, or named in a loot line;
//   - anyone healed by one of those, by their pet, warder, ward or familiar ("Linar`s pet"), and so on, unless the name
//     is a pet (it answered /pet leader, or reported to its owner what it attacks) or something a raider hit (an NPC).
public static class RaidRoster
{
    // Two rosters are the same raid's when they share at least MinShared characters and at least MinShare of the smaller
    // one. Tuned on real logs (README, Shared raid pages).
    public const int MinShared = 6;
    public const double MinShare = 0.5;

    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;
    private static readonly string[] RaidLines = [" joined the raid.", " has left the raid.", " is now the leader of your raid."];

    public static string[] Of(Raid raid)
    {
        var players = new HashSet<string>(raid.Result.Alignments.Select(a => a.Character), Names);
        var pets = new HashSet<string>(Names);
        var hit = new HashSet<(string Actor, string Target)>();
        var heals = new HashSet<(string Actor, string Target)>();
        foreach (var row in raid.Result.Events)
        {
            var e = row.Representative;
            if (e.Loot is { Action: not LootAction.Defeated, Player.Length: > 0 } loot)
            {
                players.Add(loot.Player);
                continue;
            }
            switch (e.Kind)
            {
                case EventKind.Identity when e.Actor.Length > 0 && RaidLines.Any(l => e.Text.EndsWith(l, StringComparison.Ordinal)):
                    players.Add(e.Actor);
                    break;
                case EventKind.Identity when e.Text.StartsWith("Targeted (Player): ", StringComparison.Ordinal):
                    players.Add(e.Target);
                    break;
                case EventKind.Identity when e.Text.Contains(" says, 'My leader is ", StringComparison.Ordinal):
                    pets.Add(e.Actor);
                    break;
                case EventKind.Heal:
                    heals.Add((e.Actor, e.Target));
                    break;
                case EventKind.Damage:
                    hit.Add((e.Actor, e.Target));
                    break;
            }
        }

        foreach (var report in raid.PetOwners)
            if (!players.Contains(report.Pet)) pets.Add(report.Pet);

        // A raider's own heals reach other raiders: follow them until no one new turns up.
        var npcs = new HashSet<string>(Names);
        for (var added = true; added;)
        {
            added = false;
            foreach (var (actor, target) in hit)
                if (Healer(actor) && !players.Contains(target)) npcs.Add(target);
            foreach (var (actor, target) in heals)
                if (Healer(actor) && Character(target) && !pets.Contains(target) && !npcs.Contains(target) && players.Add(target))
                    added = true;
        }
        return [.. players.Where(p => Character(p) && !pets.Contains(p)).Select(Tidy).Distinct(Names).Order(StringComparer.Ordinal)];

        bool Healer(string actor)
        {
            if (players.Contains(actor)) return true;
            var at = actor.IndexOf("`s ", StringComparison.Ordinal);
            return at > 0 && players.Contains(actor[..at]);
        }
    }

    // How many characters two rosters share, and whether that makes them the same raid's.
    public static RosterOverlap Compare(IEnumerable<string> mine, IEnumerable<string> theirs)
    {
        var a = mine.Where(Character).ToHashSet(Names);
        var b = theirs.Where(Character).ToHashSet(Names);
        return new(a.Count(b.Contains), a.Count, b.Count);
    }

    // A player's name: letters only, as the game allows. "You" is a log's own character and "Raidmaster" the master log's.
    public static bool Character(string? name) => name is { Length: > 0 and <= 24 } && name.All(char.IsAsciiLetter) &&
        !name.Equals("Raidmaster", StringComparison.OrdinalIgnoreCase) && !name.Equals("You", StringComparison.OrdinalIgnoreCase);

    private static string Tidy(string name) => char.ToUpperInvariant(name[0]) + name[1..].ToLowerInvariant();
}

// Shared: characters on both rosters; Mine and Theirs: each roster's size.
public sealed record RosterOverlap(int Shared, int Mine, int Theirs)
{
    public bool Same => Shared >= RaidRoster.MinShared && Shared >= RaidRoster.MinShare * Math.Min(Mine, Theirs);
}
