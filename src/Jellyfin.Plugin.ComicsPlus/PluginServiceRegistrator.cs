using System.IO;
using Jellyfin.Plugin.ComicsPlus.Core;
using Jellyfin.Plugin.ComicsPlus.Web;
using MediaBrowser.Common.Configuration;
using MediaBrowser.Controller;
using MediaBrowser.Controller.Plugins;
using Microsoft.Extensions.DependencyInjection;

namespace Jellyfin.Plugin.ComicsPlus;

/// <summary>Registers Comics Plus services with Jellyfin's dependency injection container.</summary>
public class PluginServiceRegistrator : IPluginServiceRegistrator
{
    /// <summary>Data lives in &lt;Jellyfin data&gt;/comicsplus, NOT in the versioned plugin folder, so it survives updates.</summary>
    public static string DataDirectory(IApplicationPaths paths) => Path.Combine(paths.DataPath, "comicsplus");

    public void RegisterServices(IServiceCollection serviceCollection, IServerApplicationHost applicationHost)
    {
        serviceCollection.AddHttpClient("ComicsPlus");
        serviceCollection.AddSingleton(sp => new UserDataStore(DataDirectory(sp.GetRequiredService<IApplicationPaths>())));
        serviceCollection.AddSingleton(sp => new RequestStore(DataDirectory(sp.GetRequiredService<IApplicationPaths>())));
        serviceCollection.AddSingleton(sp => new MylarClient(
            sp.GetRequiredService<System.Net.Http.IHttpClientFactory>(),
            () =>
            {
                var c = Plugin.Instance?.Configuration;
                return (c?.MylarUrl ?? string.Empty, c?.MylarApiKey ?? string.Empty);
            }));
        serviceCollection.AddSingleton(sp => new DiscoverClient(
            sp.GetRequiredService<System.Net.Http.IHttpClientFactory>(),
            () => Plugin.Instance?.Configuration?.ComicVineApiKey ?? string.Empty));
        serviceCollection.AddSingleton<GetComicsDownloader>();
        serviceCollection.AddSingleton<RequestWorker>();
        serviceCollection.AddHostedService(sp => sp.GetRequiredService<RequestWorker>());
        serviceCollection.AddSingleton<WebInjectionService>();
        serviceCollection.AddSingleton<EntryPointRegistrar>();
        serviceCollection.AddHostedService<StartupService>();
    }
}
