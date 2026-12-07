using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Windows.Forms;
[assembly: AssemblyTitle("SourceryOffice")]
[assembly: AssemblyProduct("SourceryOffice")]
[assembly: AssemblyDescription("SourceryOffice DOCX desktop launcher")]
[assembly: AssemblyVersion("0.1.0.0")]
[assembly: AssemblyFileVersion("0.1.0.0")]

internal static class SourceryOfficeLauncher {
    // Windows command-line quoting; no command shell processes paths or '&'.
    internal static string Quote(string value) {
        var result = new StringBuilder("\""); int slashes = 0;
        foreach (char c in value) {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') { result.Append('\\', slashes * 2 + 1); result.Append(c); slashes = 0; continue; }
            result.Append('\\', slashes); slashes = 0; result.Append(c);
        }
        result.Append('\\', slashes * 2); result.Append('"'); return result.ToString();
    }
    [STAThread]
    private static int Main(string[] args) {
        try {
            string root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
            string electron = Path.Combine(root, "node_modules", "electron", "dist", "electron.exe");
            if (!File.Exists(electron) || !File.Exists(Path.Combine(root,"dist","index.html")))
                throw new FileNotFoundException("SourceryOffice 运行文件不完整，请保留整个项目目录，并参阅 README.md。");
            var command = new StringBuilder(Quote(root));
            foreach (string arg in args) {
                if (!String.Equals(Path.GetExtension(arg), ".docx", StringComparison.OrdinalIgnoreCase)) continue;
                command.Append(" --open-docx "); command.Append(Quote(Path.GetFullPath(arg)));
            }
            var start = new ProcessStartInfo(electron, command.ToString());
            start.WorkingDirectory=root; start.UseShellExecute=false; start.CreateNoWindow=true;
            start.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
            using (Process process=Process.Start(start)) { }
            return 0;
        } catch (Exception error) {
            MessageBox.Show(error.Message,"SourceryOffice",MessageBoxButtons.OK,MessageBoxIcon.Error); return 1;
        }
    }
}
