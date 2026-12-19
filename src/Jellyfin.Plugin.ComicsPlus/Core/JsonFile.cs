using System;
using System.IO;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Jellyfin.Plugin.ComicsPlus.Core;

/// <summary>Small helpers: camelCase JSON options and atomic file writes.</summary>
public static class JsonFile
{
    public static readonly JsonSerializerOptions Options = Create();

    public static T Read<T>(string path, Func<T> fallback)
    {
        try
        {
            if (File.Exists(path))
            {
                return JsonSerializer.Deserialize<T>(File.ReadAllText(path), Options) ?? fallback();
            }
        }
#pragma warning disable CA1031 // a damaged file must not stop the plugin; start empty (the damaged file is kept as .bad)
        catch (Exception)
#pragma warning restore CA1031
        {
            try { File.Copy(path, path + ".bad", true); } catch (Exception) { /* best effort */ }
        }

        return fallback();
    }

    public static void Write<T>(string path, T value)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var tmp = path + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(value, Options));
        File.Move(tmp, path, true);
    }

    private static JsonSerializerOptions Create()
    {
        var o = new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            PropertyNameCaseInsensitive = true,
            NumberHandling = JsonNumberHandling.AllowReadingFromString,
            WriteIndented = false,
        };
        o.Converters.Add(new JsonStringEnumConverter());
        return o;
    }
}
