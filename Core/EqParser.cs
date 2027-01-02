using System.Globalization;
using System.Text.RegularExpressions;

namespace Forge;

public static partial class EqParser
{
    private static readonly Dictionary<string, EventKind> ObserverMessages = new(StringComparer.OrdinalIgnoreCase)
    {
        ["Returning to Bind Location. Please wait"] = EventKind.Release,
        ["You have returned to your bind point"] = EventKind.Release,
        ["You have returned to your bind location"] = EventKind.Release,
        ["You have been returned to your bind point"] = EventKind.Release,
        ["You have been returned to your bind location"] = EventKind.Release,
        ["You have been resurrected"] = EventKind.Resurrection,
        ["You regain some experience from resurrection"] = EventKind.Resurrection,
        ["You feel weak from your recent return to the living"] = EventKind.Resurrection,
        ["You have been charmed"] = EventKind.Charm,
        ["You are charmed"] = EventKind.Charm,
        ["You are no longer charmed"] = EventKind.CharmEnd,
        ["You lose control of yourself"] = EventKind.ControlLost,
        ["You lost control of yourself"] = EventKind.ControlLost,
        ["You have lost control of yourself"] = EventKind.ControlLost,
        ["You regain control of yourself"] = EventKind.ControlEnd,
        ["You regain control"] = EventKind.ControlEnd,
        ["You have regained control of yourself"] = EventKind.ControlEnd,
        ["You flee in panic"] = EventKind.Fear,
        ["You flee in terror"] = EventKind.Fear,
        ["You freeze in terror"] = EventKind.Fear,
        ["Your mind fills with fear"] = EventKind.Fear,
        ["Your mind is wracked by fear"] = EventKind.Fear,
        ["You are overcome with fear"] = EventKind.Fear,
        ["You are too frightened to fight"] = EventKind.Fear,
        ["You are no longer afraid"] = EventKind.FearEnd
    };
    private static readonly Dictionary<string, EventKind>.AlternateLookup<ReadOnlySpan<char>> ObserverLookup =
        ObserverMessages.GetAlternateLookup<ReadOnlySpan<char>>();

    private const string Name = @"[a-z][a-z0-9 '`,-]{0,78}?";
    private const string Actor = $"(?<actor>{Name})";
    private const string Target = $"(?<target>{Name})";
    private const string Owner = $"(?:(?<actor>your)|{Actor}'s)";
    private const string Spell = @"(?<spell>[a-z][a-z0-9 '`,:-]{0,95}?(?: Rk\. ?[IVX]+)?)";
    private const string Amount = @"(?<amount>[0-9]{1,15})";
    private const string Modifier = "Critical|Lucky|Twincast|Riposte|Strikethrough|Wild Rampage|Rampage|Flurry|" +
        "Headshot|Assassinate|Double Bow Shot|Slay Undead|Locked|Finishing Blow|Deadly Strike|Crippling Blow";
    private const string Tags = @"(?: \((?<tags>(?:" + Modifier + ")(?: +(?:" + Modifier + @"))*)\))?";

    private static readonly string[] Attacks = """
        slash bash crush punch smash backstab bite claw cleave gore hit kick maul pierce reave rend shoot slam
        slice smite stab sting strike sweep
        """.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
    private static readonly Dictionary<string, string> Verbs = Conjugations();
    private static readonly Regex Melee = Rule($"{Actor} (?<verb>{string.Join('|', Verbs.Keys)}) {Target} for {Amount} points? of damage\\.{Tags}");
    private static readonly Regex Direct = Rule($"{Actor} hit {Target} for {Amount} points? of " +
        $@"(?<element>fire|cold|magic|poison|disease|chromatic|prismatic|physical|corruption|unresistable|non-melee) damage by {Spell}\.{Tags}");
    private static readonly Regex Tick = Rule($@"{Target} (?:has|have) taken {Amount} damage " +
        $@"(?:from (?<actor>your) {Spell}|from {Spell} by {Actor}|from {Spell}(?: by )?|by {Spell})\.{Tags}");
    private static readonly Regex Shield = Rule($@"{Target} (?:is|are) (?<effect>pierced|burned|tormented|frozen|chilled|scorched) by " +
        $@"{Owner} (?<spell>thorns|flames|frost|fire|ice|spikes) for {Amount} points of non-melee damage[.!]{Tags}");
    private static readonly Regex ReverseShield = Rule($@"{Target} (?:was|are) chilled to the bone for {Amount} points of non-melee damage[.!]{Tags}");
    private static readonly Regex NonMelee = Rule($@"{Target} (?:was|were) hit by non-melee for {Amount} points of damage\.{Tags}");
    // A heal's end, after its target: " for 500 (900) hit points by Elixir." HealWordings reads it on its own.
    private const string HealEnd = $@" for (?<negative>-)?{Amount}(?: \((?<asked>[0-9]{{1,15}})\))? hit points(?: by {Spell})?\.{Tags}";
    private static readonly Regex Heal = Rule($@"(?:Your ward heals you as it breaks! |You are generously healed\. |{Name} glows with holy light\. |{Name}'s promised interposition is fulfilled |{Name} is soothed by Brell's Soothing Wave\. )?" +
        $@"{Actor}(?: has| have)? healed {Target}(?<hot> over time)?" + HealEnd);
    private static readonly Regex HealTail = Rule(HealEnd);
    private static readonly Regex Defense = Rule($@"{Actor} (?:try|tries) to (?<verb>{string.Join('|', Attacks)}|frenzy on) {Target}, but " +
        $@"(?:(?<miss>miss(?:es)?)|(?<defender>{Name}) (?<result>parry|parries|ripostes?|dodges?|blocks?|(?:is|are) INVULNERABLE)" +
        $@"(?: with (?:your|his|her|its|their) (?<item>shield|staff))?|(?<skin>your|{Name}'s) magical skin absorbs the blow)!{Tags}");
    private static readonly Regex Absorb = Rule($@"(?:(?<target>your)|{Target}'s) magical skin absorbs the damage of {Owner} (?<spell>thorns|flames|frost)\.");
    private static readonly Regex Death = Rule($@"(?:(?<actor>You) have slain {Target}!|{Target} (?:was|has been|have been) slain by {Actor}?!|{Target}(?: has| have)? died\.)");
    private static readonly Regex DivineHeal = Rule($@"(?<actor>The gods) have healed {Target} for {Amount} points of damage\.");
    private static readonly Regex Cast = Rule($@"{Actor} begins? (?:(?<mode>casting|singing) {Spell}\.|to (?<mode>cast a spell|sing a song)\. <{Spell}>)");
    // Group changes are seen only by that group's members (and whoever moved). A mercenary takes a group slot too; its name
    // ("a hired Pyrilen") can't be a player's, so typed text can't pass for one.
    private static readonly Regex Raid = Rule(@"(?:(?<actor>[a-z]{1,24}) (?<raid>(?:has |have )?joined the (?:raid|group)|(?:has|have) left the (?:raid|group)|is now the leader of your raid|(?:is|are) now the leader of your group)|" +
        @"(?<actor>you) (?<raid>have been removed from the group)|(?<actor>a hired [a-z]{1,24}) (?<raid>has (?:joined|left) the group))\.");
    // The game's note that /outputfile raid saved the raid's roster ("RaidRoster_teek-20260830-160329.txt", named for the
    // dumper's clock), which pins that dump to the raid's clock. Only this file name passes, never other /outputfile notes.
    private static readonly Regex RaidDump = Rule(@"Outputfile Complete: (?<target>RaidRoster_[a-z0-9]{1,32}-[0-9]{8}-[0-9]{6}\.txt)");
    private static readonly Regex Frame = Rule($@"Targeted \((?<frame>NPC|Player)\):? +{Target}");
    // Instanced zones can hold a colon: "The Well: Terror in the Dark".
    private static readonly Regex Zone = Rule(@"You have entered (?<target>[a-z][a-z0-9 '`,:-]{0,95}?)\.");
    // A summon naming its master after /pet leader, which EQLogParser uses to assign the pet. Only this exact sentence
    // passes; the names can't hold quotes or commas, so no other speech rides along.
    private static readonly Regex PetLeader = Rule(@"(?<actor>[a-z][a-z0-9 `-]{0,63}?) says,? 'My leader is (?<target>[a-z]{1,24})\.?'");
    // A pet telling its owner what it attacks, a line only the owner's log has. The game writes it, never a player:
    // players' tells read "Bob tells you, '...'", while "told you" is the game speaking for a pet, merchant or trader.
    // Only this exact sentence passes.
    private static readonly Regex PetReport = Rule(@"(?<actor>[a-z][a-z0-9 `-]{0,63}?) told you, 'Attacking (?<what>[a-z][a-z0-9 '`,-]{0,78}?) Master\.'");
    private static readonly Regex ResurrectionXp = Rule(@"You regain some experience from resurrection\. \([0-9]+(?:\.[0-9]+)?%\)");
    private static readonly Regex Character = Rule("[a-z]{1,24}");
    private static readonly Regex Speech = new(@"\b(?:says?|tells?|told|shouts?|auctions?|whispers?|ooc|guildsay|emotes?)\b|, *['""]",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.Compiled);

    // Loot, roll and hand-out lines are system text. Item and chest names may hold words such as "says", so instead of the
    // speech filter each rule is the game's whole sentence: chat is quoted and ends with "'", so it can never match.
    private const string Who = "(?<player>you|[a-z]{1,24})";
    private const string Item = @"(?<item>\S(?:[^\r\n]{0,126}?\S)?)";
    private const string Copies = "(?<copies>an?|[0-9]{1,4})";
    private const string Place = @"(?<source>\S[^\r\n]{0,95}?)";
    private static readonly Regex LootRoll = Rule($@"{Who} rolled a (?<roll>[0-9]{{1,5}}) on (?:{Item})?\.");
    private static readonly Regex LootWin = Rule($@"{Who} won the (?<type>need|greed) roll on (?<count>[0-9]{{1,4}}) item\(s\): " +
        $@"{Item} with a roll of (?<roll>[0-9]{{1,5}})\.");
    private static readonly Regex LootNoOne = Rule($@"No one was interested in the (?<count>[0-9]{{1,4}}) item\(s\): {Item}\. " +
        "These items can be randomed again or will be available to everyone after the corpse unlocks\\.");
    private static readonly Regex Looted = Rule($@"--(?:(?<player>you) have|(?<player>[a-z]{{1,24}}) has) looted {Copies} {Item} from {Place}\.--");
    private static readonly Regex Given = Rule($@"{Copies} {Item} (?:was|were) given to {Who}\.");
    private static readonly Regex Grabbed = Rule($@"{Who} grabbed {Copies} {Item} from {Place}\.");
    private static readonly Regex MagicDie = Rule($@"\*\*A Magic Die is rolled by {Who}\. It could have been any number from " +
        @"(?<low>[0-9]{1,7}) to (?<high>[0-9]{1,7}), but this time it turned up a (?<roll>[0-9]{1,7})\.");
    // The announced name can't hold ":", so a guild MOTD ("GUILD MOTD: Bob - ...", typed text with no quotes) that ends with
    // this sentence never passes.
    private static readonly Regex Defeated = Rule(@"(?<source>[^\s:][^\r\n!:]{0,95}?) has been defeated by a group of hardy adventurers! " +
        "Please join us in congratulating (?<player>[a-z]{1,24}) along with everyone else who participated in this achievement!");
    private static readonly Regex MasterLooter = Rule($@"{Who} (?:(?<end>is|are) no longer|has been|have been) delegated Raid Master Looter\. ?");

    // Shared tasks: in later expansions a raid is one. Whole system sentences like the loot lines: task names are quoted
    // and may hold apostrophes, but chat starts with its speaker and a verb, so it can't pass. Kept in clips, never in the
    // master log. Invitations, "Your task 'X' has been updated." and timers you ask for are left out.
    private const string TaskName = @"'(?<task>[^\r\n]{1,95}?)'";
    private static readonly (Regex Rule, string Type)[] TaskRules =
    [
        (Rule($@"You have been assigned the task {TaskName}\."), "assigned"),
        (Rule($@"You have been removed from the shared task {TaskName}\."), "removed"),
        (Rule($@"(?<actor>[a-z]{{1,24}}) has been removed from your shared task, {TaskName}\."), "removed"),
        (Rule($@"Your shared task, {TaskName}, has ended\."), "ended"),
        (Rule($@"You have received a replay timer for {TaskName}: [0-9dhms:]{{1,40}} remaining\."), "timer")
    ];

    // With the speakers of the log's window, also a mob's say, shout or emote (MobSpeech).
    public static Observation? Parse(DateTime time, int line, string character, string action, MobSpeech? speakers) =>
        Parse(time, line, character, action) ?? speakers?.Read(time, line, character, action);

    public static Observation? Parse(DateTime time, int line, string character, string action)
    {
        if (action.Length is 0 or > 512) return null;
        if (Early(action) && ParseEarly(time, line, character, action) is { } early) return early;

        // Spell landings: Core/SpellMessages.cs.
        Observation? Landing() => Character.IsMatch(character) ? SpellTable.Game.Landing(time, line, character, action) : null;
        var rule = RuleOf(action);
        if (rule is null)
            return action.Equals("LOADING, PLEASE WAIT...", StringComparison.OrdinalIgnoreCase) && Character.IsMatch(character)
                ? new(time, line, EventKind.Loading, character, "", 0, "LOADING", "LOADING, PLEASE WAIT...")
                : Landing();

        if (!Character.IsMatch(character) || rule != PetLeader && rule != PetReport && Speech.IsMatch(action)) return null;
        if (rule == Heal && Passive(action)) return Landing();
        var match = rule.Match(action);
        if (!match.Success) return Landing();
        string Field(string key) => match.Groups[key].Value;
        string Entity(string value) => value.ToLowerInvariant() switch
        {
            "you" or "your" or "yourself" => character,
            "your pet" or "your warder" or "your ward" or "your familiar" => character + "`s " + value[5..].ToLowerInvariant(),
            _ => value
        };

        var actor = Entity(Field("actor"));
        var target = Field("target").ToLowerInvariant() switch
        {
            "itself" or "himself" or "herself" or "themselves" => actor,
            _ => Entity(Field("target"))
        };
        if (actor != actor.Trim() || target != target.Trim()) return null;
        var spell = Field("spell");
        var amount = Field("amount") is { Length: > 0 } digits ? long.Parse(digits, CultureInfo.InvariantCulture) : 0;
        if (amount >= 1L << 48) return null;
        var tags = Field("tags");

        Observation Emit(EventKind kind, string type, string text, long? asked = null)
        {
            var signature = FormattableString.Invariant($"{kind}|{actor}|{target}|{type}|{amount}|{spell}").ToUpperInvariant();
            return new(time, line, kind, actor, target, amount, signature, tags.Length == 0 ? text : $"{text} ({tags})")
            {
                Spell = spell.Length > 0 ? spell : null,
                Asked = asked,
                // Ticks and damage shields can keep crediting a dead player.
                ActiveCombat = rule == Melee || rule == Direct || rule == Defense ||
                    rule == Heal && type == "heal" && match.Groups["actor"].Index == 0
            };
        }

        if (rule == Melee)
        {
            var verb = Verbs[Field("verb")];
            return Emit(EventKind.Damage, verb, $"{actor} {verb} {target} for {amount} points of damage.");
        }
        if (rule == Direct)
        {
            var element = Field("element").ToLowerInvariant();
            // EQ uses the past tense "hit" for spells, even in the third person.
            return Emit(EventKind.Damage, $"direct:{element}", $"{actor} hit {target} for {amount} points of {element} damage by {spell}.");
        }
        if (rule == Tick)
        {
            var source = actor.Length == 0 ? $"by {spell}" : $"from {spell} by {actor}";
            return Emit(EventKind.Damage, "dot", $"{target} has taken {amount} damage {source}.");
        }
        if (rule == Shield)
        {
            var effect = Field("effect").ToLowerInvariant();
            return Emit(EventKind.Damage, $"shield:{effect}", $"{target} is {effect} by {actor}'s {spell} for {amount} points of non-melee damage.");
        }
        if (rule == ReverseShield)
            return Emit(EventKind.Damage, "reverse shield", $"{target} was chilled to the bone for {amount} points of non-melee damage.");
        if (rule == NonMelee)
            return Emit(EventKind.Damage, "non-melee", $"{target} was hit by non-melee for {amount} points of damage.");
        if (rule == Absorb)
            return Emit(EventKind.Defense, "shield absorb", $"{target}'s magical skin absorbs the damage of {actor}'s {spell}.");
        if (rule == DivineHeal)
            return Emit(EventKind.Heal, "heal", $"The gods have healed {target} for {amount} points of damage.");
        if (rule == Heal)
        {
            var hot = Field("hot").Length != 0;
            if (!hot && Field("negative").Length != 0) return null;
            var ask = Field("asked");
            var source = spell.Length == 0 ? "" : $" by {spell}";
            // The game writes the number only when part of the heal was wasted, so it's more than the amount. A tick logged
            // with a negative amount has an unknown overheal; the master log writes it without its minus, and a number not
            // above the amount gives it away there.
            var asked = ask.Length > 0 && Field("negative").Length == 0 ? long.Parse(ask, CultureInfo.InvariantCulture) : 0;
            return Emit(EventKind.Heal, hot ? "hot" : "heal",
                $"{actor} healed {target}{(hot ? " over time" : "")} for {amount}{(ask.Length > 0 ? $" ({ask})" : "")} hit points{source}.",
                asked > amount ? asked : null);
        }
        if (rule == Defense)
        {
            var verb = Field("verb").ToLowerInvariant();
            var result = Field("result").ToLowerInvariant() switch
            {
                "parry" or "parries" => "parries",
                "riposte" or "ripostes" => "ripostes",
                "block" or "blocks" => "blocks",
                "dodge" or "dodges" => "dodges",
                "is invulnerable" or "are invulnerable" => "is INVULNERABLE",
                _ => Field("miss").Length > 0 ? "misses" : "absorbs"
            };
            var defender = Field("defender");
            if (result == "absorbs")
            {
                var skin = Field("skin");
                defender = skin.EndsWith("'s", StringComparison.OrdinalIgnoreCase) ? skin[..^2] : skin;
            }
            if (result != "misses" && !Entity(defender).Equals(target, StringComparison.OrdinalIgnoreCase)) return null;
            var outcome = result switch
            {
                "misses" => "misses",
                "absorbs" => $"{target}'s magical skin absorbs the blow",
                _ => $"{target} {result}"
            };
            if (Field("item") is { Length: > 0 } item)
            {
                if (result != "blocks") return null;
                outcome += $" with their {item.ToLowerInvariant()}";
            }
            return Emit(EventKind.Defense, $"{verb}:{result}", $"{actor} tries to {verb} {target}, but {outcome}!");
        }
        if (rule == Death)
            return Emit(EventKind.Death, "death", actor.Length > 0 ? $"{target} was slain by {actor}!" : $"{target} died.");
        if (rule == Cast)
        {
            var mode = Field("mode").StartsWith("sing", StringComparison.OrdinalIgnoreCase) ? "singing" : "casting";
            return Emit(EventKind.Cast, mode, $"{actor} begins {mode} {spell}.");
        }
        if (rule == Raid)
        {
            var status = Field("raid").ToLowerInvariant() switch
            {
                "has left the raid" or "have left the raid" => "has left the raid",
                "has left the group" or "have left the group" or "have been removed from the group" => "has left the group",
                "joined the group" or "has joined the group" or "have joined the group" => "has joined the group",
                "is now the leader of your raid" => "is now the leader of your raid",
                "is now the leader of your group" or "are now the leader of your group" => "is now the leader of your group",
                _ => "joined the raid"
            };
            return Emit(EventKind.Identity, status, $"{actor} {status}.");
        }
        if (rule == Frame)
        {
            var frame = Field("frame").Equals("NPC", StringComparison.OrdinalIgnoreCase) ? "NPC" : "Player";
            return Emit(EventKind.Identity, frame, $"Targeted ({frame}): {target}");
        }
        if (rule == PetLeader)
            return Emit(EventKind.Identity, "pet leader", $"{actor} says, 'My leader is {target}.'");
        if (rule == RaidDump)
        {
            actor = character;
            return Emit(EventKind.Identity, "raid dump", $"Outputfile Complete: {target}");
        }
        if (rule == PetReport)
        {
            target = character;
            return Emit(EventKind.Identity, "pet report", $"{actor} told {target}, 'Attacking {Field("what")} Master.'") with { Local = true };
        }
        if (target.Equals("a safe area", StringComparison.OrdinalIgnoreCase) ||
            target.StartsWith("an area where ", StringComparison.OrdinalIgnoreCase)) return null;
        actor = character;
        return Emit(EventKind.Zone, "zone", $"You have entered {target}.");
    }

    // Whether the line may be one Parse reads before its rules (ParseEarly, which looks for nothing beyond this).
    // HealWordings relies on it.
    private static bool Early(ReadOnlySpan<char> action) =>
        MaybeLoot(action) || MaybeTask(action) || RaidResets.RaidOf(action) is not null ||
        action.StartsWith("You regain ", StringComparison.OrdinalIgnoreCase) || ObserverSignal(action) is not null ||
        MaybeBlocked(action) || MessageRule(action) is not null;

    private static Observation? ParseEarly(DateTime time, int line, string character, string action)
    {
        if (MaybeLoot(action) && Character.IsMatch(character) && ParseLoot(time, line, character, action) is { } loot)
            return loot;
        if (MaybeTask(action) && Character.IsMatch(character) && ParseTask(time, line, character, action) is { } task)
            return task;
        if (RaidResets.RaidOf(action) is { } reset && Character.IsMatch(character))
            return new(time, line, EventKind.Reset, character, reset, 0,
                FormattableString.Invariant($"{EventKind.Reset}|{action}").ToUpperInvariant(), action);
        if (action.StartsWith("You regain ", StringComparison.OrdinalIgnoreCase) &&
            ResurrectionXp.IsMatch(action) && Character.IsMatch(character))
            return new(time, line, EventKind.Resurrection, character, "", 0, nameof(EventKind.Resurrection), action);
        if (ObserverSignal(action) is { } signal && Character.IsMatch(character))
            return new(time, line, signal, character, "", 0, signal.ToString(), action);
        if (MaybeBlocked(action)) return ParseBlocked(time, line, character, action);
        return Message(time, line, character, action);
    }

    private static EventKind? ObserverSignal(ReadOnlySpan<char> action) =>
        (action.StartsWith("You", StringComparison.OrdinalIgnoreCase) ||
            action.StartsWith("Returning to Bind", StringComparison.OrdinalIgnoreCase)) &&
        ObserverLookup.TryGetValue(action.TrimEnd(".!"), out var signal) ? signal : null;

    // The rule a line is read by, from the words it holds.
    private static Regex? RuleOf(ReadOnlySpan<char> action) =>
        Has(action, "'My leader is ") ? PetLeader :
        Has(action, " told you, 'Attacking ") ? PetReport :
        Has(action, "The gods have healed ") ? DivineHeal :
        Has(action, " points of damage.") || Has(action, " point of damage.") ? (Has(action, " hit by non-melee ") ? NonMelee : Melee) :
        Has(action, " damage by ") && (Has(action, " points of ") || Has(action, " point of ")) ? Direct :
        Has(action, " taken ") ? Tick :
        Has(action, " points of non-melee damage") ? (Has(action, " chilled to the bone ") ? ReverseShield : Shield) :
        Has(action, " healed ") ? Heal :
        Has(action, ", but ") ? Defense :
        Has(action, " magical skin absorbs the damage of ") ? Absorb :
        Has(action, " slain ") || Has(action, " died.") ? Death :
        Has(action, " begin") ? Cast :
        Has(action, " raid.") || Has(action, " group.") ? Raid :
        Has(action, "Targeted (") ? Frame :
        Has(action, "You have entered ") ? Zone :
        Has(action, "Outputfile Complete: RaidRoster_") ? RaidDump : null;

    // Passive ticks have no healer; "over time" is not the name of a recipient.
    private static bool Passive(ReadOnlySpan<char> action) =>
        Has(action, " been healed ") || Has(action, " is healed ") || Has(action, " are healed ") || Has(action, " was healed ");

    // A pet's report to its owner (Actor, the pet; Target, the owner), which stays in its log: never merged or exported.
    internal static bool IsPetReport(Observation e) =>
        e is { Kind: EventKind.Identity, Local: true } && e.Signature.Contains("|PET REPORT|", StringComparison.Ordinal);

    // The mob a pet's report says it attacks.
    internal static string PetReportMob(Observation e) =>
        e.Text[(e.Actor.Length + " told ".Length + e.Target.Length + ", 'Attacking ".Length)..^" Master.'".Length];

    private static bool Has(ReadOnlySpan<char> action, string fragment) => action.Contains(fragment, StringComparison.OrdinalIgnoreCase);

    // Words one of which a loot line holds, unless it starts as LootStart says.
    internal static readonly string[] LootWords =
        [" rolled a ", " roll on ", " given to ", " grabbed ", " hardy adventurers! ", " delegated Raid Master Looter."];

    internal static bool MaybeLoot(ReadOnlySpan<char> action)
    {
        if (LootStart(action)) return true;
        foreach (var word in LootWords)
            if (action.Contains(word, StringComparison.Ordinal)) return true;
        return false;
    }

    internal static bool LootStart(ReadOnlySpan<char> action) =>
        action.StartsWith("--", StringComparison.Ordinal) && action.EndsWith(".--", StringComparison.Ordinal) ||
        action.StartsWith("No one was interested in the ", StringComparison.Ordinal) ||
        action.StartsWith("**A Magic Die is rolled by ", StringComparison.Ordinal);

    private static Observation? ParseTask(DateTime time, int line, string character, string action) =>
        ReadTask(character, action) is (var type, var task)
            ? new(time, line, EventKind.Task, character, task, 0,
                FormattableString.Invariant($"{EventKind.Task}|{type}|{character}|{task}").ToUpperInvariant(), action)
            : null;

    private static bool MaybeTask(ReadOnlySpan<char> action) =>
        action.Contains(" task", StringComparison.Ordinal) || action.StartsWith("You have received a replay timer for ", StringComparison.Ordinal);

    // A line about the log owner's own task: its kind ("assigned", "removed", "ended" or "timer") and the task's name.
    // Others leaving the task are left out.
    internal static (string Type, string Task)? ReadTask(string character, string action)
    {
        foreach (var (rule, type) in TaskRules)
        {
            var match = rule.Match(action);
            if (!match.Success) continue;
            if (match.Groups["actor"] is { Success: true } actor && !actor.Value.Equals(character, StringComparison.OrdinalIgnoreCase))
                return null;
            return (type, match.Groups["task"].Value);
        }
        return null;
    }

    // The text is rewritten the same way in every log, with "you" replaced by the owner, so one line seen by several
    // raiders counts once when the logs are merged.
    private static Observation? ParseLoot(DateTime time, int line, string character, string action)
    {
        if (action.Contains(", '", StringComparison.Ordinal)) return null;
        var rule = action.StartsWith("--", StringComparison.Ordinal) ? Looted :
            action.StartsWith("**", StringComparison.Ordinal) ? MagicDie :
            action.StartsWith("No one ", StringComparison.Ordinal) ? LootNoOne :
            action.Contains(" won the ", StringComparison.Ordinal) ? LootWin :
            action.Contains(" rolled a ", StringComparison.Ordinal) ? LootRoll :
            action.Contains(" given to ", StringComparison.Ordinal) ? Given :
            action.Contains(" grabbed ", StringComparison.Ordinal) ? Grabbed :
            action.Contains(" hardy adventurers! ", StringComparison.Ordinal) ? Defeated :
            action.Contains(" delegated Raid Master Looter.", StringComparison.Ordinal) ? MasterLooter : null;
        var match = rule?.Match(action);
        if (match is not { Success: true }) return null;
        string Field(string key) => match.Groups[key].Value;
        int Number(string key) => int.Parse(Field(key), CultureInfo.InvariantCulture);
        var player = Field("player") is var who && who.Equals("you", StringComparison.OrdinalIgnoreCase) ? character : who;
        var item = Field("item");
        var source = Field("source");
        var copies = Field("copies");
        var count = copies.Length == 0 ? 1 : char.IsAsciiDigit(copies[0]) ? Number("copies") : 1;
        if (count == 0) return null;

        Observation Emit(LootLine loot, string text) =>
            new(time, line, EventKind.Loot, player, "", 0, $"LOOT|{loot.Action}|{text}".ToUpperInvariant(), text) { Loot = loot };

        if (rule == LootRoll)
            return Emit(new(LootAction.Roll, player, item, 1, Number("roll"), false, ""), $"{player} rolled a {Number("roll")} on {item}.");
        if (rule == LootWin)
        {
            var need = Field("type").Equals("need", StringComparison.OrdinalIgnoreCase);
            count = Number("count");
            return count == 0 ? null : Emit(new(LootAction.Win, player, item, count, Number("roll"), need, ""),
                $"{player} won the {(need ? "need" : "greed")} roll on {count} item(s): {item} with a roll of {Number("roll")}.");
        }
        if (rule == LootNoOne)
        {
            count = Number("count");
            return count == 0 ? null : Emit(new(LootAction.NoOne, "", item, count, 0, false, ""),
                $"No one was interested in the {count} item(s): {item}. These items can be randomed again or will be " +
                "available to everyone after the corpse unlocks.");
        }
        if (rule == Looted)
            return Emit(new(LootAction.Looted, player, item, count, 0, false, source), $"--{player} has looted {copies} {item} from {source}.--");
        if (rule == Given)
            return Emit(new(LootAction.Given, player, item, count, 0, false, ""),
                $"{copies} {item} {(count == 1 ? "was" : "were")} given to {player}.");
        if (rule == Grabbed)
            return Emit(new(LootAction.Grabbed, player, item, count, 0, false, source), $"{player} grabbed {copies} {item} from {source}.");
        if (rule == MagicDie)
        {
            int low = Number("low"), high = Number("high"), roll = Number("roll");
            return Emit(new(LootAction.Random, player, "", 1, roll, false, "") { Low = low, High = high },
                $"**A Magic Die is rolled by {player}. It could have been any number from {low} to {high}, but this time it turned up a {roll}.");
        }
        if (rule == Defeated)
            return Emit(new(LootAction.Defeated, player, "", 0, 0, false, source), action);
        var end = Field("end").Length > 0;
        return Emit(new(end ? LootAction.MasterLooterEnd : LootAction.MasterLooter, player, "", 0, 0, false, ""),
            $"{player} {(end ? "is no longer" : "has been")} delegated Raid Master Looter.");
    }

    private static Regex Rule(string pattern) => new(@"\A(?:" + pattern + @")\z",
        RegexOptions.Compiled | RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    private static Dictionary<string, string> Conjugations()
    {
        var verbs = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["frenzy on"] = "frenzies on",
            ["frenzies on"] = "frenzies on"
        };
        foreach (var attack in Attacks)
        {
            var conjugated = attack + (attack.EndsWith('h') ? "es" : "s");
            verbs[attack] = verbs[conjugated] = conjugated;
        }
        return verbs;
    }
}
