using System;
using System.Collections.Generic;

namespace Jellyfin.Plugin.ComicsPlus.Core;

public sealed class ReaderSettings
{
    /// <summary>single | double | scroll</summary>
    public string Mode { get; set; } = "double";

    /// <summary>Right-to-left reading (manga).</summary>
    public bool Rtl { get; set; }

    /// <summary>fit | width | height</summary>
    public string Fit { get; set; } = "fit";

    /// <summary>Show the cover on its own so spreads line up.</summary>
    public bool CoverAlone { get; set; } = true;

    public bool Night { get; set; }

    /// <summary>0-60: how much to dim in night mode.</summary>
    public int Dim { get; set; } = 25;

    /// <summary>0-100: warm-colour filter strength in night mode.</summary>
    public int Warm { get; set; } = 35;
}

public sealed class BookProgress
{
    public int Page { get; set; }
    public int Total { get; set; }
    public bool Finished { get; set; }
    public DateTime UpdatedUtc { get; set; }
}

public sealed class Bookmark
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public string ItemId { get; set; } = string.Empty;
    public string Title { get; set; } = string.Empty;
    public int Page { get; set; }
    public string Note { get; set; } = string.Empty;
    public DateTime CreatedUtc { get; set; } = DateTime.UtcNow;
}

public sealed class ReadingStats
{
    public long PagesRead { get; set; }
    public long Seconds { get; set; }
    public int BooksFinished { get; set; }

    /// <summary>yyyy-MM-dd of days with reading, for the streak.</summary>
    public List<string> Days { get; set; } = new();
}

/// <summary>Everything stored for one Jellyfin user.</summary>
public sealed class UserData
{
    public ReaderSettings Settings { get; set; } = new();
    public Dictionary<string, BookProgress> Progress { get; set; } = new();
    public List<Bookmark> Bookmarks { get; set; } = new();
    public ReadingStats Stats { get; set; } = new();
}

public sealed class ComicRequest
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public string UserId { get; set; } = string.Empty;
    public string UserName { get; set; } = string.Empty;
    public string ComicId { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Year { get; set; } = string.Empty;
    public string Publisher { get; set; } = string.Empty;
    public string Image { get; set; } = string.Empty;

    /// <summary>Adding | Added | Queued | Failed</summary>
    public string Stage { get; set; } = "Adding";

    public string Message { get; set; } = string.Empty;
    public int IssuesQueued { get; set; }
    public DateTime CreatedUtc { get; set; } = DateTime.UtcNow;
    public DateTime UpdatedUtc { get; set; } = DateTime.UtcNow;
    public int Attempts { get; set; }
}

public sealed record SearchResult(string ComicId, string Name, string Year, string Publisher, string Image, int Issues, string Url, string Description, bool InLibrary);

public sealed record ComicCounts(int Total, int Have, int Wanted, bool InLibrary);
