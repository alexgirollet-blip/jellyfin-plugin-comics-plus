using System;
using System.Linq;
using System.Reflection;
using System.Runtime.Loader;
using System.Text.Json;

namespace Jellyfin.Plugin.ComicsPlus.Web;

/// <summary>
/// Calls other plugins' static "PluginInterface" methods by reflection, so Comics Plus has no hard
/// assembly dependency on them. Those methods take a Newtonsoft <c>JObject</c>; we build it by calling
/// <c>Parse(string)</c> on the parameter type the target method itself declares, so the object always
/// comes from the same Newtonsoft assembly the other plugin was loaded with (no load-context clash),
/// and Comics Plus does not need to reference Newtonsoft.Json at all.
/// </summary>
public static class ReflectionBridge
{
    /// <summary>Finds a loaded assembly by simple name (e.g. "Jellyfin.Plugin.FileTransformation").</summary>
    public static Assembly? FindAssembly(string simpleName)
        => AssemblyLoadContext.All
            .SelectMany(c => c.Assemblies)
            .FirstOrDefault(a => string.Equals(a.GetName().Name, simpleName, StringComparison.Ordinal));

    /// <summary>Invokes a static one-argument method (e.g. RemoveTransformation(Guid), RemovePage(string)). Never throws.</summary>
    /// <returns>Null on success, otherwise a description of what went wrong.</returns>
    public static string? InvokeStatic(Assembly assembly, string typeName, string methodName, object argument)
    {
        try
        {
            var method = assembly.GetType(typeName)?.GetMethods(BindingFlags.Public | BindingFlags.Static)
                .FirstOrDefault(m => m.Name == methodName && m.GetParameters().Length == 1 && m.GetParameters()[0].ParameterType.IsInstanceOfType(argument));
            if (method is null)
            {
                return $"{typeName}.{methodName} not found.";
            }

            method.Invoke(null, new[] { argument });
            return null;
        }
#pragma warning disable CA1031
        catch (Exception ex)
#pragma warning restore CA1031
        {
            return (ex as TargetInvocationException)?.InnerException?.Message ?? ex.Message;
        }
    }

    /// <summary>Invokes <c>{typeName}.{methodName}(JObject)</c> with <paramref name="payload"/> serialised to JSON. Never throws.</summary>
    /// <returns>Null on success, otherwise a description of what went wrong.</returns>
    public static string? InvokeWithJObject(Assembly assembly, string typeName, string methodName, object payload)
    {
        try
        {
            return InvokeWithJObjectCore(assembly, typeName, methodName, payload);
        }
#pragma warning disable CA1031 // another plugin's failure must never break Comics Plus or the server
        catch (Exception ex)
#pragma warning restore CA1031
        {
            return $"{typeName}.{methodName} failed: {ex.Message}";
        }
    }

    private static string? InvokeWithJObjectCore(Assembly assembly, string typeName, string methodName, object payload)
    {
        var type = assembly.GetType(typeName);
        if (type is null)
        {
            return $"{typeName} not found in {assembly.GetName().Name} {assembly.GetName().Version}.";
        }

        var method = type.GetMethods(BindingFlags.Public | BindingFlags.Static)
            .FirstOrDefault(m => m.Name == methodName && m.GetParameters().Length == 1);
        if (method is null)
        {
            return $"{typeName}.{methodName} not found (unsupported version {assembly.GetName().Version}).";
        }

        var paramType = method.GetParameters()[0].ParameterType;
        var parse = paramType.GetMethod("Parse", BindingFlags.Public | BindingFlags.Static, null, new[] { typeof(string) }, null);
        if (parse is null)
        {
            return $"{typeName}.{methodName} takes {paramType.FullName}, which Comics Plus cannot build.";
        }

        var json = JsonSerializer.Serialize(payload);
        var arg = parse.Invoke(null, new object[] { json });
        try
        {
            method.Invoke(null, new[] { arg });
        }
        catch (TargetInvocationException ex) when (ex.InnerException is not null)
        {
            return $"{typeName}.{methodName} failed: {ex.InnerException.Message}";
        }

        return null;
    }
}
