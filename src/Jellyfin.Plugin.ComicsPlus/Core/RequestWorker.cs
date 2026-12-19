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
                await RunOnceAsync(stoppingToken).ConfigureAwait(false);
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

        foreach (var r in _store.All().Where(x => x.Stage == "Added"))
        {
            try
            {
                await FinishAsync(r, ct).ConfigureAwait(false);
            }
#pragma warning disable CA1031 // one bad request must not stop the others
            catch (Exception ex) when (ex is not OperationCanceledException)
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

    private async Task FinishAsync(ComicRequest r, CancellationToken ct)
    {
        var issues = await _mylar.GetIssuesAsync(r.ComicId, ct).ConfigureAwait(false);
        if (issues is null || issues.Count == 0)
        {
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

        if (queued > 0)
        {
            await _mylar.ForceSearchAsync(ct).ConfigureAwait(false);
        }

        _store.Update(r.Id, x =>
        {
            x.Stage = "Queued";
            x.IssuesQueued = queued;
            x.Message = queued > 0 ? $"Searching for {queued} issue{(queued == 1 ? string.Empty : "s")}." : "Nothing more to search for.";
        });
        _logger.LogInformation("Comics Plus: request {Name} queued {Count} issues", r.Name, queued);
    }
}
