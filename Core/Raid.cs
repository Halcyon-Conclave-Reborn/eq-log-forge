using System.Globalization;
using System.Text;
using System.Text.Json;

namespace Forge;

public sealed record Raid(string Server, string Reference, DateTime Start, DateTime End,
    IReadOnlyList<LogSource> Sources, Reconstruction Result, IReadOnlyList<Boundary> Boundaries)
{
    public string FileName => $"eqlog_Raidmaster_{Server}_{Start:yyyyMMdd_HHmmss}.txt";
    public IReadOnlyDictionary<string, FileSpan> FileSpans { get; init; } = new Dictionary<string, FileSpan>();
    // Spells landing on an observer that others had no message for, spells wearing off an observer, and an observer's own
    // spells wearing off someone else (OwnEffect.Target): each seen only by that observer's log, so never in the master log.
    public IReadOnlyList<OwnEffect> OwnEffects { get; init; } = [];
    // Pets whose reports to their owner ("Fennix told you, 'Attacking a gnoll Master.'") only the owner's log holds, so
    // never in the master log: how many times each told which observer, in the raid's window.
    public IReadOnlyList<PetOwner> PetOwners { get; init; } = [];
    // Spells that did not take hold (BlockedBuff), from each caster's own log, in the raid's window on the reference clock.
    // Never in the master log.
    public IReadOnlyList<BlockedBuff> BlockedBuffs { get; init; } = [];
    // The observers whose logs would show a blocked spell had there been one: a raw log, or a clip that keeps them
    // (RaidClip.Header). Older clips and raids merged before never had them: "not recorded" there, never 0. An observer's
    // files are judged one by one, so one who sent an older clip and a raw log or newer clip is here, with the times only
    // the older clip covers in BlocksNotRecorded.
    public IReadOnlyCollection<string> BlockRecorders { get; init; } = [];
    // For those of BlockRecorders with files that don't keep blocks beside ones that do: the times, on the reference
    // clock within the raid's window, only the ones that don't cover. Absent for the rest.
    public IReadOnlyDictionary<string, IReadOnlyList<FileSpan>> BlocksNotRecorded { get; init; } =
        new Dictionary<string, IReadOnlyList<FileSpan>>(StringComparer.OrdinalIgnoreCase);
    // Whether the character's log keeps blocks for any of the raid.
    public bool RecordsBlocks(string character) =>
        BlockRecorders.Contains(character, StringComparer.OrdinalIgnoreCase);
    // Whether it keeps them for all of from..to (reference clock): none of it is in BlocksNotRecorded. Times none of the
    // character's files cover (before they logged in, after they left) count as recorded, as with a single log.
    public bool RecordsBlocks(string character, DateTime from, DateTime to) =>
        RecordsBlocks(character) && !(BlocksNotRecorded.TryGetValue(character, out var gaps) &&
            gaps.Any(g => g.First <= to && g.Last >= from));
    public int Observers => Sources.Select(s => s.Character).Distinct(StringComparer.OrdinalIgnoreCase).Count();

    public static Raid Build(IReadOnlyList<LogSource> sources, string reference, DateTime start, DateTime end,
        CancellationToken token = default, IProgress<string>? progress = null)
    {
        if (end < start || end - start > TimeSpan.FromDays(1))
            throw new ArgumentException("Choose a raid window up to 24 hours long. Include the next date after midnight.");
        if (sources.Count == 0) throw new ArgumentException("Choose at least one character log.");
        if (sources.Any(s => s.NeedsIdentity))
            throw new ArgumentException("Assign a character and server to each log before analyzing it.");
        var names = StringComparer.OrdinalIgnoreCase;
        if (sources.Any(s => !names.Equals(s.Server, sources[0].Server)))
            throw new ArgumentException("Choose logs from just one server.");
        sources = sources.DistinctBy(s => (s.Path.ToUpperInvariant(), s.Entry)).ToArray();
        // Copies of one log, or one raid split across files, are combined into a single observer.
        var observers = sources.GroupBy(s => s.Character, names).ToArray();
        var primary = observers.SingleOrDefault(g => names.Equals(g.Key, reference))
            ?? throw new ArgumentException("Choose a reference clock from the selected observers.");
        List<Capture> captures = [];
        var read = 0;
        foreach (var observer in observers.OrderByDescending(g => g == primary).ThenBy(g => g.Key, names))
        {
            List<Capture> parts = [];
            foreach (var source in observer)
            {
                token.ThrowIfCancellationRequested();
                progress?.Report($"Reading {++read} of {sources.Count}  /  {source.Character}");
                var padding = observer == primary ? 0 : 1;
                parts.Add(LogReader.Read(source, start.AddDays(-padding), end.AddDays(padding), token));
            }
            var capture = Combine(parts, observer.Key);
            if (observer == primary && !capture.Events.Any(e => e.IsCombat))
                throw new InvalidDataException($"No combat for {observer.Key} in that window. Check the date and clock.");
            captures.Add(capture);
        }
        progress?.Report(observers.Length == 1 ? "Building the single-log timeline..." : "Comparing clocks and matching observations...");
        var result = Merger.Merge(captures, primary.Key, start, end, token);
        var spans = new Dictionary<string, FileSpan>(StringComparer.OrdinalIgnoreCase);
        foreach (var capture in captures)
        {
            var name = capture.Source.Character;
            if (capture.FirstStamp is DateTime first && capture.LastStamp is DateTime last &&
                result.Alignments.Single(a => a.Character == name).Offset is int shift)
                spans[name] = new(first.AddSeconds(shift), last.AddSeconds(shift));
        }
        var boundaries = GetBoundaries(captures, result, start, end);
        (result, var own) = GetOwnEffects(captures, result, start, end, SpellTable.Game);
        var (recorders, unrecorded) = GetBlockRecorders(captures, result, start, end);
        return new(primary.First().Server, primary.Key, start, end, sources.ToArray(), result, boundaries)
        {
            FileSpans = spans, OwnEffects = own, PetOwners = GetPetOwners(captures, result, start, end),
            BlockedBuffs = GetBlockedBuffs(captures, result, start, end),
            BlockRecorders = recorders, BlocksNotRecorded = unrecorded
        };
    }

    // The aligned observers whose logs keep blocks, and for each the times on the reference clock in the window that
    // only their files that don't keep them cover.
    internal static (string[], Dictionary<string, IReadOnlyList<FileSpan>>) GetBlockRecorders(
        IEnumerable<Capture> captures, Reconstruction result, DateTime start, DateTime end)
    {
        var recorders = new List<string>();
        var unrecorded = new Dictionary<string, IReadOnlyList<FileSpan>>(StringComparer.OrdinalIgnoreCase);
        foreach (var capture in captures)
        {
            var name = capture.Source.Character;
            if (!capture.KeepsBlocks || result.Alignments.Single(a => a.Character == name).Offset is not int shift)
                continue;
            recorders.Add(name);
            FileSpan[] gaps = [.. capture.BlocksUnkept
                .Select(g => (From: g.From.AddSeconds(shift), To: g.To.AddSeconds(shift)))
                .Where(g => g.To >= start && g.From <= end)
                .Select(g => new FileSpan(g.From < start ? start : g.From, g.To > end ? end : g.To))];
            if (gaps.Length > 0) unrecorded[name] = gaps;
        }
        return ([.. recorders], unrecorded);
    }

    // Each observer's own spells that did not take hold within the window, on the reference clock.
    internal static BlockedBuff[] GetBlockedBuffs(IEnumerable<Capture> captures, Reconstruction result, DateTime start,
        DateTime end)
    {
        var blocks = new List<BlockedBuff>();
        foreach (var capture in captures)
        {
            var character = capture.Source.Character;
            if (result.Alignments.Single(a => a.Character == character).Offset is not int shift) continue;
            foreach (var e in capture.Events)
            {
                if (e.Kind != EventKind.Blocked) continue;
                var time = e.Time.AddSeconds(shift);
                if (time < start || time > end) continue;
                blocks.Add(new(time, character, e.Spell ?? "", e.Target, e.BlockedBy ?? "") { Text = e.Text });
            }
        }
        return [.. blocks.OrderBy(b => b.Time)];
    }

    // The pets that reported to an observer within the window, on the reference clock, with how often.
    internal static PetOwner[] GetPetOwners(IEnumerable<Capture> captures, Reconstruction result, DateTime start, DateTime end)
    {
        var counts = new Dictionary<string, PetOwner>(StringComparer.OrdinalIgnoreCase);
        foreach (var capture in captures)
        {
            if (result.Alignments.Single(a => a.Character == capture.Source.Character).Offset is not int shift) continue;
            foreach (var e in capture.Events)
            {
                if (!EqParser.IsPetReport(e)) continue;
                var time = e.Time.AddSeconds(shift);
                if (time < start || time > end) continue;
                // Names never hold '|'.
                var key = $"{e.Actor}|{e.Target}";
                counts[key] = counts.TryGetValue(key, out var seen) ? seen with { Reports = seen.Reports + 1 } : new(e.Actor, e.Target, 1);
            }
        }
        return [.. counts.Values.OrderBy(p => p.Pet, StringComparer.OrdinalIgnoreCase).ThenBy(p => p.Owner, StringComparer.OrdinalIgnoreCase)];
    }

    // Spell effects only their log's owner saw (Observation.Local), on the reference clock. An owner's landing whose
    // spells others see in different words ("You feel replenished.") joins, as a witness, the line another observer wrote
    // for it within two seconds, so it is counted once.
    internal static (Reconstruction Result, OwnEffect[] Own) GetOwnEffects(IEnumerable<Capture> captures, Reconstruction result,
        DateTime start, DateTime end, SpellTable spells)
    {
        var effects = new List<OwnEffect>();
        var events = result.Events.ToArray();
        Dictionary<(string Target, long Second), List<int>>? rows = null;
        var joined = false;
        foreach (var capture in captures)
        {
            var character = capture.Source.Character;
            if (result.Alignments.Single(a => a.Character == character).Offset is not int shift) continue;
            foreach (var e in capture.Events)
            {
                if (e is not { Kind: EventKind.Effect, Local: true }) continue;
                var time = e.Time.AddSeconds(shift);
                if (time < start || time > end) continue;
                if (e.Amount > 0 && spells.SeenByOthers(e))
                {
                    rows ??= EffectRows(events);
                    var second = time.Ticks / TimeSpan.TicksPerSecond;
                    var match = Enumerable.Range(-2, 5).OrderBy(Math.Abs)
                        .SelectMany(d => rows.GetValueOrDefault((character.ToUpperInvariant(), second + d)) ?? [])
                        .Where(i => !events[i].Witnesses.Any(w => w.Character == character) &&
                            spells.SeenAs(e, character, events[i].Representative))
                        .DefaultIfEmpty(-1).First();
                    if (match >= 0)
                    {
                        events[match] = events[match] with { Witnesses = [.. events[match].Witnesses, new Witness(character, e)] };
                        joined = true;
                        continue;
                    }
                }
                effects.Add(new(character, time, e.Spell, e.Amount, e.Text)
                {
                    Target = e.Target.Equals(character, StringComparison.OrdinalIgnoreCase) ? "" : e.Target
                });
            }
        }
        return (joined ? result with { Events = events } : result, [.. effects.OrderBy(e => e.Time)]);
    }

    private static Dictionary<(string Target, long Second), List<int>> EffectRows(UnionEvent[] events)
    {
        var rows = new Dictionary<(string, long), List<int>>();
        for (var i = 0; i < events.Length; i++)
            if (events[i].Representative is { Kind: EventKind.Effect, Local: false } e)
            {
                var key = (e.Target.ToUpperInvariant(), events[i].Time.Ticks / TimeSpan.TicksPerSecond);
                if (!rows.TryGetValue(key, out var list)) rows[key] = list = [];
                list.Add(i);
            }
        return rows;
    }

    // Within one observer every file shares a clock. For each second keep the fullest file's lines, then add
    // any line another file has more often. Identical copies collapse; separate parts fill each other's gaps.
    internal static Capture Combine(IReadOnlyList<Capture> parts, string character)
    {
        if (parts.Count == 1) return parts[0];
        var ordered = parts.OrderBy(p => p.FirstStamp ?? DateTime.MaxValue).ToArray();
        var seconds = new SortedDictionary<DateTime, List<Observation>?[]>();
        for (var i = 0; i < ordered.Length; i++)
            foreach (var e in ordered[i].Events)
            {
                if (!seconds.TryGetValue(e.Time, out var slot)) seconds.Add(e.Time, slot = new List<Observation>?[ordered.Length]);
                (slot[i] ??= []).Add(e with { Origin = ordered[i].Source.Label });
            }
        var events = new List<Observation>();
        var names = StringComparer.OrdinalIgnoreCase;
        static string Key(Observation e) => $"{(int)e.Kind}|{e.Text}";
        foreach (var slot in seconds.Values)
        {
            var fullest = slot.OfType<List<Observation>>().MaxBy(list => list.Count)!;
            events.AddRange(fullest);
            var counts = fullest.CountBy(Key, names).ToDictionary(names);
            foreach (var other in slot)
            {
                if (other == null || other == fullest) continue;
                var seen = new Dictionary<string, int>(names);
                foreach (var e in other)
                {
                    var key = Key(e);
                    var n = seen[key] = seen.GetValueOrDefault(key) + 1;
                    if (n <= counts.GetValueOrDefault(key)) continue;
                    counts[key] = n;
                    events.Add(e);
                }
            }
        }
        return new Capture(ordered[0].Source with { Character = character }, events)
        {
            PriorZone = ordered.Select(p => p.PriorZone).OfType<Observation>().MaxBy(e => e.Time),
            FirstStamp = ordered.Select(p => p.FirstStamp).Min(),
            LastStamp = ordered.Select(p => p.LastStamp).Max(),
            BlockFiles = [.. ordered.SelectMany(p => p.BlockFiles)]
        };
    }

    internal static Boundary[] GetBoundaries(IEnumerable<Capture> captures, Reconstruction result,
        DateTime start, DateTime end)
    {
        var boundaries = new List<Boundary>();
        foreach (var capture in captures)
        {
            var character = capture.Source.Character;
            if (result.Alignments.Single(a => a.Character == character).Offset is not int shift) continue;
            var prior = capture.PriorZone;
            var boundaryAtStart = false;
            foreach (var e in capture.Events.Where(e => !e.Exportable &&
                e.Kind is not (EventKind.Identity or EventKind.Effect or EventKind.Blocked)))
            {
                var time = e.Time.AddSeconds(shift);
                // Other observers were read with clock padding. Resolve the last zone only after alignment.
                if (e.Kind is EventKind.Zone or EventKind.Loading)
                {
                    if (time < start && (prior == null || e.Time >= prior.Time)) prior = e;
                    if (time == start) boundaryAtStart = true;
                }
                if (time >= start && time <= end) boundaries.Add(new(character, time, e.Text, e.Kind));
            }
            if (!boundaryAtStart && prior is { Kind: EventKind.Zone })
                boundaries.Add(new(character, prior.Time.AddSeconds(shift), prior.Text, prior.Kind));
        }
        return boundaries.OrderBy(b => b.Time).ToArray();
    }

    // Zone lines written to the master log, which acts as one observer standing where the raid is.
    public IReadOnlyList<RaidZone> Zones => AgreedZones(Boundaries, FileSpans, Start, End);

    // The raid is in a zone when more observers with a known zone are there than anywhere else; ties change
    // nothing. Someone who released after dying is at their bind point, not with the raid, so their zone-ins
    // do not count until they enter the raid's zone again. A log whose recording has ended counts nowhere from
    // the second after its last line, and the vote is taken again then.
    internal static RaidZone[] AgreedZones(IEnumerable<Boundary> boundaries, IReadOnlyDictionary<string, FileSpan> spans,
        DateTime start, DateTime end)
    {
        var names = StringComparer.OrdinalIgnoreCase;
        var entered = new Dictionary<string, string?>(names);
        var away = new HashSet<string>(names);
        string? current = null;
        List<RaidZone> zones = [];
        DateTime From(DateTime time) => time < start ? start : time;
        var changes = boundaries
            .Where(b => b.Time <= end && b.Kind is EventKind.Zone or EventKind.Loading or EventKind.Release)
            .ToLookup(b => From(b.Time));
        var endings = spans.Where(p => p.Value.Last.AddSeconds(1) <= end)
            .ToLookup(p => From(p.Value.Last.AddSeconds(1)), p => p.Key);
        foreach (var time in changes.Select(g => g.Key).Union(endings.Select(g => g.Key)).Order())
        {
            foreach (var b in changes[time])
            {
                if (b.Kind == EventKind.Release) away.Add(b.Character);
                else entered[b.Character] = b.Kind == EventKind.Zone ? b.Text : null;
                if (b.Kind == EventKind.Zone && names.Equals(b.Text, current)) away.Remove(b.Character);
            }
            foreach (var character in endings[time]) entered.Remove(character);
            var votes = entered.Where(p => p.Value != null && !away.Contains(p.Key))
                .CountBy(p => p.Value!, names).OrderByDescending(v => v.Value).ToArray();
            if (votes.Length == 0 || votes.Length > 1 && votes[1].Value == votes[0].Value ||
                names.Equals(votes[0].Key, current)) continue;
            current = votes[0].Key;
            away.RemoveWhere(name => names.Equals(entered.GetValueOrDefault(name), current));
            zones.Add(new(time, current,
                entered.Where(p => names.Equals(p.Value, current)).Select(p => p.Key).Order(names).ToArray()));
        }
        return [.. zones];
    }

    public void Export(string destination, bool audit, CancellationToken token = default)
    {
        if (Result.Alignments.Count(a => a.Offset.HasValue) < 2 || !Result.Events.Any(e => e.Representative.IsCombat))
            throw new InvalidOperationException("At least two aligned logs with combat are required.");
        var path = Path.GetFullPath(destination);
        var prefix = $"eqlog_Raidmaster_{Server}";
        var stem = Path.GetFileNameWithoutExtension(path);
        if ((!stem.Equals(prefix, StringComparison.OrdinalIgnoreCase) &&
            !stem.StartsWith(prefix + "_", StringComparison.OrdinalIgnoreCase)) ||
            !Path.GetExtension(path).Equals(".txt", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException($"Use {prefix}_<date>.txt so EQLogParser recognizes the observer and server.");
        var sidecar = Path.ChangeExtension(path, "audit.jsonl");
        if (File.Exists(path) || (audit && File.Exists(sidecar)))
            throw new IOException("That output already exists. Choose another folder or filename.");

        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        var auditTemp = temp + ".audit";
        var auditPublished = false;
        try
        {
            using (var log = new StreamWriter(File.Open(temp, FileMode.CreateNew, FileAccess.Write), new UTF8Encoding(false)) { NewLine = "\r\n" })
            using (var proof = audit ? new StreamWriter(File.Open(auditTemp, FileMode.CreateNew, FileAccess.Write)) { NewLine = "\r\n" } : null)
            {
                proof?.WriteLine(JsonSerializer.Serialize(new
                {
                    Server,
                    Reference,
                    Start,
                    End,
                    Result.Alignments,
                    Sources = Sources.Select(s => new { s.Character, s.Label })
                }));
                var number = 0;
                string stamp = "";
                var last = DateTime.MinValue;
                var zones = Zones;
                var nextZone = 0;
                void Write(DateTime time, string text)
                {
                    if (time < Start || time > End || time < last || text.AsSpan().ContainsAny('\r', '\n', '\0'))
                        throw new InvalidDataException("Invalid event in master log.");
                    if (last != time)
                        stamp = time.ToString("[ddd MMM dd HH:mm:ss yyyy] ", CultureInfo.InvariantCulture);
                    last = time;
                    log.Write(stamp);
                    log.WriteLine(text);
                    number++;
                }
                void WriteZones(DateTime until)
                {
                    for (; nextZone < zones.Count && zones[nextZone].Time <= until; nextZone++)
                    {
                        var zone = zones[nextZone];
                        Write(zone.Time, zone.Text);
                        proof?.WriteLine(JsonSerializer.Serialize(new
                        {
                            MasterLine = number,
                            zone.Time,
                            Zone = zone.Text,
                            zone.Observers
                        }));
                    }
                }
                foreach (var item in Result.Events)
                {
                    token.ThrowIfCancellationRequested();
                    var observation = item.Representative;
                    if (!observation.Exportable) throw new InvalidDataException("Invalid event in master log.");
                    WriteZones(item.Time);
                    Write(item.Time, observation.Text);
                    proof?.WriteLine(JsonSerializer.Serialize(new
                    {
                        MasterLine = number,
                        item.Time,
                        item.Uncertain,
                        item.LeanMatch,
                        item.PossibleLag,
                        Seen = item.Witnesses.Select(w => new { w.Character, w.Event.Line, w.Event.Time, File = w.Event.Origin })
                    }));
                }
                WriteZones(End);
            }
            token.ThrowIfCancellationRequested();
            if (audit)
            {
                File.Move(auditTemp, sidecar);
                auditPublished = true;
            }
            File.Move(temp, path);
        }
        catch
        {
            if (auditPublished) File.Delete(sidecar);
            throw;
        }
        finally
        {
            File.Delete(temp);
            File.Delete(auditTemp);
        }
    }
}

public sealed record Boundary(string Character, DateTime Time, string Text, EventKind Kind);

// Character's own log shows Spell landing on them (Amount 1) or wearing off (Amount 0); Text is the line as written. Target,
// when set, is someone else whom Character's own spell wore off ("Your Mesmerize spell has worn off of a gnoll.", Amount 0):
// only the caster sees that line.
public sealed record OwnEffect(string Character, DateTime Time, string? Spell, long Amount, string Text)
{
    public string Target { get; init; } = "";
}

// Pet reported to Owner, a log's character, this many times ("Fennix told you, 'Attacking a gnoll Master.'").
public sealed record PetOwner(string Pet, string Owner, int Reports);

public sealed record RaidZone(DateTime Time, string Text, IReadOnlyList<string> Observers);
