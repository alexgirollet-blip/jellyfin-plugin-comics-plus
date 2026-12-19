using System;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.ComicsPlus.Web;

/// <summary>Applies the web-client injection and the sidebar entry at start-up and whenever settings are saved.</summary>
public sealed class StartupService : IHostedService
{
    private readonly WebInjectionService _injection;
    private readonly EntryPointRegistrar _entries;
    private readonly ILogger<StartupService> _logger;

    public StartupService(WebInjectionService injection, EntryPointRegistrar entries, ILogger<StartupService> logger)
    {
        _injection = injection;
        _entries = entries;
        _logger = logger;
    }

    public Task StartAsync(CancellationToken cancellationToken)
    {
        // Other plugins (File Transformation, Plugin Pages) may load after us: apply now and again shortly after start.
        ApplyAll();
        if (Plugin.Instance is { } p)
        {
            p.ConfigurationSaved += OnSaved;
            Plugin.UninstallHooks.Add(() =>
            {
                _injection.Unregister();
                _entries.Remove();
            });
        }

        _ = Task.Run(async () =>
        {
            foreach (var delay in new[] { 15, 45, 120 })
            {
                await Task.Delay(TimeSpan.FromSeconds(delay)).ConfigureAwait(false);
                ApplyAll();
            }
        }, CancellationToken.None);
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken)
    {
        if (Plugin.Instance is { } p)
        {
            p.ConfigurationSaved -= OnSaved;
        }

        return Task.CompletedTask;
    }

    private void OnSaved(object? sender, EventArgs e) => ApplyAll();

    private void ApplyAll()
    {
        _injection.Apply();
        _entries.Apply();
        _logger.LogInformation("Comics Plus: web client injection: {Injection}; sidebar: {Sidebar}", _injection.Status.Message, _entries.Status.Message);
    }
}
