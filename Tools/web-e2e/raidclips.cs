// Helper for raidpages.cjs (run with `dotnet run raidclips.cs -- ...`).
//   clip OUTPUT REFERENCE HOURS LOG... clips each log, as EQ Log Clipper would, to the reference character's newest raid
//                                      widened by HOURS each way (the other logs' clocks may be off by hours);
//                                      prints {"start","end","clips":[...]}
//   fetch CONNECTION RAID OUTPUT ID... downloads the raid's re-filtered clips in this order, named as the rebuild names them
//   blobs CONNECTION RAID              prints the names of every blob stored for the raid (clips, raid dumps and results)
#:project ../../Core/Forge.Core.csproj
#:package Azure.Storage.Blobs@12.30.2
#:property PublishAot=false
using System.Globalization;
using System.Text.Json;
using Azure.Storage.Blobs;
using Azure.Storage.Blobs.Models;
using Forge;

switch (args[0])
{
    case "clip":
    {
        var sources = LogReader.Discover(args[4..]);
        var pad = TimeSpan.FromHours(double.Parse(args[3], CultureInfo.InvariantCulture));
        var session = RaidViews.Sessions(sources.Where(s => s.Character.Equals(args[2], StringComparison.OrdinalIgnoreCase)).ToArray())[0];
        DateTime Time(string text) => DateTime.ParseExact(text, "yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture);
        Directory.CreateDirectory(args[1]);
        var clips = sources.Select(s => RaidClip.Write(s, Time(session.Start) - pad, Time(session.End) + pad, args[1]).Path).ToArray();
        Console.WriteLine(JsonSerializer.Serialize(new { start = session.Start, end = session.End, clips }));
        break;
    }
    case "fetch":
    {
        var container = new BlobServiceClient(args[1]).GetBlobContainerClient("clips");
        Directory.CreateDirectory(args[3]);
        var ids = args[4..];
        var paths = new List<string>();
        for (var i = 0; i < ids.Length; i++)
        {
            var path = Path.Combine(args[3], $"{i:D3}-{ids[i]}.zip");
            container.GetBlobClient($"clean/{args[2]}/{ids[i]}.zip").DownloadTo(path);
            paths.Add(path);
        }
        Console.WriteLine(JsonSerializer.Serialize(paths));
        break;
    }
    case "blobs":
    {
        var service = new BlobServiceClient(args[1]);
        var names = new List<string>();
        foreach (var (container, prefix) in new[] { ("clips", $"incoming/{args[2]}/"), ("clips", $"clean/{args[2]}/"), ("clips", $"dumps/{args[2]}/"),
                     ("results", $"{args[2]}/") })
        {
            var client = service.GetBlobContainerClient(container);
            if (!client.Exists()) continue;
            names.AddRange(client.GetBlobs(new GetBlobsOptions { Prefix = prefix }).Select(b => $"{container}/{b.Name}"));
        }
        Console.WriteLine(JsonSerializer.Serialize(names));
        break;
    }
    default:
        throw new ArgumentException("clip, fetch or blobs");
}
