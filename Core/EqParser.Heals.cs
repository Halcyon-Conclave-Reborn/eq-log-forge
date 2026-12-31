using System.Globalization;

namespace Forge;

public static partial class EqParser
{
    // Heal lines read without the heal rule: MobSpeech looks for players in every heal of a whole log, hundreds of
    // thousands, and most repeat one already read. The wording is everything before the first " for " after " healed "
    // ("Bob healed Ann over time" in "Bob healed Ann over time for 500 (900) hit points by Elixir. (Critical)"). When the
    // rest has the exact shape of a heal's end (HealEnd), no " healed " ends past the wording and the wording has no other
    // " for " after its " healed ", the rule can only split the line where the wording ends: its healer and healed come
    // from the wording alone, as Parse gave them for the first line worded so. A passive heal ("Bob has been healed for
    // 500 hit points.", "Bob is healed by ...") or one in chat gives no heal at all: Parse hands the first to Landing and
    // drops the second. Lines Parse reads by another rule, or might, are left to Parse. No check here tells one digit from
    // another, so each line's answer is kept for the lines that differ from it only in the digits of their amounts, or in
    // any digits for a line with no wording (a whole log holds a few ten thousand such lines).
    internal sealed class HealWordings
    {
        private readonly string character;
        private readonly Func<ReadOnlySpan<char>, bool>? also;
        private readonly Dictionary<string, (string Healer, string Healed)> known = new(StringComparer.Ordinal);
        private readonly Dictionary<string, (string Healer, string Healed)>.AlternateLookup<ReadOnlySpan<char>> wordings;
        // Lines with their amounts' digits turned to zeros: the names read from them, empty names for no heal, or null when
        // Parse must read them.
        private readonly Dictionary<string, (string Healer, string Healed)?> answers = new(StringComparer.Ordinal);
        private readonly Dictionary<string, (string Healer, string Healed)?>.AlternateLookup<ReadOnlySpan<char>> lines;

        // also: a further test for a line to be read here, with the same answer for lines that differ only in digits.
        public HealWordings(string character, Func<ReadOnlySpan<char>, bool>? also = null)
        {
            this.character = character;
            this.also = also;
            wordings = known.GetAlternateLookup<ReadOnlySpan<char>>();
            lines = answers.GetAlternateLookup<ReadOnlySpan<char>>();
        }

        // EqParser.Parse, remembering a heal's names for the lines worded like it.
        public Observation? Parse(DateTime time, int line, string action)
        {
            var parsed = EqParser.Parse(time, line, character, action);
            if (parsed is { Kind: EventKind.Heal, Actor.Length: > 0, Target.Length: > 0 } && Wording(action) is > 0 and var length &&
                Plain(action, length))
                known.TryAdd(action[..length], (parsed.Actor, parsed.Target));
            return parsed;
        }

        // The healer, healed and amount Parse reads from a line worded like a heal it read before, or empty names and 0 when
        // it reads no heal from the line (a passive heal, at most a spell's landing, or chat). False when Parse must read it:
        // a wording not seen yet, anything Parse checks before its rules, a negative amount (it counts only over time) or a
        // huge one, or a line also turns down.
        public bool TryRead(ReadOnlySpan<char> action, out string healer, out string healed, out long amount)
        {
            healer = healed = "";
            amount = 0;
            if (action.Length > 512) return false;
            var length = Wording(action);
            if (length < 0) return Unworded(action);
            // " for 500 (900) hit points": the amount and the amount asked for.
            var from = length + 5;
            var digits = Digits(action[from..]);
            if (digits is 0 or > 15) return false;
            var asked = action[(from + digits)..].StartsWith(" (", StringComparison.Ordinal) ? Digits(action[(from + digits + 2)..]) : 0;
            Span<char> masked = stackalloc char[action.Length];
            action.CopyTo(masked);
            masked.Slice(from, digits).Fill('0');
            if (asked > 0) masked.Slice(from + digits + 2, asked).Fill('0');
            if (!lines.TryGetValue(masked, out var names))
            {
                if (NoHeal(action)) names = ("", "");
                else if (!ByWording(action, length)) names = null;
                else if (wordings.TryGetValue(action[..length], out var wording)) names = wording;
                else return false;
                answers.Add(masked.ToString(), names);
            }
            if (names is not { } found) return false;
            if (found.Healer.Length == 0) return true;
            amount = long.Parse(action.Slice(from, digits), CultureInfo.InvariantCulture);
            if (amount >= 1L << 48) return false;
            (healer, healed) = found;
            return true;
        }

        // A line with no " for " after its " healed " ("Bob has been healed for 500 hit points.") has no heal to read from
        // its words, so only NoHeal can answer for it, the same for every line that differs from it only in digits.
        private bool Unworded(ReadOnlySpan<char> action)
        {
            Span<char> masked = stackalloc char[action.Length];
            action.CopyTo(masked);
            foreach (ref var c in masked)
                if (char.IsAsciiDigit(c)) c = '0';
            if (!lines.TryGetValue(masked, out var names))
            {
                names = NoHeal(action) ? ("", "") : null;
                answers.Add(masked.ToString(), names);
            }
            return names is not null;
        }

        // The heal rule gets the line and gives no heal: Landing reads a passive heal, chat is dropped.
        private bool NoHeal(ReadOnlySpan<char> action) =>
            !Early(action) && RuleOf(action) == Heal && (Passive(action) || Speech.IsMatch(action)) && also?.Invoke(action) != false;

        // The heal rule gets the line and reads its names from the wording alone (see above).
        private bool ByWording(ReadOnlySpan<char> action, int length) =>
            Plain(action, length) && !Early(action) && RuleOf(action) == Heal && !Speech.IsMatch(action) && !Passive(action) &&
            also?.Invoke(action) != false;

        // "Bob healed Ann over time" in "Bob healed Ann over time for 500 hit points.": its length, or -1.
        private static int Wording(ReadOnlySpan<char> action)
        {
            var at = action.IndexOf(" healed ", StringComparison.OrdinalIgnoreCase);
            var end = at < 0 ? -1 : action[(at + 8)..].IndexOf(" for ", StringComparison.Ordinal);
            return end < 0 ? -1 : at + 8 + end;
        }

        // Whether the rule can only split the line where its wording ends (see above).
        private static bool Plain(ReadOnlySpan<char> action, int length)
        {
            var names = action[(action.IndexOf(" healed ", StringComparison.OrdinalIgnoreCase) + 8)..length];
            return !names.Contains(" for ", StringComparison.OrdinalIgnoreCase) &&
                !action[(length - 7)..].Contains(" healed ", StringComparison.OrdinalIgnoreCase) && HealTail.IsMatch(action[length..]);
        }

        private static int Digits(ReadOnlySpan<char> text) =>
            text.IndexOfAnyExceptInRange('0', '9') is var end and >= 0 ? end : text.Length;
    }
}
