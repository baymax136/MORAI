param([int] $Columns, [int] $Rows)
$ErrorActionPreference = 'Stop'
# The helper's execution policy must not become the interactive shell's policy.
Remove-Item Env:PSExecutionPolicyPreference -ErrorAction SilentlyContinue
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class WebTerminal {
    [StructLayout(LayoutKind.Sequential)]
    struct Size {
        public short X, Y;
        public Size(int x, int y) { X = (short)x; Y = (short)y; }
    }
    [StructLayout(LayoutKind.Sequential)]
    struct StartupInfoEx {
        public int cb;
        public IntPtr reserved, desktop, title;
        public int x, y, width, height, cols, rows, fill, flags;
        public short show, reservedSize;
        public IntPtr reservedBytes, stdin, stdout, stderr, attributes;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo {
        public IntPtr process, thread;
        public int pid, tid;
    }

    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool CreatePipe(out SafeFileHandle read, out SafeFileHandle write, IntPtr security, int size);
    [DllImport("kernel32.dll")]
    static extern int CreatePseudoConsole(Size size, SafeFileHandle input, SafeFileHandle output, int flags, out IntPtr console);
    [DllImport("kernel32.dll")]
    static extern int ResizePseudoConsole(IntPtr console, Size size);
    [DllImport("kernel32.dll")]
    static extern void ClosePseudoConsole(IntPtr console);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool UpdateProcThreadAttribute(IntPtr list, int flags, IntPtr key, IntPtr value, IntPtr size, IntPtr prev, IntPtr result);
    [DllImport("kernel32.dll")]
    static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CreateProcess(string exe, StringBuilder command, IntPtr processAttrs, IntPtr threadAttrs,
        bool inherit, int flags, IntPtr env, string cwd, ref StartupInfoEx startup, out ProcessInfo process);
    [DllImport("kernel32.dll")]
    static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
    [DllImport("kernel32.dll")]
    static extern bool GetExitCodeProcess(IntPtr handle, out int code);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")]
    static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32.dll")]
    static extern bool SetStdHandle(int id, IntPtr handle);
    [DllImport("kernel32.dll")]
    static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);

    static void Check(bool ok) {
        if (!ok) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    }

    static IntPtr StartShell(IntPtr console) {
        var startup = new StartupInfoEx();
        startup.cb = Marshal.SizeOf(startup);
        var bytes = IntPtr.Zero;
        InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref bytes);
        startup.attributes = Marshal.AllocHGlobal(bytes);
        try {
            Check(InitializeProcThreadAttributeList(startup.attributes, 1, 0, ref bytes));
            // PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE and EXTENDED_STARTUPINFO_PRESENT
            Check(UpdateProcThreadAttribute(startup.attributes, 0, new IntPtr(0x20016), console,
                new IntPtr(IntPtr.Size), IntPtr.Zero, IntPtr.Zero));
            var exe = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
            var cmd = new StringBuilder("powershell.exe -NoLogo -NoProfile -NoExit -Command " +
                "\"[Console]::InputEncoding=[Console]::OutputEncoding=$OutputEncoding=[Text.UTF8Encoding]::new($false)\"");
            ProcessInfo proc;
            // Windows otherwise copies the helper's redirected standard handles
            // into the child, bypassing the console even with inherit=false.
            var stdin = GetStdHandle(-10);
            var stdout = GetStdHandle(-11);
            var stderr = GetStdHandle(-12);
            try {
                // Node may have disabled Ctrl+C for the host. This flag is inherited.
                SetConsoleCtrlHandler(IntPtr.Zero, false);
                SetStdHandle(-10, IntPtr.Zero);
                SetStdHandle(-11, IntPtr.Zero);
                SetStdHandle(-12, IntPtr.Zero);
                Check(CreateProcess(exe, cmd, IntPtr.Zero, IntPtr.Zero, false, 0x80000,
                    IntPtr.Zero, null, ref startup, out proc));
            } finally {
                SetStdHandle(-10, stdin);
                SetStdHandle(-11, stdout);
                SetStdHandle(-12, stderr);
            }
            CloseHandle(proc.thread);
            return proc.process;
        } finally {
            DeleteProcThreadAttributeList(startup.attributes);
            Marshal.FreeHGlobal(startup.attributes);
        }
    }

    public static int Run(int cols, int rows) {
        SafeFileHandle input, writer, reader, output;
        Check(CreatePipe(out input, out writer, IntPtr.Zero, 0));
        Check(CreatePipe(out reader, out output, IntPtr.Zero, 0));
        IntPtr console;
        Marshal.ThrowExceptionForHR(CreatePseudoConsole(new Size(cols, rows), input, output, 0, out console));
        input.Dispose();
        output.Dispose();
        // ConPTY may block while closing unless output is drained independently.
        var destination = Console.OpenStandardOutput();
        var pump = new Thread(() => {
            try {
                using (var stream = new FileStream(reader, FileAccess.Read))
                    stream.CopyTo(destination, 16384);
            } catch (IOException) {}
        });
        pump.IsBackground = true;
        pump.Start();
        var gate = new object();
        IntPtr process = IntPtr.Zero;
        try {
            process = StartShell(console);
            var keys = new Thread(() => {
                try {
                    var commands = new StreamReader(Console.OpenStandardInput(), Encoding.ASCII);
                    using (var stream = new FileStream(writer, FileAccess.Write, 1)) {
                        string line;
                        while ((line = commands.ReadLine()) != null) {
                            if (line.StartsWith("r:")) {
                                var size = line.Substring(2).Split(',');
                                lock (gate) {
                                    if (console == IntPtr.Zero) return;
                                    ResizePseudoConsole(console, new Size(int.Parse(size[0]), int.Parse(size[1])));
                                }
                            } else {
                                var data = Convert.FromBase64String(line);
                                stream.Write(data, 0, data.Length);
                                stream.Flush();
                            }
                        }
                    }
                } catch (IOException) {}
            });
            keys.IsBackground = true;
            keys.Start();
            while (WaitForSingleObject(process, 100) == 258 && keys.IsAlive) {}
            int code;
            return GetExitCodeProcess(process, out code) ? code : 1;
        } finally {
            lock (gate) {
                ClosePseudoConsole(console);
                console = IntPtr.Zero;
            }
            if (process != IntPtr.Zero) CloseHandle(process);
            pump.Join(1500);
        }
    }
}
'@
exit [WebTerminal]::Run($Columns, $Rows)
