namespace ForgeServer;

// The time zone of a merged raid's clock (its reference character's), in minutes east of UTC, so the pages can show its
// times in each reader's own. EQ stamps its log with the computer's local time and says nothing of the zone, so it comes
// from the senders: each sender's browser gives its own (UploadRequest.UtcOffset), and the merge knows how far each log's
// clock is from the reference's (Manifest.Shifts), so every sender who gave one gives a reading of the raid's. The most
// common reading wins, the one from the reference's own log breaking a tie; null when no sender gave one or none of their
// logs was merged.
public static class RaidTimeZone
{
    // Time zones are whole quarter hours apart; logs' clocks also differ by a few seconds.
    private const int Step = 15;
    private static readonly StringComparer Names = StringComparer.OrdinalIgnoreCase;

    public static int? Offset(IEnumerable<UploadEntity> uploads, IReadOnlyDictionary<string, int> shifts, string reference)
    {
        var readings = new List<(int Offset, bool Reference)>();
        foreach (var upload in uploads)
        {
            if (upload.UtcOffset is not int own || string.IsNullOrEmpty(upload.Characters)) continue;
            // A sender's characters share their computer's clock: the reference if it's among them, else the first merged.
            var characters = upload.Characters.Split(',');
            var log = characters.FirstOrDefault(c => Names.Equals(c, reference)) ?? characters.FirstOrDefault(shifts.ContainsKey);
            if (log == null || !shifts.TryGetValue(log, out var shift)) continue;
            var offset = own + (int)Math.Round(shift / (Step * 60.0)) * Step;
            if (Rules.UtcOffset(offset) is int known) readings.Add((known, Names.Equals(log, reference)));
        }
        return readings.GroupBy(r => r.Offset).OrderByDescending(g => g.Count()).ThenByDescending(g => g.Any(r => r.Reference))
            .Select(g => (int?)g.Key).FirstOrDefault();
    }
}
