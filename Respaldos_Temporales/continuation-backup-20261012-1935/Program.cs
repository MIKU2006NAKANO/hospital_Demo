using System.Diagnostics;
using Microsoft.Win32;
using System.Net.Http;
using System.Windows.Forms;

namespace HospitalDemo;

internal static class Program
{
    private const string BackendHealthUrl = "http://127.0.0.1:3000/health";

    [STAThread]
    private static void Main(string[] args)
    {
        bool runInBackground = Array.Exists(args, argument =>
            string.Equals(argument, "--background", StringComparison.OrdinalIgnoreCase));
        string root = AppContext.BaseDirectory;
        string nodePath = Path.Combine(root, "runtime", "node.exe");
        string serverPath = Path.Combine(root, "backend", "server.js");
        string indexPath = Path.Combine(root, "index.html");
        const string frontendUrl = "http://127.0.0.1:3000/";

        if (!File.Exists(nodePath) || !File.Exists(serverPath) || !File.Exists(indexPath))
        {
            if (!runInBackground)
            {
                ShowError("No se encontraron todos los archivos necesarios para abrir el sistema. Mantenga juntos el ejecutable y las carpetas backend y runtime.");
            }
            return;
        }

        // Al abrir la aplicación por primera vez en una computadora, dejar
        // registrado el servicio para los siguientes inicios de Windows. Así
        // index.html puede conectarse al backend sin que el usuario tenga que
        // ejecutar el iniciador cada vez.
        RegisterAutoStart();

        Directory.CreateDirectory(Path.Combine(root, "backend", "logs"));
        Process? backend = null;
        if (!IsBackendReady())
        {
            var startInfo = new ProcessStartInfo
            {
                FileName = nodePath,
                WorkingDirectory = Path.Combine(root, "backend"),
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            };
            startInfo.ArgumentList.Add(serverPath);

            try
            {
                backend = Process.Start(startInfo);
            }
            catch (Exception exception)
            {
                if (!runInBackground)
                {
                    ShowError($"No se pudo iniciar el servicio del sistema.\n\n{exception.Message}");
                }
                return;
            }

            if (!WaitForBackend(backend))
            {
                if (!runInBackground)
                {
                    ShowError("El servicio del sistema no respondió a tiempo. Revise backend\\logs y vuelva a intentar.");
                }
                return;
            }
        }

        // El inicio automático de Windows deja el backend listo sin abrir Edge.
        if (runInBackground)
        {
            return;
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
            ShowError($"El servicio ya está listo, pero no se pudo abrir la pantalla del sistema.\n\n{exception.Message}");
        }
    }

    private static bool WaitForBackend(Process? backend)
    {
        const int attempts = 40;
        for (int attempt = 0; attempt < attempts; attempt++)
        {
            if (IsBackendReady())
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

    private static bool IsBackendReady()
    {
        try
        {
            using var client = new HttpClient { Timeout = TimeSpan.FromMilliseconds(750) };
            using HttpResponseMessage response = client.GetAsync(BackendHealthUrl).GetAwaiter().GetResult();
            return response.IsSuccessStatusCode;
        }
        catch
        {
            return false;
        }
    }

    private static void RegisterAutoStart()
    {
        try
        {
            // Las versiones anteriores ya crean este acceso directo. Se
            // conserva para no duplicar procesos en instalaciones existentes.
            string legacyShortcut = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.Startup),
                "Hospital Demo Backend.lnk");
            if (File.Exists(legacyShortcut))
            {
                return;
            }

            string? executablePath = Environment.ProcessPath;
            if (string.IsNullOrWhiteSpace(executablePath) || !File.Exists(executablePath))
            {
                return;
            }

            using RegistryKey? runKey = Registry.CurrentUser.CreateSubKey(
                @"Software\Microsoft\Windows\CurrentVersion\Run");
            runKey?.SetValue(
                "HospitalDemoBackend",
                $"\"{executablePath}\" --background",
                RegistryValueKind.String);
        }
        catch
        {
            // El inicio manual sigue funcionando si Windows restringe el
            // registro de inicio automático para este usuario.
        }
    }

    private static void ShowError(string message)
    {
        MessageBox.Show(message, "Hospital Regional de Cobán", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }
}
