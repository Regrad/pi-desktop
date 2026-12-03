using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

sealed class PreviewFixture : Form
{
    [StructLayout(LayoutKind.Sequential)]
    struct Message
    {
        public IntPtr hwnd;
        public uint id;
        public UIntPtr w;
        public IntPtr l;
        public uint time;
        public Point position;
    }

    [DllImport("user32.dll")]
    static extern bool PeekMessage(out Message message, IntPtr hwnd, uint first, uint last, uint flags);

    [DllImport("winmm.dll")]
    static extern uint timeBeginPeriod(uint period);

    [DllImport("winmm.dll")]
    static extern uint timeEndPeriod(uint period);

    readonly Stopwatch clock = Stopwatch.StartNew();
    readonly List<double> frames = new List<double>(250);
    readonly string report;
    double previousFrame;
    double previousReport;
    int sequence;

    PreviewFixture(string path)
    {
        report = path;
        Text = "PiDesktopTest-Animated preview";
        ClientSize = new Size(1000, 620);
        DoubleBuffered = true;
        Application.Idle += OnIdle;
    }

    void OnIdle(object sender, EventArgs args)
    {
        Message pending;
        while (!IsDisposed && !PeekMessage(out pending, IntPtr.Zero, 0, 0, 0))
        {
            double elapsed = clock.Elapsed.TotalMilliseconds;
            if (elapsed - previousFrame < 8.33)
            {
                Thread.Sleep(1);
                continue;
            }
            frames.Add(elapsed - previousFrame);
            previousFrame = elapsed;
            sequence++;
            Invalidate();
            Update();
            if (elapsed - previousReport < 1000) continue;

            var ordered = frames.OrderBy(frame => frame).ToArray();
            var p99 = ordered[(int)(.99 * (ordered.Length - 1))];
            var line = string.Format(CultureInfo.InvariantCulture, "{0},{1},{2:F2},{3:F2}",
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), frames.Count, elapsed - previousReport, p99);
            File.AppendAllText(report, line + Environment.NewLine);
            frames.Clear();
            previousReport = elapsed;
        }
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var graphics = e.Graphics;
        graphics.Clear(Color.FromArgb(22, 39, 47));
        graphics.FillRectangle(Brushes.DarkSlateGray, 0, 490, ClientSize.Width, 140);
        for (int i = 0; i < 30; i++)
        {
            graphics.FillRectangle(Brushes.SeaGreen, (i * 71) % ClientSize.Width, 504 - i * 11 % 100, 15, 100 - i * 7 % 55);
        }
        graphics.FillEllipse(Brushes.Cornsilk, 40 + (sequence * 7) % 805, 260, 76, 76);
        graphics.DrawString("Background window preview", Font, Brushes.White, 32, 28);
    }

    [STAThread]
    static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        bool highResolution = timeBeginPeriod(1) == 0;
        try
        {
            var report = args.Length > 0 ? args[0] : Path.Combine(Path.GetTempPath(), "preview-window-" + Process.GetCurrentProcess().Id + ".csv");
            Application.Run(new PreviewFixture(report));
        }
        finally
        {
            if (highResolution) timeEndPeriod(1);
        }
    }
}
