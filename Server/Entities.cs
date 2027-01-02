using Azure;
using Azure.Data.Tables;

namespace ForgeServer;

// One row per raid in the "raids" table (partition "raid", row key = raid id).
public sealed class RaidEntity : ITableEntity
{
    public const string Partition = "raid";
    public string PartitionKey { get; set; } = Partition;
    public string RowKey { get; set; } = "";
    public DateTimeOffset? Timestamp { get; set; }
    public ETag ETag { get; set; }

    public string Title { get; set; } = "";
    public bool Listed { get; set; }
    public string EditHash { get; set; } = "";
    public DateTimeOffset Created { get; set; }
    public string? Server { get; set; }
    // The creator's choices; empty means "pick it the way the merge page does".
    public string? Reference { get; set; }
    public string? Start { get; set; }
    public string? End { get; set; }

    // Set by the rebuild job.
    public string? BuiltSignature { get; set; }
    public string? BuiltReference { get; set; }
    public string? BuiltStart { get; set; }
    public string? BuiltEnd { get; set; }
    public DateTimeOffset? BuiltAt { get; set; }
    // What the merge found the raid fought (Manifest.Fought) and the raid page name that suggests (Manifest.Title).
    // Never copied into Title: that stays the creator's.
    public string? BuiltFought { get; set; }
    public string? BuiltTitle { get; set; }
    // Who was on the raid (Manifest.Roster), comma-separated: what POST raids/match compares with, for listed raids only.
    public string? BuiltRoster { get; set; }
    // The time zone of BuiltReference's clock in minutes east of UTC (RaidTimeZone), as text; empty when unknown.
    public string? BuiltUtcOffset { get; set; }
    public string? FailedSignature { get; set; }
    public string? FailedMessage { get; set; }
    public string? Building { get; set; }
    public DateTimeOffset? BuildingSince { get; set; }
    public int Uploads { get; set; }
    // The raid dumps added (RaidApi.AddDump), a JSON array of DumpView, oldest first; their rows are in the clips
    // container's dumps/<raid>/<dump>.json.
    public string? Dumps { get; set; }
    // How many times the creator pressed Merge again (RaidApi.Rebuild). Once pressed it's part of the signature, so the same
    // clips are merged again by the server as it is now (new views, fixes) into results of their own.
    public int? MergedAgain { get; set; }
}

// One row per upload in the "uploads" table (partition = raid id, row key = upload id).
public sealed class UploadEntity : ITableEntity
{
    public string PartitionKey { get; set; } = "";
    public string RowKey { get; set; } = "";
    public DateTimeOffset? Timestamp { get; set; }
    public ETag ETag { get; set; }

    public string Name { get; set; } = "";
    public string FileName { get; set; } = "";
    public long Size { get; set; }
    public string State { get; set; } = UploadState.Waiting;
    public string? Message { get; set; }
    public string? Characters { get; set; }
    public string? Server { get; set; }
    public int Lines { get; set; }
    public DateTimeOffset Created { get; set; }
    // The uploaded blob as confirmed; the upload link stays valid a while, so a later replacement is refused.
    public string? BlobETag { get; set; }
    // Times the job started checking it; one that keeps crashing the job is rejected rather than retried forever.
    public int Attempts { get; set; }
    // Who asked for the upload link: the hashed address the rate limiter counts, never the address itself.
    public string? Sender { get; set; }
    // The sender's time zone, in minutes east of UTC, as their browser gave it (UploadRequest.UtcOffset).
    public int? UtcOffset { get; set; }
}

public static class UploadState
{
    // Waiting: an upload link was handed out. Checking: confirmed, waiting for the job to re-filter it.
    public const string Waiting = "waiting", Checking = "checking", Ready = "ready", Rejected = "rejected";
}

// Fixed-window request counts per client address and action, in the "limits" table.
public sealed class LimitEntity : ITableEntity
{
    public string PartitionKey { get; set; } = "";
    public string RowKey { get; set; } = "";
    public DateTimeOffset? Timestamp { get; set; }
    public ETag ETag { get; set; }
    public DateTimeOffset Window { get; set; }
    public int Count { get; set; }
}
