using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.ComicsPlus.Core;

/// <summary>
/// Finishes accepted requests in the background. Adding a series to Mylar3 fetches its issues from ComicVine,
/// which takes a moment; once the issues exist this marks them Wanted and tells Mylar3 to search for them.
/// </summary>
public sealed class RequestWorker : BackgroundService
{
    private readonly RequestStore _store;
    private readonly MylarClient _mylar;
    private readonly ILogger<RequestWorker> _logger;

    public RequestWorker(RequestStore store, MylarClient mylar, ILogger<RequestWorker> logger)
    {
        _store = store;
        _mylar = mylar;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            await Task.Delay(TimeSpan.FromSeconds(20), stoppingToken).ConfigureAwait(false);
            while (!stoppingToken.IsCancellationRequested)
            {
                try
                {
                    await RunOnceAsync(stoppingToken).ConfigureAwait(false);
                }
#pragma warning disable CA1031 // the worker must never die: a stuck request is retried on the next pass
                catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
#pragma warning restore CA1031
                {
                    _logger.LogWarning(ex, "Comics Plus: request worker pass failed, will retry");
                }

                await Task.Delay(TimeSpan.FromSeconds(30), stoppingToken).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException)
        {
            // shutting down
        }
    }

    public async Task RunOnceAsync(CancellationToken ct)
    {
        if (!_mylar.IsConfigured)
        {
            return;
        }

        await CheckStaleAsync(ct).ConfigureAwait(false);

        foreach (var r in _store.All().Where(x => x.Stage == "Added"))
        {
            try
            {
                await FinishAsync(r, ct).ConfigureAwait(false);
            }
#pragma warning disable CA1031 // one bad request must not stop the others
            catch (Exception ex) when (!ct.IsCancellationRequested)
#pragma warning restore CA1031
            {
                _logger.LogWarning(ex, "Comics Plus: could not finish request {Name}", r.Name);
                _store.Update(r.Id, x =>
                {
                    x.Attempts++;
                    x.Message = ex.Message;
                    if (x.Attempts >= 20) { x.Stage = "Failed"; }
                });
            }
        }
    }

    private DateTime _lastStale = DateTime.MinValue;

    /// <summary>
    /// Mylar3 only matches single issues. A request that has found nothing after 45 minutes is a bound volume it cannot match:
    /// stop it searching (each issue costs over a minute and blocks everyone else) and flag it so the app offers GetComics.
    /// </summary>
    private async Task CheckStaleAsync(CancellationToken ct)
    {
        if (DateTime.UtcNow - _lastStale < TimeSpan.FromMinutes(5)) { return; }
        _lastStale = DateTime.UtcNow;
        foreach (var r in _store.All().Where(x => x.Stage == "Queued" && x.CreatedUtc < DateTime.UtcNow.AddMinutes(-45) && x.IssuesQueued > 0))
        {
            try
            {
                var issues = await _mylar.GetIssuesAsync(r.ComicId, ct).ConfigureAwait(false);
                if (issues is null || issues.Count == 0 || issues.Any(i => MylarClient.IsHave(i.Status))) { continue; }
                var wanted = issues.Where(i => string.Equals(i.Status, "Wanted", StringComparison.OrdinalIgnoreCase)).ToList();
                if (wanted.Count == 0) { continue; }
                foreach (var i in wanted) { await _mylar.UnqueueIssueAsync(i.Id, ct).ConfigureAwait(false); }
                _store.Update(r.Id, x =>
                {
                    x.Stage = "NotFound";
                    x.Message = "Mylar3 could not find this one. It looks for single issues and cannot match bound volumes.";
                });
                _logger.LogInformation("Comics Plus: request {Name} found nothing in Mylar3 after 45 minutes, offering GetComics", r.Name);
            }
#pragma warning disable CA1031
            catch (Exception ex) when (!ct.IsCancellationRequested)
#pragma warning restore CA1031
            {
                _logger.LogWarning("Comics Plus: stale check for {Name} failed: {Message}", r.Name, ex.Message);
            }
        }
    }

    private async Task FinishAsync(ComicRequest r, CancellationToken ct)
    {
        var issues = await _mylar.GetIssuesAsync(r.ComicId, ct).ConfigureAwait(false);
        if (issues is null || issues.Count == 0)
        {
            // Mylar3 drops an add that arrives just as its import thread finishes. Ask again every couple of minutes.
            if (r.Attempts > 0 && r.Attempts % 4 == 0)
            {
                try { await _mylar.AddComicAsync(r.ComicId, ct).ConfigureAwait(false); }
#pragma warning disable CA1031
                catch (Exception ex) when (!ct.IsCancellationRequested) { _logger.LogWarning("Comics Plus: re-adding {Name} failed: {Message}", r.Name, ex.Message); }
#pragma warning restore CA1031
            }

            _store.Update(r.Id, x =>
            {
                x.Attempts++;
                x.Message = "Waiting for Mylar3 to load the issue list...";
                if (x.Attempts >= 30) { x.Stage = "Failed"; x.Message = "Mylar3 never loaded the issue list."; }
            });
            return;
        }

        int max = Plugin.Instance?.Configuration.MaxIssuesPerRequest ?? 0;
        var todo = issues.Where(i => MylarClient.IsSkipped(i.Status)).ToList();
        if (max > 0)
        {
            todo = todo.OrderByDescending(i => double.TryParse(i.Number, System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var n) ? n : 0).Take(max).ToList();
        }

        int queued = 0;
        foreach (var i in todo)
        {
            await _mylar.QueueIssueAsync(i.Id, ct).ConfigureAwait(false);
            queued++;
        }

        _store.Update(r.Id, x =>
        {
            x.Stage = "Queued";
            x.IssuesQueued = queued;
            x.Message = queued > 0 ? $"Searching for {queued} issue{(queued == 1 ? string.Empty : "s")}." : "Nothing more to search for.";
        });
        _logger.LogInformation("Comics Plus: request {Name} queued {Count} issues", r.Name, queued);

        if (queued > 0)
        {
            // Mylar3 answers forceSearch only after it has searched, which can take minutes. The issues are already
            // marked Wanted, so a slow answer is fine: do not wait for it.
            _ = Task.Run(async () =>
            {
                try { await _mylar.ForceSearchAsync(CancellationToken.None).ConfigureAwait(false); }
#pragma warning disable CA1031
                catch (Exception ex) { _logger.LogInformation("Comics Plus: forceSearch did not answer in time ({Message}); Mylar3 keeps searching", ex.Message); }
#pragma warning restore CA1031
            }, CancellationToken.None);
        }
    }
}
