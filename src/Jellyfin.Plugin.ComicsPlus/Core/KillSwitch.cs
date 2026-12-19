using System;
using System.IO;

namespace Jellyfin.Plugin.ComicsPlus.Core;

/// <summary>
/// Emergency kill switch. If a file named <c>DISABLE</c> exists in the plugin's data folder
/// (<c>/DATA/AppData/jellyfin/config-1011/data/data/comicsplus/DISABLE</c> on this server), nothing is injected into
/// the web client, no entry point is registered, and the client script does nothing.
/// </summary>
public static class KillSwitch
{
    public const string FileName = "DISABLE";

    private static string? _dataDirectory;

    public static void Initialise(string dataDirectory) => _dataDirectory = dataDirectory;

    public static string? FilePath => _dataDirectory is null ? null : Path.Combine(_dataDirectory, FileName);

    public static bool IsActive => IsActiveIn(_dataDirectory);

    public static bool IsActiveIn(string? dataDirectory)
    {
        if (string.IsNullOrEmpty(dataDirectory))
        {
            return false;
        }

        try
        {
            return File.Exists(Path.Combine(dataDirectory, FileName));
        }
#pragma warning disable CA1031
        catch (Exception)
#pragma warning restore CA1031
        {
            return false;
        }
    }
}
