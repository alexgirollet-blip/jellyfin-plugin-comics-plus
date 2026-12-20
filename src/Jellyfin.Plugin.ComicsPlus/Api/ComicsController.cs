using System;
using System.Collections.Concurrent;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.Json;
using System.Threading.Tasks;
using Jellyfin.Plugin.ComicsPlus.Core;
using Jellyfin.Plugin.ComicsPlus.Web;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Library;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.ComicsPlus.Api;

/// <summary>Comics Plus HTTP API. JSON uses its own camelCase options, independent of Jellyfin's global settings.</summary>
[ApiController]
[Route("ComicsPlus")]
public class ComicsController : ControllerBase
{
    private static readonly ConcurrentDictionary<string, (DateTime At, ComicCounts Counts)> CountCache = new();

    private readonly ILibraryManager _library;
    private readonly IUserManager _users;
    private readonly UserDataStore _store;
    private readonly RequestStore _requests;
    private readonly MylarClient _mylar;
    private readonly DiscoverClient _discover;
    private readonly GetComicsDownloader _getcomics;
    private readonly WebInjectionService _injection;
    private readonly EntryPointRegistrar _entries;
    private readonly ILogger<ComicsController> _logger;

    public ComicsController(
        ILibraryManager library,
        IUserManager users,
        UserDataStore store,
        RequestStore requests,
        MylarClient mylar,
        DiscoverClient discover,
        GetComicsDownloader getcomics,
        WebInjectionService injection,
        EntryPointRegistrar entries,
        ILogger<ComicsController> logger)
    {
        _library = library;
        _users = users;
        _store = store;
        _requests = requests;
        _mylar = mylar;
        _discover = discover;
        _getcomics = getcomics;
        _injection = injection;
        _entries = entries;
        _logger = logger;
    }

    private Guid CurrentUserId => Guid.TryParse(User.FindFirst("Jellyfin-UserId")?.Value, out var id) ? id : Guid.Empty;

    private string CurrentUserName => User.FindFirst("Jellyfin-User")?.Value ?? _users.GetUserById(CurrentUserId)?.Username ?? "unknown";

    private bool IsAdmin => User.IsInRole("Administrator");

    private ActionResult Json(object? value, int status = 200)
        => new ContentResult { Content = JsonSerializer.Serialize(value, JsonFile.Options), ContentType = "application/json; charset=utf-8", StatusCode = status };

    private ActionResult Err(int status, string message) => Json(new { error = message }, status);

    // ------------------------------------------------------------------ assets (anonymous, static)

    [HttpGet("client.js")]
    [AllowAnonymous]
    public ActionResult ClientJs()
    {
        if (KillSwitch.IsActive)
        {
            Response.Headers.CacheControl = "no-store";
            return Content("/* Comics Plus is disabled by the DISABLE file. */", "application/javascript; charset=utf-8");
        }

        return Asset("client.js", "application/javascript; charset=utf-8");
    }

    [HttpGet("app")]
    [AllowAnonymous]
    public ActionResult App() => Asset("app.html", "text/html; charset=utf-8");

    [HttpGet("app.js")]
    [AllowAnonymous]
    public ActionResult AppJs() => Asset("app.js", "application/javascript; charset=utf-8");

    [HttpGet("app.css")]
    [AllowAnonymous]
    public ActionResult AppCss() => Asset("app.css", "text/css; charset=utf-8");

    /// <summary>Fragment loaded by Plugin Pages into the sidebar page: the app in a frame.</summary>
    [HttpGet("page")]
    [AllowAnonymous]
    public ActionResult Page() => Asset("page.html", "text/html; charset=utf-8");

    private ActionResult Asset(string name, string contentType)
    {
        var asm = typeof(Plugin).Assembly;
        var resource = asm.GetManifestResourceNames().FirstOrDefault(n => n.EndsWith("." + name, StringComparison.Ordinal));
        if (resource is null)
        {
            return NotFound();
        }

        using var s = asm.GetManifestResourceStream(resource)!;
        using var ms = new MemoryStream();
        s.CopyTo(ms);
        Response.Headers.CacheControl = "no-store";
        var bytes = ms.ToArray();
        if (name == "app.html")
        {
            // Version the script and stylesheet URLs so a device that cached an old reader fetches the new one.
            var v = typeof(Plugin).Assembly.GetName().Version?.ToString() ?? "0";
            bytes = System.Text.Encoding.UTF8.GetBytes(System.Text.Encoding.UTF8.GetString(bytes)
                .Replace("src=\"app.js\"", "src=\"app.js?v=" + v + "\"", StringComparison.Ordinal).Replace("href=\"app.css\"", "href=\"app.css?v=" + v + "\"", StringComparison.Ordinal)
                .Replace("<body>", "<body data-cp-version=\"" + v + "\">", StringComparison.Ordinal));
        }

        return File(bytes, contentType);
    }

    // ------------------------------------------------------------------ app config and admin

    [HttpGet("Config")]
    [Authorize]
    public ActionResult GetConfig()
    {
        var c = Plugin.Instance?.Configuration ?? new Configuration.PluginConfiguration();
        return Json(new
        {
            userId = CurrentUserId.ToString("N"),
            isAdmin = IsAdmin,
            requests = c.EnableRequests && _mylar.IsConfigured,
            requestsOff = !c.EnableRequests ? "Requests are turned off." : !_mylar.IsConfigured ? "Requests are not set up yet. An admin needs to add Mylar3 in the Comics Plus settings." : null,
            komgaUrl = c.KomgaUrl,
            enhanced = c.ShowEnhancedLink,
            dailyLimit = c.MaxRequestsPerUserPerDay,
            killSwitch = KillSwitch.IsActive,
            replaceReader = c.ReplaceDefaultReader && !KillSwitch.IsActive,
            discover = c.EnableRequests && _mylar.IsConfigured && _discover.IsConfigured,
            searchRequests = c.EnableSearchRequests && c.EnableRequests && _mylar.IsConfigured && !KillSwitch.IsActive,
        });
    }

    [HttpGet("Admin/Status")]
    [Authorize(Policy = "RequiresElevation")]
    public async Task<ActionResult> AdminStatus()
    {
        string mylar;
        bool mylarOk = false;
        try
        {
            if (!_mylar.IsConfigured)
            {
                mylar = "Not set up.";
            }
            else
            {
                var ids = await _mylar.LibraryIdsAsync(HttpContext.RequestAborted).ConfigureAwait(false);
                mylarOk = true;
                mylar = $"Connected. {ids.Count} series in Mylar3.";
            }
        }
#pragma warning disable CA1031
        catch (Exception ex) when (ex is not OperationCanceledException)
#pragma warning restore CA1031
        {
            mylar = "Could not connect: " + ex.Message;
        }

        return Json(new
        {
            version = Plugin.Instance?.Version?.ToString(),
            mylar,
            mylarOk,
            injection = new { mode = _injection.Status.Mode.ToString(), message = _injection.Status.Message },
            sidebar = _entries.Status,
            killSwitch = KillSwitch.IsActive,
            killSwitchFile = KillSwitch.FilePath,
        });
    }

    // ------------------------------------------------------------------ reading

    private BaseItem? FindItem(string itemId)
    {
        if (!Guid.TryParse(itemId, out var id))
        {
            return null;
        }

        var user = _users.GetUserById(CurrentUserId);
        return user is null ? null : _library.GetItemById<BaseItem>(id, user);
    }

    [HttpGet("Books/{itemId}/Info")]
    [Authorize]
    public ActionResult BookInfo(string itemId)
    {
        var item = FindItem(itemId);
        if (item is null) { return Err(404, "Comic not found."); }
        var path = item.Path;
        if (!ComicArchive.IsSupported(path)) { return Err(415, "This file type is not supported yet (CBZ, CBR, CB7 and CBT are)."); }
        try
        {
            var pages = ComicArchive.GetPages(path);
            return Json(new { id = item.Id.ToString("N"), name = item.Name, series = item.GetParent()?.Name, format = ComicArchive.FormatOf(path), pageCount = pages.Count });
        }
#pragma warning disable CA1031
        catch (Exception ex) when (ex is not OperationCanceledException)
#pragma warning restore CA1031
        {
            _logger.LogWarning(ex, "Comics Plus: could not read {Path}", path);
            return Err(500, "That file could not be opened: " + ex.Message);
        }
    }

    [HttpGet("Books/{itemId}/Pages/{page:int}")]
    [Authorize]
    public ActionResult BookPage(string itemId, int page)
    {
        var item = FindItem(itemId);
        if (item is null) { return NotFound(); }
        var path = item.Path;
        if (!ComicArchive.IsSupported(path)) { return StatusCode(415); }
        try
        {
            var pages = ComicArchive.GetPages(path);
            if (page < 0 || page >= pages.Count) { return NotFound(); }
            using var ms = new MemoryStream();
            ComicArchive.WritePage(path, pages[page], ms);
            Response.Headers.CacheControl = "private, max-age=86400";
            return File(ms.ToArray(), pages[page].ContentType);
        }
#pragma warning disable CA1031
        catch (Exception ex) when (ex is not OperationCanceledException)
#pragma warning restore CA1031
        {
            _logger.LogWarning(ex, "Comics Plus: could not read page {Page} of {Path}", page, path);
            return StatusCode(500);
        }
    }

    // ------------------------------------------------------------------ saved data

    [HttpGet("Me")]
    [Authorize]
    public ActionResult Me()
    {
        var uid = CurrentUserId;
        return Json(_store.With(uid, d => new
        {
            settings = d.Settings,
            progress = d.Progress,
            bookmarks = d.Bookmarks.OrderByDescending(b => b.CreatedUtc).ToList(),
            stats = new
            {
                pagesRead = d.Stats.PagesRead,
                seconds = d.Stats.Seconds,
                booksFinished = d.Stats.BooksFinished,
                streak = UserDataStore.Streak(d.Stats, DateTime.UtcNow),
                days = d.Stats.Days.OrderBy(x => x, StringComparer.Ordinal).TakeLast(60).ToList(),
            },
        }));
    }

    public sealed record SaveProgress(int Page, int Total, int Seconds);

    [HttpPut("Progress/{itemId}")]
    [Authorize]
    public ActionResult PutProgress(string itemId, [FromBody] SaveProgress body)
    {
        if (!Guid.TryParse(itemId, out var g) || body is null) { return Err(400, "Bad request."); }
        var key = g.ToString("N");
        BookProgress? saved = null;
        _store.Mutate(CurrentUserId, d =>
        {
            UserDataStore.RecordProgress(d, key, body.Page, body.Total, body.Seconds, DateTime.UtcNow);
            saved = d.Progress[key];
        });
        return Json(saved);
    }

    [HttpDelete("Progress/{itemId}")]
    [Authorize]
    public ActionResult DeleteProgress(string itemId)
    {
        if (!Guid.TryParse(itemId, out var g)) { return Err(400, "Bad request."); }
        _store.Mutate(CurrentUserId, d => d.Progress.Remove(g.ToString("N")));
        return Json(new { ok = true });
    }

    [HttpPut("Settings")]
    [Authorize]
    public ActionResult PutSettings([FromBody] ReaderSettings body)
    {
        if (body is null) { return Err(400, "Bad request."); }
        _store.Mutate(CurrentUserId, d => d.Settings = body);
        return Json(_store.With(CurrentUserId, d => d.Settings));
    }

    public sealed record NewBookmark(string ItemId, string Title, int Page, string? Note);

    [HttpPost("Bookmarks")]
    [Authorize]
    public ActionResult AddBookmark([FromBody] NewBookmark body)
    {
        if (body is null || !Guid.TryParse(body.ItemId, out var g)) { return Err(400, "Bad request."); }
        var b = new Bookmark
        {
            ItemId = g.ToString("N"),
            Title = (body.Title ?? string.Empty).Length > 200 ? body.Title![..200] : body.Title ?? string.Empty,
            Page = Math.Max(0, body.Page),
            Note = (body.Note ?? string.Empty).Length > 300 ? body.Note![..300] : body.Note ?? string.Empty,
        };
        _store.Mutate(CurrentUserId, d =>
        {
            d.Bookmarks.RemoveAll(x => x.ItemId == b.ItemId && x.Page == b.Page);
            d.Bookmarks.Add(b);
        });
        return Json(b);
    }

    [HttpDelete("Bookmarks/{id}")]
    [Authorize]
    public ActionResult DeleteBookmark(string id)
    {
        _store.Mutate(CurrentUserId, d => d.Bookmarks.RemoveAll(x => x.Id == id));
        return Json(new { ok = true });
    }

    // ------------------------------------------------------------------ requests

    // Searches go to ComicVine through Mylar3, which rate-limits; remember answers for a few minutes.
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, (DateTime At, System.Collections.Generic.IReadOnlyList<Jellyfin.Plugin.ComicsPlus.Core.SearchResult> Results)> SearchCache = new();

    /// <summary>Puts the titles that really match what was typed first and drops the unrelated ones.</summary>
    private static System.Collections.Generic.IReadOnlyList<Jellyfin.Plugin.ComicsPlus.Core.SearchResult> Rank(string q, System.Collections.Generic.IReadOnlyList<Jellyfin.Plugin.ComicsPlus.Core.SearchResult> all)
    {
        var words = Jellyfin.Plugin.ComicsPlus.Core.DiscoverClient.Normalize(q).Split(' ', StringSplitOptions.RemoveEmptyEntries);
        var scored = all
            .Select(r => (R: r, S: Jellyfin.Plugin.ComicsPlus.Core.DiscoverClient.Relevance(q, r.Name, r.Issues, r.Publisher), Hit: words.All(w => Jellyfin.Plugin.ComicsPlus.Core.DiscoverClient.Normalize(r.Name).Split(' ').Contains(w))))
            .ToList();
        // Keep only titles holding every typed word, unless that leaves almost nothing (then a misspelling is likely).
        var kept = scored.Where(x => x.Hit).ToList();
        if (kept.Count < 3) { kept = scored; }
        return kept.OrderByDescending(x => x.S).ThenByDescending(x => x.R.Issues).Select(x => x.R).ToList();
    }

    [HttpGet("Search")]
    [Authorize]
    public async Task<ActionResult> Search([FromQuery] string q)
    {
        var c = Plugin.Instance?.Configuration;
        if (c is null || !c.EnableRequests) { return Err(403, "Requests are turned off."); }
        if (string.IsNullOrWhiteSpace(q) || q.Trim().Length < 2) { return Json(Array.Empty<object>()); }
        try
        {
            var key = q.Trim().ToLowerInvariant();
            if (!SearchCache.TryGetValue(key, out var hit) || hit.At < DateTime.UtcNow.AddMinutes(-60))
            {
                var fresh = await _mylar.SearchAsync(q.Trim(), HttpContext.RequestAborted).ConfigureAwait(false);
                hit = (DateTime.UtcNow, fresh);
                if (SearchCache.Count > 200) { SearchCache.Clear(); }
                SearchCache[key] = hit;
            }

            var results = Rank(q.Trim(), hit.Results);
            return Json(results.Take(30).Select(r => new
            {
                r.ComicId, r.Name, r.Year, r.Publisher, r.Image, r.Issues, r.Url, r.Description,
                inLibrary = r.InLibrary,
                requested = _requests.FindByComic(r.ComicId) is not null,
            }));
        }
#pragma warning disable CA1031
        catch (Exception ex) when (ex is not OperationCanceledException)
#pragma warning restore CA1031
        {
            _logger.LogWarning(ex, "Comics Plus: search failed");
            return Err(502, "Search failed: " + ex.Message);
        }
    }

    [HttpGet("Discover")]
    [Authorize]
    public async Task<ActionResult> Discover([FromQuery] string mode = "new")
    {
        var c = Plugin.Instance?.Configuration;
        if (c is null || !c.EnableRequests) { return Err(403, "Requests are turned off."); }
        if (!_discover.IsConfigured) { return Err(503, "Discover is not set up yet. An admin needs to add a ComicVine API key in the Comics Plus settings."); }
        try
        {
            var items = await _discover.GetAsync(mode, HttpContext.RequestAborted).ConfigureAwait(false);
            System.Collections.Generic.HashSet<string> have;
            try { have = await _mylar.LibraryIdsAsync(HttpContext.RequestAborted).ConfigureAwait(false); }
#pragma warning disable CA1031
            catch (Exception ex) when (ex is not OperationCanceledException) { have = new System.Collections.Generic.HashSet<string>(); }
#pragma warning restore CA1031
            return Json(items.Select(i => new
            {
                i.ComicId, i.Name, i.Year, i.Publisher, i.Image, i.Issues, i.Url, i.Description, i.Date,
                inLibrary = have.Contains(i.ComicId),
                requested = _requests.FindByComic(i.ComicId) is not null,
            }));
        }
#pragma warning disable CA1031
        catch (Exception ex) when (ex is not OperationCanceledException)
#pragma warning restore CA1031
        {
            _logger.LogWarning("Comics Plus: discover failed: {Message}", ex.Message);
            return Err(502, ex.Message);
        }
    }

    /// <summary>Hand-picked popular series and reading orders (ComicVine ids), with library and request flags added.</summary>
    [HttpGet("Curated")]
    [Authorize]
    public async Task<ActionResult> Curated()
    {
        var c = Plugin.Instance?.Configuration;
        if (c is null || !c.EnableRequests) { return Err(403, "Requests are turned off."); }
        var asm = typeof(Plugin).Assembly;
        var resource = asm.GetManifestResourceNames().FirstOrDefault(n => n.EndsWith(".curated.json", StringComparison.Ordinal));
        if (resource is null) { return NotFound(); }
        System.Text.Json.Nodes.JsonNode? root;
        using (var s = asm.GetManifestResourceStream(resource)!)
        {
            root = await System.Text.Json.Nodes.JsonNode.ParseAsync(s, cancellationToken: HttpContext.RequestAborted).ConfigureAwait(false);
        }

        System.Collections.Generic.HashSet<string> have;
        try { have = await _mylar.LibraryIdsAsync(HttpContext.RequestAborted).ConfigureAwait(false); }
#pragma warning disable CA1031
        catch (Exception ex) when (ex is not OperationCanceledException) { have = new System.Collections.Generic.HashSet<string>(); }
#pragma warning restore CA1031
        if (root?["items"] is System.Text.Json.Nodes.JsonObject items)
        {
            foreach (var kv in items)
            {
                if (kv.Value is System.Text.Json.Nodes.JsonObject o)
                {
                    o["inLibrary"] = have.Contains(kv.Key);
                    o["requested"] = _requests.FindByComic(kv.Key) is not null;
                }
            }
        }

        return Content(root?.ToJsonString() ?? "{}", "application/json; charset=utf-8");
    }

    [HttpGet("Collections")]
    [Authorize]
    public async Task<ActionResult> Collections([FromQuery] string q)
    {
        var c = Plugin.Instance?.Configuration;
        if (c is null || !c.EnableRequests) { return Err(403, "Requests are turned off."); }
        if (!_discover.IsConfigured || string.IsNullOrWhiteSpace(q)) { return Json(Array.Empty<object>()); }
        try
        {
            var found = await _discover.CollectionsAsync(q.Trim(), HttpContext.RequestAborted).ConfigureAwait(false);
            System.Collections.Generic.HashSet<string> have;
            try { have = await _mylar.LibraryIdsAsync(HttpContext.RequestAborted).ConfigureAwait(false); }
#pragma warning disable CA1031
            catch (Exception ex) when (ex is not OperationCanceledException) { have = new System.Collections.Generic.HashSet<string>(); }
#pragma warning restore CA1031
            return Json(found.Take(10).Select(i => new
            {
                i.ComicId, i.Name, i.Year, i.Publisher, i.Image, i.Issues, i.Url, i.Description, i.Available,
                inLibrary = have.Contains(i.ComicId),
                requested = _requests.FindByComic(i.ComicId) is not null,
            }));
        }
#pragma warning disable CA1031
        catch (Exception ex) when (ex is not OperationCanceledException)
#pragma warning restore CA1031
        {
            _logger.LogWarning("Comics Plus: collections search failed: {Message}", ex.Message);
            return Json(Array.Empty<object>());
        }
    }

    [HttpGet("Collection")]
    [Authorize]
    public async Task<ActionResult> Collection([FromQuery] string id)
    {
        var c = Plugin.Instance?.Configuration;
        if (c is null || !c.EnableRequests) { return Err(403, "Requests are turned off."); }
        if (!_discover.IsConfigured || !long.TryParse(id, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var vid)) { return Err(400, "Collection details need a ComicVine API key."); }
        try
        {
            var d = await _discover.VolumeAsync(vid, HttpContext.RequestAborted).ConfigureAwait(false);
            if (d is null) { return Err(404, "Collection not found."); }
            System.Collections.Generic.HashSet<string> have;
            try { have = await _mylar.LibraryIdsAsync(HttpContext.RequestAborted).ConfigureAwait(false); }
#pragma warning disable CA1031
            catch (Exception ex) when (ex is not OperationCanceledException) { have = new System.Collections.Generic.HashSet<string>(); }
#pragma warning restore CA1031
            var avail = await _discover.OnGetComicsAsync(d.Info.Name, HttpContext.RequestAborted).ConfigureAwait(false);
            var i = d.Info;
            return Json(new
            {
                i.ComicId, i.Name, i.Year, i.Publisher, i.Image, i.Issues, i.Url, i.Description,
                available = avail,
                inLibrary = have.Contains(i.ComicId),
                requested = _requests.FindByComic(i.ComicId) is not null,
                books = d.Books.Select(b => new { b.Number, b.Name, b.Date, b.Image }),
            });
        }
#pragma warning disable CA1031
        catch (Exception ex) when (ex is not OperationCanceledException)
#pragma warning restore CA1031
        {
            _logger.LogWarning("Comics Plus: collection details failed: {Message}", ex.Message);
            return Err(502, ex.Message);
        }
    }

    [HttpGet("GetComics")]
    [Authorize]
    public async Task<ActionResult> GetComicsSearch([FromQuery] string q)
    {
        var c = Plugin.Instance?.Configuration;
        if (c is null || !c.EnableRequests) { return Err(403, "Requests are turned off."); }
        if (string.IsNullOrWhiteSpace(q) || q.Length > 120) { return Err(400, "Type a title to look for."); }
        try
        {
            var posts = await _getcomics.SearchAsync(q, HttpContext.RequestAborted).ConfigureAwait(false);
            return Json(posts.Select(p => new { p.Title, p.Url }));
        }
#pragma warning disable CA1031
        catch (Exception ex) when (ex is not OperationCanceledException)
#pragma warning restore CA1031
        {
            _logger.LogWarning("Comics Plus: GetComics search failed: {Message}", ex.Message);
            return Err(502, "GetComics did not answer. Try again in a moment.");
        }
    }

    public sealed record NewDownload(string Url, string? Title, string? Publisher, string? Series, string? Year);

    [HttpPost("GetComics/Download")]
    [Authorize]
    public ActionResult GetComicsDownload([FromBody] NewDownload body)
    {
        var c = Plugin.Instance?.Configuration;
        if (c is null || !c.EnableRequests) { return Err(403, "Requests are turned off."); }
        if (body is null || string.IsNullOrWhiteSpace(body.Url) || !GetComicsDownloader.IsGetComicsUrl(body.Url)) { return Err(400, "That is not a GetComics link."); }
        var series = string.IsNullOrWhiteSpace(body.Series) ? (body.Title ?? string.Empty) : body.Series;
        if (string.IsNullOrWhiteSpace(series)) { return Err(400, "Missing the series name."); }
        try
        {
            var job = _getcomics.Start(body.Url, body.Title ?? series, body.Publisher ?? string.Empty, series, body.Year ?? string.Empty, CurrentUserName, c.ComicsRoot);
            return Json(new { job.Id, job.Status });
        }
        catch (InvalidOperationException ex)
        {
            return Err(400, ex.Message);
        }
    }

    [HttpGet("GetComics/Jobs")]
    [Authorize]
    public ActionResult GetComicsJobs()
        => Json(_getcomics.Jobs().Select(j => new { j.Id, j.Title, j.Status, j.File, j.Bytes, j.Total, j.Error }));

    [HttpGet("Creator")]
    [Authorize]
    public async Task<ActionResult> Creator([FromQuery] string q)
    {
        var c = Plugin.Instance?.Configuration;
        if (c is null || !c.EnableRequests) { return Err(403, "Requests are turned off."); }
        if (!_discover.IsConfigured || string.IsNullOrWhiteSpace(q)) { return Json(new { name = (string?)null, items = Array.Empty<object>() }); }
        try
        {
            var found = await _discover.CreatorAsync(q.Trim(), HttpContext.RequestAborted).ConfigureAwait(false);
            if (found is null) { return Json(new { name = (string?)null, items = Array.Empty<object>() }); }
            System.Collections.Generic.HashSet<string> have;
            try { have = await _mylar.LibraryIdsAsync(HttpContext.RequestAborted).ConfigureAwait(false); }
#pragma warning disable CA1031
            catch (Exception ex) when (ex is not OperationCanceledException) { have = new System.Collections.Generic.HashSet<string>(); }
#pragma warning restore CA1031
            return Json(new
            {
                name = found.Name,
                exact = found.Exact,
                items = found.Items.Take(60).Select(i => new
                {
                    i.ComicId, i.Name, i.Year, i.Publisher, i.Image, i.Issues, i.Url, i.Description, i.Date,
                    inLibrary = have.Contains(i.ComicId),
                    requested = _requests.FindByComic(i.ComicId) is not null,
                }),
            });
        }
#pragma warning disable CA1031
        catch (Exception ex) when (ex is not OperationCanceledException)
#pragma warning restore CA1031
        {
            _logger.LogWarning("Comics Plus: creator search failed: {Message}", ex.Message);
            return Json(new { name = (string?)null, items = Array.Empty<object>() });
        }
    }

    public sealed record NewRequest(string ComicId, string? Name, string? Year, string? Publisher, string? Image);

    [HttpPost("Requests")]
    [Authorize]
    public ActionResult RequestComic([FromBody] NewRequest body)
    {
        var c = Plugin.Instance?.Configuration;
        if (c is null || !c.EnableRequests) { return Err(403, "Requests are turned off."); }
        if (body is null || string.IsNullOrWhiteSpace(body.ComicId) || !body.ComicId.All(char.IsDigit) || body.ComicId.Length > 12) { return Err(400, "That is not a valid comic id."); }
        if (!_mylar.IsConfigured) { return Err(503, "Requests are not set up yet."); }

        var existing = _requests.FindByComic(body.ComicId);
        if (existing is not null)
        {
            return Json(new { already = true, request = Public(existing, null) });
        }

        var uid = CurrentUserId.ToString("N");
        if (c.MaxRequestsPerUserPerDay > 0 && _requests.CountSince(uid, DateTime.UtcNow.AddDays(-1)) >= c.MaxRequestsPerUserPerDay)
        {
            return Err(429, $"You have reached today's limit of {c.MaxRequestsPerUserPerDay} requests. Try again tomorrow.");
        }

        var r = new ComicRequest
        {
            UserId = uid,
            UserName = CurrentUserName,
            ComicId = body.ComicId,
            Name = Clip(body.Name, 200),
            Year = Clip(body.Year, 10),
            Publisher = Clip(body.Publisher, 100),
            Image = Clip(body.Image, 400),
            Stage = "Adding",
            Message = "Adding to Mylar3...",
        };
        _requests.Add(r);
        _ = Task.Run(() => AddToMylarAsync(r.Id, r.ComicId));
        return Json(new { already = false, request = Public(r, null) });
    }

    private async Task AddToMylarAsync(string requestId, string comicId)
    {
        try
        {
            var have = await _mylar.LibraryIdsAsync(default).ConfigureAwait(false);
            if (!have.Contains(comicId))
            {
                await _mylar.AddComicAsync(comicId, default).ConfigureAwait(false);
            }

            _requests.Update(requestId, x => { x.Stage = "Added"; x.Message = "Added. Looking for issues..."; });
        }
#pragma warning disable CA1031
        catch (Exception ex)
#pragma warning restore CA1031
        {
            _logger.LogWarning(ex, "Comics Plus: could not add comic {ComicId} to Mylar3", comicId);
            _requests.Update(requestId, x => { x.Stage = "Failed"; x.Message = ex.Message; });
        }
    }

    [HttpPost("Requests/{id}/Retry")]
    [Authorize]
    public ActionResult RetryRequest(string id)
    {
        var r = _requests.Find(id);
        if (r is null) { return Err(404, "Request not found."); }
        if (!IsAdmin && r.UserId != CurrentUserId.ToString("N")) { return Err(403, "That is not your request."); }
        _requests.Update(r.Id, x => { x.Stage = "Added"; x.Attempts = 0; x.Message = "Searching again..."; });
        return Json(new { ok = true });
    }

    [HttpGet("Requests")]
    [Authorize]
    public async Task<ActionResult> ListRequests([FromQuery] bool all = false)
    {
        var uid = CurrentUserId.ToString("N");
        bool showAll = all && IsAdmin;
        var mine = _requests.All().Where(r => showAll || r.UserId == uid).OrderByDescending(r => r.CreatedUtc).Take(100).ToList();
        var result = new System.Collections.Generic.List<object>();
        foreach (var r in mine)
        {
            ComicCounts? counts = null;
            if (r.Stage == "Queued" || r.Stage == "Added" || r.Stage == "NotFound")
            {
                counts = await CountsAsync(r.ComicId).ConfigureAwait(false);
            }

            result.Add(Public(r, counts));
        }

        return Json(result);
    }

    private async Task<ComicCounts?> CountsAsync(string comicId)
    {
        if (CountCache.TryGetValue(comicId, out var hit) && DateTime.UtcNow - hit.At < TimeSpan.FromSeconds(30))
        {
            return hit.Counts;
        }

        try
        {
            var counts = await _mylar.CountsAsync(comicId, HttpContext.RequestAborted).ConfigureAwait(false);
            CountCache[comicId] = (DateTime.UtcNow, counts);
            return counts;
        }
#pragma warning disable CA1031
        catch (Exception ex) when (ex is not OperationCanceledException)
#pragma warning restore CA1031
        {
            return null;
        }
    }

    private static object Public(ComicRequest r, ComicCounts? counts) => new
    {
        r.Id, r.ComicId, r.Name, r.Year, r.Publisher, r.Image, r.Stage, r.Message, r.UserName, r.IssuesQueued,
        createdUtc = r.CreatedUtc,
        total = counts?.Total, have = counts?.Have, wanted = counts?.Wanted,
        done = counts is { Total: > 0 } c && c.Have >= c.Total,
    };

    private static string Clip(string? s, int max) => string.IsNullOrEmpty(s) ? string.Empty : s.Length > max ? s[..max] : s;
}
