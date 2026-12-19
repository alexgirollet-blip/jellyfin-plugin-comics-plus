using System;
using System.Collections.Generic;
using Jellyfin.Plugin.ComicsPlus.Configuration;
using Jellyfin.Plugin.ComicsPlus.Core;
using MediaBrowser.Common.Configuration;
using MediaBrowser.Common.Plugins;
using MediaBrowser.Model.Plugins;
using MediaBrowser.Model.Serialization;

namespace Jellyfin.Plugin.ComicsPlus;

/// <summary>Comics Plus: a better comic reader and in-Jellyfin comic requests.</summary>
public class Plugin : BasePlugin<PluginConfiguration>, IHasWebPages
{
    public const string PluginGuid = "4b71450f-79bf-4347-970b-bcffc133e03b";

    public Plugin(IApplicationPaths applicationPaths, IXmlSerializer xmlSerializer)
        : base(applicationPaths, xmlSerializer)
    {
        Instance = this;
        KillSwitch.Initialise(PluginServiceRegistrator.DataDirectory(applicationPaths));
        try
        {
            if (Configuration.Normalize())
            {
                SaveConfiguration();
            }
        }
#pragma warning disable CA1031 // a configuration problem must never stop the plugin (or the server) from loading
        catch (Exception)
#pragma warning restore CA1031
        {
        }
    }

    public event EventHandler? ConfigurationSaved;

    public static Plugin? Instance { get; private set; }

    /// <summary>Cleanup actions run on uninstall (remove File Transformation / Plugin Pages registrations).</summary>
    internal static List<Action> UninstallHooks { get; } = new();

    public override string Name => "Comics Plus";

    public override Guid Id => Guid.Parse(PluginGuid);

    public override string Description => "A better comic reader (two-page spreads, saved page, bookmarks, night mode) and in-Jellyfin comic requests through Mylar3.";

    public override void UpdateConfiguration(BasePluginConfiguration configuration)
    {
        if (configuration is PluginConfiguration c)
        {
            c.Normalize();
        }

        base.UpdateConfiguration(configuration);
        ConfigurationSaved?.Invoke(this, EventArgs.Empty);
    }

    public override void OnUninstalling()
    {
        foreach (var hook in UninstallHooks.ToArray())
        {
            try
            {
                hook();
            }
#pragma warning disable CA1031 // uninstall must always complete
            catch (Exception)
#pragma warning restore CA1031
            {
            }
        }

        base.OnUninstalling();
    }

    public IEnumerable<PluginPageInfo> GetPages()
    {
        var ns = GetType().Namespace;
        return new[]
        {
            new PluginPageInfo
            {
                Name = "ComicsPlus",
                DisplayName = "Comics Plus",
                EmbeddedResourcePath = ns + ".Configuration.configPage.html",
                EnableInMainMenu = true,
                MenuIcon = "auto_stories"
            }
        };
    }
}
