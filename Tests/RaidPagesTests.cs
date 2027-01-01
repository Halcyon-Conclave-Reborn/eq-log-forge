using System.Text.RegularExpressions;

namespace Forge.Tests;

[TestClass]
public sealed partial class RaidPagesTests
{
    private static string WebRoot()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
            if (File.Exists(Path.Combine(dir.FullName, "EQLogForge.slnx"))) return Path.Combine(dir.FullName, "WebForge", "wwwroot");
        throw new DirectoryNotFoundException("The repository root wasn't found.");
    }

    [GeneratedRegex(@"(api|storage): '(https://[^'/]+)")]
    private static partial Regex ConfigOrigin();

    [GeneratedRegex(@"connect-src ([^;""]+)")]
    private static partial Regex ConnectSrc();

    // The raid pages may connect only to the API and storage that raid-config.js names, and the merge page to nothing.
    [TestMethod]
    public void RaidPagesConnectOnlyToTheConfiguredOrigins()
    {
        var root = WebRoot();
        var origins = ConfigOrigin().Matches(File.ReadAllText(Path.Combine(root, "raid-config.js")))
            .Select(m => m.Groups[2].Value).Order().ToArray();
        Assert.AreEqual(2, origins.Length);
        foreach (var page in new[] { "raids.html", "raid.html", "loot.html" })
        {
            var allowed = ConnectSrc().Match(File.ReadAllText(Path.Combine(root, page))).Groups[1].Value
                .Split(' ', StringSplitOptions.RemoveEmptyEntries).Order().ToArray();
            CollectionAssert.AreEqual(origins, allowed, page);
        }
        Assert.AreEqual("'none'", ConnectSrc().Match(File.ReadAllText(Path.Combine(root, "index.html"))).Groups[1].Value.Trim());
    }
}
