using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Net.Http;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Jellyfin.Plugin.ComicsPlus.Core;

/// <summary>A creator and the series they are credited on.</summary>
public sealed record CreatorResult(string Name, bool Exact, IReadOnlyList<DiscoverItem> Items);

/// <summary>One series shown on the Discover tab.</summary>
public sealed record DiscoverItem(string ComicId, string Name, string Year, string Publisher, string Image, int Issues, string Url, string Description, string Date, bool? Available = null);

/// <summary>One book inside a collected edition.</summary>
public sealed record VolumeEntry(string Number, string Name, string Date, string Image);

/// <summary>A series or collected edition with the books it holds.</summary>
public sealed record VolumeDetail(DiscoverItem Info, IReadOnlyList<VolumeEntry> Books);

/// <summary>
/// Finds series with new or upcoming issues from ComicVine (the same catalogue Mylar3 uses). Read-only.
/// ComicVine rate-limits, so each answer is kept for an hour.
/// </summary>
public sealed class DiscoverClient : IDisposable
{
    private const string Base = "https://comicvine.gamespot.com/api/";
    private static readonly TimeSpan Keep = TimeSpan.FromHours(6);

    private readonly IHttpClientFactory _http;
    private readonly Func<string> _key;
    private readonly Dictionary<string, (DateTime At, IReadOnlyList<DiscoverItem> Items)> _cache = new();
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly Dictionary<string, (DateTime At, CreatorResult? Result)> _creators = new();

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


    /// <summary>
    /// Finds a writer or artist by name, forgiving typos ("Jonathon Hickman" finds Jonathan Hickman), and lists the series they
    /// are credited on (newest first). Returns null when nothing looks like a close match.
    /// </summary>
    public async Task<CreatorResult?> CreatorAsync(string query, CancellationToken ct)
    {
        var q = Normalize(query);
        if (q.Length < 4 || !IsConfigured) { return null; }
        await _gate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            if (_creators.TryGetValue(q, out var hit) && hit.At > DateTime.UtcNow - Keep) { return hit.Result; }
            if (_creators.Count > 200) { _creators.Clear(); }
            var result = await FindCreatorAsync(q, ct).ConfigureAwait(false);
            _creators[q] = (DateTime.UtcNow, result);
            return result;
        }
        finally
        {
            _gate.Release();
        }
    }

    private async Task<CreatorResult?> FindCreatorAsync(string q, CancellationToken ct)
    {
        var people = new Dictionary<long, (string Name, double Score)>();
        async Task Collect(string term)
        {
            var page = await CallAsync("search/?format=json&resources=person&limit=10&field_list=id,name&query=" + Uri.EscapeDataString(term), ct).ConfigureAwait(false);
            foreach (var e in Results(page))
            {
                var id = Num(e, "id"); var name = Text(e, "name");
                if (id == 0 || name.Length == 0) { continue; }
                var score = Similarity(q, Normalize(name));
                if (!people.TryGetValue(id, out var old) || old.Score < score) { people[id] = (name, score); }
            }
        }

        await Collect(q).ConfigureAwait(false);
        if (!people.Values.Any(p => p.Score >= 0.78))
        {
            // A misspelled first name can hide a person; look each longer word up by itself.
            foreach (var word in q.Split(' ', StringSplitOptions.RemoveEmptyEntries).Where(w => w.Length >= 4).Take(2))
            {
                await Collect(word).ConfigureAwait(false);
            }
        }

        var best = people.OrderByDescending(p => p.Value.Score).FirstOrDefault();
        if (best.Value.Score < 0.78) { return null; }

        var credits = await CallAsync($"person/4040-{best.Key.ToString(CultureInfo.InvariantCulture)}/?format=json&field_list=id,name,volume_credits", ct).ConfigureAwait(false);
        var ids = new List<long>();
        if (credits.TryGetProperty("results", out var r) && r.ValueKind == JsonValueKind.Object && r.TryGetProperty("volume_credits", out var vc) && vc.ValueKind == JsonValueKind.Array)
        {
            foreach (var v in vc.EnumerateArray()) { var vid = Num(v, "id"); if (vid != 0) { ids.Add(vid); } }
        }

        // Newest volumes have the highest ids, so keep the top 300 and look them up in three calls.
        var items = new List<DiscoverItem>();
        foreach (var batch in ids.OrderByDescending(i => i).Take(300).Chunk(100))
        {
            var page = await CallAsync("volumes/?format=json&limit=100&field_list=id,name,start_year,publisher,count_of_issues,image,deck,site_detail_url&filter=" +
                Uri.EscapeDataString("id:" + string.Join("|", batch)), ct).ConfigureAwait(false);
            foreach (var e in Results(page))
            {
                var pub = e.TryGetProperty("publisher", out var p) && p.ValueKind == JsonValueKind.Object ? Text(p, "name") : string.Empty;
                var image = e.TryGetProperty("image", out var im) && im.ValueKind == JsonValueKind.Object ? Text(im, "medium_url") : string.Empty;
                var issues = (int)Num(e, "count_of_issues");
                if (issues <= 0) { continue; }
                items.Add(new DiscoverItem(Num(e, "id").ToString(CultureInfo.InvariantCulture), Text(e, "name"), Text(e, "start_year"), pub, image, issues, Text(e, "site_detail_url"), Text(e, "deck"), string.Empty));
            }
        }

        var sorted = items.OrderByDescending(i => i.Year, StringComparer.Ordinal).ThenByDescending(i => i.Issues).ToList();
        return new CreatorResult(best.Value.Name, best.Value.Score >= 0.97, sorted);
    }

    /// <summary>Lowercase, letters and digits only, single spaces.</summary>
    public static string Normalize(string s)
    {
        var d = s.Normalize(System.Text.NormalizationForm.FormD);
        var sb = new System.Text.StringBuilder();
        foreach (var ch in d)
        {
            if (CharUnicodeInfo.GetUnicodeCategory(ch) == UnicodeCategory.NonSpacingMark) { continue; }
            sb.Append(char.IsLetterOrDigit(ch) ? char.ToLowerInvariant(ch) : ' ');
        }

        return string.Join(' ', sb.ToString().Split(' ', StringSplitOptions.RemoveEmptyEntries));
    }

    /// <summary>1.0 = same, 0 = nothing alike (edit distance, also trying the words in any order).</summary>
    public static double Similarity(string a, string b)
    {
        if (a.Length == 0 || b.Length == 0) { return 0; }
        double Sim(string x, string y) => 1.0 - (double)Distance(x, y) / Math.Max(x.Length, y.Length);
        var sorted = (string t) => string.Join(' ', t.Split(' ').OrderBy(w => w, StringComparer.Ordinal));
        return Math.Max(Sim(a, b), Sim(sorted(a), sorted(b)));
    }

    private static int Distance(string a, string b)
    {
        var prev = new int[b.Length + 1];
        var cur = new int[b.Length + 1];
        for (var j = 0; j <= b.Length; j++) { prev[j] = j; }
        for (var i = 1; i <= a.Length; i++)
        {
            cur[0] = i;
            for (var j = 1; j <= b.Length; j++)
            {
                cur[j] = Math.Min(Math.Min(cur[j - 1] + 1, prev[j] + 1), prev[j - 1] + (a[i - 1] == b[j - 1] ? 0 : 1));
            }

            (prev, cur) = (cur, prev);
        }

        return prev[b.Length];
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

    // ------------------------------------------------------------------ relevance and collected editions

    private static readonly System.Text.RegularExpressions.Regex Foreign = new(
        "cross cult|delcourt|saldapress|soleil|televisa|panini|j-novel|seven seas|one peace|europe comics|planeta|norma|glenat|dargaud|carlsen|egmont|bao publishing|ediciones|editora|casterman|kana|urban|semic|lombard|dupuis|kodansha|shueisha|shogakukan|yen press|viz",
        System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.CultureInvariant);

    private static readonly System.Text.RegularExpressions.Regex CollectionName = new(
        @"compendium|omnibus|collection|library|deluxe|complete|trade|tpb|hardcover|anthology|treasury|essential|masterworks|archives|visionaries|epic collection|absolute|book \d",
        System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.CultureInvariant);

    private static readonly System.Text.RegularExpressions.Regex VolumeIssue = new(
        @"^\s*(vol(ume|\.)?|book|tpb|hc|part|v)\s*\.?\s*([0-9]+|[ivxlc]+)\b",
        System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.CultureInvariant);

    /// <summary>How well a series matches what was typed: exact titles first, then ones that start with it, then the rest; bigger runs and English-language publishers rank higher.</summary>
    public static double Relevance(string query, string name, int issues, string publisher)
    {
        var q = StripThe(Normalize(query)); var n = StripThe(Normalize(name));
        if (q.Length == 0 || n.Length == 0) { return 0; }
        var qw = q.Split(' ', StringSplitOptions.RemoveEmptyEntries); var nw = n.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        double score;
        if (n == q) { score = 100; }
        else if (n.StartsWith(q + " ", StringComparison.Ordinal)) { score = 70; }
        else if (qw.All(w => nw.Contains(w))) { score = 50; }
        else if (n.Contains(q, StringComparison.Ordinal)) { score = 35; }
        else { score = 10 + 25 * Similarity(q, n); }
        score -= Math.Min(30, Math.Max(0, nw.Length - qw.Length) * 4);
        score += Math.Min(20, Math.Log10(Math.Max(1, issues) + 1) * 8);
        if (Foreign.IsMatch(publisher ?? string.Empty)) { score -= 50; }
        return score;
    }

    private static string StripThe(string s) => s.StartsWith("the ", StringComparison.Ordinal) ? s[4..] : s;

    /// <summary>True for publishers that mostly print other languages (their copies of a series are rarely what was meant).</summary>
    public static bool IsForeignPublisher(string publisher) => Foreign.IsMatch(publisher ?? string.Empty);

    private readonly Dictionary<string, (DateTime At, IReadOnlyList<DiscoverItem> Items)> _collections = new();

    /// <summary>Collected editions (trade volumes, compendiums, omnibuses) of a series, taken from ComicVine's own catalogue.</summary>
    public async Task<IReadOnlyList<DiscoverItem>> CollectionsAsync(string query, CancellationToken ct)
    {
        var q = Normalize(query);
        if (q.Length < 3 || !IsConfigured) { return Array.Empty<DiscoverItem>(); }
        await _gate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            if (_collections.TryGetValue(q, out var hit) && hit.At > DateTime.UtcNow - Keep) { return hit.Items; }
            if (_collections.Count > 200) { _collections.Clear(); }
            var items = await FindCollectionsAsync(q, ct).ConfigureAwait(false);
            _collections[q] = (DateTime.UtcNow, items);
            return items;
        }
        finally
        {
            _gate.Release();
        }
    }

    private async Task<IReadOnlyList<DiscoverItem>> FindCollectionsAsync(string q, CancellationToken ct)
    {
        var words = StripThe(q).Split(' ', StringSplitOptions.RemoveEmptyEntries);
        var cands = new Dictionary<long, JsonElement>();
        foreach (var term in new[] { q, q + " collection", q + " compendium omnibus" })
        {
            var page = await CallAsync("search/?format=json&resources=volume&limit=40&field_list=id,name,start_year,publisher,count_of_issues,image,deck,site_detail_url&query=" + Uri.EscapeDataString(term), ct).ConfigureAwait(false);
            foreach (var e in Results(page))
            {
                var id = Num(e, "id");
                if (id != 0) { cands.TryAdd(id, e); }
            }
        }

        var ranked = cands
            .Select(kv =>
            {
                var e = kv.Value;
                var name = Text(e, "name");
                var pub = e.TryGetProperty("publisher", out var p) && p.ValueKind == JsonValueKind.Object ? Text(p, "name") : string.Empty;
                var nw = Normalize(name).Split(' ', StringSplitOptions.RemoveEmptyEntries);
                return (Id: kv.Key, E: e, Name: name, Pub: pub, Issues: (int)Num(e, "count_of_issues"), Match: words.All(w => nw.Contains(w)), Keyword: CollectionName.IsMatch(name));
            })
            .Where(c => c.Match && c.Issues >= 1 && !Foreign.IsMatch(c.Pub))
            .OrderByDescending(c => c.Keyword)
            .ThenByDescending(c => Relevance(q, c.Name, c.Issues, c.Pub))
            .Take(10)
            .ToList();

        var found = new List<DiscoverItem>();
        foreach (var c in ranked)
        {
            var detail = await CallAsync($"volume/4050-{c.Id.ToString(CultureInfo.InvariantCulture)}/?format=json&field_list=issues", ct).ConfigureAwait(false);
            var total = 0; var vols = 0;
            if (detail.TryGetProperty("results", out var r) && r.ValueKind == JsonValueKind.Object && r.TryGetProperty("issues", out var iss) && iss.ValueKind == JsonValueKind.Array)
            {
                foreach (var i in iss.EnumerateArray())
                {
                    total++;
                    if (VolumeIssue.IsMatch(Text(i, "name"))) { vols++; }
                }
            }

            var isCollection = c.Keyword || (total > 0 && vols * 10 >= total * 6);
            if (!isCollection) { continue; }
            var image = c.E.TryGetProperty("image", out var im) && im.ValueKind == JsonValueKind.Object ? Text(im, "medium_url") : string.Empty;
            var n = Math.Max(c.Issues, total);
            var desc = n + (n == 1 ? " book" : " books") + " in this collected edition" + (Text(c.E, "deck").Length > 0 ? ". " + Text(c.E, "deck") : string.Empty);
            var avail = await OnGetComicsAsync(c.Name, ct).ConfigureAwait(false);
            found.Add(new DiscoverItem(c.Id.ToString(CultureInfo.InvariantCulture), c.Name, Text(c.E, "start_year"), c.Pub, image, n, Text(c.E, "site_detail_url"), desc, string.Empty, avail));
        }

        return found.OrderByDescending(f => f.Available == true).ThenByDescending(f => f.Issues).ToList();
    }

    private static readonly System.Text.RegularExpressions.Regex GcTitle = new(
        "<h1 class=\"post-title\"><a href=\"[^\"]+\">([^<]+)",
        System.Text.RegularExpressions.RegexOptions.CultureInvariant);

    private readonly Dictionary<string, (DateTime At, bool? Found)> _getcomics = new();

    /// <summary>
    /// Mylar3 downloads from GetComics. Checks whether a title is listed there (true), is not (false), or the site could not be asked (null).
    /// </summary>
    public async Task<bool?> OnGetComicsAsync(string name, CancellationToken ct)
    {
        var want = Normalize(name);
        if (want.Length < 3) { return null; }
        lock (_getcomics)
        {
            if (_getcomics.TryGetValue(want, out var hit) && hit.At > DateTime.UtcNow - TimeSpan.FromHours(12)) { return hit.Found; }
        }

        bool? found;
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(20));
            var client = _http.CreateClient("ComicsPlus");
            using var req = new HttpRequestMessage(HttpMethod.Get, "https://getcomics.org/?s=" + Uri.EscapeDataString(name));
            req.Headers.UserAgent.ParseAdd("Mozilla/5.0 (compatible; ComicsPlus-Jellyfin/1.0)");
            using var resp = await client.SendAsync(req, cts.Token).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode) { return null; }
            var body = await resp.Content.ReadAsStringAsync(cts.Token).ConfigureAwait(false);
            found = false;
            foreach (System.Text.RegularExpressions.Match m in GcTitle.Matches(body))
            {
                var title = Normalize(System.Net.WebUtility.HtmlDecode(m.Groups[1].Value));
                if (!title.StartsWith(want, StringComparison.Ordinal)) { continue; }
                var rest = title[want.Length..].Trim();
                if (rest.Length == 0) { found = true; break; }
                var first = rest.Split(' ', 2)[0];
                if (first is "vol" or "volume" or "tpb" or "hc" or "book" or "omnibus" or "compendium" || char.IsDigit(first[0])) { found = true; break; }
            }
        }
#pragma warning disable CA1031
        catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
#pragma warning restore CA1031
        {
            return null;
        }

        lock (_getcomics)
        {
            if (_getcomics.Count > 300) { _getcomics.Clear(); }
            _getcomics[want] = (DateTime.UtcNow, found);
        }

        return found;
    }

    private readonly Dictionary<long, (DateTime At, VolumeDetail Detail)> _volumes = new();

    /// <summary>Details and contents of one ComicVine volume (used for the collection page).</summary>
    public async Task<VolumeDetail?> VolumeAsync(long id, CancellationToken ct)
    {
        if (id <= 0 || !IsConfigured) { return null; }
        await _gate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            if (_volumes.TryGetValue(id, out var hit) && hit.At > DateTime.UtcNow - TimeSpan.FromHours(24)) { return hit.Detail; }
            var vol = await CallAsync($"volume/4050-{id.ToString(CultureInfo.InvariantCulture)}/?format=json&field_list=id,name,start_year,publisher,count_of_issues,image,deck,description,site_detail_url", ct).ConfigureAwait(false);
            if (!vol.TryGetProperty("results", out var e) || e.ValueKind != JsonValueKind.Object) { return null; }
            var pub = e.TryGetProperty("publisher", out var p) && p.ValueKind == JsonValueKind.Object ? Text(p, "name") : string.Empty;
            var image = e.TryGetProperty("image", out var im) && im.ValueKind == JsonValueKind.Object ? Text(im, "medium_url") : string.Empty;
            var plain = System.Text.RegularExpressions.Regex.Replace(Text(e, "description"), "<[^>]+>", " ");
            plain = System.Text.RegularExpressions.Regex.Replace(System.Net.WebUtility.HtmlDecode(plain), @"\s+", " ").Trim();
            var desc = Text(e, "deck").Length > 0 ? Text(e, "deck") : (plain.Length > 400 ? plain[..400] + "..." : plain);
            var page = await CallAsync($"issues/?format=json&limit=100&sort=cover_date:asc&field_list=issue_number,name,cover_date,image&filter=" + Uri.EscapeDataString($"volume:{id.ToString(CultureInfo.InvariantCulture)}"), ct).ConfigureAwait(false);
            var books = Results(page).Select(i => new VolumeEntry(
                Text(i, "issue_number"),
                Text(i, "name"),
                Text(i, "cover_date"),
                i.TryGetProperty("image", out var ii) && ii.ValueKind == JsonValueKind.Object ? Text(ii, "medium_url") : string.Empty))
                .OrderBy(b => double.TryParse(b.Number, NumberStyles.Float, CultureInfo.InvariantCulture, out var n) ? n : double.MaxValue)
                .ToList();
            var detail = new VolumeDetail(
                new DiscoverItem(id.ToString(CultureInfo.InvariantCulture), Text(e, "name"), Text(e, "start_year"), pub, image, Math.Max((int)Num(e, "count_of_issues"), books.Count), Text(e, "site_detail_url"), desc, string.Empty),
                books);
            if (_volumes.Count > 100) { _volumes.Clear(); }
            _volumes[id] = (DateTime.UtcNow, detail);
            return detail;
        }
        finally
        {
            _gate.Release();
        }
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
