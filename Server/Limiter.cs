using System.Net;
using System.Security.Cryptography;
using System.Text;
using Azure;
using Azure.Data.Tables;
using Microsoft.AspNetCore.Http;

namespace ForgeServer;

// Basic per-address limits, counted in a fixed one-hour window per action. Addresses are stored hashed.
public sealed class Limiter(Storage storage)
{
    public static readonly TimeSpan Window = TimeSpan.FromHours(1);

    public static readonly Dictionary<string, int> PerHour = new()
    {
        ["create"] = 10, ["upload"] = 40, ["confirm"] = 40, ["edit"] = 120, ["rebuild"] = 20, ["match"] = 120, ["read"] = 1500
    };

    // False when this address has used up the action's allowance for the hour.
    public async Task<bool> Allow(HttpRequest request, string action, CancellationToken token)
    {
        var limit = PerHour[action];
        var row = Key(request);
        for (var attempt = 0; attempt < 4; attempt++)
        {
            var now = DateTimeOffset.UtcNow;
            var found = await storage.Limits.GetEntityIfExistsAsync<LimitEntity>(action, row, cancellationToken: token);
            try
            {
                if (!found.HasValue || now - found.Value!.Window >= Window)
                {
                    var fresh = new LimitEntity { PartitionKey = action, RowKey = row, Window = now, Count = 1 };
                    if (found.HasValue) await storage.Limits.UpdateEntityAsync(fresh, found.Value!.ETag, TableUpdateMode.Replace, token);
                    else await storage.Limits.AddEntityAsync(fresh, token);
                    return true;
                }
                var entity = found.Value;
                if (entity.Count >= limit) return false;
                entity.Count++;
                await storage.Limits.UpdateEntityAsync(entity, entity.ETag, TableUpdateMode.Replace, token);
                return true;
            }
            catch (RequestFailedException e) when (e.Status is 409 or 412)
            {
                // Someone else counted at the same moment; read again.
            }
        }
        return true;
    }

    // The caller's address, hashed: what the limits (and uploads' senders) store instead of the address.
    public static string Key(HttpRequest request) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes("forge-raids|" + Address(request))))[..32];

    // Azure's front end adds the caller's address to the end of X-Forwarded-For.
    public static string Address(HttpRequest request)
    {
        var forwarded = request.Headers["X-Forwarded-For"].ToString();
        var last = forwarded.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).LastOrDefault();
        if (last != null)
        {
            if (IPEndPoint.TryParse(last, out var endpoint)) return endpoint.Address.ToString();
            if (IPAddress.TryParse(last, out var address)) return address.ToString();
        }
        return request.HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
    }
}
