using MediaBrowser.Model.Plugins;

namespace Jellyfin.Plugin.ComicsPlus.Configuration;

/// <summary>Settings shown on the plugin's dashboard page.</summary>
public class PluginConfiguration : BasePluginConfiguration
{
    /// <summary>Mylar3 address, e.g. http://192.168.68.71:8090 (no trailing slash needed).</summary>
    public string MylarUrl { get; set; } = string.Empty;

    /// <summary>Mylar3 API key (Mylar: Settings, Web Interface, API).</summary>
    public string MylarApiKey { get; set; } = string.Empty;

    /// <summary>Optional ComicVine API key. Turns on the Discover tab (new and upcoming series).</summary>
    public string ComicVineApiKey { get; set; } = string.Empty;

    /// <summary>Optional Komga address, shown as a link in the app.</summary>
    public string KomgaUrl { get; set; } = string.Empty;

    /// <summary>Optional Jellyfin Enhanced link (its settings are inside Jellyfin itself).</summary>
    public bool ShowEnhancedLink { get; set; } = true;

    /// <summary>Let signed-in users search and request series. Requests are accepted automatically.</summary>
    public bool EnableRequests { get; set; } = true;

    /// <summary>Series a single user may request per day (0 = unlimited). Protects the server from runaway downloads.</summary>
    public int MaxRequestsPerUserPerDay { get; set; } = 10;

    /// <summary>Folder (as Jellyfin sees it) of the Comics library. Direct GetComics downloads are saved here as Publisher/Series (Year)/file.</summary>
    public string ComicsRoot { get; set; } = "/LM2/Comics";

    /// <summary>Maximum issues queued for download per requested series (0 = no limit).</summary>
    public int MaxIssuesPerRequest { get; set; } = 0;

    /// <summary>Show the "Comics" entry in the sidebar through Plugin Pages (if installed).</summary>
    public bool EnableSidebarPage { get; set; } = true;

    /// <summary>Add a "Read with Comics Plus" button on comic pages, through File Transformation (if installed).</summary>
    public bool EnableReadButton { get; set; } = true;

    /// <summary>Open Comics Plus when Play is pressed on a comic, instead of Jellyfin's basic reader.</summary>
    public bool ReplaceDefaultReader { get; set; } = true;

    /// <summary>Show a "Comics you can request" row on Jellyfin's own search page, through File Transformation (if installed).</summary>
    public bool EnableSearchRequests { get; set; } = true;

    /// <summary>Normalises values; returns true if anything changed.</summary>
    public bool Normalize()
    {
        bool changed = false;
        var url = (MylarUrl ?? string.Empty).Trim().TrimEnd('/');
        if (url != MylarUrl) { MylarUrl = url; changed = true; }
        var komga = (KomgaUrl ?? string.Empty).Trim().TrimEnd('/');
        if (komga != KomgaUrl) { KomgaUrl = komga; changed = true; }
        var key = (MylarApiKey ?? string.Empty).Trim();
        if (key != MylarApiKey) { MylarApiKey = key; changed = true; }
        var cv = (ComicVineApiKey ?? string.Empty).Trim();
        if (cv != ComicVineApiKey) { ComicVineApiKey = cv; changed = true; }
        if (MaxRequestsPerUserPerDay < 0) { MaxRequestsPerUserPerDay = 0; changed = true; }
        if (MaxIssuesPerRequest < 0) { MaxIssuesPerRequest = 0; changed = true; }
        return changed;
    }
}
