using System;
using Jellyfin.Plugin.ComicsPlus.Core;
using Microsoft.Extensions.Logging;
using System.Collections.Generic;

namespace Jellyfin.Plugin.ComicsPlus.Web;

/// <summary>Status of the optional Plugin Pages entry.</summary>
public sealed record IntegrationStatus(string Name, bool Detected, string? Version, bool Enabled, bool Registered, string Message);

/// <summary>
/// Registers a "Comics" page with Plugin Pages (in memory only; never writes another plugin's saved settings)
/// while the sidebar entry is on and the kill switch is off.
/// </summary>
public sealed class EntryPointRegistrar
{
    public const string PluginPagesId = "Jellyfin.Plugin.ComicsPlus";

    private readonly ILogger<EntryPointRegistrar> _logger;
    private bool _registered;

    public EntryPointRegistrar(ILogger<EntryPointRegistrar> logger)
    {
        _logger = logger;
    }

    public IntegrationStatus Status { get; private set; } = new("Plugin Pages", false, null, false, false, "Not started yet.");

    public void Apply()
    {
        try
        {
            var asm = ReflectionBridge.FindAssembly("Jellyfin.Plugin.PluginPages");
            var cfg = Plugin.Instance?.Configuration;
            bool want = cfg is not null && cfg.EnableSidebarPage && !KillSwitch.IsActive;
            if (asm is null)
            {
                Status = new("Plugin Pages", false, null, want, false, "Not installed (optional). Open Comics at /ComicsPlus/app instead.");
                return;
            }

            var version = asm.GetName().Version?.ToString();
            if (!want)
            {
                Remove();
                Status = new("Plugin Pages", true, version, false, _registered, KillSwitch.IsActive ? "Disabled by file." : "Off.");
                return;
            }

            if (!_registered)
            {
                var error = ReflectionBridge.InvokeWithJObject(asm, "Jellyfin.Plugin.PluginPages.PluginInterface", "RegisterPage", new Dictionary<string, object?>
                {
                    ["Id"] = PluginPagesId,
                    ["Url"] = "/ComicsPlus/page",
                    ["DisplayText"] = "Discover comics",
                    ["Icon"] = "auto_stories",
                });
                if (error is not null)
                {
                    Status = new("Plugin Pages", true, version, true, false, "Registration failed: " + error);
                    _logger.LogWarning("Comics Plus: Plugin Pages registration failed: {Error}", error);
                    return;
                }

                _registered = true;
            }

            Status = new("Plugin Pages", true, version, true, true, "\"Comics\" page shown in the sidebar.");
        }
#pragma warning disable CA1031 // an optional integration must never break the plugin
        catch (Exception ex)
#pragma warning restore CA1031
        {
            _logger.LogWarning(ex, "Comics Plus: Plugin Pages integration failed");
            Status = new("Plugin Pages", true, null, false, false, "Error: " + ex.Message);
        }
    }

    public void Remove()
    {
        if (!_registered)
        {
            return;
        }

        var asm = ReflectionBridge.FindAssembly("Jellyfin.Plugin.PluginPages");
        var error = asm is null ? null : ReflectionBridge.InvokeStatic(asm, "Jellyfin.Plugin.PluginPages.PluginInterface", "RemovePage", PluginPagesId);
        if (error is null)
        {
            _registered = false;
        }
        else
        {
            _logger.LogWarning("Comics Plus: could not remove the Plugin Pages entry: {Error}", error);
        }
    }
}
