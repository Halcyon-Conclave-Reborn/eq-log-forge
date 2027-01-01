namespace Forge;

// Spell messages, exactly as the game writes them. Everyone nearby sees "<someone><the spell's message for others>"
// ("The Nightmare Clock is rent by a savage maw."); its target sees its own message ("You feel ...") instead, and only
// the target sees the spell's own wear-off message. A target's landing is written as the line the others saw (its name
// and the message for others, the game's own text), so the merged log keeps one copy. A landing with no message for
// others, and every wear-off, is the log owner's alone (Observation.Local): it reaches the views through Raid.OwnEffects,
// never the master log. That includes the caster's own line when one of their spells wears off someone ("Your Mesmerize
// spell has worn off of a gnoll."), which only the caster sees. A typed /em that copies a game message word for word can't
// be told apart; it is kept like the real one.
public sealed partial class SpellTable
{
    private const int MaxSubject = 64;
    // A landing comes at most this long after its cast ends (whole-second stamps, travel time).
    private const int Slack = 3;
    private const string Yours = "Your ", WornOffOf = " spell has worn off of ";

    // An Effect for a spell message, or null: Amount 1 when it landed, 0 when it wore off. Spell is the family, "A / B"
    // when several share the message, or null when too many do.
    public Observation? Landing(DateTime time, int line, string character, string action)
    {
        var text = action.AsSpan().Trim();
        if (text.Length is < 4 or > 256) return null;
        if (goneLookup.TryGetValue(text, out var gone)) return Own(time, line, character, 0, goneLabels[gone], text.ToString());
        if (WornOff(time, line, character, text) is { } worn) return worn;
        if (selfLookup.TryGetValue(text, out var self))
        {
            var spell = selfLabels[self];
            if (selfOther[self] < 0 || Others(time, line, character + others[selfOther[self]]) is not { } seen)
                return Own(time, line, character, 1, spell, text.ToString());
            return spell is null ? seen : seen with { Spell = spell };
        }
        return Others(time, line, action);
    }

    // Whether an owner-only landing ("You feel replenished.") is one other observers have a message for, in words that
    // depend on which of its spells it was.
    public bool SeenByOthers(Observation own) =>
        own is { Kind: EventKind.Effect, Local: true, Amount: > 0 } && selfLookup.TryGetValue(own.Text.AsSpan().Trim(), out var index) &&
        selfSeen[index].Length > 0;

    // Whether another observer's line ("Aria is replenished.") is what they saw of the owner's landing on character.
    public bool SeenAs(Observation own, string character, Observation seen)
    {
        if (!SeenByOthers(own) || seen is not { Kind: EventKind.Effect, Local: false } ||
            !seen.Target.Equals(character, StringComparison.OrdinalIgnoreCase) || seen.Text.Length <= character.Length) return false;
        var message = seen.Text.AsSpan(character.Length).TrimEnd();
        selfLookup.TryGetValue(own.Text.AsSpan().Trim(), out var index);
        foreach (var other in selfSeen[index])
            if (message.Equals(others[other], StringComparison.OrdinalIgnoreCase)) return true;
        return false;
    }

    private static Observation Own(DateTime time, int line, string character, long amount, string? spell, string whole) =>
        new(time, line, EventKind.Effect, "", character, amount,
            $"{EventKind.Effect}||{character}|{whole}|{amount}|{spell}".ToUpperInvariant(), whole) { Spell = spell, Local = true };

    // "Your Mesmerize spell has worn off of a gnoll.": one of the owner's spells wore off someone, which only the caster
    // sees, when it ran out or broke early (a root or mez broken by a hit). Amount 0 with the owner as Actor, Target whom it
    // wore off and Spell its family; only for a spell the table knows, on what reads as a name. "Your pet's ... spell has
    // worn off." names no one and isn't read.
    private Observation? WornOff(DateTime time, int line, string character, ReadOnlySpan<char> text)
    {
        if (!text.StartsWith(Yours, StringComparison.Ordinal) || text[^1] != '.') return null;
        var at = text.IndexOf(WornOffOf, StringComparison.Ordinal);
        if (at <= Yours.Length || !Subject(text[(at + WornOffOf.Length)..^1])) return null;
        var family = SpellBook.Family(text[Yours.Length..at].ToString());
        if (!byName.TryGetValue(family, out var index) && !byName.TryGetValue(Base(family), out index)) return null;
        var (spell, target, whole) = (names[index], text[(at + WornOffOf.Length)..^1].ToString(), text.ToString());
        return new(time, line, EventKind.Effect, character, target, 0,
            $"{EventKind.Effect}|{character}|{target}|{whole}|0|{spell}".ToUpperInvariant(), whole) { Spell = spell, Local = true };
    }

    private Observation? Others(DateTime time, int line, string action)
    {
        var text = action.AsSpan().TrimEnd();
        if (others.Length == 0 || text.Length is < 8 or > 256) return null;
        var hash = Seed;
        int found = -1, at = -1;
        for (var i = text.Length - 1; i > 0; i--)
        {
            hash = Step(hash, text[i]);
            if (text[i] is not (' ' or '\'') ||
                (filter[(hash >> 6) & (ulong)(filter.Length - 1)] & (1UL << (int)(hash & 63))) == 0) continue;
            // The longest message whose subject reads as a name wins.
            if (otherByHash.TryGetValue(hash, out var index) && text[i..].Equals(others[index], StringComparison.OrdinalIgnoreCase) &&
                Subject(text[..i]))
                (found, at) = (index, i);
        }
        if (found < 0) return null;
        var target = text[..at].ToString();
        var spell = otherLabels[found];
        var signature = $"{EventKind.Effect}||{target}|{text[at..]}|1|{spell}".ToUpperInvariant();
        return new(time, line, EventKind.Effect, "", target, 1, signature, text.ToString()) { Spell = spell };
    }

    // A raider ("Deadlifts"), a pet ("Fennix`s warder") or a mob ("a bat", "The Nightmare Clock"): letters, spaces,
    // apostrophes, backticks, hyphens and commas, up to six words, never "you" or anything that reads like chat.
    private static bool Subject(ReadOnlySpan<char> subject)
    {
        if (subject.Length is 0 or > MaxSubject || !char.IsLetter(subject[0]) || !char.IsLetter(subject[^1])) return false;
        var words = 1;
        for (var i = 0; i < subject.Length; i++)
        {
            var c = subject[i];
            if (c == ' ')
            {
                if (subject[i - 1] == ' ' || ++words > 6) return false;
            }
            else if (c is '\'' or '`' or '-') { if (!char.IsLetter(subject[i + 1])) return false; }
            else if (c == ',') { if (subject[i + 1] != ' ') return false; }
            else if (!char.IsAsciiLetter(c)) return false;
        }
        foreach (var range in subject.Split(' '))
            if (ChatWords.Contains(subject[range].TrimEnd(',').ToString(), StringComparer.OrdinalIgnoreCase)) return false;
        return true;
    }

    private static readonly string[] ChatWords = ["you", "your", "yourself", "says", "say", "tells", "told", "shouts", "auctions",
        "whispers", "emotes", "ooc", "guildsay"];

    // Names the caster of each landing that has none when the same log shows exactly one character beginning to cast (or
    // activating) one of its spells shortly before, and the spell when the message names several or, shared by too many,
    // none. The Signature stays as it was, so observers who didn't see the cast still match the line.
    public void AttributeCasters(IList<Observation> events)
    {
        if (names.Length == 0) return;
        var recent = new Dictionary<int, List<(DateTime Time, string Actor)>>();
        var same = StringComparer.OrdinalIgnoreCase;
        for (var i = 0; i < events.Count; i++)
        {
            var e = events[i];
            if (e.Kind is EventKind.Cast or EventKind.Ability && e.Spell is { } cast && e.Actor.Length > 0)
            {
                // A landing names a numbered line by its base when several share its message.
                var family = SpellBook.Family(cast);
                foreach (var name in (string[])[family, Base(family)])
                {
                    if (!byName.TryGetValue(name, out var key)) continue;
                    if (!recent.TryGetValue(key, out var list)) recent[key] = list = [];
                    list.RemoveAll(c => e.Time - c.Time > TimeSpan.FromMinutes(1));
                    if (list.Count == 0 || list[^1] != (e.Time, e.Actor)) list.Add((e.Time, e.Actor));
                }
                continue;
            }
            if (e.Kind != EventKind.Effect || e.Amount == 0 || e.Actor.Length > 0) continue;
            string? caster = null;
            var (spell, clear, mixed) = (-1, true, false);
            foreach (var family in e.Spell is { } named ? Families(named) : Candidates(e))
            {
                if (!recent.TryGetValue(family, out var casts)) continue;
                var window = TimeSpan.FromSeconds(castSeconds[family] + Slack);
                foreach (var (time, actor) in casts)
                {
                    if (time > e.Time || e.Time - time > window) continue;
                    if (caster is null) (caster, spell) = (actor, family);
                    else if (!same.Equals(caster, actor)) clear = false;
                    else if (spell != family) mixed = true;
                }
            }
            if (caster is null || !clear) continue;
            if (!mixed) events[i] = e with { Actor = caster, Spell = names[spell] };
            else if (e.Spell is not null) events[i] = e with { Actor = caster };
        }
    }

    private int[] Families(string label) =>
        [.. label.Split(" / ").Select(name => byName.GetValueOrDefault(name, -1)).Where(index => index >= 0)];

    // Every family whose message a landing is, found again from its text: the message others see after the target's
    // name, or the owner's own when no one else sees one.
    private int[] Candidates(Observation e)
    {
        if (e.Local) return selfLookup.TryGetValue(e.Text.AsSpan().Trim(), out var own) ? selfFamilies[own] : [];
        if (e.Target.Length >= e.Text.Length) return [];
        var message = e.Text.AsSpan(e.Target.Length).TrimEnd();
        return otherByHash.TryGetValue(Hash(message), out var index) &&
            message.Equals(others[index], StringComparison.OrdinalIgnoreCase) ? otherFamilies[index] : [];
    }
}
