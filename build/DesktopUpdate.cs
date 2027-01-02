using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

[assembly: AssemblyProduct("MORAI")]
[assembly: AssemblyTitle("MORAI Desktop Update")]

internal static class DesktopUpdate {
    static bool IsApplication(string path) {
        return File.Exists(path) && Path.GetExtension(path).Equals(".exe", StringComparison.OrdinalIgnoreCase)
            && (File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0
            && FileVersionInfo.GetVersionInfo(path).ProductName == "MORAI";
    }

    static string Digest(string path) {
        using (var file = File.OpenRead(path))
        using (var hash = SHA256.Create())
            return BitConverter.ToString(hash.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
    }

    static void StartDesktop(string path) {
        Process.Start(new ProcessStartInfo(path) { WorkingDirectory = Path.GetDirectoryName(path), UseShellExecute = true });
    }

    [STAThread]
    static int Main(string[] args) {
        int pid;
        if (args.Length != 4 || (args[0] != "Portable" && args[0] != "Setup") ||
            !int.TryParse(args[1], out pid) || !Regex.IsMatch(args[2], "^[a-f0-9]{64}$")) return 2;
        var portable = args[0] == "Portable";
        var package = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "MORAI-Windows-x64-" + args[0] + ".exe");
        var target = Path.GetFullPath(args[3]);
        var backup = target + "." + args[2] + ".morai-previous";
        var stage = Path.Combine(Path.GetDirectoryName(target), ".morai-" + Guid.NewGuid().ToString("N") + ".tmp");
        bool closed = false, staged = false, switched = false;
        try {
            if (!IsApplication(package) || !IsApplication(target) || target.Equals(package, StringComparison.OrdinalIgnoreCase)) return 3;
            using (var parent = Process.GetProcessById(pid)) {
                if (portable) {
                    if (File.Exists(backup)) return 4;
                    File.Copy(package, stage, false);
                    staged = true;
                }
                if (Digest(staged ? stage : package) != args[2]) return 5;
                // Hold the process handle before signalling. A reused PID must
                // never make the helper wait for an unrelated process.
                if (parent.HasExited) return 6;
                using (var output = Console.OpenStandardOutput()) {
                    var bytes = Encoding.ASCII.GetBytes("READY\n");
                    output.Write(bytes, 0, bytes.Length);
                    output.Flush();
                }
                if (!parent.WaitForExit(90000)) return 7;
                closed = true;
            }
            if (!portable) {
                if (Digest(package) != args[2]) throw new InvalidDataException();
                using (var setup = Process.Start(new ProcessStartInfo(package, "/S --updated --force-run") {
                    WorkingDirectory = Path.GetDirectoryName(package), UseShellExecute = true
                })) {
                    setup.WaitForExit();
                    if (setup.ExitCode != 0) throw new IOException();
                }
            } else {
                // The outer portable launcher holds the executable until its
                // own cleanup finishes. Replace on the same volume only.
                for (int i = 0; i < 120; i++) {
                    try { File.Replace(stage, target, backup); switched = true; staged = false; break; }
                    catch (IOException) { Thread.Sleep(500); }
                    catch (UnauthorizedAccessException) { Thread.Sleep(500); }
                }
                if (!switched) throw new IOException();
                StartDesktop(target);
            }
            return 0;
        } catch {
            if (closed) {
                try {
                    if (switched && File.Exists(backup)) File.Replace(backup, target, null);
                    if (IsApplication(target)) StartDesktop(target);
                } catch { }
            }
            return 1;
        } finally {
            if (staged) try { File.Delete(stage); } catch { }
        }
    }
}
