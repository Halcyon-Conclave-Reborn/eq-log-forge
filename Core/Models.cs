namespace Forge;

// The kinds after Reset are what a death timeline, the Abilities, Buffs & Debuffs and Crowd Control tabs read; none of
// them is combat, so they never start, extend or split a fight:
// - Ability: Actor activated Spell ("Deadlifts activates Shield Topple Rk. III.").
// - Effect: Spell's message landed on Target (Amount 1; "Deadlifts is fortified by Brell's Stone Balm.") or wore off
//   (Amount 0). Actor is the caster only when the logs show it, as in a caster's own "Your Mesmerize spell has worn off of
//   a gnoll." (Local). Only the game's own spell messages are read, never typed emotes. SpellBook tells buffs from debuffs
//   and how long they last.
// - Interrupt: Actor's Spell was interrupted.
// - Unconscious: Target was knocked unconscious (Amount 1), or came to again (Amount 0).
// - Taunt: Actor taunted Target (Amount 1), or failed to (Amount 0).
// - Speech: a mob, Actor, said, shouted or emoted Text; Target is the raider it named, if any. Never a player's chat.
// - MezBreak: Target, a mesmerized mob, was woken by Actor ("A gnoll has been awakened by Dara."; Actor is empty when
//   the game names no one). A pet's break names the pet. Everyone nearby sees it, so logs share its Signature.
// - Blocked: the log owner's (Actor's) Spell did not take hold on Target, BlockedBy what blocked it ("Your Mammoth's Force
//   Rk. III spell did not take hold on Nova. (Blocked by Arcane Distillect Effect.)"). Only the caster sees it (Local): it
//   reaches the views through Raid.BlockedBuffs.
public enum EventKind
{
    Damage, Heal, Defense, Death, Cast, Identity, Zone, Loading, Fear, ControlLost, FearEnd, ControlEnd,
    Release, Resurrection, Charm, CharmEnd, Loot, Task, Reset,
    Ability, Effect, Interrupt, Unconscious, Taunt, Speech, MezBreak, Blocked
}

// Time is the observer's local wall clock, never converted to the machine's timezone.
public sealed record Observation(DateTime Time, int Line, EventKind Kind, string Actor, string Target,
    long Amount, string Signature, string Text)
{
    public bool IsCombat => Kind is EventKind.Damage or EventKind.Heal or EventKind.Defense or EventKind.Death;
    public bool Exportable => !Local && (IsCombat || Kind is EventKind.Cast or EventKind.Loot or EventKind.Ability or
        EventKind.Effect or EventKind.Interrupt or EventKind.Unconscious or EventKind.Taunt or EventKind.Speech or
        EventKind.MezBreak || (Kind == EventKind.Identity && Actor.Length > 0));
    // An Effect only the log's owner saw (a wear-off, or a landing with no message for others): kept out of the master
    // log, it reaches the views through Raid.OwnEffects. That includes their own spell wearing off someone else. Also a
    // pet's report to its owner ("Fennix told you, 'Attacking a gnoll Master.'"), which reaches them through Raid.PetOwners,
    // and a spell of the owner's that did not take hold (Blocked), through Raid.BlockedBuffs.
    public bool Local { get; init; }
    // What a Blocked spell was blocked by, as the game spells it; "" when the game names nothing.
    public string? BlockedBy { get; init; }
    // The spell, ability or effect a Cast, Ability, Effect or Interrupt names, as the game spells it.
    public string? Spell { get; init; }
    // A heal's bracketed number, what it could have healed ("for 0 (4359) hit points": Amount 0, Asked 4359), so its
    // overheal is Asked - Amount. Null when the line has none, or a negative amount (a tick over time): the overheal is then
    // unknown. Not in the Signature, so logs that word the same heal differently still match.
    public long? Asked { get; init; }
    internal bool ActiveCombat { get; init; }
    // Set only when one character's observations were combined from several files.
    public string? Origin { get; init; }
    // The fields of a loot, roll or hand-out line; set only when Kind is Loot.
    public LootLine? Loot { get; init; }
}

public enum LootAction { Roll, Win, NoOne, Looted, Given, Grabbed, Random, Defeated, MasterLooter, MasterLooterEnd }

// Player is the character named in the line, with "you" replaced by the log's owner. Source is the corpse or chest
// exactly as the game wrote it: chests and other objects end with a space ("an ornate chest "). For Defeated, Source is
// the announced name and Player the person congratulated. Low and High are a /random's range.
public sealed record LootLine(LootAction Action, string Player, string Item, int Count, int Roll, bool Need, string Source)
{
    public int Low { get; init; }
    public int High { get; init; }
    public bool IsObject => Source.EndsWith(' ');
}

public sealed record LogSource(string Path, string? Entry, string Character, string Server)
{
    public string Label => Entry is null ? System.IO.Path.GetFileName(Path) :
        $"{System.IO.Path.GetFileName(Path)} : {System.IO.Path.GetFileName(Entry)}";
    public bool NeedsIdentity => string.IsNullOrWhiteSpace(Character) || string.IsNullOrWhiteSpace(Server);

    public bool SameFile(LogSource other) =>
        Path.Equals(other.Path, StringComparison.OrdinalIgnoreCase) && Entry == other.Entry;

    public LogSource Identify(string character, string server)
    {
        character = character.Trim();
        server = server.Trim();
        if (character.Length is < 1 or > 24 || !character.All(char.IsAsciiLetter) ||
            character.Equals("Raidmaster", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Enter the character who recorded this log, using letters only. Raidmaster is reserved.");
        if (server.Length is < 1 or > 32 || !server.All(char.IsAsciiLetterOrDigit))
            throw new ArgumentException("Enter the server short name using letters and numbers only, for example teek.");
        return this with
        {
            Character = char.ToUpperInvariant(character[0]) + character[1..].ToLowerInvariant(),
            Server = server.ToLowerInvariant()
        };
    }
}

public sealed record Capture(LogSource Source, IReadOnlyList<Observation> Events)
{
    // What each file read shows of keeping its owner's spells that did not take hold (Raid.BlockRecorders).
    internal IReadOnlyList<BlockEvidence> BlockFiles { get; init; } = [];
    internal bool KeepsBlocks => BlockEvidence.Judge(BlockFiles).Contains(true);
    // On this log's own clock, when some file keeps them: the times only files that don't keep them cover.
    internal List<(DateTime From, DateTime To)> BlocksUnkept =>
        BlockEvidence.Unkept(BlockFiles, BlockEvidence.Judge(BlockFiles));
    internal Observation? PriorZone { get; init; }
    internal DateTime? FirstStamp { get; init; }
    internal DateTime? LastStamp { get; init; }
}
public sealed record FileSpan(DateTime First, DateTime Last)
{
    public bool Contains(DateTime time) => time >= First && time <= Last;
}
public sealed record Alignment(string Character, int? Offset, int Evidence, string Reason);
public sealed record Witness(string Character, Observation Event);
public sealed record UnionEvent(DateTime Time, IReadOnlyList<Witness> Witnesses, bool Uncertain)
{
    public Observation Representative => Witnesses[0].Event;
    public bool PossibleLag { get; internal set; }
    // A one-second match in the direction these logs' clocks consistently lean: counted once, like Uncertain, but expected.
    public bool LeanMatch { get; init; }
}

// Late's log stamps shared events a second after Early's in Agree one-second matches, and before it in Against.
public sealed record ClockLean(string Early, string Late, int Agree, int Against)
{
    public bool Learned { get; init; }
    public double Share => Agree + Against == 0 ? 0 : (double)Agree / (Agree + Against);
}

public sealed record Reconstruction(IReadOnlyList<Alignment> Alignments, IReadOnlyList<UnionEvent> Events)
{
    public IReadOnlyList<ClockLean> Leans { get; init; } = [];
}
