using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text;

namespace ForgeServer;

// Raid and upload ids are 128 random bits, so a raid left off the public list can't be found by guessing. A raid's edit
// token is 256 random bits; only its SHA-256 hash is stored, so a copy of the table can't be used to edit raids.
public static class Tokens
{
    public static string NewId() => Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(16));
    public static string NewEditToken() => Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(32));

    // 22 URL-safe characters, also safe as a table key and a blob folder name.
    public static bool IsId(string? value) => value is { Length: 22 } && value.All(IsUrlSafe);

    public static string Hash(string token) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(token)));

    public static bool Matches(string? token, string? hash)
    {
        if (string.IsNullOrEmpty(token) || token.Length != 43 || !token.All(IsUrlSafe) || string.IsNullOrEmpty(hash)) return false;
        var expected = Encoding.ASCII.GetBytes(hash);
        var actual = Encoding.ASCII.GetBytes(Hash(token));
        return CryptographicOperations.FixedTimeEquals(expected, actual);
    }

    // The guild code that starting a raid needs. The app setting holds only its SHA-256 (lowercase hex).
    public static bool CodeMatches(string? code, string? hash)
    {
        if (string.IsNullOrWhiteSpace(hash)) return false;
        var expected = Encoding.ASCII.GetBytes(hash.Trim().ToLowerInvariant());
        var actual = Encoding.ASCII.GetBytes(Hash((code ?? "").Trim()));
        return CryptographicOperations.FixedTimeEquals(expected, actual) & code is { Length: > 0 and <= 200 };
    }

    private static bool IsUrlSafe(char c) => char.IsAsciiLetterOrDigit(c) || c is '-' or '_';
}
