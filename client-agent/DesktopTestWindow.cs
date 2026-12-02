using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json.Nodes;

internal sealed record DesktopTestWindow(nint Handle, int Pid, int Width, int Height)
{
    internal string Id => Handle.ToString();

    internal static List<DesktopTestWindow> List(DesktopTestProcess app, nint desktop)
    {
        List<DesktopTestWindow> windows = [];
        var enumerated = EnumDesktopWindows(desktop, (window, _) =>
        {
            GetWindowThreadProcessId(window, out var pid);
            if (IsWindowVisible(window) && app.OwnsProcess(pid) && Read(window, pid) is { } inspected)
                windows.Add(inspected);
            return true;
        }, 0);
        var error = Marshal.GetLastPInvokeError();
        if (!enumerated && error != 0) throw new Win32Exception(error);
        return windows.OrderByDescending(window => (long)window.Width * window.Height).ToList();
    }

    private static DesktopTestWindow? Read(nint window, int pid) =>
        GetClientRect(window, out var rect) && rect.Right > 0 && rect.Bottom > 0
            ? new DesktopTestWindow(window, pid, rect.Right, rect.Bottom) : null;

    internal JsonObject Describe()
    {
        var title = new StringBuilder(512);
        GetWindowTextW(Handle, title, title.Capacity);
        return new JsonObject { ["id"] = Id, ["pid"] = Pid, ["title"] = title.ToString(), ["width"] = Width, ["height"] = Height };
    }

    internal unsafe JsonObject Screenshot(int maxSide = int.MaxValue)
    {
        if ((long)Width * Height > 16_000_000) throw new InvalidOperationException("Слишком большое окно для снимка.");
        var dc = CreateCompatibleDC(0);
        if (dc == 0) throw new Win32Exception();
        nint bitmap = 0, previous = 0;
        try
        {
            var info = new BitmapInfo { Size = 40, Width = Width, Height = -Height, Planes = 1, Bits = 32 };
            bitmap = CreateDIBSection(dc, ref info, 0, out var pixels, 0, 0);
            if (bitmap == 0) throw new Win32Exception();
            previous = SelectObject(dc, bitmap);
            if (previous == 0 || previous == -1) throw new Win32Exception();
            const uint marker = 0x00010203;
            var surface = new Span<uint>((void*)pixels, Width * Height);
            surface.Fill(marker);
            // Screen compositing is unavailable on an inactive desktop. Ask Windows to render the window into this DIB.
            if (!PrintWindow(Handle, dc, 3) && !PrintWindow(Handle, dc, 1))
                throw new InvalidOperationException("Окно не ответило на запрос снимка.");
            var drew = false;
            foreach (var pixel in surface)
            {
                var rgb = pixel & 0xFFFFFF;
                if (rgb != marker && rgb != 0) { drew = true; break; }
            }
            if (!drew) throw new InvalidOperationException("Окно не отдало кадр на скрытом столе. Для этой графики нужен снимок из самого приложения или видимый запуск.");
            var scale = Math.Min(1d, (double)maxSide / Math.Max(Width, Height));
            int width = Math.Max(1, (int)(Width * scale)), height = Math.Max(1, (int)(Height * scale));
            var bytes = GC.AllocateUninitializedArray<byte>(width * height * 4);
            if (scale == 1) Marshal.Copy(pixels, bytes, 0, bytes.Length);
            else
            {
                var reduced = MemoryMarshal.Cast<byte, uint>(bytes.AsSpan());
                for (var y = 0; y < height; y++)
                {
                    var sourceRow = (y * Height / height) * Width;
                    for (var x = 0; x < width; x++) reduced[y * width + x] = surface[sourceRow + x * Width / width];
                }
            }
            return NativeWindows.EncodeScreenshot(bytes, width, height);
        }
        finally
        {
            if (previous != 0 && previous != -1) SelectObject(dc, previous);
            if (bitmap != 0) DeleteObject(bitmap);
            DeleteDC(dc);
        }
    }

    internal nint Pointer(string action, int x, int y, bool right, int delta)
    {
        if (x < 0 || y < 0 || x >= Width || y >= Height) throw new ArgumentOutOfRangeException(nameof(x), "Координаты вне окна.");
        var point = new Point { X = x, Y = y };
        var target = Handle;
        while (true)
        {
            var child = ChildWindowFromPointEx(target, point, 7);
            if (child == 0 || child == target) break;
            MapWindowPoints(target, child, ref point, 1);
            target = child;
        }
        var position = PackPoint(point);
        Post(target, 0x200, 0, position);
        if (action == "scroll")
        {
            MapWindowPoints(target, 0, ref point, 1);
            Post(target, 0x20A, (uint)(ushort)Math.Clamp(delta, -12000, 12000) << 16, PackPoint(point));
        }
        if (action == "click")
        {
            Post(target, right ? 0x204u : 0x201u, right ? 2u : 1u, position);
            Post(target, right ? 0x205u : 0x202u, 0, position);
        }
        return target;
    }

    internal void Text(nint target, string text)
    {
        if (text.Length > 10_000) throw new ArgumentException("Слишком длинный ввод.");
        var receiver = Receiver(target);
        foreach (var ch in text) Post(receiver, 0x102, ch, 1);
    }

    internal void Key(nint target, string name)
    {
        var key = name.ToUpperInvariant() switch
        {
            "ENTER" => 13, "ESC" or "ESCAPE" => 27, "BACKSPACE" => 8, "DELETE" => 46, "TAB" => 9, "SPACE" => 32,
            "LEFT" => 37, "UP" => 38, "RIGHT" => 39, "DOWN" => 40, "HOME" => 36, "END" => 35, "PAGEUP" => 33, "PAGEDOWN" => 34,
            { Length: 1 } symbol when char.IsAsciiLetterOrDigit(symbol[0]) => symbol[0],
            _ => throw new ArgumentException("Укажите одну клавишу. Для текста используйте text."),
        };
        var receiver = Receiver(target);
        var scan = 1u | MapVirtualKeyW((uint)key, 0) << 16;
        Post(receiver, 0x100, (uint)key, (nint)scan);
        Post(receiver, 0x101, (uint)key, unchecked((nint)(int)(scan | 0xC0000000)));
    }

    private nint Receiver(nint target) => target != 0 && (target == Handle || IsChild(Handle, target)) ? target : Handle;

    private static nint PackPoint(Point point) => unchecked((nint)(int)((uint)(ushort)point.Y << 16 | (ushort)point.X));

    private static void Post(nint window, uint message, nuint wParam, nint lParam)
    {
        if (!PostMessageW(window, message, wParam, lParam)) throw new Win32Exception();
    }

    [StructLayout(LayoutKind.Sequential)] private struct Rect { internal int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] private struct Point { internal int X, Y; }
    [StructLayout(LayoutKind.Sequential)] private struct BitmapInfo
    {
        internal uint Size;
        internal int Width, Height;
        internal ushort Planes, Bits;
        internal uint Compression, ImageSize;
        internal int XResolution, YResolution;
        internal uint Colors, Important;
    }

    private delegate bool EnumCallback(nint window, nint arg);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool EnumDesktopWindows(nint desktop, EnumCallback callback, nint arg);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint window, out int pid);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(nint window);
    [DllImport("user32.dll")] private static extern bool IsChild(nint parent, nint child);
    [DllImport("user32.dll")] private static extern bool GetClientRect(nint window, out Rect rect);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextW(nint window, StringBuilder title, int size);
    [DllImport("user32.dll")] private static extern nint ChildWindowFromPointEx(nint window, Point point, uint flags);
    [DllImport("user32.dll")] private static extern int MapWindowPoints(nint from, nint to, ref Point point, uint count);
    [DllImport("user32.dll")] private static extern uint MapVirtualKeyW(uint code, uint kind);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool PostMessageW(nint window, uint message, nuint wParam, nint lParam);
    [DllImport("user32.dll")] private static extern bool PrintWindow(nint window, nint dc, uint flags);
    [DllImport("gdi32.dll")] private static extern nint CreateCompatibleDC(nint dc);
    [DllImport("gdi32.dll")] private static extern nint CreateDIBSection(nint dc, ref BitmapInfo info, uint usage, out nint pixels, nint section, uint offset);
    [DllImport("gdi32.dll")] private static extern nint SelectObject(nint dc, nint bitmap);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(nint bitmap);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(nint dc);
}
