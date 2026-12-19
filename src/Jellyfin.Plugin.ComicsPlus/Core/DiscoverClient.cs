using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Net.Http;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Jellyfin.Plugin.ComicsPlus.Core;

/// <summary>One series shown on the Discover tab.</summary>
public sealed record DiscoverItem(string ComicId, string Name, string Year, string Publisher, string Image, int Issues, string Url, string Description, string Date);

/// <summary>
/// Finds series with new or upcoming issues from ComicVine (the same catalogue Mylar3 uses). Read-only.
/// ComicVine rate-limits, so each answer is kept for an hour.
/// </summary>
public sealed class DiscoverClient : IDisposable
{
    private const string Base = "https://comicvine.gamespot.com/api/";
    private static readonly TimeSpan Keep = TimeSpan.FromHours(1);

    private readonly IHttpClientFactory _http;
    private readonly Func<string> _key;
    private readonly Dictionary<string, (DateTime At, IReadOnlyList<DiscoverItem> Items)> _cache = new();
    private readonly SemaphoreSlim _gate = new(1, 1);

    public DiscoverClient(IHttpClientFactory http, Func<string> key)
    {
        _http = http;
        _key = key;
    }

    public void Dispose() => _gate.Dispose();

    public bool IsConfigured => !string.IsNullOrWhiteSpace(_key());

    /// <param name="mode">"new" (released in the last 45 days) or "upcoming" (due in the next 90 days).</param>
    public async Task<IReadOnlyList<DiscoverItem>> GetAsync(string mode, CancellationToken ct)
    {
        mode = mode == "upcoming" ? "upcoming" : "new";
        await _gate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            if (_cache.TryGetValue(mode, out var hit) && hit.At > DateTime.UtcNow - Keep)
            {
                return hit.Items;
            }

            var items = await FetchAsync(mode, ct).ConfigureAwait(false);
            _cache[mode] = (DateTime.UtcNow, items);
            return items;
        }
        finally
        {
            _gate.Release();
        }
    }

    private async Task<IReadOnlyList<DiscoverItem>> FetchAsync(string mode, CancellationToken ct)
    {
        var today = DateTime.UtcNow.Date;
        var from = mode == "new" ? today.AddDays(-45) : today.AddDays(1);
        var to = mode == "new" ? today : today.AddDays(90);
        string Day(DateTime d) => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

        // Issues in the window, newest first; remember the first (latest) date seen for each series.
        var dates = new Dictionary<long, string>();
        var order = new List<long>();
        for (var offset = 0; offset < 300; offset += 100)
        {
            var page = await CallAsync($"issues/?format=json&limit=100&offset={offset}&sort=store_date:{(mode == "new" ? "desc" : "asc")}&field_list=store_date,volume&filter=" +
                Uri.EscapeDataString($"store_date:{Day(from)}|{Day(to)}"), ct).ConfigureAwait(false);
            var results = Results(page);
            foreach (var e in results)
            {
                if (e.TryGetProperty("volume", out var v) && v.ValueKind == JsonValueKind.Object && v.TryGetProperty("id", out var id) && id.TryGetInt64(out var vid) && !dates.ContainsKey(vid))
                {
                    dates[vid] = e.TryGetProperty("store_date", out var sd) && sd.ValueKind == JsonValueKind.String ? sd.GetString() ?? string.Empty : string.Empty;
                    order.Add(vid);
                }
            }

            if (results.Count < 100) { break; }
        }

        var items = new List<DiscoverItem>();
        foreach (var batch in order.Chunk(100))
        {
            var page = await CallAsync("volumes/?format=json&limit=100&field_list=id,name,start_year,publisher,count_of_issues,image,deck,site_detail_url&filter=" +
                Uri.EscapeDataString("id:" + string.Join("|", batch)), ct).ConfigureAwait(false);
            foreach (var e in Results(page))
            {
                var id = Num(e, "id");
                if (id == 0 || !dates.TryGetValue(id, out var date)) { continue; }
                var pub = e.TryGetProperty("publisher", out var p) && p.ValueKind == JsonValueKind.Object ? Text(p, "name") : string.Empty;
                var image = e.TryGetProperty("image", out var im) && im.ValueKind == JsonValueKind.Object ? Text(im, "medium_url") : string.Empty;
                items.Add(new DiscoverItem(id.ToString(CultureInfo.InvariantCulture), Text(e, "name"), Text(e, "start_year"), pub, image, (int)Num(e, "count_of_issues"), Text(e, "site_detail_url"), Text(e, "deck"), date));
            }
        }

        var sorted = mode == "new" ? items.OrderByDescending(i => i.Date, StringComparer.Ordinal) : items.OrderBy(i => i.Date, StringComparer.Ordinal);
        return sorted.ToList();
    }

    private async Task<JsonElement> CallAsync(string path, CancellationToken ct)
    {
        var key = _key();
        if (string.IsNullOrWhiteSpace(key)) { throw new InvalidOperationException("Discover needs a ComicVine API key in the Comics Plus settings."); }
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(TimeSpan.FromSeconds(45));
        var client = _http.CreateClient("ComicsPlus");
        using var req = new HttpRequestMessage(HttpMethod.Get, Base + path + "&api_key=" + Uri.EscapeDataString(key.Trim()));
        req.Headers.UserAgent.ParseAdd("ComicsPlus-Jellyfin/1.0");
        try
        {
            using var resp = await client.SendAsync(req, cts.Token).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode) { throw new InvalidOperationException($"ComicVine answered {(int)resp.StatusCode}."); }
            var body = await resp.Content.ReadAsStringAsync(cts.Token).ConfigureAwait(false);
            using var doc = JsonDocument.Parse(body);
            var root = doc.RootElement.Clone();
            if (root.TryGetProperty("status_code", out var sc) && sc.TryGetInt32(out var code) && code != 1)
            {
                throw new InvalidOperationException(code == 100 ? "ComicVine rejected the API key." : code == 107 ? "ComicVine rate limit reached. Try again in a while." : "ComicVine refused the request.");
            }

            return root;
        }
        catch (HttpRequestException)
        {
            // The message of this exception can include the address; never let the API key leak through it.
            throw new InvalidOperationException("Could not reach ComicVine.");
        }
    }

    private static List<JsonElement> Results(JsonElement root)
        => root.TryGetProperty("results", out var r) && r.ValueKind == JsonValueKind.Array ? r.EnumerateArray().ToList() : new List<JsonElement>();

    private static string Text(JsonElement e, string name)
        => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? (v.GetString() ?? string.Empty) : string.Empty;

    private static long Num(JsonElement e, string name)
        => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt64(out var n) ? n : 0;
}
