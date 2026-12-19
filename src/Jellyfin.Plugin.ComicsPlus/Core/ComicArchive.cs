using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using SharpCompress.Archives;
using SharpCompress.Common;

namespace Jellyfin.Plugin.ComicsPlus.Core;

/// <summary>One page of a comic: its name inside the archive and its MIME type.</summary>
public sealed record ComicPage(string EntryName, string ContentType);

/// <summary>Reads page images out of CBZ (zip), CBR (rar), CB7 and CBT archives, never touching the file on disk.</summary>
public static class ComicArchive
{
    private static readonly Dictionary<string, string> ImageTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        [".jpg"] = "image/jpeg",
        [".jpeg"] = "image/jpeg",
        [".png"] = "image/png",
        [".webp"] = "image/webp",
        [".gif"] = "image/gif",
        [".avif"] = "image/avif",
        [".bmp"] = "image/bmp",
    };

    private static readonly ConcurrentDictionary<string, (DateTime Stamp, long Length, IReadOnlyList<ComicPage> Pages)> Cache = new();

    public static bool IsSupported(string? path)
    {
        var ext = Path.GetExtension(path ?? string.Empty).ToLowerInvariant();
        return ext is ".cbz" or ".zip" or ".cbr" or ".rar" or ".cb7" or ".7z" or ".cbt" or ".tar";
    }

    public static string FormatOf(string path) => Path.GetExtension(path).TrimStart('.').ToLowerInvariant();

    /// <summary>The ordered page list (cached per file and modified time).</summary>
    public static IReadOnlyList<ComicPage> GetPages(string path)
    {
        var info = new FileInfo(path);
        if (!info.Exists)
        {
            throw new FileNotFoundException("Comic file not found.", path);
        }

        if (Cache.TryGetValue(path, out var hit) && hit.Stamp == info.LastWriteTimeUtc && hit.Length == info.Length)
        {
            return hit.Pages;
        }

        var names = IsZip(path) ? ListZip(path) : ListOther(path);
        var pages = BuildPageList(names);
        if (Cache.Count > 200)
        {
            Cache.Clear();
        }

        Cache[path] = (info.LastWriteTimeUtc, info.Length, pages);
        return pages;
    }

    /// <summary>Filters to images, drops junk (__MACOSX, hidden files) and sorts in natural order (page2 before page10).</summary>
    public static IReadOnlyList<ComicPage> BuildPageList(IEnumerable<string> entryNames)
    {
        return entryNames
            .Where(n => !string.IsNullOrEmpty(n) && !n.EndsWith('/') && !n.EndsWith('\\'))
            .Where(n => !n.Contains("__MACOSX", StringComparison.Ordinal))
            .Where(n => !Path.GetFileName(n.Replace('\\', '/')).StartsWith('.'))
            .Where(n => ImageTypes.ContainsKey(Path.GetExtension(n)))
            .OrderBy(n => n, NaturalComparer.Instance)
            .Select(n => new ComicPage(n, ImageTypes[Path.GetExtension(n)]))
            .ToList();
    }

    /// <summary>Copies one page's bytes to <paramref name="output"/>.</summary>
    public static void WritePage(string path, ComicPage page, Stream output)
    {
        if (IsZip(path))
        {
            using var zip = ZipFile.OpenRead(path);
            var entry = zip.GetEntry(page.EntryName) ?? throw new FileNotFoundException("Page not found in archive.", page.EntryName);
            using var s = entry.Open();
            s.CopyTo(output);
            return;
        }

        using var archive = ArchiveFactory.OpenArchive(path);
        var e = archive.Entries.FirstOrDefault(x => string.Equals(x.Key, page.EntryName, StringComparison.Ordinal))
            ?? throw new FileNotFoundException("Page not found in archive.", page.EntryName);
        using var es = e.OpenEntryStream();
        es.CopyTo(output);
    }

    private static bool IsZip(string path)
    {
        var ext = Path.GetExtension(path).ToLowerInvariant();
        return ext is ".cbz" or ".zip";
    }

    private static List<string> ListZip(string path)
    {
        using var zip = ZipFile.OpenRead(path);
        return zip.Entries.Select(e => e.FullName).ToList();
    }

    private static List<string> ListOther(string path)
    {
        using var archive = ArchiveFactory.OpenArchive(path);
        return archive.Entries.Where(e => !e.IsDirectory).Select(e => e.Key ?? string.Empty).ToList();
    }
}

/// <summary>Natural string order: "page2" sorts before "page10". Case-insensitive; folders sort by path.</summary>
public sealed class NaturalComparer : IComparer<string>
{
    public static readonly NaturalComparer Instance = new();

    public int Compare(string? x, string? y)
    {
        if (ReferenceEquals(x, y)) { return 0; }
        if (x is null) { return -1; }
        if (y is null) { return 1; }
        int i = 0, j = 0;
        while (i < x.Length && j < y.Length)
        {
            if (char.IsDigit(x[i]) && char.IsDigit(y[j]))
            {
                int si = i, sj = j;
                while (i < x.Length && char.IsDigit(x[i])) { i++; }
                while (j < y.Length && char.IsDigit(y[j])) { j++; }
                var a = x.AsSpan(si, i - si).TrimStart('0');
                var b = y.AsSpan(sj, j - sj).TrimStart('0');
                if (a.Length != b.Length) { return a.Length < b.Length ? -1 : 1; }
                int c = a.CompareTo(b, StringComparison.Ordinal);
                if (c != 0) { return c; }
            }
            else
            {
                int c = char.ToUpperInvariant(x[i]).CompareTo(char.ToUpperInvariant(y[j]));
                if (c != 0) { return c; }
                i++;
                j++;
            }
        }

        return (x.Length - i).CompareTo(y.Length - j);
    }
}
