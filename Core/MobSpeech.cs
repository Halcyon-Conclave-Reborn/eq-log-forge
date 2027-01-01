using System.Text;
using System.Text.RegularExpressions;

namespace Forge;

// Which speakers in one log's window are mobs, so their says, shouts and emotes can be kept as Speech. A player's /say,
// /shout and /em look exactly like a mob's. A say or shout is kept from a name no player can have (several words, a
// backtick, an apostrophe or a digit) when none of its words is a player's name ("Bob the Great" is Bob's crafted emote);
// an emote from such a name only once it fought a raider. A one-word name must be shown as a mob by the window: it targets
// it as an NPC, announces it "defeated by a group of hardy adventurers", shows it rending, mauling, goring or stinging a
// raider, or shows it fighting raiders. Even then any sign of a player by that name anywhere in the log drops it: in the
// raid or group, invited, targeted as a player, in /who, looting, rolling or winning loot, named as a pet's leader or
// owner, in player-only chat or a tell either way, or healed by a player for at least RaidSide.MinHeal. A raider charmed
// by a mob fights the raid like one, so their says could slip in from a log that never shows them as a player. Feed every
// line of the window to See and every other line of the file to SeeElsewhere, call Finish, then pass this to
// EqParser.Parse for the lines it found nothing in. Tells and chat channels are never kept.
public sealed partial class MobSpeech
{
    private const int MaxEmoteSpeakers = 2;
    // Attacks seen only from monsters. Players with an illusion bite, claw and smash, so those prove nothing.
    private static readonly string[] MonsterAttacks = ["rend", "maul", "gore", "sting"];
    private readonly string character;
    private readonly HashSet<string> players = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, HashSet<string>> opponents = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, HashSet<string>> healed = new(StringComparer.OrdinalIgnoreCase);
    private readonly EqParser.HealWordings wordings;
    private readonly HashSet<string>.AlternateLookup<ReadOnlySpan<char>> playerLookup;
    // One-word names the game itself shows as NPCs, and those seen with a monster's attack and whom they attacked.
    private readonly HashSet<string> npcs = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, HashSet<string>> monsterAttacks = new(StringComparer.OrdinalIgnoreCase);
    private readonly List<string> emoteLines = [];
    private readonly HashSet<string> mobs = new(StringComparer.OrdinalIgnoreCase);
    // Accepted emote lines and the mob that starts each.
    private readonly Dictionary<string, string> emotes = new(StringComparer.Ordinal);
    private bool finished;

    public MobSpeech(string character)
    {
        this.character = character;
        players.Add(character);
        wordings = new(character, NothingElse);
        playerLookup = players.GetAlternateLookup<ReadOnlySpan<char>>();
    }

    // One line of the window and what EqParser.Parse made of it without speakers.
    public void See(string action, Observation? parsed)
    {
        if (finished) throw new InvalidOperationException("Finish was already called.");
        Players(action, parsed);
        if (parsed is null)
        {
            if (MaybeEmote(action) && !PlayerChat().IsMatch(action)) emoteLines.Add(action);
            return;
        }
        switch (parsed.Kind)
        {
            case EventKind.Damage or EventKind.Defense or EventKind.Death when parsed.Actor.Length > 0 && parsed.Target.Length > 0:
                Pair(opponents, parsed.Actor, parsed.Target);
                Pair(opponents, parsed.Target, parsed.Actor);
                if (parsed.Kind != EventKind.Death && IsMonsterAttack(parsed.Signature)) Pair(monsterAttacks, parsed.Actor, parsed.Target);
                break;
            case EventKind.Identity when parsed.Actor.Length == 0 && parsed.Signature.Contains("|NPC|", StringComparison.Ordinal):
                npcs.Add(parsed.Target);
                break;
            case EventKind.Loot when parsed.Loot is { Action: LootAction.Defeated } defeated:
                npcs.Add(defeated.Source);
                break;
        }
    }

    // A line of the file outside the window: only a sign of a player counts there. Most lines are let through unparsed,
    // and so are most heals and pets' lines, which a whole log holds by the hundred thousand and which mostly repeat what
    // is known: a heal worded like one already parsed is read from its wording, a passive heal is passed over
    // (EqParser.HealWordings), and a pet's line is parsed only while it names an owner not yet known as a player.
    public void SeeElsewhere(DateTime time, int line, ReadOnlySpan<char> action)
    {
        if (finished) throw new InvalidOperationException("Finish was already called.");
        if (!MaybeShown(action)) return;
        var heal = action.Contains(" healed ", StringComparison.OrdinalIgnoreCase);
        var pet = action.Contains("`s ", StringComparison.Ordinal);
        if (!pet || OwnersKnown(action))
        {
            if (heal && wordings.TryRead(action, out var healer, out var target, out var amount))
            {
                if (healer.Length > 0 && amount >= RaidSide.MinHeal) Pair(healed, healer, target);
                return;
            }
            if (!heal && NothingElse(action)) return;
        }
        var text = action.ToString();
        Players(text, wordings.Parse(time, line, text));
    }

    // Words that may show a player: a heal, a pet's owner, player-only chat, a tell either way, a raid or group notice,
    // "Targeted (", a pet's "My leader is", /who, an invitation, a tell to someone offline. AnyCase ones match in any
    // case. Loot lines (EqParser.MaybeLoot) may too.
    internal static readonly (string Word, bool AnyCase)[] Signs =
    [
        (" healed ", true), ("`s ", false), (" tell", false), (" told you", false), (" out of character", false),
        (" auctions", false), (" raid.", true), (" group.", true), ("Targeted (", false), ("'My leader is ", true), ("] ", false),
        ("You told ", true), ("invite", true), (" not online", false)
    ];

    // Whether the line holds one of Signs or may be loot.
    internal static bool Shown(ReadOnlySpan<char> action)
    {
        foreach (var (word, anyCase) in Signs)
            if (action.Contains(word, anyCase ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal)) return true;
        return EqParser.MaybeLoot(action);
    }

    // Shown in one pass over the line, for the millions of lines of a whole log, nearly all showing nothing. In ASCII a
    // word can only start where the line has its first character (in either case for AnyCase words), or, for a word that
    // starts with a space, a space followed by its second character; each is looked for there. Other lines go to Shown.
    // Each of Signs and EqParser.LootWords must be here (MobSpeechTests checks).
    internal static bool MaybeShown(ReadOnlySpan<char> action)
    {
        const StringComparison Exact = StringComparison.Ordinal, AnyCase = StringComparison.OrdinalIgnoreCase;
        if (!Ascii.IsValid(action)) return Shown(action);
        if (EqParser.LootStart(action)) return true;
        for (var i = 0; i < action.Length; i++)
        {
            switch (action[i])
            {
                case ' ' when i + 1 < action.Length:
                    var rest = action[i..];
                    switch (action[i + 1] | 0x20)
                    {
                        case 'h': if (rest.StartsWith(" healed ", AnyCase) || rest.StartsWith(" hardy adventurers! ", Exact)) return true; break;
                        case 't': if (rest.StartsWith(" tell", Exact) || rest.StartsWith(" told you", Exact)) return true; break;
                        case 'o': if (rest.StartsWith(" out of character", Exact)) return true; break;
                        case 'a': if (rest.StartsWith(" auctions", Exact)) return true; break;
                        case 'r':
                            if (rest.StartsWith(" raid.", AnyCase) || rest.StartsWith(" rolled a ", Exact) || rest.StartsWith(" roll on ", Exact))
                                return true;
                            break;
                        case 'g':
                            if (rest.StartsWith(" group.", AnyCase) || rest.StartsWith(" given to ", Exact) || rest.StartsWith(" grabbed ", Exact))
                                return true;
                            break;
                        case 'n': if (rest.StartsWith(" not online", Exact)) return true; break;
                        case 'd': if (rest.StartsWith(" delegated Raid Master Looter.", Exact)) return true; break;
                    }
                    break;
                case '`': if (action[i..].StartsWith("`s ", Exact)) return true; break;
                case 'T': if (action[i..].StartsWith("Targeted (", Exact)) return true; break;
                case '\'': if (action[i..].StartsWith("'My leader is ", AnyCase)) return true; break;
                case ']': if (action[i..].StartsWith("] ", Exact)) return true; break;
                case 'y' or 'Y': if (action[i..].StartsWith("You told ", AnyCase)) return true; break;
                case 'i' or 'I': if (action[i..].StartsWith("invite", AnyCase)) return true; break;
            }
        }
        return false;
    }

    // Besides a heal and pets' names, nothing in the line can show a player. The same for lines that differ only in digits
    // (EqParser.HealWordings keeps its answer for them).
    private static bool NothingElse(ReadOnlySpan<char> action) => !ParsedSign(action) && !TextSign(action);

    // What EqParser reads a player from besides heals and pets' names (raid and group notices, "Targeted (", a pet's "My
    // leader is", loot), looked for as EqParser does.
    private static bool ParsedSign(ReadOnlySpan<char> action) =>
        action.Contains(" raid.", StringComparison.OrdinalIgnoreCase) || action.Contains(" group.", StringComparison.OrdinalIgnoreCase) ||
        action.Contains("Targeted (", StringComparison.OrdinalIgnoreCase) ||
        action.Contains("'My leader is ", StringComparison.OrdinalIgnoreCase) || EqParser.MaybeLoot(action);

    // What Players reads from the text alone, besides pets' owners.
    private static bool TextSign(ReadOnlySpan<char> action) =>
        PlayerChat().IsMatch(action) || Outgoing().IsMatch(action) || Who().IsMatch(action);

    // Whether every name just before a "`s " is a known player's, so the line can't show a new pet owner.
    private bool OwnersKnown(ReadOnlySpan<char> action)
    {
        for (int from = 0, at; (at = action[from..].IndexOf("`s ", StringComparison.Ordinal)) >= 0; from += at + 3)
        {
            var end = from + at;
            var start = end;
            while (start > 0 && char.IsAsciiLetter(action[start - 1])) start--;
            // The name patterns may take a letter beyond ASCII as one of theirs: such a name is left to the parser.
            if (start > 0 && !char.IsAscii(action[start - 1]) ||
                end - start is > 0 and <= 24 && !playerLookup.Contains(action[start..end])) return false;
        }
        return true;
    }

    // Signs of a player: player-only chat, tells either way, invitations, /who, raid and group notices, "Targeted
    // (Player): Bob", "Fido says, 'My leader is Bob.'", loot lines, pet owners and heals (closed over in Finish).
    private void Players(string action, Observation? parsed)
    {
        if (PlayerChat().Match(action) is { Success: true } chat) players.Add(chat.Groups["name"].Value);
        else if (Outgoing().Match(action) is { Success: true } outgoing) players.Add(outgoing.Groups["name"].Value);
        else if (Who().Match(action) is { Success: true } who) players.Add(who.Groups["name"].Value);
        else if (action.Contains("`s ", StringComparison.Ordinal))
            foreach (Match owner in OwnedPet().Matches(action)) players.Add(owner.Groups["owner"].Value);
        if (parsed is null) return;
        switch (parsed.Kind)
        {
            // As in RaidSide, a heal of a few hit points proves nothing: some nukes "heal" the mob they hit.
            case EventKind.Heal when parsed.Amount >= RaidSide.MinHeal && parsed.Actor.Length > 0 && parsed.Target.Length > 0:
                Pair(healed, parsed.Actor, parsed.Target);
                break;
            case EventKind.Identity when parsed.Signature.Contains("|PLAYER|", StringComparison.Ordinal) ||
                parsed.Signature.Contains("|PET LEADER|", StringComparison.Ordinal) || EqParser.IsPetReport(parsed):
                players.Add(parsed.Target);
                break;
            case EventKind.Identity when parsed.Actor.Length > 0 && !parsed.Signature.Contains("|NPC|", StringComparison.Ordinal):
                players.Add(parsed.Actor);
                break;
            case EventKind.Loot when parsed.Loot is { Player.Length: > 0 } loot:
                players.Add(loot.Player);
                break;
        }
        PetOwner(parsed.Actor);
        PetOwner(parsed.Target);
    }

    public void Finish()
    {
        if (finished) return;
        finished = true;
        var queue = new Queue<string>(players);
        while (queue.TryDequeue(out var healer))
            if (healed.TryGetValue(healer, out var targets))
                foreach (var target in targets)
                    if (players.Add(target)) queue.Enqueue(target);
        foreach (var (name, others) in opponents)
            if (!IsRaider(name) && others.Any(IsRaider)) mobs.Add(name);
        foreach (var name in npcs.Concat(monsterAttacks.Where(a => a.Value.Any(IsRaider)).Select(a => a.Key)))
            if (OneWord().IsMatch(name) && !IsRaider(name)) mobs.Add(name);
        // Words that follow a raider, a name the window doesn't know as a mob, or more than two mobs are a spell's message
        // landing on whoever it hits, not an emote. Two allows a pair of bosses sharing their lines.
        var subjects = new Dictionary<string, HashSet<string>?>(StringComparer.OrdinalIgnoreCase);
        var found = new List<(string Line, string Subject, string Words)>();
        foreach (var line in emoteLines)
        {
            var subject = Subject(line);
            var rest = line[(subject.Length + 1)..];
            if (!subjects.TryGetValue(rest, out var seen)) subjects[rest] = seen = new(StringComparer.OrdinalIgnoreCase);
            if (seen is null) continue;
            if (!IsMob(subject) || seen.Add(subject) && seen.Count > MaxEmoteSpeakers) subjects[rest] = null;
            else if (!StateVerb().IsMatch(rest)) found.Add((line, subject, rest));
        }
        foreach (var (line, subject, rest) in found)
            if (subjects[rest] is not null) emotes[line] = subject;
    }

    // A one-word name with proof from the window (fighting raiders counts) and no sign of a player; a longer one once it
    // fought a raider. Emotes need this; says and shouts from longer names don't (SurelyMob).
    public bool IsMob(string name) => finished ? mobs.Contains(name) : throw new InvalidOperationException("Call Finish first.");

    // A line worth holding until Finish: a say or shout, or a sentence that may be an emote.
    public static bool MaybeSpeech(string action) => Said().IsMatch(action) || MaybeEmote(action);

    internal Observation? Read(DateTime time, int line, string owner, string action)
    {
        if (!finished || !owner.Equals(character, StringComparison.OrdinalIgnoreCase)) return null;
        string actor, type, words, text;
        if (Said().Match(action) is { Success: true } said)
        {
            actor = said.Groups["actor"].Value;
            type = said.Groups["verb"].Value.ToLowerInvariant();
            words = said.Groups["text"].Value;
            var quote = said.Groups["quote"].Value;
            if (!SurelyMob(actor)) return null;
            text = $"{actor} {type}, {quote}{words}{quote}";
        }
        else if (emotes.TryGetValue(action, out var subject))
        {
            (actor, type, words, text) = (subject, "emote", action[(subject.Length + 1)..], action);
        }
        else return null;

        // The raider a line names. "You" is no help: every observer sees "Bob injects poison into your corpse."
        var target = Words().Matches(words).Select(w => w.Value).FirstOrDefault(w => char.IsAsciiLetterUpper(w[0]) &&
            players.Contains(w) && !w.Equals("you", StringComparison.OrdinalIgnoreCase)) ?? "";
        // Target depends on who the log knows, so the Signature leaves it out and still agrees across logs.
        return new(time, line, EventKind.Speech, actor, target, 0,
            FormattableString.Invariant($"{EventKind.Speech}|{actor}||{type}|0|{words}").ToUpperInvariant(), text);
    }

    private bool SurelyMob(string actor)
    {
        // A crafted emote ("Bob the Great says, 'hi'") starts with its player's name.
        if (Words().Matches(actor).Any(w => players.Contains(w.Value))) return false;
        return OneWord().IsMatch(actor) ? IsMob(actor) : true;
    }

    private static bool IsMonsterAttack(string signature)
    {
        var type = signature.Split('|') is { Length: > 3 } fields ? fields[3] : "";
        return MonsterAttacks.Any(attack => type.StartsWith(attack, StringComparison.OrdinalIgnoreCase));
    }


    private bool IsRaider(string name) =>
        players.Contains(name) || name.IndexOf("`s ", StringComparison.Ordinal) is > 0 and var at && players.Contains(name[..at]);

    private void PetOwner(string name)
    {
        if (name.IndexOf("`s ", StringComparison.Ordinal) is > 0 and var at && OneWord().IsMatch(name.AsSpan(0, at)))
            players.Add(name[..at]);
    }

    // The longest name the window knows that starts the line, else its first word.
    private string Subject(string line)
    {
        string? best = null;
        for (int at = line.IndexOf(' '); at > 0; at = line.IndexOf(' ', at + 1))
        {
            var name = line[..at];
            if (IsMob(name) || players.Contains(name)) best = name;
        }
        return best ?? line[..line.IndexOf(' ')];
    }

    private static void Pair(Dictionary<string, HashSet<string>> pairs, string from, string to)
    {
        if (!pairs.TryGetValue(from, out var set)) pairs[from] = set = new(StringComparer.OrdinalIgnoreCase);
        set.Add(to);
    }

    private static bool MaybeEmote(string action) =>
        action.Length is > 3 and <= 256 && action[^1] is '.' or '!' && char.IsAsciiLetter(action[0]) &&
        action.Contains(' ') && !action.Contains('"') && !action.StartsWith("You ", StringComparison.OrdinalIgnoreCase) &&
        !action.StartsWith("Your ", StringComparison.OrdinalIgnoreCase) && !Chat().IsMatch(action);

    // Lines only players write: tells, guild, raid, group and channel chat, out of character and auctions.
    [GeneratedRegex(@"\A(?<name>[a-z]{1,24}) (?:tells (?:the (?:guild|raid|group|party|fellowship)|you|[a-z0-9 ]{1,40}:[0-9]{1,3})|told you|" +
        "says out of character|shouts out of character|auctions)[ ,]", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex PlayerChat();

    // The owner's side of a player's lines: "You told bob, 'hi'", "You told Bob '[queued], hi'", invitations either way,
    // and a tell to someone offline.
    [GeneratedRegex(@"\A(?:You told (?<name>[a-z]{1,24})[ ,]|You (?:have )?invited? (?<name>[a-z]{1,24}) to join |" +
        @"(?<name>[a-z]{1,24}) (?:has invited|invites) you to join |You have been invited to join (?:a|the) raid by (?<name>[a-z]{1,24})\b|" +
        @"(?<name>[a-z]{1,24}) is not online at this time)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Outgoing();

    // A /who line: "[115 Cleric] Bob (Dark Elf) <Guild>", "[ANONYMOUS] Bob", " AFK [115 Cleric] Bob".
    [GeneratedRegex(@"\A(?:(?:AFK|LFG|<LFG>|\*GM\*) +)*\[(?:ANONYMOUS|[0-9]{1,3} [a-z ()]{1,40})\] +(?<name>[a-z]{1,24})\b",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Who();

    [GeneratedRegex(@"\b(?<owner>[a-z]{1,24})`s (?:warder|ward|familiar|pet)\b", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex OwnedPet();

    [GeneratedRegex(@"\A(?<actor>[a-z][a-z0-9 '`-]{0,63}?) (?<verb>says|shouts),? (?<quote>['""])(?<text>[^\r\n]{0,400}?)\k<quote>\z",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Said();

    [GeneratedRegex(@"\b(?:says?|tells?|told|shouts?|auctions?|whispers?|ooc|guildsay|emotes?)\b|, *['""]",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Chat();

    // "Bob is …", "Bob's …" and "Bob resisted …" are spell and status messages, not emotes.
    [GeneratedRegex(@"\A(?:(?:is|are|was|were|has|have|had|resist(?:s|ed)?)\b|['`]s\b)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex StateVerb();

    [GeneratedRegex("[a-z]+", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Words();

    [GeneratedRegex(@"\A[a-z]{1,24}\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex OneWord();
}
