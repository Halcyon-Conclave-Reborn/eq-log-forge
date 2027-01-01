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
    // A session with the other raid members its stretch of the log names, and whether it began with a raid join
    // soon after logging in.
    private sealed record Trace(LogSession Session, HashSet<string> Names, bool Relog);
    private static readonly TimeSpan RejoinGap = TimeSpan.FromMinutes(10);
    // How long after logging back in a raid join still reads as being invited back: the raid may finish a fight first.
    internal static readonly TimeSpan Reinvite = TimeSpan.FromMinutes(15);
    private static readonly TimeSpan IdleGap = TimeSpan.FromMinutes(45);
    internal static readonly TimeSpan LongBreak = TimeSpan.FromHours(2);
    private static readonly TimeSpan LootTail = TimeSpan.FromMinutes(5);
    // A clock set back by at most this much (the computer correcting its time) doesn't end a session.
    private static readonly TimeSpan ClockStep = TimeSpan.FromMinutes(5);
    private const string Welcome = "Welcome to EverQuest!";
    // Camping out: "It will take you about 30 seconds to prepare your camp.", then "It will take about 25 more seconds to
    // prepare your camp." every five seconds until the game logs out, unless the player moves (Abandon), zones or logs in.
    private const string Camping = " to prepare your camp.";
    private const string Abandon = "You abandon your preparations to camp.";
    // After the last of those the game may still write tells and chat channel lines for up to about a minute.
    private static readonly TimeSpan CampTail = TimeSpan.FromMinutes(2);

    [GeneratedRegex(@"^(?<who>[A-Za-z]+) (?<verb>joined|has joined|has left|was removed from|has been removed from) the raid[.!]$",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Roster();

    [GeneratedRegex(@"^(?:(?<who>[A-Za-z]+) (?:has invited|invites) you to join (?:a|the|their) raid|You have been invited to join (?:a|the) raid(?: by (?<who>[a-z]+))?)[.!](?: +Would you like to join\?.*)?$",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Invitation();

    // Raid notices that name another member without changing the player's own membership.
    [GeneratedRegex(@"^(?:You notify (?<who>[A-Za-z]+) that you agree to join the raid|(?<who>[A-Za-z]+) is now the leader of your raid|(?<who>[A-Za-z]+) (?:has been|is no longer) delegated Raid [A-Za-z ]+|You invite (?<who>[A-Za-z]+) to join your raid)[.!]?$",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Named();

    public static IReadOnlyList<LogSession> Find(LogSource source, CancellationToken token = default) =>
        Relogs(Scan(source, token)).Select(t => t.Session).OrderByDescending(s => s.Start).ToArray();

    // The earliest and latest stamps of the files scanned, and whether the file with the latest one ends camping out.
    private sealed class Bounds
    {
        private DateTime? first, last, ending;
        private bool camped;

        public LogExtent? Extent => first is { } from && last is { } to ? new(new(from, to), camped) : null;

        public void See(DateTime time)
        {
            if (first is null || time < first) first = time;
            if (last is null || time > last) last = time;
        }

        // A file read to its end: its latest stamp, and whether it ends camping out.
        public void Ended(DateTime? latest, bool camp)
        {
            if (latest is not { } at || at < ending) return;
            camped = at == ending ? camped || camp : camp;
            ending = at;
        }
    }

    // Keep only the current interval and completed suggestions, never the whole multi-day event stream.
    // logins: collects when the log shows logging in, for a relog whose login and rejoin are in different files.
    // bounds: collects the earliest and latest stamps, as LogReader.Span reads them, and whether the file ends camping out:
    // a camp line that no login, zoning or abandoning follows, then at most CampTail of other lines.
    private static List<Trace> Scan(LogSource source, CancellationToken token, List<DateTime>? logins = null,
        Bounds? bounds = null)
    {
        List<Trace> sessions = [];
        DateTime? start = null, invite = null, acceptedInvite = null, context = null, login = null, camp = null, latest = null;
        Trace? previous = null;
        DateTime last = default, lastCombat = default;
        bool joined = false, roster = false, hasCombat = false, relog = false;
        int rejoins = 0;
        var names = NoNames();
        // Names from notices that do not extend a session, until the next activity claims them.
        List<(DateTime Time, string Name)> seen = [];

        void Finish(bool left = false)
        {
            if (start is DateTime first && (hasCombat || left))
            {
                var session = new LogSession(first, last, joined, left, rejoins, roster) { InvitedAt = acceptedInvite };
                var trace = new Trace(session, names, relog);
                if (hasCombat) sessions.Add(trace);
                previous = left ? trace : null;
            }
            start = invite = acceptedInvite = context = null;
            joined = roster = hasCombat = relog = false;
            rejoins = 0;
            lastCombat = default;
            names = NoNames();
        }

        // Once the player has logged back in, names wait for what comes next instead of joining the session before.
        void Saw(DateTime time, string who)
        {
            if (start.HasValue && time >= last && time - last <= RejoinGap && !(login > last)) names.Add(who);
            seen.RemoveAll(s => time - s.Time > RejoinGap);
            seen.Add((time, who));
        }

        // A continuing session takes every name seen since its last activity; a new one only those just before it.
        void Claim(DateTime time, bool fresh)
        {
            foreach (var (at, who) in seen)
                if (!fresh || (time >= at && time - at <= RejoinGap)) names.Add(who);
            seen.Clear();
        }

        // The session reaches this time: a clock set back a little (see ClockStep) never moves its end back.
        void Reach(DateTime time)
        {
            if (time > last) last = time;
        }

        LogReader.Scan(source, token, (time, line, action) =>
        {
            var text = action.TrimEnd();
            if (bounds != null)
            {
                bounds.See(time);
                if (latest is null || time > latest) latest = time;
                if (text.EndsWith(Camping, StringComparison.Ordinal) && text.StartsWith("It will take ", StringComparison.Ordinal))
                    camp = time;
                else if (camp != null && text is Welcome or Abandon or "LOADING, PLEASE WAIT...") camp = null;
            }
            if (text is Welcome)
            {
                // Names seen so far belong to the session open before logging in, never to one that starts after it.
                if (start.HasValue && time >= last && time - last <= (joined ? LongBreak : IdleGap)) Claim(time, fresh: false);
                seen.Clear();
                login = time;
                logins?.Add(time);
                return;
            }
            var signal = Membership(text, source.Character, out var who);
            if (who != null && signal is not Signal.Roster) Saw(time, who);
            if (signal == Signal.None)
            {
                // Chests are rolled and looted after the last fight; the raid lasts until they are done.
                if (start.HasValue && time >= last && time - last <= LootTail && !(login > last) && EqParser.MaybeLoot(action) &&
                    EqParser.Parse(time, line, source.Character, action.ToString()) is
                        { Loot.Action: not (LootAction.Defeated or LootAction.Random or LootAction.MasterLooter or LootAction.MasterLooterEnd) })
                {
                    Reach(time);
                    return;
                }
                if (time == lastCombat || !LooksLikeCombat(action) ||
                    EqParser.Parse(time, line, source.Character, action.ToString()) is not { IsCombat: true }) return;
                signal = Signal.Combat;
            }
            if (start.HasValue && (last - time > ClockStep || time - start.Value >= TimeSpan.FromDays(1) ||
                time - last > (joined ? LongBreak : IdleGap))) Finish();

            if (signal == Signal.Context)
            {
                // Zoning in after logging back in doesn't extend the session before, so a join after it is still a relog.
                if (start.HasValue && time - last <= TimeSpan.FromMinutes(5) && !(login > last)) Reach(time);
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
                if (previous != null && time >= previous.Session.End && time - previous.Session.End <= RejoinGap &&
                    time - previous.Session.Start < TimeSpan.FromDays(1))
                {
                    if (sessions.Count > 0 && ReferenceEquals(sessions[^1], previous))
                    {
                        sessions.RemoveAt(sessions.Count - 1);
                        hasCombat = true;
                    }
                    start = previous.Session.Start;
                    joined = previous.Session.Joined;
                    acceptedInvite = previous.Session.InvitedAt;
                    roster |= previous.Session.RaidSignals;
                    rejoins = previous.Session.Rejoins + 1;
                    relog = previous.Relog;
                    names.UnionWith(previous.Names);
                }
                else if (joined && time - last <= RejoinGap)
                {
                    if (time != last) rejoins++;
                }
                else
                {
                    var invitation = invite;
                    // Logging out or disconnecting writes no leave line, so a raid may still be open here.
                    var relogged = login is DateTime loggedIn && loggedIn > last && loggedIn <= time &&
                        time - loggedIn <= Reinvite;
                    Finish();
                    start = time;
                    last = time;
                    joined = true;
                    relog = relogged;
                    if (invitation is DateTime sent && time >= sent && time - sent <= RejoinGap)
                        acceptedInvite = sent;
                    Claim(time, fresh: true);
                }
                previous = null;
                invite = null;
            }
            else if (signal == Signal.Leave)
            {
                if (start.HasValue)
                {
                    Reach(time);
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
            var fresh = start is null;
            start ??= context is DateTime nearby && time >= nearby && time - nearby <= TimeSpan.FromMinutes(5)
                ? nearby : time;
            if (fresh) last = time;
            else Reach(time);
            Claim(time, fresh);
            if (signal == Signal.Roster && who != null) names.Add(who);
        });
        Finish();
        bounds?.Ended(latest, latest - camp <= CampTail);
        return sessions;
    }

    // The game writes no leave line when a player logs out or disconnects, so a raid join soon after logging back in
    // can continue the raid the player was still in: on the same day, within a long break, when the log names some of
    // the same people (inviter, leader, roster or raid chat) on both sides. A relog into another raid stays separate.
    private static List<Trace> Relogs(IEnumerable<Trace> traces)
    {
        List<Trace> joined = [];
        foreach (var next in traces.OrderBy(t => t.Session.Start))
        {
            if (joined.Count == 0 || !Continues(joined[^1], next))
            {
                joined.Add(next);
                continue;
            }
            var (prior, a, b) = (joined[^1], joined[^1].Session, next.Session);
            joined[^1] = new Trace(new LogSession(a.Start, b.End, a.Joined, b.Left, a.Rejoins + b.Rejoins + 1,
                a.RaidSignals || b.RaidSignals) { InvitedAt = a.InvitedAt }, Union(prior.Names, next.Names), prior.Relog);
        }
        return joined;
    }

    private static bool Continues(Trace prior, Trace next)
    {
        var (a, b) = (prior.Session, next.Session);
        return next.Relog && (a.Joined || a.RaidSignals) && !a.Left && b.Start >= a.End && b.Start - a.End <= LongBreak &&
            b.Start.Date == a.End.Date && b.End - a.Start < TimeSpan.FromDays(1) && prior.Names.Overlaps(next.Names);
    }

    private static HashSet<string> NoNames() => new(StringComparer.OrdinalIgnoreCase);

    private static HashSet<string> Union(HashSet<string> a, HashSet<string> b)
    {
        var union = new HashSet<string>(a, a.Comparer);
        union.UnionWith(b);
        return union;
    }

    // Several files from one character (copies, or a raid split in two) describe one clock. Overlapping sessions are
    // the same stretch of play. A short gap is bridged only between different files, where it is a cut between parts
    // (no join or leave on either side) or a leave and rejoin; a file's own join or leave boundaries are kept. As in one
    // file, a rejoin soon after a leave takes in the combat seen while out of the raid, and a login in one file makes a
    // join in the next a relog. Relogs are joined last, as for one file.
    public static IReadOnlyList<LogSession> Find(IReadOnlyCollection<LogSource> parts, CancellationToken token = default) =>
        Find(parts, out _, token);

    // extent: the earliest and latest stamps in all the files together (null when they have none), and whether they end
    // camping out, for telling whether a raid starts or stops where the files do (LogCut).
    public static IReadOnlyList<LogSession> Find(IReadOnlyCollection<LogSource> parts, out LogExtent? extent,
        CancellationToken token = default)
    {
        var bounds = new Bounds();
        var sessions = parts.Count == 1
            ? Relogs(Scan(parts.First(), token, bounds: bounds)).Select(t => t.Session).OrderByDescending(s => s.Start).ToArray()
            : Joined(parts, bounds, token);
        extent = bounds.Extent;
        return sessions;
    }

    private static LogSession[] Joined(IReadOnlyCollection<LogSource> parts, Bounds bounds, CancellationToken token)
    {
        List<DateTime> logins = [];
        var found = parts.SelectMany((part, index) => Scan(part, token, logins, bounds).Select(trace => (Trace: trace, Part: index)))
            .OrderBy(s => s.Trace.Session.Start).ThenByDescending(s => s.Trace.Session.End).ToArray();
        List<Trace> merged = [];
        HashSet<int> ending = [];
        foreach (var (trace, part) in found)
        {
            var session = trace.Session;
            var prior = merged.Count > 0 ? merged[^1].Session : null;
            // Combat seen after a leave (heals landing while out of the raid) starts a session of its own, in the file
            // that has it, so a rejoin soon after the leave re-opens the left session across those pieces.
            var outside = merged.Count;
            while (outside > 0 && merged[outside - 1].Session is { Joined: false, Left: false }) outside--;
            if (session.Joined && outside > 0 && outside < merged.Count && merged[outside - 1] is { Session.Left: true } gone &&
                session.Start >= gone.Session.End && session.Start - gone.Session.End <= RejoinGap &&
                session.Start - gone.Session.Start < TimeSpan.FromDays(1))
            {
                var stretch = merged[(outside - 1)..];
                var end = stretch.Max(t => t.Session.End);
                merged.RemoveRange(outside - 1, stretch.Count);
                merged.Add(new Trace(new LogSession(gone.Session.Start, session.End > end ? session.End : end,
                    gone.Session.Joined, session.End >= end && session.Left, gone.Session.Rejoins + session.Rejoins + 1,
                    session.RaidSignals || stretch.Any(t => t.Session.RaidSignals))
                { InvitedAt = gone.Session.InvitedAt ?? session.InvitedAt },
                    stretch.Aggregate(trace.Names, (all, t) => Union(all, t.Names)), gone.Relog));
                if (session.End > end) ending = [part];
                else if (session.End == end) ending.Add(part);
                continue;
            }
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
                // The game was restarted in a file before this one: a join soon after it is a relog there too.
                var relogged = !trace.Relog && session.Joined && prior != null &&
                    logins.Any(at => at > prior.End && at <= session.Start && session.Start - at <= Reinvite);
                merged.Add(relogged ? trace with { Relog = true } : trace);
                ending = [part];
                continue;
            }
            var left = session.End > prior!.End ? session.Left : session.End == prior.End ? prior.Left || session.Left : prior.Left;
            if (session.End > prior.End) ending = [part];
            else if (session.End == prior.End) ending.Add(part);
            merged[^1] = new Trace(new LogSession(prior.Start, session.End > prior.End ? session.End : prior.End,
                prior.Joined || (session.Joined && session.Start == prior.Start), left,
                overlaps ? Math.Max(prior.Rejoins, session.Rejoins) : prior.Rejoins + session.Rejoins + (session.Joined ? 1 : 0),
                prior.RaidSignals || session.RaidSignals)
            { InvitedAt = prior.InvitedAt ?? session.InvitedAt }, Union(merged[^1].Names, trace.Names),
                merged[^1].Relog || (trace.Relog && session.Start == prior.Start));
        }
        return Relogs(merged).Select(t => t.Session).OrderByDescending(s => s.Start).ToArray();
    }

    // Raid membership, invitations and roster notices: system text that carries no chat.
    internal static bool IsRaidNotice(ReadOnlySpan<char> action, string character) =>
        Membership(action.TrimEnd(), character, out _) != Signal.None;

    private static bool LooksLikeCombat(ReadOnlySpan<char> action) =>
        action.Contains(" damage", StringComparison.Ordinal) || action.Contains(" healed ", StringComparison.Ordinal) ||
        action.Contains(", but ", StringComparison.Ordinal) || action.Contains(" slain ", StringComparison.Ordinal) ||
        action.EndsWith(" died.", StringComparison.Ordinal);

    // who: another raid member the line names (inviter, leader, roster change or raid chat), which tells raids apart.
    private static Signal Membership(ReadOnlySpan<char> action, string character, out string? who)
    {
        who = null;
        if (action is "LOADING, PLEASE WAIT..." or "Returning to Bind Location. Please wait..." ||
            action.StartsWith("You have entered ", StringComparison.Ordinal)) return Signal.Context;
        if (action.Length > 180 || !action.Contains("raid", StringComparison.OrdinalIgnoreCase)) return Signal.None;
        if (action.Contains(", '", StringComparison.Ordinal))
        {
            var said = action.IndexOf(" tells the raid, ", StringComparison.Ordinal);
            if (said > 0) who = Other(action[..said], character);
            return Signal.None;
        }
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
        var invitation = Invitation().Match(text);
        if (invitation.Success)
        {
            who = Other(invitation.Groups["who"].ValueSpan, character);
            return Signal.Invite;
        }
        var match = Roster().Match(text);
        if (!match.Success)
        {
            who = Other(Named().Match(text).Groups["who"].ValueSpan, character);
            return Signal.None;
        }
        who = Other(match.Groups["who"].ValueSpan, character);
        if (who != null) return Signal.Roster;
        return match.Groups["verb"].Value.EndsWith("joined", StringComparison.OrdinalIgnoreCase)
            ? Signal.Join : Signal.Leave;
    }

    private static string? Other(ReadOnlySpan<char> name, string character) =>
        name.IsEmpty || name.ContainsAnyExceptInRange('A', 'z') || name.ContainsAnyInRange('[', '`') ||
        name.Equals(character, StringComparison.OrdinalIgnoreCase) || name.Equals("You", StringComparison.OrdinalIgnoreCase)
            ? null : name.ToString();
}
