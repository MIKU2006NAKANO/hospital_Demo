using System.Diagnostics;
using Microsoft.Win32;
using System.Net.Http;
using System.Net.Sockets;
using System.Text.Json;
using System.Windows.Forms;

namespace HospitalDemo;

internal static class Program
{
    private static string BackendBaseUrl = "http://127.0.0.1:3000";
    private static int BackendPort = 3000;
    private static string? launcherLogFile;
    private const string StartupMutexName = @"Local\HospitalDemoLauncher";
    private const string MonitorMutexName = @"Local\HospitalDemoBackendMonitor";
    private const string StartupFallbackScriptName = "Hospital Regional - inicio automatico.vbs";

    [STAThread]
    private static void Main(string[] args)
    {
        bool runInBackground = Array.Exists(args, argument =>
            string.Equals(argument, "--background", StringComparison.OrdinalIgnoreCase));
        bool keepMonitoring = false;

        // Al iniciar sesión, Windows puede ejecutar tanto el acceso de Inicio
        // existente como la entrada de Run. Serializar esa preparación evita
        // que ambas instancias levanten Node al mismo tiempo.
        using (var startupLock = new Mutex(initiallyOwned: false, StartupMutexName))
        {
            bool ownsStartupLock;
            try
            {
                ownsStartupLock = startupLock.WaitOne(TimeSpan.FromSeconds(45));
            }
            catch (AbandonedMutexException)
            {
                ownsStartupLock = true;
            }

            if (!ownsStartupLock)
            {
                if (!runInBackground)
                {
                    ShowError("El sistema se está iniciando. Espere unos segundos y vuelva a intentarlo.");
                }
                return;
            }

            try
            {
                keepMonitoring = StartApplication(args);
            }
            finally
            {
                startupLock.ReleaseMutex();
            }
        }

        if (keepMonitoring)
        {
            MonitorBackend();
        }
    }

    private static bool StartApplication(string[] args)
    {
        bool runInBackground = Array.Exists(args, argument =>
            string.Equals(argument, "--background", StringComparison.OrdinalIgnoreCase));
        string root = AppContext.BaseDirectory;
        string nodePath = Path.Combine(root, "Motor_Node", "node.exe");
        string serverPath = Path.Combine(root, "Servidor", "server.js");
        string indexPath = Path.Combine(root, "index.html");
        launcherLogFile = Path.Combine(root, "Servidor", "Registros", "launcher.log");
        ConfigureBackendAddress(Path.Combine(root, "Servidor", ".env"));
        string frontendUrl = $"{BackendBaseUrl}/";

        if (!File.Exists(nodePath) || !File.Exists(serverPath) || !File.Exists(indexPath))
        {
            if (!runInBackground)
            {
                ShowError("No se encontraron todos los archivos necesarios para abrir el sistema. Mantenga juntos el ejecutable y las carpetas Servidor y Motor_Node.");
            }
            Log("Faltan archivos requeridos para iniciar Hospital Demo.");
            return false;
        }

        // Al abrir la aplicación por primera vez en una computadora, dejar
        // registrado el servicio para los siguientes inicios de Windows. Así
        // index.html puede conectarse al backend sin que el usuario tenga que
        // ejecutar el iniciador cada vez.
        RegisterAutoStart();

        Directory.CreateDirectory(Path.Combine(root, "Servidor", "Registros"));
        Process? backend = null;
        BackendProbe probe = ProbeBackend();
        if (probe == BackendProbe.OtherService)
        {
            const string message = "El puerto 3000 está siendo usado por un servicio que no parece ser Hospital Demo. Por seguridad no se cerró ese proceso. Libere el puerto o cambie la configuración antes de continuar.";
            Log(message);
            if (!runInBackground) ShowError(message);
            return runInBackground;
        }

        if (probe != BackendProbe.HospitalDemo)
        {
            var startInfo = new ProcessStartInfo
            {
                FileName = nodePath,
                WorkingDirectory = Path.Combine(root, "Servidor"),
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            };
            startInfo.ArgumentList.Add(serverPath);

            try
            {
                backend = Process.Start(startInfo);
                if (backend != null)
                {
                    File.WriteAllText(Path.Combine(root, "Servidor", "Registros", "backend.pid"), backend.Id.ToString());
                    Log($"Backend iniciado con PID {backend.Id}.");
                }
            }
            catch (Exception exception)
            {
                Log($"No se pudo iniciar el backend: {exception.Message}");
                if (!runInBackground)
                {
                    ShowError($"No se pudo iniciar el servicio del sistema.\n\n{exception.Message}");
                }
                return runInBackground;
            }

            if (!WaitForBackend(backend))
            {
                Log("El backend no se identificó como Hospital Demo dentro del tiempo esperado.");
                if (!runInBackground)
                {
                    ShowError("El servicio del sistema no respondió a tiempo. Revise Servidor\\Registros y vuelva a intentar.");
                }
                return runInBackground;
            }
        }
        else
        {
            Log("Se detectó una instancia válida de Hospital Demo; no se inició una segunda instancia.");
        }

        // El inicio automático de Windows deja el backend listo sin abrir Edge.
        if (runInBackground)
        {
            return true;
        }

        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = frontendUrl,
                UseShellExecute = true
            });
        }
        catch (Exception exception)
        {
            Log($"No se pudo abrir la interfaz: {exception.Message}");
            ShowError($"El servicio ya está listo, pero no se pudo abrir la pantalla del sistema.\n\n{exception.Message}");
        }

        return false;
    }

    private static bool WaitForBackend(Process? backend)
    {
        const int attempts = 120;
        for (int attempt = 0; attempt < attempts; attempt++)
        {
            if (ProbeBackend() == BackendProbe.HospitalDemo)
            {
                return true;
            }

            if (backend?.HasExited == true)
            {
                return false;
            }

            Thread.Sleep(250);
        }

        return false;
    }

    private static BackendProbe ProbeBackend()
    {
        try
        {
            using var client = new HttpClient { Timeout = TimeSpan.FromMilliseconds(750) };
            using HttpResponseMessage healthResponse = client.GetAsync($"{BackendBaseUrl}/health").GetAwaiter().GetResult();
            if (!healthResponse.IsSuccessStatusCode) return BackendProbe.OtherService;

            using HttpResponseMessage statusResponse = client.GetAsync($"{BackendBaseUrl}/api/status").GetAwaiter().GetResult();
            if (!statusResponse.IsSuccessStatusCode) return BackendProbe.OtherService;
            using JsonDocument status = JsonDocument.Parse(statusResponse.Content.ReadAsStringAsync().GetAwaiter().GetResult());
            bool isHospitalDemo = status.RootElement.TryGetProperty("status", out JsonElement systemStatus)
                && systemStatus.GetString() == "online"
                && status.RootElement.TryGetProperty("features", out JsonElement features)
                && features.TryGetProperty("encryption", out JsonElement encryption)
                && encryption.GetString() == "AES-256-GCM";
            return isHospitalDemo ? BackendProbe.HospitalDemo : BackendProbe.OtherService;
        }
        catch
        {
            return IsPortOccupied() ? BackendProbe.OtherService : BackendProbe.NotListening;
        }
    }

    private static bool IsPortOccupied()
    {
        try
        {
            using var client = new TcpClient();
            return client.ConnectAsync("127.0.0.1", BackendPort).Wait(TimeSpan.FromMilliseconds(350));
        }
        catch
        {
            return false;
        }
    }

    // La instancia de fondo permanece discreta y vigila el servicio. Si Node
    // se cierra después del inicio de Windows, se vuelve a invocar el
    // iniciador sin cerrar ni interferir con otro proceso que use el puerto.
    private static void MonitorBackend()
    {
        using var monitorLock = new Mutex(initiallyOwned: false, MonitorMutexName);
        bool ownsMonitorLock;
        try
        {
            ownsMonitorLock = monitorLock.WaitOne(TimeSpan.Zero);
        }
        catch (AbandonedMutexException)
        {
            ownsMonitorLock = true;
        }

        if (!ownsMonitorLock)
        {
            return;
        }

        try
        {
            Log("Monitor de servicio iniciado.");
            DateTimeOffset nextRecoveryAt = DateTimeOffset.MinValue;
            while (true)
            {
                Thread.Sleep(TimeSpan.FromSeconds(10));

                if (ProbeBackend() == BackendProbe.HospitalDemo)
                {
                    nextRecoveryAt = DateTimeOffset.MinValue;
                    continue;
                }

                if (DateTimeOffset.UtcNow < nextRecoveryAt)
                {
                    continue;
                }

                nextRecoveryAt = DateTimeOffset.UtcNow.AddSeconds(30);
                Log("El servicio no respondió; se intentará iniciarlo nuevamente.");
                StartBackgroundRecovery();
            }
        }
        finally
        {
            monitorLock.ReleaseMutex();
        }
    }

    private static void StartBackgroundRecovery()
    {
        try
        {
            string? executablePath = Environment.ProcessPath;
            if (string.IsNullOrWhiteSpace(executablePath) || !File.Exists(executablePath))
            {
                Log("No se pudo recuperar el servicio: no se encontró el ejecutable actual.");
                return;
            }

            var restartInfo = new ProcessStartInfo
            {
                FileName = executablePath,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            };
            restartInfo.ArgumentList.Add("--background");
            Process.Start(restartInfo);
        }
        catch (Exception exception)
        {
            Log($"No se pudo solicitar la recuperación del servicio: {exception.Message}");
        }
    }

    private static void ConfigureBackendAddress(string envPath)
    {
        try
        {
            var settings = File.Exists(envPath)
                ? File.ReadLines(envPath)
                    .Select(line => line.Trim())
                    .Where(line => !string.IsNullOrWhiteSpace(line) && !line.StartsWith('#') && line.Contains('='))
                    .Select(line => line.Split('=', 2))
                    .ToDictionary(parts => parts[0].Trim(), parts => parts[1].Trim(), StringComparer.OrdinalIgnoreCase)
                : new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

            if (settings.TryGetValue("PORT", out string? configuredPort) && int.TryParse(configuredPort, out int port) && port is > 0 and <= 65535)
            {
                BackendPort = port;
            }
            bool useHttps = settings.TryGetValue("USE_HTTPS", out string? configuredHttps)
                && string.Equals(configuredHttps, "true", StringComparison.OrdinalIgnoreCase);
            BackendBaseUrl = $"{(useHttps ? "https" : "http")}://127.0.0.1:{BackendPort}";
        }
        catch (Exception exception)
        {
            Log($"No se pudo leer la configuración de conexión; se usará HTTP local: {exception.Message}");
        }
    }

    private static void Log(string message)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(launcherLogFile)) return;
            Directory.CreateDirectory(Path.GetDirectoryName(launcherLogFile)!);
            File.AppendAllText(launcherLogFile, $"{DateTimeOffset.Now:O} {message}{Environment.NewLine}");
        }
        catch
        {
            // La pantalla y el inicio siguen operativos aunque no se pueda escribir el log.
        }
    }

    private enum BackendProbe
    {
        NotListening,
        HospitalDemo,
        OtherService
    }

    private static void RegisterAutoStart()
    {
        string? executablePath = Environment.ProcessPath;
        if (string.IsNullOrWhiteSpace(executablePath) || !File.Exists(executablePath))
        {
            Log("No se pudo registrar el inicio automático: no se encontró el ejecutable actual.");
            return;
        }

        try
        {
            using RegistryKey? runKey = Registry.CurrentUser.CreateSubKey(
                @"Software\Microsoft\Windows\CurrentVersion\Run");
            runKey?.SetValue(
                "HospitalDemoBackend",
                $"\"{executablePath}\" --background",
                RegistryValueKind.String);
            Log("Inicio automático de Windows registrado.");
        }
        catch (Exception exception)
        {
            // Algunas políticas de Windows bloquean la clave Run. En ese caso
            // se usa la carpeta Inicio del mismo usuario, que ejecuta el
            // iniciador de forma oculta al abrir sesión.
            Log($"No se pudo registrar el inicio automático en el Registro: {exception.Message}");
            RegisterAutoStartFallback(executablePath);
        }
    }

    private static void RegisterAutoStartFallback(string executablePath)
    {
        try
        {
            string startupFolder = Environment.GetFolderPath(Environment.SpecialFolder.Startup);
            if (string.IsNullOrWhiteSpace(startupFolder))
            {
                Log("No se pudo crear el respaldo de inicio automático: no se encontró la carpeta Inicio de Windows.");
                return;
            }

            Directory.CreateDirectory(startupFolder);
            string scriptPath = Path.Combine(startupFolder, StartupFallbackScriptName);
            string safeExecutablePath = executablePath.Replace("\"", "\"\"");
            string script =
                "Set shell = CreateObject(\"WScript.Shell\")" + Environment.NewLine +
                $"shell.Run \"\"\"{safeExecutablePath}\"\" --background\", 0, False" + Environment.NewLine;

            File.WriteAllText(scriptPath, script);
            Log("Inicio automático configurado mediante la carpeta Inicio de Windows.");
        }
        catch (Exception exception)
        {
            Log($"No se pudo configurar el respaldo de inicio automático: {exception.Message}");
        }
    }

    private static void ShowError(string message)
    {
        MessageBox.Show(message, "Hospital Regional de Cobán", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }
}
