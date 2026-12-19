using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace Jellyfin.Plugin.ComicsPlus.Core;

/// <summary>All comic requests, newest last, in one JSON file.</summary>
public sealed class RequestStore
{
    private readonly string _path;
    private readonly object _lock = new();
    private List<ComicRequest> _items;

    public RequestStore(string dataDirectory)
    {
        _path = Path.Combine(dataDirectory, "requests.json");
        _items = JsonFile.Read(_path, () => new List<ComicRequest>());
    }

    public IReadOnlyList<ComicRequest> All()
    {
        lock (_lock)
        {
            return _items.Select(Clone).ToList();
        }
    }

    public ComicRequest? Find(string id)
    {
        lock (_lock)
        {
            var r = _items.FirstOrDefault(x => x.Id == id);
            return r is null ? null : Clone(r);
        }
    }

    public ComicRequest? FindByComic(string comicId)
    {
        lock (_lock)
        {
            var r = _items.LastOrDefault(x => x.ComicId == comicId && x.Stage != "Failed");
            return r is null ? null : Clone(r);
        }
    }

    public int CountSince(string userId, DateTime sinceUtc)
    {
        lock (_lock)
        {
            return _items.Count(x => x.UserId == userId && x.CreatedUtc >= sinceUtc && x.Stage != "Failed");
        }
    }

    public void Add(ComicRequest r)
    {
        lock (_lock)
        {
            _items.Add(r);
            if (_items.Count > 2000)
            {
                _items = _items.Skip(_items.Count - 2000).ToList();
            }

            Save();
        }
    }

    public void Update(string id, Action<ComicRequest> change)
    {
        lock (_lock)
        {
            var r = _items.FirstOrDefault(x => x.Id == id);
            if (r is null) { return; }
            change(r);
            r.UpdatedUtc = DateTime.UtcNow;
            Save();
        }
    }

    private void Save() => JsonFile.Write(_path, _items);

    private static ComicRequest Clone(ComicRequest r) => new()
    {
        Id = r.Id, UserId = r.UserId, UserName = r.UserName, ComicId = r.ComicId, Name = r.Name, Year = r.Year,
        Publisher = r.Publisher, Image = r.Image, Stage = r.Stage, Message = r.Message, IssuesQueued = r.IssuesQueued,
        CreatedUtc = r.CreatedUtc, UpdatedUtc = r.UpdatedUtc, Attempts = r.Attempts,
    };
}
