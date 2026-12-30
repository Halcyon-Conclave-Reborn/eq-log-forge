using System.Text.RegularExpressions;

namespace Forge;

public sealed record LogSession(DateTime Start, DateTime End, bool Joined, bool Left, int Rejoins, bool RaidSignals)
{
    public DateTime? InvitedAt { get; init; }
    public bool LikelyRaid => Joined || Left || RaidSignals;
    public string Kind => Joined || Left ? "Raid" : RaidSignals ? "Likely raid" : "Combat";
    public string Label => $"{Start:yyyy-MM-dd HH:mm} – " +
        (Start.Date == End.Date ? $"{End:HH:mm}" : $"{End:MMM dd HH:mm}") + $"  ·  {Kind}";
    public string Evidence => (InvitedAt is DateTime invited ? $"Invite {invited:HH:mm:ss} · " : "") +
        (Joined ? "Joined" : "Estimated start") + (Left ? " → left or disbanded" : " → estimated end") +
        (Rejoins > 0 ? $" · {Rejoins} {(Rejoins == 1 ? "rejoin" : "rejoins")}" : "") +
        (Joined || Left ? "" : RaidSignals ? " · raid activity" : " · combat only");
}

public static partial class SessionFinder
{
    private enum Signal { None, Join, Leave, Invite, Roster, Combat, Context }
    private static readonly TimeSpan RejoinGap = TimeSpan.FromMinutes(10);
    private static readonly TimeSpan IdleGap = TimeSpan.FromMinutes(45);
    private static readonly TimeSpan LongBreak = TimeSpan.FromHours(2);
    private static readonly TimeSpan LootTail = TimeSpan.FromMinutes(5);

    [GeneratedRegex(@"^(?<who>[A-Za-z]+) (?<verb>joined|has joined|has left|was removed from|has been removed from) the raid[.!]$",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Roster();

    [GeneratedRegex(@"^(?:[A-Za-z]+ (?:has invited|invites) you to join (?:a|the|their) raid|You have been invited to join (?:a|the) raid(?: by [a-z]+)?)[.!](?: +Would you like to join\?.*)?$",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Invitation();

    // Keep only the current interval and completed suggestions, never the whole multi-day event stream.
    public static IReadOnlyList<LogSession> Find(LogSource source, CancellationToken token = default)
    {
        List<LogSession> sessions = [];
        DateTime? start = null, invite = null, acceptedInvite = null, context = null;
        LogSession? previous = null;
        DateTime last = default, lastCombat = default;
        bool joined = false, roster = false, hasCombat = false;
        int rejoins = 0;

        void Finish(bool left = false)
        {
            if (start is DateTime first && (hasCombat || left))
            {
                var session = new LogSession(first, last, joined, left, rejoins, roster) { InvitedAt = acceptedInvite };
                if (hasCombat) sessions.Add(session);
                previous = left ? session : null;
            }
            start = invite = acceptedInvite = context = null;
            joined = roster = hasCombat = false;
            rejoins = 0;
            lastCombat = default;
        }

        LogReader.Scan(source, token, (time, line, action) =>
        {
            var signal = Membership(action.TrimEnd(), source.Character);
            if (signal == Signal.None)
            {
                // Chests are rolled and looted after the last fight; the raid lasts until they are done.
                if (start.HasValue && time >= last && time - last <= LootTail && EqParser.MaybeLoot(action) &&
                    EqParser.Parse(time, line, source.Character, action.ToString()) is
                        { Loot.Action: not (LootAction.Defeated or LootAction.Random or LootAction.MasterLooter or LootAction.MasterLooterEnd) })
                {
                    last = time;
                    return;
                }
                if (time == lastCombat || !LooksLikeCombat(action) ||
                    EqParser.Parse(time, line, source.Character, action.ToString()) is not { IsCombat: true }) return;
                signal = Signal.Combat;
            }
            if (start.HasValue && (time < last || time - start.Value >= TimeSpan.FromDays(1) ||
                time - last > (joined ? LongBreak : IdleGap))) Finish();

            if (signal == Signal.Context)
            {
                if (start.HasValue && time - last <= TimeSpan.FromMinutes(5)) last = time;
                else context = time;
                return;
            }
            if (signal == Signal.Invite)
            {
                invite = time;
                return;
            }
            if (signal == Signal.Join)
            {
                // Re-open a recently closed session even if some combat was observed during the disconnect.
                if (previous != null && time >= previous.End && time - previous.End <= RejoinGap &&
                    time - previous.Start < TimeSpan.FromDays(1))
                {
                    if (sessions.Count > 0 && ReferenceEquals(sessions[^1], previous))
                    {
                        sessions.RemoveAt(sessions.Count - 1);
                        hasCombat = true;
                    }
                    start = previous.Start;
                    joined = previous.Joined;
                    acceptedInvite = previous.InvitedAt;
                    roster |= previous.RaidSignals;
                    rejoins = previous.Rejoins + 1;
                }
                else if (joined && time - last <= RejoinGap)
                {
                    if (time != last) rejoins++;
                }
                else
                {
                    var invitation = invite;
                    Finish();
                    start = time;
                    joined = true;
                    if (invitation is DateTime sent && time >= sent && time - sent <= RejoinGap)
                        acceptedInvite = sent;
                }
                previous = null;
                invite = null;
            }
            else if (signal == Signal.Leave)
            {
                if (start.HasValue)
                {
                    last = time;
                    Finish(true);
                }
                return;
            }
            else if (signal == Signal.Roster)
            {
                roster = true;
            }
            else
            {
                hasCombat = true;
                lastCombat = time;
            }
            start ??= context is DateTime nearby && time >= nearby && time - nearby <= TimeSpan.FromMinutes(5)
                ? nearby : time;
            last = time;
        });
        Finish();
        return sessions.OrderByDescending(s => s.Start).ToArray();
    }

    // Several files from one character (copies, or a raid split in two) describe one clock. Overlapping sessions are
    // the same stretch of play. A short gap is bridged only between different files, where it is a cut between parts
    // (no join or leave on either side) or a leave and rejoin; a file's own join or leave boundaries are kept.
    public static IReadOnlyList<LogSession> Find(IReadOnlyCollection<LogSource> parts, CancellationToken token = default)
    {
        if (parts.Count == 1) return Find(parts.First(), token);
        var found = parts.SelectMany((part, index) => Find(part, token).Select(session => (Session: session, Part: index)))
            .OrderBy(s => s.Session.Start).ThenByDescending(s => s.Session.End);
        List<LogSession> merged = [];
        HashSet<int> ending = [];
        foreach (var (session, part) in found)
        {
            var prior = merged.Count > 0 ? merged[^1] : null;
            // When the group so far ends with a session from this same file, that file's own split stands. The
            // exception is a join soon after a joined stretch: one file would count it as a rejoin, but a second part
            // that never saw the first join starts a new session there.
            var other = prior != null && !ending.Contains(part);
            var overlaps = other && (session.Start < prior!.End || session.Start == prior.Start);
            var near = prior != null && session.Start >= prior.End && session.Start - prior.End <= RejoinGap;
            var bridges = near && !overlaps && ((other && prior!.Left == session.Joined) ||
                (prior!.Joined && !prior.Left && session.Joined));
            if (!overlaps && !bridges)
            {
                merged.Add(session);
                ending = [part];
                continue;
            }
            var left = session.End > prior!.End ? session.Left : session.End == prior.End ? prior.Left || session.Left : prior.Left;
            if (session.End > prior.End) ending = [part];
            else if (session.End == prior.End) ending.Add(part);
            merged[^1] = new LogSession(prior.Start, session.End > prior.End ? session.End : prior.End,
                prior.Joined || (session.Joined && session.Start == prior.Start), left,
                overlaps ? Math.Max(prior.Rejoins, session.Rejoins) : prior.Rejoins + session.Rejoins + (session.Joined ? 1 : 0),
                prior.RaidSignals || session.RaidSignals)
            { InvitedAt = prior.InvitedAt ?? session.InvitedAt };
        }
        return merged.OrderByDescending(s => s.Start).ToArray();
    }

    // Raid membership, invitations and roster notices: system text that carries no chat.
    internal static bool IsRaidNotice(ReadOnlySpan<char> action, string character) =>
        Membership(action.TrimEnd(), character) != Signal.None;

    private static bool LooksLikeCombat(ReadOnlySpan<char> action) =>
        action.Contains(" damage", StringComparison.Ordinal) || action.Contains(" healed ", StringComparison.Ordinal) ||
        action.Contains(", but ", StringComparison.Ordinal) || action.Contains(" slain ", StringComparison.Ordinal) ||
        action.EndsWith(" died.", StringComparison.Ordinal);

    private static Signal Membership(ReadOnlySpan<char> action, string character)
    {
        if (action is "LOADING, PLEASE WAIT..." or "Returning to Bind Location. Please wait..." ||
            action.StartsWith("You have entered ", StringComparison.Ordinal)) return Signal.Context;
        if (action.Length > 180 || !action.Contains("raid", StringComparison.OrdinalIgnoreCase) ||
            action.Contains(", '", StringComparison.Ordinal)) return Signal.None;
        var text = action.ToString();
        switch (text.TrimEnd('.', '!').ToLowerInvariant())
        {
            case "you formed a raid" or "you have joined the raid" or "you have joined a raid" or "you joined a raid" or
                "you have been added to the raid" or "you have been added to a raid" or "you are now in a raid":
                return Signal.Join;
            case "you have left the raid" or "you left the raid" or "you have been removed from the raid" or
                "you have been kicked from the raid" or "you are no longer in a raid" or "you have disbanded the raid" or
                "you were removed from the raid" or "your raid was disbanded" or
                "the raid has been disbanded" or "your raid has been disbanded" or "the raid was disbanded":
                return Signal.Leave;
            case "the raid leader has unlocked the raid" or "the raid leader has locked the raid" or
                "you gained raid experience" or "you gain raid experience":
                return Signal.Roster;
        }
        if (text.Equals($"{character} has been delegated Raid Master Looter.", StringComparison.OrdinalIgnoreCase))
            return Signal.Roster;
        if (text.StartsWith("The raid leader has locked the raid.", StringComparison.OrdinalIgnoreCase))
            return Signal.Roster;
        if (Invitation().IsMatch(text)) return Signal.Invite;
        var match = Roster().Match(text);
        if (!match.Success) return Signal.None;
        var who = match.Groups["who"].Value;
        if (!who.Equals(character, StringComparison.OrdinalIgnoreCase) && !who.Equals("You", StringComparison.OrdinalIgnoreCase))
            return Signal.Roster;
        return match.Groups["verb"].Value.EndsWith("joined", StringComparison.OrdinalIgnoreCase)
            ? Signal.Join : Signal.Leave;
    }
}
