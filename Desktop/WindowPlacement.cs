using System.Runtime.InteropServices;

namespace Forge;

internal static class WindowPlacement
{
    private const uint NearestMonitor = 2;
    private const uint NoZOrder = 0x0004;
    private const uint NoActivate = 0x0010;

    // Keep both the frame and work area in screen pixels, including negative monitor origins.
    internal static bool Center(nint handle)
    {
        var monitor = MonitorFromWindow(handle, NearestMonitor);
        var info = new MonitorInfo { Size = Marshal.SizeOf<MonitorInfo>() };
        if (monitor == 0 || !GetMonitorInfoW(monitor, ref info) || !GetWindowRect(handle, out var frame))
            return false;

        var area = info.Work;
        var availableWidth = area.Right - area.Left;
        var availableHeight = area.Bottom - area.Top;
        var width = Math.Min(frame.Right - frame.Left, availableWidth);
        var height = Math.Min(frame.Bottom - frame.Top, availableHeight);
        return SetWindowPos(handle, 0, area.Left + (availableWidth - width) / 2,
            area.Top + (availableHeight - height) / 2, width, height, NoZOrder | NoActivate);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Bounds
    {
        public int Left, Top, Right, Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MonitorInfo
    {
        public int Size;
        public Bounds Monitor, Work;
        public uint Flags;
    }

    [DllImport("user32.dll")]
    private static extern nint MonitorFromWindow(nint handle, uint flags);

    [DllImport("user32.dll", ExactSpelling = true)]
    private static extern bool GetMonitorInfoW(nint monitor, ref MonitorInfo info);

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(nint handle, out Bounds bounds);

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(nint handle, nint after, int x, int y, int width, int height, uint flags);
}
