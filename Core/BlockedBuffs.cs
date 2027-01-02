namespace Forge;

// A spell that did not take hold, from its caster's own log. Only the caster sees these lines, so, like Raid.OwnEffects,
// they reach the views through Raid.BlockedBuffs and are never written into the master log:
//   "Your Mammoth's Force Rk. III spell did not take hold on Nova. (Blocked by Arcane Distillect Effect.)"
//   "Your Shield of Dreams Rk. II spell did not take hold. (Blocked by Exigent Focusing.)"
//   "Your Heart of Skyfire II spell did not take hold."
// Time is on the reference clock. Caster is the log's owner. Spell is as the game wrote it, rank included. Target is the
// name as written: a pet is itself, never its owner. The game's line without "on ..." is the caster's own: a group spell
// writes one line per member it named and this one for the caster, and a self-only spell always writes this one, so
// Target is the caster. A Target of "" (no raid build makes one, but callers may) is counted, never tied to a receiver.
// BlockedBy is the blocking spell as written, "" when the game names none. Blocked debuffs on mobs are kept too; views
// pick buffs with SpellBook. Text is the line as written.
public sealed record BlockedBuff(DateTime Time, string Caster, string Spell, string Target, string BlockedBy)
{
    public string Text { get; init; } = "";
}

// Ties a block to the one application it rejects: the same caster, the same spell and rank, the same receiver, stamped
// from the cast until its landings (Slack past the caller's landing time). A block never ends an earlier hold, nor another
// caster's landing on that receiver; a caller that finds one for a receiver starts no hold for that application there.
// Blocks with no Target are counted (Between), never tied to anyone.
public sealed class BuffBlocks
{
    public static readonly TimeSpan Slack = TimeSpan.FromSeconds(3);
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;
    private readonly ILookup<string, BlockedBuff> byCaster;

    public BuffBlocks(IEnumerable<BlockedBuff> blocks)
    {
        All = [.. blocks.OrderBy(b => b.Time)];
        byCaster = All.ToLookup(b => b.Caster, Names);
    }

    public IReadOnlyList<BlockedBuff> All { get; }

    // Every block of caster's spell (this rank) stamped from `from` through `to` + Slack, whoever it was on.
    public IReadOnlyList<BlockedBuff> Between(string caster, string spell, DateTime from, DateTime to) =>
        [.. byCaster[caster].Where(b => Names.Equals(b.Spell, spell) && b.Time >= from && b.Time <= to + Slack)];

    // The block saying caster's application of spell (this rank) on receiver, cast at `from` and landing by `to`, did not
    // take hold; null when it did, or the logs don't say.
    public BlockedBuff? Veto(string caster, string spell, string receiver, DateTime from, DateTime to) =>
        receiver.Length == 0 ? null :
        Between(caster, spell, from, to).FirstOrDefault(b => Names.Equals(b.Target, receiver));
}

// The support JSON (RaidSupport, support.js) may carry these fields for blocks and overlaps. Each is optional, so pages
// saved before them still load; their shapes are RaidSupport's to settle:
// - recorded: on a buffer, true when that caster's own log keeps blocked-buff lines (Raid.RecordsBlocks; for a stretch of
//   the raid, such as a fight or a hold, Raid.RecordsBlocks(caster, from, to), false where only an older clip of theirs
//   covers it). Absent or false shows "not recorded", never 0.
// - blocked: on a gift, how many of that buffer's applications of that spell on that receiver did not take hold, counted
//   apart from those that reached. Blocks tied to no receiver count on the gift without one.
// - blockedBy: beside blocked, what blocked them, with counts; the game sometimes names nothing.
// - covered: on an estimate or a hold, the buff that covered it (Stacking.Compare), with the component, how sure
//   ("sure" or "likely") and for how long.
// - coverage: a buff's covered time per component on a receiver, with Stacking's verdict, confidence and source.
// - auras: each aura's reach as coverage only, confirmed and likely apart, never with a damage estimate.
