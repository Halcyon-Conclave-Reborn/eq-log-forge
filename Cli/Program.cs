using System.Globalization;
using Forge;

using var stop = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) => { e.Cancel = true; stop.Cancel(); };
try
{
    if (args.Length == 0 || args[0] == "--help")
    {
        Console.WriteLine("""
            Forge.Cli --sample OUTPUT_FOLDER
            Forge.Cli REFERENCE "yyyy-MM-dd HH:mm:ss" "yyyy-MM-dd HH:mm:ss" OUTPUT_FOLDER LOG_OR_FOLDER [...]
            Both endpoints inclusive, in the reference character's clock. Use - for preview only.
            Creates a new log and a local audit.jsonl. No uploads or overwrites.
            """);
        return 0;
    }
    Raid raid;
    string output;
    if (args is ["--sample", var directory])
    {
        raid = Sample.Build("Aria", Sample.Start, Sample.Start.AddMinutes(12), stop.Token);
        output = directory;
    }
    else
    {
        if (args.Length < 5) throw new ArgumentException("Missing arguments. See --help.");
        static DateTime Parse(string value) => DateTime.ParseExact(value, "yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture);
        raid = Raid.Build(LogReader.Discover(args[4..]), args[0], Parse(args[1]), Parse(args[2]), stop.Token);
        output = args[3];
    }
    var summary = new Analysis(raid);
    foreach (var a in raid.Result.Alignments)
        Console.WriteLine($"{a.Character}: {a.Offset?.ToString() ?? "excluded"}  {a.Reason}  ({a.Evidence:N0} anchors)");
    Console.WriteLine($"{summary.Combat:N0} combat events; {summary.Recovered:N0} absent from reference; {summary.Uncertain:N0} uncertain; " +
        $"{summary.LeanMatches:N0} one-second matches follow a learned clock lean.");
    if (summary.Names.Length < 2)
    {
        if (raid.Observers == 1 && output == "-") return 0;
        Console.Error.WriteLine("Master export requires two aligned logs. Use - for a single-log preview.");
        return 2;
    }
    if (output != "-")
    {
        Directory.CreateDirectory(output);
        var destination = Path.Combine(output, raid.FileName);
        raid.Export(destination, true, stop.Token);
        Console.WriteLine(destination);
    }
    return 0;
}
catch (Exception ex)
{
    Console.Error.WriteLine(ex.Message);
    return 1;
}
