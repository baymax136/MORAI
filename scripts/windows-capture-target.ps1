param(
    [Parameter(Mandatory = $true)][int] $BrowserProcess,
    [long] $WindowHandle,
    [int] $Width,
    [int] $Height,
    [switch] $ExactSize,
    [switch] $Offscreen,
    [switch] $ReadForeground,
    [long] $PreviousForeground,
    [ValidateSet('Normal', 'Maximized')][string] $WindowState,
    [string] $NormalBounds
)

$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class MoraiCaptureWindow {
    public struct Rect {
        public int Left, Top, Right, Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    private struct MonitorInfo {
        public int Size;
        public Rect Bounds, WorkArea;
        public uint Flags;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Placement {
        public int Length, Flags, ShowCommand;
        public Point MinPosition, MaxPosition;
        public Rect NormalPosition;
    }
    private delegate bool EnumCallback(IntPtr window, IntPtr state);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumCallback callback, IntPtr state);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsZoomed(IntPtr window);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out int process);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] private static extern bool GetWindowPlacement(IntPtr window, ref Placement placement);
    [DllImport("user32.dll")] private static extern bool SetWindowPlacement(IntPtr window, ref Placement placement);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr window, ref Point point);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern int GetSystemMetricsForDpi(int index, uint dpi);
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out Rect value, int size);

    public class Window {
        public long Handle;
        public Rect Bounds, Client, Frame;
        public Rect? WorkArea, NormalBounds;
        public uint Dpi;
        public int ResizeBorderX, ResizeBorderY;
        public bool Maximized;
    }

    public static Window[] Find(int process) {
        var previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
        try {
            var windows = new List<Window>();
            EnumWindows(delegate(IntPtr window, IntPtr unused) {
                if (!IsVisibleWindowOf(window, process)) return true;
                Rect bounds, client, frame;
                var origin = new Point();
                if (!GetWindowRect(window, out bounds) || !GetClientRect(window, out client) ||
                    !ClientToScreen(window, ref origin) ||
                    client.Right < 150 || client.Bottom < 150) return true;
                if (DwmGetWindowAttribute(window, 9, out frame, 16) != 0) frame = bounds;
                client.Left += origin.X;
                client.Right += origin.X;
                client.Top += origin.Y;
                client.Bottom += origin.Y;
                var dpi = GetDpiForWindow(window);
                if (dpi == 0) return true;
                var monitor = MonitorFromWindow(window, 2);
                var info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
                Rect? workArea = GetMonitorInfo(monitor, ref info) ? (Rect?)info.WorkArea : null;
                bool maximized = IsZoomed(window);
                var placement = new Placement { Length = Marshal.SizeOf(typeof(Placement)) };
                int paddedBorder = GetSystemMetricsForDpi(92, dpi);
                windows.Add(new Window {
                    Handle = window.ToInt64(), Bounds = bounds, Client = client, Frame = frame, Dpi = dpi,
                    WorkArea = workArea, Maximized = maximized,
                    NormalBounds = maximized && GetWindowPlacement(window, ref placement) ? (Rect?)placement.NormalPosition : null,
                    ResizeBorderX = GetSystemMetricsForDpi(32, dpi) + paddedBorder,
                    ResizeBorderY = GetSystemMetricsForDpi(33, dpi) + paddedBorder
                });
                return true;
            }, IntPtr.Zero);
            return windows.ToArray();
        } finally { if (previous != IntPtr.Zero) SetThreadDpiAwarenessContext(previous); }
    }

    private static bool IsVisibleWindowOf(IntPtr window, int process) {
        int owner, cloaked;
        GetWindowThreadProcessId(window, out owner);
        return owner == process && IsWindowVisible(window) && !IsIconic(window) &&
            DwmGetWindowAttribute(window, 14, out cloaked, 4) == 0 && cloaked == 0;
    }

    public static bool Resize(int process, long handle, int width, int height, bool exactSize) {
        var previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
        try {
            var window = new IntPtr(handle);
            if (!IsVisibleWindowOf(window, process) || IsZoomed(window)) return false;
            // Programmatic capture can use the whole window beyond the monitor's drag-size limit.
            const uint noSendChanging = 0x400;
            return SetWindowPos(window, IntPtr.Zero, 0, 0, width, height, 0x16 | (exactSize ? noSendChanging : 0));
        } finally { if (previous != IntPtr.Zero) SetThreadDpiAwarenessContext(previous); }
    }

    public static long Foreground() {
        return GetForegroundWindow().ToInt64();
    }

    public static bool ParkOffscreen(int process, long handle, long previousForeground) {
        var previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
        try {
            var window = new IntPtr(handle);
            if (!IsVisibleWindowOf(window, process) || IsZoomed(window)) return false;
            const int virtualScreenX = 76, virtualScreenY = 77, virtualScreenWidth = 78;
            int right = GetSystemMetrics(virtualScreenX) + GetSystemMetrics(virtualScreenWidth);
            int top = GetSystemMetrics(virtualScreenY);
            Rect bounds;
            if (!SetWindowPos(window, IntPtr.Zero, right + 32, top + 32, 0, 0, 0x415)) return false;
            if (GetForegroundWindow() == window) {
                var foreground = new IntPtr(previousForeground);
                if (foreground != IntPtr.Zero && foreground != window && IsWindowVisible(foreground)) {
                    SetForegroundWindow(foreground);
                }
                if (GetForegroundWindow() == window) {
                    ShowWindow(window, 0); // Return keyboard focus to the visible desktop.
                    ShowWindow(window, 8); // SW_SHOWNA keeps the parked renderer active without focus.
                }
            }
            return GetWindowRect(window, out bounds) && bounds.Left >= right;
        } finally { if (previous != IntPtr.Zero) SetThreadDpiAwarenessContext(previous); }
    }

    public static bool SetMaximized(int process, long handle, bool maximize, int[] normalBounds) {
        var previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
        try {
            var window = new IntPtr(handle);
            if (!IsVisibleWindowOf(window, process) || IsZoomed(window) == maximize) return false;
            var placement = new Placement { Length = Marshal.SizeOf(typeof(Placement)) };
            if (!GetWindowPlacement(window, ref placement)) return false;
            const int showMaximized = 3;
            const int showNoActivate = 4;
            placement.ShowCommand = maximize ? showMaximized : showNoActivate;
            if (maximize) {
                if (normalBounds == null || normalBounds.Length != 4) return false;
                placement.NormalPosition = new Rect {
                    Left = normalBounds[0], Top = normalBounds[1], Right = normalBounds[2], Bottom = normalBounds[3]
                };
            }
            return SetWindowPlacement(window, ref placement);
        } finally { if (previous != IntPtr.Zero) SetThreadDpiAwarenessContext(previous); }
    }
}
'@

if ($ReadForeground) {
    [MoraiCaptureWindow]::Foreground()
    return
}
if ($WindowHandle) {
    if ($Offscreen) {
        if (![MoraiCaptureWindow]::ParkOffscreen($BrowserProcess, $WindowHandle, $PreviousForeground)) {
            throw 'The independent Codex window could not be placed outside the displays.'
        }
    } elseif ($WindowState) {
        $bounds = if ($NormalBounds) { [int[]](ConvertFrom-Json -InputObject $NormalBounds) }
        if (![MoraiCaptureWindow]::SetMaximized($BrowserProcess, $WindowHandle, ($WindowState -eq 'Maximized'), $bounds)) {
            throw 'The Codex window state cannot be changed.'
        }
    } elseif (![MoraiCaptureWindow]::Resize($BrowserProcess, $WindowHandle, $Width, $Height, $ExactSize.IsPresent)) {
        throw 'The Codex window cannot be resized.'
    }
}
ConvertTo-Json -InputObject @([MoraiCaptureWindow]::Find($BrowserProcess)) -Depth 4 -Compress
