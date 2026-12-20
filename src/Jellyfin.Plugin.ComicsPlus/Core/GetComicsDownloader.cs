using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using MediaBrowser.Controller.Library;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.ComicsPlus.Core;

/// <summary>One GetComics post (a book, volume or pack that can be downloaded).</summary>
public sealed record GcPost(string Title, string Url);

/// <summary>State of one direct download.</summary>
public sealed class DownloadJob
{
    public string Id { get; init; } = string.Empty;

    public string Title { get; init; } = string.Empty;

    public string User { get; init; } = string.Empty;

    public string Status { get; set; } = "Starting";

    public string? File { get; set; }

    public long Bytes { get; set; }

    public long Total { get; set; }

    public string? Error { get; set; }

    public DateTime Started { get; init; } = DateTime.UtcNow;
}

/// <summary>
/// Downloads collected editions straight from GetComics, because Mylar3 only matches single issues and misses trade
/// volumes ("Vol. 1", "Book 1"). Files go into the comics library folder, then Jellyfin is asked to rescan.
/// </summary>
public sealed class GetComicsDownloader : IDisposable
{
    private static readonly Regex PostTitle = new(
        "<h1 class=\"post-title\"><a href=\"([^\"]+)\">([^<]+)",
        RegexOptions.CultureInvariant);

    private static readonly Regex DownloadLink = new(
        "href=\"(https://getcomics\\.org/dls/[^\"]+)\"[^>]*class=\"aio-red\"",
        RegexOptions.CultureInvariant);

    private static readonly string[] Allowed = { ".cbz", ".cbr", ".cb7", ".cbt" };

    private readonly IHttpClientFactory _http;
    private readonly ILibraryManager _library;
    private readonly ILogger<GetComicsDownloader> _logger;
    private readonly ConcurrentDictionary<string, DownloadJob> _jobs = new();
    private readonly SemaphoreSlim _slots = new(2, 2);
    private readonly Dictionary<string, (DateTime At, IReadOnlyList<GcPost> Posts)> _search = new();
    private DateTime _lastScan = DateTime.MinValue;

    public GetComicsDownloader(IHttpClientFactory http, ILibraryManager library, ILogger<GetComicsDownloader> logger)
    {
        _http = http;
        _library = library;
        _logger = logger;
    }

    public void Dispose() => _slots.Dispose();

    public static bool IsGetComicsUrl(string url)
        => Uri.TryCreate(url, UriKind.Absolute, out var u) && u.Scheme == Uri.UriSchemeHttps && (u.Host == "getcomics.org" || u.Host == "www.getcomics.org");

    public IReadOnlyList<DownloadJob> Jobs() => _jobs.Values.OrderByDescending(j => j.Started).Take(30).ToList();

    public async Task<IReadOnlyList<GcPost>> SearchAsync(string query, CancellationToken ct)
    {
        var key = query.Trim().ToLowerInvariant();
        if (key.Length < 3) { return Array.Empty<GcPost>(); }
        lock (_search)
        {
            if (_search.TryGetValue(key, out var hit) && hit.At > DateTime.UtcNow - TimeSpan.FromMinutes(30)) { return hit.Posts; }
        }

        var client = _http.CreateClient("ComicsPlus");
        using var req = new HttpRequestMessage(HttpMethod.Get, "https://getcomics.org/?s=" + Uri.EscapeDataString(query));
        req.Headers.UserAgent.ParseAdd("Mozilla/5.0 (compatible; ComicsPlus-Jellyfin/1.0)");
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(TimeSpan.FromSeconds(25));
        using var resp = await client.SendAsync(req, cts.Token).ConfigureAwait(false);
        resp.EnsureSuccessStatusCode();
        var body = await resp.Content.ReadAsStringAsync(cts.Token).ConfigureAwait(false);
        var posts = PostTitle.Matches(body)
            .Select(m => new GcPost(WebUtility.HtmlDecode(m.Groups[2].Value).Trim(), m.Groups[1].Value))
            .Where(p => IsGetComicsUrl(p.Url))
            .Take(15)
            .ToList();
        lock (_search)
        {
            if (_search.Count > 100) { _search.Clear(); }
            _search[key] = (DateTime.UtcNow, posts);
        }

        return posts;
    }

    /// <summary>Starts a download in the background and returns its id.</summary>
    public DownloadJob Start(string postUrl, string title, string publisher, string series, string year, string user, string root)
    {
        if (!IsGetComicsUrl(postUrl)) { throw new InvalidOperationException("That is not a GetComics link."); }
        if (string.IsNullOrWhiteSpace(root) || !Directory.Exists(root)) { throw new InvalidOperationException("The comics library folder was not found on the server."); }
        if (_jobs.Values.Count(j => j.Status is "Starting" or "Downloading") >= 6) { throw new InvalidOperationException("Too many downloads are running. Try again in a few minutes."); }

        var job = new DownloadJob { Id = Guid.NewGuid().ToString("N"), Title = title, User = user };
        _jobs[job.Id] = job;
        var folder = Path.Combine(root, Safe(string.IsNullOrWhiteSpace(publisher) ? "Other" : publisher), Safe(series) + (string.IsNullOrWhiteSpace(year) ? string.Empty : " (" + Safe(year) + ")"));
        _ = Task.Run(() => RunAsync(job, postUrl, folder), CancellationToken.None);
        return job;
    }

    private static string Safe(string s)
    {
        var bad = Path.GetInvalidFileNameChars().Concat(new[] { ':', '\\', '/' }).ToHashSet();
        var clean = new string(s.Where(c => !bad.Contains(c)).ToArray()).Trim().Trim('.');
        return clean.Length == 0 ? "Unknown" : (clean.Length > 120 ? clean[..120] : clean);
    }

    private async Task RunAsync(DownloadJob job, string postUrl, string folder)
    {
        await _slots.WaitAsync().ConfigureAwait(false);
        try
        {
            var client = _http.CreateClient("ComicsPlus");
            client.Timeout = Timeout.InfiniteTimeSpan;
            string page;
            using (var req = new HttpRequestMessage(HttpMethod.Get, postUrl))
            {
                req.Headers.UserAgent.ParseAdd("Mozilla/5.0 (compatible; ComicsPlus-Jellyfin/1.0)");
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(40));
                using var resp = await client.SendAsync(req, cts.Token).ConfigureAwait(false);
                resp.EnsureSuccessStatusCode();
                page = await resp.Content.ReadAsStringAsync(cts.Token).ConfigureAwait(false);
            }

            var link = DownloadLink.Match(page);
            if (!link.Success) { throw new InvalidOperationException("GetComics has no direct download for this one."); }

            job.Status = "Downloading";
            using var dreq = new HttpRequestMessage(HttpMethod.Get, WebUtility.HtmlDecode(link.Groups[1].Value));
            dreq.Headers.UserAgent.ParseAdd("Mozilla/5.0 (compatible; ComicsPlus-Jellyfin/1.0)");
            using var dresp = await client.SendAsync(dreq, HttpCompletionOption.ResponseHeadersRead).ConfigureAwait(false);
            dresp.EnsureSuccessStatusCode();
            var finalUri = dresp.RequestMessage?.RequestUri;
            var name = Path.GetFileName(WebUtility.UrlDecode(finalUri?.AbsolutePath ?? string.Empty));
            var disp = dresp.Content.Headers.ContentDisposition?.FileNameStar ?? dresp.Content.Headers.ContentDisposition?.FileName;
            if (!string.IsNullOrWhiteSpace(disp)) { name = Path.GetFileName(disp.Trim('"')); }
            name = Safe(name ?? string.Empty);
            if (!Allowed.Contains(Path.GetExtension(name).ToLowerInvariant()))
            {
                throw new InvalidOperationException("GetComics gave a file type Comics Plus does not open (" + (Path.GetExtension(name).Length > 0 ? Path.GetExtension(name) : "unknown") + ").");
            }

            Directory.CreateDirectory(folder);
            var dest = Path.Combine(folder, name);
            if (File.Exists(dest)) { job.Status = "Done"; job.File = name; job.Error = "Already in your library."; return; }
            job.File = name;
            job.Total = dresp.Content.Headers.ContentLength ?? 0;
            var part = dest + ".part";
            try
            {
                await using (var src = await dresp.Content.ReadAsStreamAsync().ConfigureAwait(false))
                await using (var dst = new FileStream(part, FileMode.Create, FileAccess.Write, FileShare.None, 81920, true))
                {
                    var buf = new byte[81920];
                    int n;
                    while ((n = await src.ReadAsync(buf).ConfigureAwait(false)) > 0)
                    {
                        await dst.WriteAsync(buf.AsMemory(0, n)).ConfigureAwait(false);
                        job.Bytes += n;
                    }
                }

                File.Move(part, dest);
            }
            catch
            {
                try { File.Delete(part); }
#pragma warning disable CA1031
                catch (Exception) { /* nothing to clean */ }
#pragma warning restore CA1031
                throw;
            }

            job.Status = "Done";
            _logger.LogInformation("Comics Plus: downloaded {File} from GetComics for {User}", name, job.User);
            ScanSoon();
        }
#pragma warning disable CA1031
        catch (Exception ex)
#pragma warning restore CA1031
        {
            job.Status = "Failed";
            job.Error = ex.Message;
            _logger.LogWarning("Comics Plus: GetComics download of {Title} failed: {Message}", job.Title, ex.Message);
        }
        finally
        {
            _slots.Release();
        }
    }

    private void ScanSoon()
    {
        lock (_jobs)
        {
            if (_lastScan > DateTime.UtcNow - TimeSpan.FromSeconds(20)) { return; }
            _lastScan = DateTime.UtcNow;
        }

        try { _library.QueueLibraryScan(); }
#pragma warning disable CA1031
        catch (Exception ex) { _logger.LogWarning("Comics Plus: could not start a library scan: {Message}", ex.Message); }
#pragma warning restore CA1031
    }
}
