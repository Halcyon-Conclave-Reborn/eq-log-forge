using System.Text.RegularExpressions;

namespace Forge;

// The game's own messages about abilities, interrupts, consciousness, taunts and mez breaks. Each is read from the owner's
// form ("You activate X.") and from what others see ("Bob activates X."), and its Text is always the line others see, so
// the same moment in several logs gives one Signature.
public static partial class EqParser
{
    private static readonly Regex Ability = Rule($@"(?:(?<actor>you) activate|{Actor} activates) {Spell}\.");
    // Others see the spell's name too ("Bob's Fire Bolt spell is interrupted."), so it is part of the Signature. Names
    // hold no "'s ", so the owner is everything before the first one ("a servant of Fear's Blast of Venom").
    private static readonly Regex Interrupt = Rule($@"(?:(?<actor>your)|{Actor}'s) {Spell} (?<type>spell|combat ability) is interrupted\.");
    private static readonly Regex Unconscious = Rule($@"(?:(?<target>you) have been|{Target} (?:has|have) been) knocked unconscious!|" +
        $@"(?<fall>{Target} falls unconscious\.)|(?<again>(?:(?<target>you) are|{Target} is) conscious again!)");
    private static readonly Regex Taunt = Rule($@"(?:(?<actor>you) have failed|{Actor} failed) to taunt {Target}\.|" +
        $@"(?<improved>{Target} is focused on attacking {Actor} due to an improved taunt\.)");
    // A mesmerized mob woken, and by whom when the game says: everyone nearby sees it, the breaker's pet named as the pet.
    private static readonly Regex Awakened = Rule($@"{Target} has been awakened(?: by {Actor})?\.");
    // The caster's own spell that did not take hold, and on whom: the game names everyone it reached but the caster, whose
    // line has no " on ...". What blocked it, when the game says.
    private static readonly Regex Block = Rule($@"Your {Spell} spell did not take hold(?: on {Target})?\." +
        @"(?: \(Blocked by (?<by>[a-z][a-z0-9 '`,:-]{0,95}?(?: Rk\. ?[IVX]+)?)\.\))?");

    private static bool MaybeBlocked(ReadOnlySpan<char> action) =>
        action.StartsWith("Your ", StringComparison.Ordinal) && action.Contains(" spell did not take hold", StringComparison.Ordinal);

    private static Observation? ParseBlocked(DateTime time, int line, string character, string action)
    {
        if (!Character.IsMatch(character) || Block.Match(action) is not { Success: true } match) return null;
        var spell = match.Groups["spell"].Value;
        var target = match.Groups["target"].Success ? match.Groups["target"].Value : character;
        var by = match.Groups["by"].Value;
        if (spell != spell.Trim() || target != target.Trim() || by != by.Trim()) return null;
        return new(time, line, EventKind.Blocked, character, target, 0,
            FormattableString.Invariant($"{EventKind.Blocked}|{character}|{target}|{spell}|{by}").ToUpperInvariant(), action)
        {
            Spell = spell,
            BlockedBy = by,
            Local = true
        };
    }

    private static Regex? MessageRule(ReadOnlySpan<char> action) =>
        action.EndsWith(" is interrupted.", StringComparison.OrdinalIgnoreCase) ? Interrupt :
        action.EndsWith("conscious again!", StringComparison.OrdinalIgnoreCase) ||
        action.EndsWith(" knocked unconscious!", StringComparison.OrdinalIgnoreCase) ||
        action.EndsWith(" falls unconscious.", StringComparison.OrdinalIgnoreCase) ? Unconscious :
        action.EndsWith(" has been awakened.", StringComparison.OrdinalIgnoreCase) ||
        action.Contains(" has been awakened by ", StringComparison.OrdinalIgnoreCase) ? Awakened :
        action.Contains(" to taunt ", StringComparison.OrdinalIgnoreCase) ||
        action.EndsWith(" due to an improved taunt.", StringComparison.OrdinalIgnoreCase) ? Taunt :
        action.Contains(" activate", StringComparison.OrdinalIgnoreCase) ? Ability : null;

    private static Observation? Message(DateTime time, int line, string character, string action)
    {
        var rule = MessageRule(action);
        if (rule is null || !Character.IsMatch(character) || Speech.IsMatch(action)) return null;
        var match = rule.Match(action);
        if (!match.Success) return null;
        string Who(string key) => match.Groups[key].Value is var name &&
            (name.Equals("you", StringComparison.OrdinalIgnoreCase) || name.Equals("your", StringComparison.OrdinalIgnoreCase))
            ? character : name;
        var actor = Who("actor");
        var target = Who("target");
        var spell = match.Groups["spell"].Value;
        if (actor != actor.Trim() || target != target.Trim() || spell != spell.Trim()) return null;

        Observation Emit(EventKind kind, string type, long amount, string text) =>
            new(time, line, kind, actor, target, amount,
                FormattableString.Invariant($"{kind}|{actor}|{target}|{type}|{amount}|{spell}").ToUpperInvariant(), text)
            {
                Spell = spell.Length > 0 ? spell : null
            };

        if (rule == Ability)
            // Ability names are capitalized; this keeps out lines such as "Bob activates his charm."
            return char.IsAsciiLetterUpper(spell[0]) ? Emit(EventKind.Ability, "activate", 0, $"{actor} activates {spell}.") : null;
        if (rule == Interrupt)
        {
            var type = match.Groups["type"].Value.ToLowerInvariant();
            return Emit(EventKind.Interrupt, type, 0, $"{actor}'s {spell} {type} is interrupted.");
        }
        if (rule == Unconscious)
        {
            // A mob "falls unconscious."; a raider's own log says "You have been knocked unconscious!", which no one else sees.
            if (match.Groups["again"].Success) return Emit(EventKind.Unconscious, "unconscious", 0, $"{target} is conscious again!");
            return Emit(EventKind.Unconscious, "unconscious", 1,
                match.Groups["fall"].Success ? $"{target} falls unconscious." : $"{target} has been knocked unconscious!");
        }
        if (rule == Awakened)
            return Emit(EventKind.MezBreak, "awakened", 1,
                actor.Length > 0 ? $"{target} has been awakened by {actor}." : $"{target} has been awakened.");
        return match.Groups["improved"].Success
            ? Emit(EventKind.Taunt, "taunt", 1, $"{target} is focused on attacking {actor} due to an improved taunt.")
            : Emit(EventKind.Taunt, "taunt", 0, $"{actor} failed to taunt {target}.");
    }
}
