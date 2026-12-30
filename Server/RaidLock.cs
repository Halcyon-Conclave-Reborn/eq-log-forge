using Azure;
using Azure.Storage.Blobs;
using Azure.Storage.Blobs.Models;
using Azure.Storage.Blobs.Specialized;

namespace ForgeServer;

// One rebuild per raid at a time across every instance: a lease on the empty blob clips/locks/<raid>, renewed while the
// job runs. If renewing fails, Token is cancelled so the job stops before writing anything more.
public sealed class RaidLock : IAsyncDisposable
{
    private static readonly TimeSpan Length = TimeSpan.FromSeconds(60);

    private readonly BlobLeaseClient lease;
    private readonly TimeSpan renew;
    private readonly CancellationTokenSource work, end = new();
    private readonly Task renewing;

    internal RaidLock(BlobLeaseClient lease, CancellationToken token, TimeSpan? renew = null)
    {
        this.lease = lease;
        this.renew = renew ?? TimeSpan.FromSeconds(20);
        work = CancellationTokenSource.CreateLinkedTokenSource(token);
        renewing = KeepAlive();
    }

    public CancellationToken Token => work.Token;

    public static string Name(string raid) => $"locks/{raid}";

    // Null when another job holds the raid.
    public static async Task<RaidLock?> Take(BlobContainerClient container, string raid, CancellationToken token)
    {
        var blob = container.GetBlobClient(Name(raid));
        try
        {
            await blob.UploadAsync(BinaryData.Empty, new BlobUploadOptions
                { Conditions = new BlobRequestConditions { IfNoneMatch = ETag.All } }, token);
        }
        catch (RequestFailedException e) when (e.Status is 409 or 412) { }
        var lease = blob.GetBlobLeaseClient();
        try { await lease.AcquireAsync(Length, cancellationToken: token); }
        catch (RequestFailedException e) when (e.Status == 409) { return null; }
        return new RaidLock(lease, token);
    }

    private async Task KeepAlive()
    {
        try
        {
            while (true)
            {
                await Task.Delay(renew, end.Token);
                try { await lease.RenewAsync(cancellationToken: end.Token); }
                catch (Exception e) when (e is not OperationCanceledException || !end.IsCancellationRequested)
                {
                    // Lost or unrenewable (storage refused it, or the network gave out after its retries): stop the job
                    // before the lease runs out and another instance takes the raid.
                    await work.CancelAsync();
                    return;
                }
            }
        }
        catch (OperationCanceledException) { }
    }

    public async ValueTask DisposeAsync()
    {
        await end.CancelAsync();
        await renewing;
        // Best effort: a lease that isn't released runs out by itself within a minute.
        try { await lease.ReleaseAsync(); }
        catch (Exception) { }
        work.Dispose();
        end.Dispose();
    }
}
