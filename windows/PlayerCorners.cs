using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// Event-driven 18px Apple/Figma G2 continuous-curvature squircle (smooth = 0.6) window corners
// with 4 tiny (~50x50px, ~36 KB total) per-pixel 8-bit alpha anti-aliased layered corner caps.
// - Fixes the 1-bit SetWindowRgn stair-step aliasing against high-contrast wallpapers on Win10 & Win11.
// - Zero 180ms polling timer, zero SetWindowRgn churn while dragging, caps hide during drag/move
//   for 0ms lag & 0px ghosting and reappear instantly on release.
sealed class PlayerCorners : IDisposable
{
    const uint EVENT_SYSTEM_FOREGROUND = 0x0003;
    const uint EVENT_SYSTEM_MOVESIZESTART = 0x000A;
    const uint EVENT_SYSTEM_MOVESIZEEND = 0x000B;
    const uint EVENT_SYSTEM_MINIMIZESTART = 0x0016;
    const uint EVENT_SYSTEM_MINIMIZEEND = 0x0017;
    const uint EVENT_OBJECT_SHOW = 0x8002;
    const uint EVENT_OBJECT_HIDE = 0x8003;
    const uint EVENT_OBJECT_REORDER = 0x8004;
    const uint EVENT_OBJECT_LOCATIONCHANGE = 0x800B;
    const uint WINEVENT_OUTOFCONTEXT = 0x0000;

    const double CornerRadiusDip = 18.0;
    const double CornerSmooth = 0.6;
    const double InnerRgnExtraRadius = 2.6;
    const double HoleExtraRadius = 4.2;

    const int GW_HWNDPREV = 3;
    const int GWL_EXSTYLE = -20;
    const int WS_EX_TOPMOST = 0x00000008;
    const int WS_EX_TRANSPARENT = 0x00000020;
    const int WS_EX_TOOLWINDOW = 0x00000080;
    const int WS_EX_LAYERED = 0x00080000;
    const int WS_EX_NOACTIVATE = 0x08000000;
    const int WS_POPUP = unchecked((int)0x80000000);
    const int SW_HIDE = 0;
    const uint SWP_NOSIZE = 0x0001;
    const uint SWP_NOACTIVATE = 0x0010;
    const uint SWP_SHOWWINDOW = 0x0040;
    const uint SWP_NOOWNERZORDER = 0x0200;
    const int WM_NCHITTEST = 0x0084;
    const int HTTRANSPARENT = -1;
    const int ULW_ALPHA = 2;
    const byte AC_SRC_OVER = 0;
    const byte AC_SRC_ALPHA = 1;

    static readonly IntPtr HWND_TOP = new IntPtr(0);
    static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2);

    readonly SynchronizationContext uiContext;
    readonly WinEventDelegate hookCallback;
    public event Action PlayerWindowAppeared;
    readonly CornerCapWindow[] caps = new CornerCapWindow[4]; // 0=TL, 1=TR, 2=BL, 3=BR
    readonly Color[] cornerColors = {
        Color.FromArgb(29, 30, 35),
        Color.FromArgb(29, 30, 35),
        Color.FromArgb(29, 30, 35),
        Color.FromArgb(29, 30, 35)
    };
    readonly System.Windows.Forms.Timer settleTimer;
    int settleStage;

    IntPtr fgHook, moveHook, minHook, objHook, locHook;
    IntPtr window, applied;
    uint owner;
    Region original;
    Size originalSize, appliedSize;
    Rect lastBounds;
    int lastDpi, capDpi, capSize;
    int? oldBorder, oldCorner;
    bool dpiApiAvailable = true;
    bool inMoveSize;
    bool capsVisible;
    bool colorsDirty = true;
    bool disposed;

    delegate void WinEventDelegate(IntPtr hWinEventHook, uint eventType, IntPtr hwnd, int idObject, int idChild, uint dwEventThread, uint dwmsEventTime);

    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct PointInt { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct SizeInt { public int cx, cy; }
    [StructLayout(LayoutKind.Sequential, Pack = 1)] struct BlendFunction { public byte BlendOp, BlendFlags, SourceConstantAlpha, AlphaFormat; }
    [StructLayout(LayoutKind.Sequential)] struct WindowPlacement
    {
        public int length, flags, showCmd;
        public PointInt ptMinPosition, ptMaxPosition;
        public Rect rcNormalPosition;
    }

    [DllImport("dwmapi")] static extern int DwmGetWindowAttribute(IntPtr w, int attr, out int value, int bytes);
    [DllImport("dwmapi")] static extern int DwmSetWindowAttribute(IntPtr w, int attr, ref int value, int bytes);
    [DllImport("user32")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, WinEventDelegate proc, uint pid, uint tid, uint flags);
    [DllImport("user32")] static extern bool UnhookWinEvent(IntPtr hook);
    [DllImport("user32", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
    [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, System.Text.StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr w, out uint pid);
    [DllImport("user32")] static extern bool IsWindow(IntPtr w);
    [DllImport("user32")] static extern bool GetWindowRect(IntPtr w, out Rect rect);
    [DllImport("user32")] static extern bool GetWindowPlacement(IntPtr w, ref WindowPlacement lpwndpl);
    [DllImport("user32")] static extern bool IsWindowVisible(IntPtr w);
    [DllImport("user32")] static extern bool IsZoomed(IntPtr w);
    [DllImport("user32")] static extern bool IsIconic(IntPtr w);
    [DllImport("user32")] static extern uint GetDpiForWindow(IntPtr w);
    [DllImport("user32")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32")] static extern int GetWindowRgn(IntPtr w, IntPtr region);
    [DllImport("user32")] static extern int SetWindowRgn(IntPtr w, IntPtr region, bool redraw);
    [DllImport("user32")] static extern IntPtr GetWindow(IntPtr hWnd, int uCmd);
    [DllImport("user32")] static extern int GetWindowLong(IntPtr hWnd, int nIndex);
    [DllImport("user32")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32")] static extern IntPtr BeginDeferWindowPos(int nNumWindows);
    [DllImport("user32")] static extern IntPtr DeferWindowPos(IntPtr hWinPosInfo, IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint uFlags);
    [DllImport("user32")] static extern bool EndDeferWindowPos(IntPtr hWinPosInfo);
    [DllImport("user32")] static extern IntPtr GetDC(IntPtr hWnd);
    [DllImport("user32")] static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
    [DllImport("user32")] static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref PointInt pptDst, ref SizeInt psize, IntPtr hdcSrc, ref PointInt pptSrc, int crKey, ref BlendFunction pblend, int dwFlags);
    [DllImport("gdi32")] static extern IntPtr CreateRectRgn(int x, int y, int right, int bottom);
    [DllImport("gdi32")] static extern IntPtr CreatePolygonRgn(PointInt[] pts, int count, int fillMode);
    [DllImport("gdi32")] static extern int CombineRgn(IntPtr dest, IntPtr a, IntPtr b, int mode);
    [DllImport("gdi32")] static extern bool EqualRgn(IntPtr a, IntPtr b);
    [DllImport("gdi32")] static extern int GetRgnBox(IntPtr hrgn, out Rect lprc);
    [DllImport("gdi32")] static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32")] static extern IntPtr CreateCompatibleDC(IntPtr hdc);
    [DllImport("gdi32")] static extern bool DeleteDC(IntPtr hdc);
    [DllImport("gdi32")] static extern IntPtr SelectObject(IntPtr hdc, IntPtr hgdiobj);

    sealed class CornerCapWindow : NativeWindow, IDisposable
    {
        public CornerCapWindow()
        {
            var cp = new CreateParams {
                Style = WS_POPUP,
                ExStyle = WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                X = -32000, Y = -32000, Width = 1, Height = 1
            };
            CreateHandle(cp);
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_NCHITTEST)
            {
                m.Result = (IntPtr)HTTRANSPARENT;
                return;
            }
            base.WndProc(ref m);
        }

        public void Dispose()
        {
            if (Handle != IntPtr.Zero) DestroyHandle();
        }
    }

    public PlayerCorners()
    {
        uiContext = SynchronizationContext.Current;
        for (int i = 0; i < 4; i++) caps[i] = new CornerCapWindow();
        settleTimer = new System.Windows.Forms.Timer { Interval = 80 };
        settleTimer.Tick += (s, e) => {
            settleTimer.Stop();
            if (disposed || inMoveSize) return;
            SafeUpdate(true);
            if (settleStage == 1)
            {
                settleStage = 2;
                settleTimer.Interval = 220;
                settleTimer.Start();
            }
            else settleStage = 0;
        };
        hookCallback = OnWinEvent;
        fgHook = SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, IntPtr.Zero, hookCallback, 0, 0, WINEVENT_OUTOFCONTEXT);
        moveHook = SetWinEventHook(EVENT_SYSTEM_MOVESIZESTART, EVENT_SYSTEM_MOVESIZEEND, IntPtr.Zero, hookCallback, 0, 0, WINEVENT_OUTOFCONTEXT);
        minHook = SetWinEventHook(EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND, IntPtr.Zero, hookCallback, 0, 0, WINEVENT_OUTOFCONTEXT);
        objHook = SetWinEventHook(EVENT_OBJECT_SHOW, EVENT_OBJECT_REORDER, IntPtr.Zero, hookCallback, 0, 0, WINEVENT_OUTOFCONTEXT);
        locHook = SetWinEventHook(EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE, IntPtr.Zero, hookCallback, 0, 0, WINEVENT_OUTOFCONTEXT);
        Refresh();
    }

    public void SetCornerColors(Color tl, Color tr, Color bl, Color br)
    {
        if (disposed) return;
        Action apply = () => {
            if (disposed) return;
            Color[] incoming = { tl, tr, bl, br };
            bool changed = false;
            for (int i = 0; i < 4; i++)
            {
                if (cornerColors[i].ToArgb() != incoming[i].ToArgb())
                {
                    cornerColors[i] = incoming[i];
                    changed = true;
                }
            }
            if (!changed) return;
            colorsDirty = true;
            if (window != IntPtr.Zero && capsVisible && !inMoveSize)
            {
                IntPtr prior = EnterPerMonitorDpi();
                try { RenderCaps(lastDpi > 0 ? lastDpi : 96, lastBounds); }
                finally { LeavePerMonitorDpi(prior); }
            }
        };
        if (uiContext != null) uiContext.Post(_ => apply(), null);
        else apply();
    }

    bool IsOwnCap(IntPtr hwnd)
    {
        for (int i = 0; i < 4; i++) if (caps[i] != null && caps[i].Handle == hwnd) return true;
        return false;
    }

    void ScheduleSettle()
    {
        if (disposed) return;
        settleTimer.Stop();
        settleStage = 1;
        settleTimer.Interval = 80;
        settleTimer.Start();
    }

    static bool IsMinimizedOrTransient(IntPtr w, Rect rect)
    {
        if (IsIconic(w) || !IsWindowVisible(w)) return true;
        int width = rect.Right - rect.Left;
        int height = rect.Bottom - rect.Top;
        // Reject Win32 minimized dummy rect (160x28 at -32000,-32000) and tiny transient states.
        if (width < 260 || height < 180 || rect.Left <= -16000 || rect.Top <= -16000) return true;
        var wp = new WindowPlacement { length = Marshal.SizeOf(typeof(WindowPlacement)) };
        if (GetWindowPlacement(w, ref wp) && (wp.showCmd == 2 /* SW_SHOWMINIMIZED */ || wp.showCmd == 0 /* SW_HIDE */))
            return true;
        return false;
    }

    bool TargetStillAlive()
    {
        if (window == IntPtr.Zero || !IsWindow(window)) return false;
        uint pid;
        return GetWindowThreadProcessId(window, out pid) != 0 && pid == owner;
    }

    static bool IsOrpheusHost(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero) return false;
        var sb = new System.Text.StringBuilder(32);
        return GetClassName(hwnd, sb, sb.Capacity) > 0 && String.Equals(sb.ToString(), "OrpheusBrowserHost", StringComparison.Ordinal);
    }

    public void SyncIfNeeded()
    {
        if (disposed || inMoveSize) return;
        IntPtr prior = EnterPerMonitorDpi();
        try
        {
            if (!TargetStillAlive()) { SafeUpdate(true); return; }
            Rect rect;
            if (!GetWindowRect(window, out rect) || IsMinimizedOrTransient(window, rect)) { HideCaps(); return; }
            var bounds = Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
            if (IsZoomed(window) || bounds == Screen.FromHandle(window).Bounds) { Restore(); return; }
            if (applied == IntPtr.Zero || appliedSize != bounds.Size || !capsVisible ||
                rect.Left != lastBounds.Left || rect.Top != lastBounds.Top)
            {
                SafeUpdate(true);
            }
        }
        finally { LeavePerMonitorDpi(prior); }
    }

    void OnWinEvent(IntPtr hook, uint evt, IntPtr hwnd, int idObject, int idChild, uint tid, uint time)
    {
        if (disposed || idObject != 0 || IsOwnCap(hwnd)) return;
        if (evt == EVENT_SYSTEM_MOVESIZESTART)
        {
            if (hwnd == window)
            {
                inMoveSize = true;
                HideCaps();
            }
            return;
        }
        if (evt == EVENT_SYSTEM_MOVESIZEEND)
        {
            if (hwnd == window)
            {
                inMoveSize = false;
                SafeUpdate(true);
                ScheduleSettle();
            }
            return;
        }
        if (evt == EVENT_SYSTEM_MINIMIZESTART || evt == EVENT_OBJECT_HIDE)
        {
            if (hwnd == window) HideCaps();
            return;
        }
        if (evt == EVENT_SYSTEM_MINIMIZEEND || evt == EVENT_OBJECT_SHOW)
        {
            bool isHost = hwnd == window || IsOrpheusHost(hwnd);
            if (isHost && evt == EVENT_OBJECT_SHOW && PlayerWindowAppeared != null)
                PlayerWindowAppeared();
            if (isHost || !TargetStillAlive())
            {
                SafeUpdate(true);
                ScheduleSettle();
            }
            return;
        }
        if (evt == EVENT_OBJECT_LOCATIONCHANGE)
        {
            if (hwnd != window || inMoveSize) return;
            if (!TargetStillAlive()) { SafeUpdate(true); return; }
            IntPtr prior = EnterPerMonitorDpi();
            try
            {
                Rect rect;
                if (!GetWindowRect(window, out rect) || IsMinimizedOrTransient(window, rect))
                {
                    // Minimizing/iconic transition: hide caps and NEVER clip window to 160x28!
                    HideCaps();
                    return;
                }
                var sz = new Size(rect.Right - rect.Left, rect.Bottom - rect.Top);
                bool moved = rect.Left != lastBounds.Left || rect.Top != lastBounds.Top;
                bool resized = sz != appliedSize;
                if (!resized && capsVisible)
                {
                    if (moved) { lastBounds = rect; PositionCaps(rect); }
                    return;
                }
                if (resized) HideCaps();
                SafeUpdate(true);
                ScheduleSettle();
            }
            finally { LeavePerMonitorDpi(prior); }
            return;
        }
        if (evt == EVENT_SYSTEM_FOREGROUND || evt == EVENT_OBJECT_REORDER)
        {
            if (evt == EVENT_SYSTEM_FOREGROUND && IsOrpheusHost(hwnd) && PlayerWindowAppeared != null)
                PlayerWindowAppeared();
            if (!TargetStillAlive())
            {
                if (evt == EVENT_SYSTEM_FOREGROUND) { SafeUpdate(true); ScheduleSettle(); }
                else HideCaps();
                return;
            }
            if (!inMoveSize)
            {
                IntPtr prior = EnterPerMonitorDpi();
                try
                {
                    Rect rect;
                    if (!GetWindowRect(window, out rect) || IsMinimizedOrTransient(window, rect)) HideCaps();
                    else if (capsVisible) PositionCaps(rect);
                    else if (evt == EVENT_SYSTEM_FOREGROUND) { SafeUpdate(true); ScheduleSettle(); }
                }
                finally { LeavePerMonitorDpi(prior); }
            }
            return;
        }
        SafeUpdate(true);
    }

    public void Refresh()
    {
        if (!disposed) SafeUpdate(true);
    }

    void SetFrameAttribute(int attr, int value, ref int? saved)
    {
        int current;
        if (saved.HasValue) return;
        if (DwmGetWindowAttribute(window, attr, out current, 4) != 0)
        {
            if (attr != 34) return;
            current = -1;
        }
        if (current != value && DwmSetWindowAttribute(window, attr, ref value, 4) == 0) saved = current;
    }

    void RestoreAttribute(int attr, int ours, ref int? saved)
    {
        int current;
        if (saved.HasValue && (DwmGetWindowAttribute(window, attr, out current, 4) == 0 ? current == ours : attr == 34))
        {
            int value = saved.Value;
            DwmSetWindowAttribute(window, attr, ref value, 4);
        }
        saved = null;
    }

    static bool Official(uint pid)
    {
        try { using (var p = Process.GetProcessById((int)pid)) return Launcher.IsSignedNetEase(p.MainModule.FileName); }
        catch { return false; }
    }

    IntPtr EnterPerMonitorDpi()
    {
        if (!dpiApiAvailable) return IntPtr.Zero;
        try { return SetThreadDpiAwarenessContext(new IntPtr(-4)); }
        catch (EntryPointNotFoundException) { dpiApiAvailable = false; return IntPtr.Zero; }
    }

    void LeavePerMonitorDpi(IntPtr prior)
    {
        if (!dpiApiAvailable || prior == IntPtr.Zero) return;
        try { SetThreadDpiAwarenessContext(prior); }
        catch (EntryPointNotFoundException) { dpiApiAvailable = false; }
    }

    int WindowDpi(IntPtr w)
    {
        if (!dpiApiAvailable) return 96;
        try
        {
            int dpi = (int)GetDpiForWindow(w);
            return dpi > 0 ? dpi : 96;
        }
        catch (EntryPointNotFoundException) { dpiApiAvailable = false; return 96; }
    }

    IntPtr FindMainPlayerWindow(out uint foundPid)
    {
        IntPtr best = IntPtr.Zero;
        uint bestPid = 0;
        long bestArea = -1;
        IntPtr cursor = IntPtr.Zero;
        while ((cursor = FindWindowEx(IntPtr.Zero, cursor, "OrpheusBrowserHost", null)) != IntPtr.Zero)
        {
            uint pid;
            GetWindowThreadProcessId(cursor, out pid);
            if (pid == 0 || !Official(pid) || !IsWindowVisible(cursor)) continue;
            Rect r;
            if (!GetWindowRect(cursor, out r) || IsMinimizedOrTransient(cursor, r)) continue;
            long area = Math.Max(0L, r.Right - r.Left) * Math.Max(0L, r.Bottom - r.Top);
            if (best == IntPtr.Zero || area > bestArea)
            {
                best = cursor;
                bestPid = pid;
                bestArea = area;
            }
        }
        foundPid = bestPid;
        return best;
    }

    // Exact Figma / Apple G2 continuous-curvature squircle geometry parameters.
    struct SquircleParams
    {
        public double r, p, a, b, c, d, arcOff, angleTheta, angleBeta;
    }

    static SquircleParams ComputeSquircle(double w, double h, double radiusPx, double smooth)
    {
        double half = Math.Min(w, h) / 2.0;
        double r = Math.Max(1.0, Math.Min(radiusPx, half));
        double p = Math.Min((1.0 + smooth) * r, half);
        double angleBeta, angleAlpha;
        if (r <= half / 2.0)
        {
            angleBeta = 90.0 * (1.0 - smooth);
            angleAlpha = 45.0 * smooth;
        }
        else
        {
            double diff = (r - half / 2.0) / (half / 2.0);
            angleBeta = 90.0 * (1.0 - smooth * (1.0 - diff));
            angleAlpha = 45.0 * smooth * (1.0 - diff);
        }
        double rad = Math.PI / 180.0;
        double angleTheta = (90.0 - angleBeta) / 2.0;
        double p3ToP4 = r * Math.Tan((angleTheta / 2.0) * rad);
        double circLen = Math.Sin((angleBeta / 2.0) * rad) * r * Math.Sqrt(2.0);
        double c = p3ToP4 * Math.Cos(angleAlpha * rad);
        double d = c * Math.Tan(angleAlpha * rad);
        double b = (p - circLen - c - d) / 3.0;
        double a = 2.0 * b;
        double arcOff = p - a - b - c;
        return new SquircleParams {
            r = r, p = p, a = a, b = b, c = c, d = d, arcOff = arcOff,
            angleTheta = angleTheta, angleBeta = angleBeta
        };
    }

    // Exact 15-decimal-place G2 continuous-curvature squircle polygon for Win32 SetWindowRgn.
    // Slightly larger radius (r + InnerRgnExtraRadius) keeps 1-bit pixel steps strictly inside
    // the 8-bit anti-aliased corner cap contour while keeping all 4 straight edges flush at 0..w/h.
    static IntPtr CreateSquircleRgn(int width, int height, double radiusPx, double smooth)
    {
        double w = width, h = height;
        var q = ComputeSquircle(w, h, radiusPx, smooth);
        double rad = Math.PI / 180.0;
        double thetaRad = q.angleTheta * rad;

        var pts = new List<PointInt>(256);
        Action<double, double> add = (x, y) => {
            int ix = (int)Math.Round(x);
            int iy = (int)Math.Round(y);
            if (pts.Count == 0 || pts[pts.Count - 1].X != ix || pts[pts.Count - 1].Y != iy)
                pts.Add(new PointInt { X = ix, Y = iy });
        };

        Action<double, double, double, double, double, double, double, double> cubic = (x0, y0, x1, y1, x2, y2, x3, y3) => {
            const int steps = 14;
            for (int i = 1; i <= steps; i++)
            {
                double t = (double)i / steps, u = 1.0 - t;
                double x = u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3;
                double y = u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3;
                add(x, y);
            }
        };

        Action<double, double, double, double> arc = (cx, cy, startRad, endRad) => {
            const int steps = 14;
            for (int i = 1; i <= steps; i++)
            {
                double ang = startRad + (endRad - startRad) * i / steps;
                add(cx + q.r * Math.Cos(ang), cy + q.r * Math.Sin(ang));
            }
        };

        // Top edge -> Top-Right corner
        add(q.p, 0);
        add(w - q.p, 0);
        cubic(w - q.p, 0, w - q.p + q.a, 0, w - q.p + q.a + q.b, 0, w - q.arcOff, q.d);
        arc(w - q.r, q.r, -Math.PI / 2.0 + thetaRad, -thetaRad);
        cubic(w - q.d, q.arcOff, w, q.p - q.a - q.b, w, q.p - q.a, w, q.p);

        // Right edge -> Bottom-Right corner
        add(w, h - q.p);
        cubic(w, h - q.p, w, h - q.p + q.a, w, h - q.p + q.a + q.b, w - q.d, h - q.arcOff);
        arc(w - q.r, h - q.r, thetaRad, Math.PI / 2.0 - thetaRad);
        cubic(w - q.arcOff, h - q.d, w - q.p + q.a + q.b, h, w - q.p + q.a, h, w - q.p, h);

        // Bottom edge -> Bottom-Left corner
        add(q.p, h);
        cubic(q.p, h, q.p - q.a, h, q.p - q.a - q.b, h, q.arcOff, h - q.d);
        arc(q.r, h - q.r, Math.PI / 2.0 + thetaRad, Math.PI - thetaRad);
        cubic(q.d, h - q.arcOff, 0, h - q.p + q.a + q.b, 0, h - q.p + q.a, 0, h - q.p);

        // Left edge -> Top-Left corner
        add(0, q.p);
        cubic(0, q.p, 0, q.p - q.a, 0, q.p - q.a - q.b, q.d, q.arcOff);
        arc(q.r, q.r, Math.PI + thetaRad, 1.5 * Math.PI - thetaRad);
        cubic(q.arcOff, q.d, q.p - q.a - q.b, 0, q.p - q.a, 0, q.p, 0);

        return pts.Count >= 4 ? CreatePolygonRgn(pts.ToArray(), pts.Count, 1 /* ALTERNATE */) : IntPtr.Zero;
    }

    // Builds the exact Top-Left corner path of a virtual square [ox, ox+span] x [oy, oy+span].
    static GraphicsPath BuildTopLeftCornerPath(double ox, double oy, double span, double radiusPx)
    {
        var q = ComputeSquircle(span, span, radiusPx, CornerSmooth);
        var gp = new GraphicsPath();
        gp.AddLine((float)ox, (float)(oy + span), (float)ox, (float)(oy + q.p));
        gp.AddBezier(
            (float)ox, (float)(oy + q.p),
            (float)ox, (float)(oy + q.p - q.a),
            (float)ox, (float)(oy + q.p - q.a - q.b),
            (float)(ox + q.d), (float)(oy + q.arcOff));
        gp.AddArc((float)ox, (float)oy, (float)(2.0 * q.r), (float)(2.0 * q.r), (float)(180.0 + q.angleTheta), (float)q.angleBeta);
        gp.AddBezier(
            (float)(ox + q.arcOff), (float)(oy + q.d),
            (float)(ox + q.p - q.a - q.b), (float)oy,
            (float)(ox + q.p - q.a), (float)oy,
            (float)(ox + q.p), (float)oy);
        gp.AddLine((float)(ox + q.p), (float)oy, (float)(ox + span), (float)oy);
        gp.AddLine((float)(ox + span), (float)oy, (float)(ox + span), (float)(oy + span));
        gp.CloseFigure();
        return gp;
    }

    // Renders the 4 tiny (~50x50px) per-pixel 8-bit ARGB anti-aliased squircle crescent caps.
    void RenderCaps(int dpi, Rect bounds)
    {
        double radiusPx = CornerRadiusDip * dpi / 96.0;
        int sz = Math.Max(32, (int)Math.Ceiling((radiusPx + HoleExtraRadius + 2.0) * (1.0 + CornerSmooth)) + 4);
        capDpi = dpi;
        capSize = sz;
        colorsDirty = false;
        double span = sz + 120.0;

        for (int idx = 0; idx < 4; idx++)
        {
            if (caps[idx] == null || caps[idx].Handle == IntPtr.Zero) continue;
            Color fill = cornerColors[idx];
            double lum = (0.299 * fill.R + 0.587 * fill.G + 0.114 * fill.B) / 255.0;
            Color rim = lum > 0.55 ? Color.FromArgb(24, 0, 0, 0) : Color.FromArgb(26, 255, 255, 255);

            using (var bmp = new Bitmap(sz, sz, PixelFormat.Format32bppPArgb))
            using (var g = Graphics.FromImage(bmp))
            {
                g.Clear(Color.Transparent);
                g.SmoothingMode = SmoothingMode.HighQuality;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;

                // Mirror Top-Left geometry to TR (1), BL (2), BR (3)
                if (idx == 1) { g.TranslateTransform(sz, 0); g.ScaleTransform(-1, 1); }
                else if (idx == 2) { g.TranslateTransform(0, sz); g.ScaleTransform(1, -1); }
                else if (idx == 3) { g.TranslateTransform(sz, sz); g.ScaleTransform(-1, -1); }

                using (var gpOuter = BuildTopLeftCornerPath(0.0, 0.0, span, radiusPx))
                using (var gpHole = BuildTopLeftCornerPath(1.0, 1.0, span - 2.0, radiusPx + HoleExtraRadius))
                using (var gpCrescent = new GraphicsPath(FillMode.Alternate))
                using (var brush = new SolidBrush(fill))
                {
                    gpCrescent.AddPath(gpOuter, false);
                    gpCrescent.AddPath(gpHole, false);
                    g.FillPath(brush, gpCrescent);
                }

                // Whisper-subtle 1px macOS inner hairline rim around the corner curve
                using (var gpRim = BuildTopLeftCornerPath(0.5, 0.5, span - 1.0, Math.Max(1.0, radiusPx - 0.5)))
                using (var pen = new Pen(rim, 1.0f))
                {
                    g.DrawPath(pen, gpRim);
                }

                // Fade the last 4px along the inner straight ends so the cap dissolves seamlessly into straight edges.
                g.ResetTransform();
                FadeCapTails(bmp, idx, sz);

                int dstX = (idx == 0 || idx == 2) ? bounds.Left : bounds.Right - sz;
                int dstY = (idx == 0 || idx == 1) ? bounds.Top : bounds.Bottom - sz;
                UploadLayeredBitmap(caps[idx].Handle, bmp, dstX, dstY);
            }
        }
    }

    static void FadeCapTails(Bitmap bmp, int idx, int sz)
    {
        var rect = new Rectangle(0, 0, sz, sz);
        var data = bmp.LockBits(rect, ImageLockMode.ReadWrite, PixelFormat.Format32bppPArgb);
        try
        {
            int stride = data.Stride;
            byte[] buf = new byte[stride * sz];
            Marshal.Copy(data.Scan0, buf, 0, buf.Length);
            const int fade = 5;
            for (int y = 0; y < sz; y++)
            {
                int dy = (idx == 0 || idx == 1) ? (sz - 1 - y) : y;
                for (int x = 0; x < sz; x++)
                {
                    int dx = (idx == 0 || idx == 2) ? (sz - 1 - x) : x;
                    if (dx >= fade && dy >= fade) continue;
                    double fx = dx < fade ? (double)dx / fade : 1.0;
                    double fy = dy < fade ? (double)dy / fade : 1.0;
                    double f = Math.Min(fx, fy);
                    int off = y * stride + x * 4;
                    buf[off] = (byte)(buf[off] * f);
                    buf[off + 1] = (byte)(buf[off + 1] * f);
                    buf[off + 2] = (byte)(buf[off + 2] * f);
                    buf[off + 3] = (byte)(buf[off + 3] * f);
                }
            }
            Marshal.Copy(buf, 0, data.Scan0, buf.Length);
        }
        finally { bmp.UnlockBits(data); }
    }

    static void UploadLayeredBitmap(IntPtr hwnd, Bitmap bmp, int x, int y)
    {
        IntPtr screenDc = GetDC(IntPtr.Zero);
        if (screenDc == IntPtr.Zero) return;
        IntPtr memDc = CreateCompatibleDC(screenDc);
        IntPtr hBmp = IntPtr.Zero;
        IntPtr oldBmp = IntPtr.Zero;
        try
        {
            hBmp = bmp.GetHbitmap(Color.FromArgb(0));
            oldBmp = SelectObject(memDc, hBmp);
            var ptDst = new PointInt { X = x, Y = y };
            var ptSrc = new PointInt { X = 0, Y = 0 };
            var size = new SizeInt { cx = bmp.Width, cy = bmp.Height };
            var blend = new BlendFunction { BlendOp = AC_SRC_OVER, BlendFlags = 0, SourceConstantAlpha = 255, AlphaFormat = AC_SRC_ALPHA };
            UpdateLayeredWindow(hwnd, screenDc, ref ptDst, ref size, memDc, ref ptSrc, 0, ref blend, ULW_ALPHA);
        }
        finally
        {
            if (oldBmp != IntPtr.Zero) SelectObject(memDc, oldBmp);
            if (hBmp != IntPtr.Zero) DeleteObject(hBmp);
            if (memDc != IntPtr.Zero) DeleteDC(memDc);
            ReleaseDC(IntPtr.Zero, screenDc);
        }
    }

    IntPtr ComputeInsertAfter(IntPtr target)
    {
        bool targetTopMost = (GetWindowLong(target, GWL_EXSTYLE) & WS_EX_TOPMOST) != 0;
        IntPtr cursor = GetWindow(target, GW_HWNDPREV);
        while (cursor != IntPtr.Zero && IsOwnCap(cursor))
            cursor = GetWindow(cursor, GW_HWNDPREV);
        if (cursor == IntPtr.Zero) return targetTopMost ? HWND_TOP : HWND_NOTOPMOST;
        if (!targetTopMost && (GetWindowLong(cursor, GWL_EXSTYLE) & WS_EX_TOPMOST) != 0)
            return HWND_NOTOPMOST;
        return cursor;
    }

    void PositionCaps(Rect bounds)
    {
        if (window == IntPtr.Zero || capSize <= 0 || inMoveSize) return;
        IntPtr insertAfter = ComputeInsertAfter(window);
        IntPtr hdwp = BeginDeferWindowPos(4);
        if (hdwp == IntPtr.Zero) return;
        uint flags = SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_NOOWNERZORDER;
        int[,] coords = {
            { bounds.Left, bounds.Top },
            { bounds.Right - capSize, bounds.Top },
            { bounds.Left, bounds.Bottom - capSize },
            { bounds.Right - capSize, bounds.Bottom - capSize }
        };
        for (int i = 0; i < 4; i++)
        {
            if (caps[i] == null || caps[i].Handle == IntPtr.Zero) continue;
            hdwp = DeferWindowPos(hdwp, caps[i].Handle, insertAfter, coords[i, 0], coords[i, 1], 0, 0, flags);
            if (hdwp == IntPtr.Zero) break;
        }
        if (hdwp != IntPtr.Zero) EndDeferWindowPos(hdwp);
        capsVisible = true;
    }

    void HideCaps()
    {
        if (!capsVisible) return;
        capsVisible = false;
        for (int i = 0; i < 4; i++)
        {
            if (caps[i] != null && caps[i].Handle != IntPtr.Zero)
                ShowWindow(caps[i].Handle, SW_HIDE);
        }
    }

    void SafeUpdate(bool redraw)
    {
        try { Update(redraw); }
        catch { }
    }

    void Update(bool redraw)
    {
        IntPtr prior = EnterPerMonitorDpi();
        try
        {
            uint pid;
            IntPtr w = FindMainPlayerWindow(out pid);
            if (w == IntPtr.Zero)
            {
                HideCaps();
                if (window != IntPtr.Zero)
                {
                    uint currentPid;
                    if (GetWindowThreadProcessId(window, out currentPid) == 0 || currentPid != owner)
                    {
                        Restore();
                        window = IntPtr.Zero;
                        owner = 0;
                    }
                }
                return;
            }
            if (w != window || pid != owner)
            {
                Restore();
                window = w;
                owner = pid;
            }
            Rect rect;
            if (!GetWindowRect(w, out rect) || IsMinimizedOrTransient(w, rect)) { HideCaps(); return; }
            var bounds = Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
            if (IsZoomed(w) || bounds == Screen.FromHandle(w).Bounds) { Restore(); return; }

            lastBounds = rect;
            int dpi = WindowDpi(w);
            bool needRegion = true;

            if (applied != IntPtr.Zero && appliedSize == bounds.Size && dpi == lastDpi)
            {
                if (inMoveSize) return;
                IntPtr probe = CreateRectRgn(0, 0, 0, 0);
                try
                {
                    if (GetWindowRgn(w, probe) != 0 && EqualRgn(applied, probe)) needRegion = false;
                }
                finally { DeleteObject(probe); }
            }

            if (needRegion)
            {
                IntPtr current = CreateRectRgn(0, 0, 0, 0);
                try
                {
                    bool has = GetWindowRgn(w, current) != 0;
                    bool ours = has && applied != IntPtr.Zero && EqualRgn(applied, current);
                    if (!ours)
                    {
                        bool validOriginal = false;
                        if (has)
                        {
                            Rect rbox;
                            if (GetRgnBox(current, out rbox) != 0)
                            {
                                int rw = rbox.Right - rbox.Left;
                                int rh = rbox.Bottom - rbox.Top;
                                // Never capture a stale minimized/transient region (e.g. 160x28) as original!
                                validOriginal = rw >= bounds.Width - 24 && rh >= bounds.Height - 24;
                            }
                        }
                        if (validOriginal)
                        {
                            if (original != null) original.Dispose();
                            original = Region.FromHrgn(current);
                            originalSize = bounds.Size;
                        }
                        else if (!has)
                        {
                            if (original != null) { original.Dispose(); original = null; }
                        }
                    }
                    double radiusPx = CornerRadiusDip * dpi / 96.0;
                    IntPtr squircle = CreateSquircleRgn(bounds.Width, bounds.Height, radiusPx + InnerRgnExtraRadius, CornerSmooth);
                    if (squircle == IntPtr.Zero) return;
                    IntPtr baseRegion = OriginalAt(bounds.Size);
                    if (baseRegion != IntPtr.Zero)
                    {
                        Rect bbox;
                        if (GetRgnBox(baseRegion, out bbox) != 0 &&
                            (bbox.Right - bbox.Left) >= bounds.Width - 24 &&
                            (bbox.Bottom - bbox.Top) >= bounds.Height - 24)
                        {
                            CombineRgn(squircle, squircle, baseRegion, 1);
                        }
                        DeleteObject(baseRegion);
                    }
                    CombineRgn(current, squircle, IntPtr.Zero, 5);
                    if (SetWindowRgn(w, squircle, redraw) == 0) { DeleteObject(squircle); return; }
                    if (applied != IntPtr.Zero) DeleteObject(applied);
                    SetFrameAttribute(34, unchecked((int)0xfffffffe), ref oldBorder);
                    SetFrameAttribute(33, 1, ref oldCorner);
                    applied = current; current = IntPtr.Zero; appliedSize = bounds.Size; lastDpi = dpi;
                }
                finally { if (current != IntPtr.Zero) DeleteObject(current); }
            }

            if (!inMoveSize)
            {
                if (capDpi != dpi || colorsDirty) RenderCaps(dpi, rect);
                PositionCaps(rect);
            }
        }
        finally { LeavePerMonitorDpi(prior); }
    }

    IntPtr OriginalAt(Size size)
    {
        if (original == null || originalSize.Width <= 0 || originalSize.Height <= 0) return IntPtr.Zero;
        using (var r = original.Clone())
        using (var g = Graphics.FromHwnd(IntPtr.Zero))
        using (var scale = new Matrix())
        {
            scale.Scale((float)size.Width / originalSize.Width, (float)size.Height / originalSize.Height);
            r.Transform(scale);
            return r.GetHrgn(g);
        }
    }

    void Restore()
    {
        HideCaps();
        uint pid;
        if (applied != IntPtr.Zero && GetWindowThreadProcessId(window, out pid) != 0 && pid == owner)
        {
            RestoreAttribute(34, unchecked((int)0xfffffffe), ref oldBorder);
            RestoreAttribute(33, 1, ref oldCorner);
            IntPtr current = CreateRectRgn(0, 0, 0, 0);
            bool hasCurrent = GetWindowRgn(window, current) != 0;
            bool shouldRestore = hasCurrent && (EqualRgn(current, applied) || IsZoomed(window));
            if (!shouldRestore && hasCurrent)
            {
                Rect cbox;
                if (GetRgnBox(current, out cbox) != 0 &&
                    (cbox.Right - cbox.Left) == appliedSize.Width &&
                    (cbox.Bottom - cbox.Top) == appliedSize.Height)
                {
                    shouldRestore = true;
                }
            }
            if (shouldRestore)
            {
                Size size = appliedSize;
                if (!IsIconic(window))
                {
                    Rect rect;
                    if (GetWindowRect(window, out rect) && rect.Right > rect.Left && rect.Bottom > rect.Top)
                        size = new Size(rect.Right - rect.Left, rect.Bottom - rect.Top);
                }
                IntPtr saved = IsZoomed(window) ? IntPtr.Zero : OriginalAt(size);
                if (SetWindowRgn(window, saved, true) == 0 && saved != IntPtr.Zero) DeleteObject(saved);
            }
            DeleteObject(current);
        }
        oldCorner = null; oldBorder = null;
        if (applied != IntPtr.Zero) { DeleteObject(applied); applied = IntPtr.Zero; }
        if (original != null) { original.Dispose(); original = null; }
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        settleTimer.Dispose();
        if (fgHook != IntPtr.Zero) { UnhookWinEvent(fgHook); fgHook = IntPtr.Zero; }
        if (moveHook != IntPtr.Zero) { UnhookWinEvent(moveHook); moveHook = IntPtr.Zero; }
        if (minHook != IntPtr.Zero) { UnhookWinEvent(minHook); minHook = IntPtr.Zero; }
        if (objHook != IntPtr.Zero) { UnhookWinEvent(objHook); objHook = IntPtr.Zero; }
        if (locHook != IntPtr.Zero) { UnhookWinEvent(locHook); locHook = IntPtr.Zero; }
        IntPtr prior = EnterPerMonitorDpi();
        try { Restore(); }
        finally { LeavePerMonitorDpi(prior); }
        for (int i = 0; i < 4; i++)
        {
            if (caps[i] != null) { caps[i].Dispose(); caps[i] = null; }
        }
    }
}
