using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Jellyfin.Plugin.ComicsPlus.Core;

/// <summary>Talks to Mylar3's HTTP API. Only the commands Comics Plus needs; nothing here deletes anything.</summary>
public sealed class MylarClient
{
    private readonly IHttpClientFactory _http;
    private readonly Func<(string Url, string Key)> _settings;

    public MylarClient(IHttpClientFactory http, Func<(string Url, string Key)> settings)
    {
        _http = http;
        _settings = settings;
    }

    public bool IsConfigured
    {
        get
        {
            var s = _settings();
            return !string.IsNullOrWhiteSpace(s.Url) && !string.IsNullOrWhiteSpace(s.Key);
        }
    }

    private async Task<JsonElement> CallAsync(string cmd, IDictionary<string, string>? args, TimeSpan timeout, CancellationToken ct)
    {
        var (url, key) = _settings();
        if (string.IsNullOrWhiteSpace(url) || string.IsNullOrWhiteSpace(key))
        {
            throw new InvalidOperationException("Mylar3 is not set up yet. An admin needs to enter its address and API key in the Comics Plus settings.");
        }

        var query = new List<string> { "apikey=" + Uri.EscapeDataString(key), "cmd=" + Uri.EscapeDataString(cmd) };
        if (args is not null)
        {
            query.AddRange(args.Select(kv => Uri.EscapeDataString(kv.Key) + "=" + Uri.EscapeDataString(kv.Value)));
        }

        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(timeout);
        var client = _http.CreateClient("ComicsPlus");
        using var resp = await client.GetAsync(url.TrimEnd('/') + "/api?" + string.Join("&", query), cts.Token).ConfigureAwait(false);
        var body = await resp.Content.ReadAsStringAsync(cts.Token).ConfigureAwait(false);
        if (!resp.IsSuccessStatusCode)
        {
            throw new InvalidOperationException($"Mylar3 answered {(int)resp.StatusCode}.");
        }

        // queueIssue, forceSearch and a few other Mylar3 commands answer with plain text ("OK"), not JSON.
        var trimmed = body.AsSpan().TrimStart();
        if (trimmed.Length == 0 || (trimmed[0] != '{' && trimmed[0] != '['))
        {
            return default;
        }

        using var doc = JsonDocument.Parse(body);
        var root = doc.RootElement.Clone();
        if (root.ValueKind == JsonValueKind.Object && root.TryGetProperty("success", out var ok) && ok.ValueKind == JsonValueKind.False)
        {
            var msg = root.TryGetProperty("error", out var e) && e.ValueKind == JsonValueKind.Object && e.TryGetProperty("message", out var m) ? m.GetString() : "Mylar3 refused the request.";
            throw new InvalidOperationException(msg ?? "Mylar3 refused the request.");
        }

        return root;
    }

    public async Task<IReadOnlyList<SearchResult>> SearchAsync(string name, CancellationToken ct)
    {
        var root = await CallAsync("findComic", new Dictionary<string, string> { ["name"] = name }, TimeSpan.FromSeconds(90), ct).ConfigureAwait(false);
        var have = await LibraryIdsAsync(ct).ConfigureAwait(false);
        var list = new List<SearchResult>();
        if (root.ValueKind != JsonValueKind.Array)
        {
            return list;
        }

        foreach (var e in root.EnumerateArray())
        {
            var id = Str(e, "comicid");
            if (string.IsNullOrEmpty(id))
            {
                continue;
            }

            int.TryParse(Str(e, "issues"), out var issues);
            list.Add(new SearchResult(
                id,
                Str(e, "name"),
                Str(e, "comicyear"),
                Str(e, "publisher"),
                string.IsNullOrEmpty(Str(e, "comicimage")) ? Str(e, "comicthumb") : Str(e, "comicimage"),
                issues,
                Str(e, "url"),
                CleanDescription(Str(e, "deck"), Str(e, "description")),
                have.Contains(id)));
        }

        return list;
    }

    public async Task<HashSet<string>> LibraryIdsAsync(CancellationToken ct)
    {
        var root = await CallAsync("getIndex", null, TimeSpan.FromSeconds(30), ct).ConfigureAwait(false);
        var set = new HashSet<string>(StringComparer.Ordinal);
        if (root.ValueKind == JsonValueKind.Object && root.TryGetProperty("data", out var data) && data.ValueKind == JsonValueKind.Array)
        {
            foreach (var e in data.EnumerateArray())
            {
                var id = Str(e, "id");
                if (!string.IsNullOrEmpty(id)) { set.Add(id); }
            }
        }

        return set;
    }

    /// <summary>Adds a series to Mylar3 (it fetches the issue list from ComicVine itself).</summary>
    public Task AddComicAsync(string comicId, CancellationToken ct)
        => CallAsync("addComic", new Dictionary<string, string> { ["id"] = comicId }, TimeSpan.FromMinutes(3), ct);

    /// <summary>Series info plus its issues (id, number, status).</summary>
    public async Task<IReadOnlyList<(string Id, string Number, string Status)>?> GetIssuesAsync(string comicId, CancellationToken ct)
    {
        var root = await CallAsync("getComic", new Dictionary<string, string> { ["id"] = comicId }, TimeSpan.FromSeconds(45), ct).ConfigureAwait(false);
        if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("data", out var data) || data.ValueKind != JsonValueKind.Object
            || !data.TryGetProperty("issues", out var issues) || issues.ValueKind != JsonValueKind.Array)
        {
            return null;
        }

        return issues.EnumerateArray().Select(i => (Str(i, "id"), Str(i, "number"), Str(i, "status"))).ToList();
    }

    public Task QueueIssueAsync(string issueId, CancellationToken ct)
        => CallAsync("queueIssue", new Dictionary<string, string> { ["id"] = issueId }, TimeSpan.FromSeconds(30), ct);

    public Task UnqueueIssueAsync(string issueId, CancellationToken ct)
        => CallAsync("unqueueIssue", new Dictionary<string, string> { ["id"] = issueId }, TimeSpan.FromSeconds(30), ct);

    public Task ForceSearchAsync(CancellationToken ct)
        => CallAsync("forceSearch", null, TimeSpan.FromSeconds(30), ct);

    /// <summary>How many issues exist, are downloaded or are still wanted, for a request's progress bar.</summary>
    public async Task<ComicCounts> CountsAsync(string comicId, CancellationToken ct)
    {
        var issues = await GetIssuesAsync(comicId, ct).ConfigureAwait(false);
        if (issues is null)
        {
            return new ComicCounts(0, 0, 0, false);
        }

        int have = issues.Count(i => IsHave(i.Status));
        int wanted = issues.Count(i => string.Equals(i.Status, "Wanted", StringComparison.OrdinalIgnoreCase) || string.Equals(i.Status, "Snatched", StringComparison.OrdinalIgnoreCase));
        return new ComicCounts(issues.Count, have, wanted, true);
    }

    public static bool IsHave(string? status)
        => string.Equals(status, "Downloaded", StringComparison.OrdinalIgnoreCase) || string.Equals(status, "Archived", StringComparison.OrdinalIgnoreCase);

    public static bool IsSkipped(string? status)
        => string.Equals(status, "Skipped", StringComparison.OrdinalIgnoreCase);

    private static string Str(JsonElement e, string name)
        => e.ValueKind == JsonValueKind.Object && e.TryGetProperty(name, out var v)
            ? v.ValueKind == JsonValueKind.String ? v.GetString() ?? string.Empty : v.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined ? string.Empty : v.ToString()
            : string.Empty;

    private static string CleanDescription(string deck, string description)
    {
        var t = string.IsNullOrWhiteSpace(deck) ? description : deck;
        if (string.IsNullOrWhiteSpace(t) || t.Trim() == "None")
        {
            return string.Empty;
        }

        var plain = System.Text.RegularExpressions.Regex.Replace(t, "<[^>]+>", " ");
        plain = System.Net.WebUtility.HtmlDecode(plain);
        plain = System.Text.RegularExpressions.Regex.Replace(plain, @"\s+", " ").Trim();
        return plain.Length > 280 ? plain[..277] + "..." : plain;
    }
}
