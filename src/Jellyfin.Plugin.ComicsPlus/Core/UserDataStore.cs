using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace Jellyfin.Plugin.ComicsPlus.Core;

/// <summary>Per-user reading data (settings, saved pages, bookmarks, stats) in one JSON file per user.</summary>
public sealed class UserDataStore
{
    private readonly string _dir;
    private readonly ConcurrentDictionary<Guid, UserData> _cache = new();
    private readonly object _lock = new();

    public UserDataStore(string dataDirectory)
    {
        _dir = Path.Combine(dataDirectory, "users");
    }

    private string PathFor(Guid user) => Path.Combine(_dir, user.ToString("N") + ".json");

    public T With<T>(Guid user, Func<UserData, T> action)
    {
        lock (_lock)
        {
            var data = _cache.GetOrAdd(user, u => JsonFile.Read(PathFor(u), () => new UserData()));
            return action(data);
        }
    }

    public void Mutate(Guid user, Action<UserData> change)
    {
        lock (_lock)
        {
            var data = _cache.GetOrAdd(user, u => JsonFile.Read(PathFor(u), () => new UserData()));
            change(data);
            Normalise(data);
            JsonFile.Write(PathFor(user), data);
        }
    }

    public static void Normalise(UserData d)
    {
        d.Settings.Mode = d.Settings.Mode is "single" or "double" or "scroll" ? d.Settings.Mode : "double";
        d.Settings.Fit = d.Settings.Fit is "fit" or "width" or "height" ? d.Settings.Fit : "fit";
        d.Settings.Dim = Math.Clamp(d.Settings.Dim, 0, 60);
        d.Settings.Warm = Math.Clamp(d.Settings.Warm, 0, 100);
        if (d.Bookmarks.Count > 500)
        {
            d.Bookmarks = d.Bookmarks.OrderByDescending(b => b.CreatedUtc).Take(500).ToList();
        }

        if (d.Stats.Days.Count > 800)
        {
            d.Stats.Days = d.Stats.Days.OrderBy(x => x, StringComparer.Ordinal).TakeLast(800).ToList();
        }
    }

    /// <summary>Records one saved position and the time spent since the last save.</summary>
    public static void RecordProgress(UserData d, string itemId, int page, int total, int secondsDelta, DateTime nowUtc)
    {
        total = Math.Max(0, total);
        page = Math.Clamp(page, 0, Math.Max(0, total - 1));
        d.Progress.TryGetValue(itemId, out var old);
        bool finished = total > 0 && page >= total - 1;
        int advanced = old is null ? Math.Max(0, page) : Math.Max(0, page - old.Page);
        d.Progress[itemId] = new BookProgress
        {
            Page = page,
            Total = total,
            Finished = finished || (old?.Finished ?? false) && page >= total - 1,
            UpdatedUtc = nowUtc,
        };
        if (finished && (old is null || !old.Finished))
        {
            d.Stats.BooksFinished++;
        }

        d.Stats.PagesRead += Math.Min(advanced, 200);
        d.Stats.Seconds += Math.Clamp(secondsDelta, 0, 120);
        var day = nowUtc.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
        if (!d.Stats.Days.Contains(day))
        {
            d.Stats.Days.Add(day);
        }
    }

    /// <summary>Current streak: consecutive days with reading, ending today or yesterday.</summary>
    public static int Streak(ReadingStats stats, DateTime todayUtc)
    {
        var set = new HashSet<string>(stats.Days);
        var day = todayUtc.Date;
        if (!set.Contains(day.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture)))
        {
            day = day.AddDays(-1);
        }

        int n = 0;
        while (set.Contains(day.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture)))
        {
            n++;
            day = day.AddDays(-1);
        }

        return n;
    }
}
