// Only follow the foreground client area of the playback process we launched.
// Netplay Dolphin can be open simultaneously and has the same window title.
using System;
using System.Runtime.InteropServices;
class PlaybackBounds {
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct Point { public int X, Y; }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hwnd, ref Point point);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    static void Main(string[] args) {
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        var window = GetForegroundWindow();
        uint pid;
        GetWindowThreadProcessId(window, out pid);
        if (pid != uint.Parse(args[0])) return;
        Rect rect;
        var origin = new Point();
        if (!GetClientRect(window, out rect) || !ClientToScreen(window, ref origin)) return;
        Console.WriteLine("{{\"x\":{0},\"y\":{1},\"width\":{2},\"height\":{3}}}",
            origin.X, origin.Y, rect.Right, rect.Bottom);
    }
}
