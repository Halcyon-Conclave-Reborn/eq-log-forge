using System.Globalization;
using System.Text.RegularExpressions;

namespace ForgeServer;

// Checks on what people type. Text is shown with textContent on the pages, so these keep it tidy rather than safe.
public static partial class Rules
{
    public const string TimeFormat = "yyyy-MM-dd HH:mm:ss";
    public const long MaxUploadBytes = 25L << 20;
    public const int MaxUploadsPerRaid = 60;
    // Upload links handed out but not yet confirmed: per raid at once, and per sender (by address) within that, so one
    // address can't keep a raid from taking uploads by asking for links it never uses.
    public const int MaxWaitingPerRaid = 30;
    public const int MaxWaitingPerSender = 3;

    [GeneratedRegex(@"\s+")]
    private static partial Regex Spaces();

    public static string Title(string? value) => Text(value, 80, "Give the raid a name (up to 80 characters).");

    public static string Uploader(string? value) => Text(value, 40, "Type your name (up to 40 characters) so others know whose log it is.");

    public static string FileName(string? value)
    {
        var name = Path.GetFileName((value ?? "").Replace('\\', '/'));
        name = Text(name, 120, "Choose a clip (.zip) to send.");
        if (!name.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
            throw new RuleException("Send a clip zip, the file EQ Log Forge or EQ Log Clipper saves (it ends in .zip).");
        return name;
    }

    public static long Size(long? value) => value switch
    {
        null or <= 0 => throw new RuleException("That file is empty."),
        > MaxUploadBytes => throw new RuleException(TooBig),
        _ => value.Value
    };

    public static string TooBig => $"That file is over {MaxUploadBytes >> 20} MB. Send a clip of just the raid instead of a whole log.";

    // A character name as Forge writes it: letters only, first one capital.
    public static string? Character(string? value)
    {
        var name = (value ?? "").Trim();
        if (name.Length == 0) return null;
        if (name.Length > 24 || !name.All(char.IsAsciiLetter))
            throw new RuleException("Enter a character name using letters only.");
        return char.ToUpperInvariant(name[0]) + name[1..].ToLowerInvariant();
    }

    // Both ends or neither; the same 24-hour limit as the merge itself.
    public static (DateTime Start, DateTime End)? Window(string? start, string? end)
    {
        if (string.IsNullOrWhiteSpace(start) && string.IsNullOrWhiteSpace(end)) return null;
        var (from, until) = (Time(start), Time(end));
        if (until < from) throw new RuleException("The raid's end can't be before its start.");
        if (until - from > TimeSpan.FromDays(1)) throw new RuleException("Choose a raid window up to 24 hours long.");
        return (from, until);
    }

    public static DateTime Time(string? value) =>
        DateTime.TryParseExact((value ?? "").Trim(), [TimeFormat, "yyyy-MM-dd HH:mm", "yyyy-MM-ddTHH:mm", "yyyy-MM-ddTHH:mm:ss"],
            CultureInfo.InvariantCulture, DateTimeStyles.None, out var time)
            ? time : throw new RuleException("Use yyyy-MM-dd HH:mm for times.");

    public static string Stamp(DateTime time) => time.ToString(TimeFormat, CultureInfo.InvariantCulture);

    // Time zones run from 12 hours behind UTC to 14 ahead, in whole quarter hours.
    public const int MinUtcOffset = -12 * 60, MaxUtcOffset = 14 * 60;

    // A browser's time zone, in minutes east of UTC, or null for anything that can't be one.
    public static int? UtcOffset(int? minutes) =>
        minutes is >= MinUtcOffset and <= MaxUtcOffset && minutes % 15 == 0 ? minutes : null;

    private static string Text(string? value, int max, string message)
    {
        var spaced = Spaces().Replace(value ?? "", " ");
        var text = new string(spaced.Where(c => !char.IsControl(c)).ToArray()).Trim();
        return text.Length is > 0 && text.Length <= max ? text : throw new RuleException(message);
    }
}

// A problem with what someone sent, worded for them.
public sealed class RuleException(string message) : Exception(message);
