// Windows GUI entry point. Runs natively in-process with zero Node.js runtime or subprocesses.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

static class Launcher
{
    internal const string MutexName = @"Local\MeloLyrics.Windows";
    internal const int LegacyPort = 59437;
    const string ExitEvent = @"Local\MeloLyrics.Windows.Exit";
    const string RestorePageEvent = @"Local\MeloLyrics.Windows.RestorePage";
    const string ActivateEvent = @"Local\MeloLyrics.Windows.Activate";

    [STAThread]
    static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        if (args.Length > 1) return 2;
        string mode = args.FirstOrDefault() ?? "";
        if (mode == "--exit") { Signal(ExitEvent); return 0; }
        if (mode == "--restore")
        {
            try { ShortcutIntegration.Restore(ShortcutIntegration.Locations.Current(), SelfPath()); return 0; }
            catch (Exception error) { return Fail(error.Message); }
        }
        if (mode != "" && mode != "--watch" && mode != "--login-open" && mode != "--restart-connect" && mode != "--watch-current") return 2;

        using (var exitRequest = new EventWaitHandle(false, EventResetMode.AutoReset, ExitEvent))
        using (var activateRequest = new EventWaitHandle(false, EventResetMode.AutoReset, ActivateEvent))
        using (var mutex = new Mutex(false, MutexName))
        {
            try
            {
                if (!mutex.WaitOne(0))
                {
                    if (mode == "" || mode == "--restart-connect") Signal(ActivateEvent);
                    return 0;
                }
            }
            catch (AbandonedMutexException) { }
            try
            {
                string root = AppDomain.CurrentDomain.BaseDirectory;
                EnsureAssetsWithProgress(root);
                var locations = ShortcutIntegration.Locations.Current();
                ShortcutIntegration.MigrateLegacy(locations);
                TrimWorkingSet();
                using (var corners = new PlayerCorners())
                using (var tray = new PlayerTray(exitRequest, activateRequest, corners, mode))
                    Application.Run(tray);
                return 0;
            }
            catch (Exception error) { return Fail(error.Message); }
            finally { mutex.ReleaseMutex(); }
        }
    }

    static void EnsureAssetsWithProgress(string root)
    {
        if (!SharedAssets.NeedsUnpack(root))
        {
            SharedAssets.Ensure(root);
            return;
        }
        Exception failure = null;
        using (var form = new Form {
            Text = "MeloLyrics Windows",
            ClientSize = new Size(360, 108),
            FormBorderStyle = FormBorderStyle.FixedDialog,
            MaximizeBox = false,
            MinimizeBox = false,
            ControlBox = false,
            StartPosition = FormStartPosition.CenterScreen,
            AutoScaleMode = AutoScaleMode.Dpi,
            Icon = LoadAppIcon()
        })
        {
            var label = new Label {
                Text = "正在首次展开并校验外部字体，请稍候…",
                Location = new Point(20, 22),
                AutoSize = true
            };
            var bar = new ProgressBar {
                Style = ProgressBarStyle.Marquee,
                MarqueeAnimationSpeed = 28,
                Location = new Point(20, 56),
                Size = new Size(320, 20)
            };
            form.Controls.AddRange(new Control[] { label, bar });
            form.Shown += (s, e) => {
                var thread = new Thread(() => {
                    try { SharedAssets.Ensure(root); }
                    catch (Exception ex) { failure = ex; }
                    finally
                    {
                        try { form.BeginInvoke(new Action(() => form.Close())); }
                        catch (InvalidOperationException) { }
                    }
                }) { IsBackground = true };
                thread.Start();
            };
            form.ShowDialog();
        }
        if (failure != null) throw failure;
    }

    internal static Icon LoadAppIcon()
    {
        try
        {
            var extracted = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            if (extracted != null) return extracted;
        }
        catch { }
        return SystemIcons.Application;
    }

    static string SelfPath() { return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "MeloLyrics.exe"); }

    internal static void StopAndRestorePage() { Signal(RestorePageEvent); }
    internal static void StopTray() { Signal(ExitEvent); }

    static void Signal(string name)
    {
        EventWaitHandle handle;
        if (EventWaitHandle.TryOpenExisting(name, out handle))
            using (handle) handle.Set();
    }

    internal static int AllocateFreePort()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        try { return ((IPEndPoint)listener.LocalEndpoint).Port; }
        finally { listener.Stop(); }
    }

    [DllImport("kernel32.dll")]
    static extern bool SetProcessWorkingSetSize(IntPtr proc, IntPtr min, IntPtr max);

    internal static void TrimWorkingSet()
    {
        try
        {
            GC.Collect(GC.MaxGeneration, GCCollectionMode.Optimized, false);
            using (var self = Process.GetCurrentProcess())
                SetProcessWorkingSetSize(self.Handle, new IntPtr(-1), new IntPtr(-1));
        }
        catch { }
    }

    sealed class PlayerTray : ApplicationContext
    {
        readonly string root = AppDomain.CurrentDomain.BaseDirectory;
        readonly string logPath;
        readonly PlayerCorners corners;
        string player;
        readonly EventWaitHandle restorePage = new EventWaitHandle(false, EventResetMode.AutoReset, RestorePageEvent);
        bool restoreOnExit;
        readonly EventWaitHandle exitRequest;
        readonly EventWaitHandle activateRequest;
        readonly System.Windows.Forms.Timer timer;
        readonly NotifyIcon tray;
        readonly Icon ownedIcon;
        readonly ContextMenuStrip menu;
        readonly ToolStripMenuItem statusItem;
        readonly ToolStripMenuItem reconnectItem;
        readonly ToolStripMenuItem startupItem;
        readonly StreamWriter log;
        readonly object logGate = new object();
        readonly DateTime watchStarted = DateTime.UtcNow;
        DateTime ownLaunch = DateTime.MinValue;
        int ownPid;
        int activePort;
        DateTime restartAt, restartDeadline, deferredUntil;
        List<Process> restarting;
        string restartPath;
        bool restartForced;
        bool restartRequested;
        int attemptedPid;
        DateTime attemptedStart;
        int consecutiveFailures;
        NativeWorker worker;
        bool userRequested;
        bool disposed;
        string lastCandidates;

        public PlayerTray(EventWaitHandle exitRequest, EventWaitHandle activateRequest, PlayerCorners corners, string mode)
        {
            this.exitRequest = exitRequest;
            this.activateRequest = activateRequest;
            this.corners = corners;
            logPath = OpenLogPath(root);
            log = new StreamWriter(logPath, false, new UTF8Encoding(false)) { AutoFlush = true };
            WriteLog("MeloLyrics " + ResourceArchive.Version + " 原生监听已启动，等待网易云。");

            statusItem = new ToolStripMenuItem(FormatStatus("等待网易云启动")) { Enabled = false };
            reconnectItem = new ToolStripMenuItem("重开网易云以接入", null, (s, e) => SafeReconnect()) { Visible = false };
            startupItem = new ToolStripMenuItem("登录 Windows 后自动启动监听", null, (s, e) => ToggleStartup());

            menu = new ContextMenuStrip();
            menu.Items.Add(statusItem);
            menu.Items.Add("打开网易云音乐", null, (s, e) => SafeOpen());
            menu.Items.Add(reconnectItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(startupItem);
            menu.Items.Add("查看日志", null, (s, e) => OpenPath(logPath));
            menu.Items.Add("打开程序目录", null, (s, e) => OpenPath(root));
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出 MeloLyrics", null, (s, e) => { restoreOnExit = true; ExitThread(); });
            menu.Opening += (s, e) => {
                startupItem.Checked = ShortcutIntegration.IsStartupEnabled(ShortcutIntegration.Locations.Current(), SelfPath());
            };

            ownedIcon = LoadAppIcon();
            tray = new NotifyIcon {
                Icon = ownedIcon,
                Text = "MeloLyrics Windows",
                ContextMenuStrip = menu,
                Visible = true
            };
            tray.DoubleClick += (s, e) => SafeOpen();

            SystemEvents.SessionEnding += OnSessionEnding;

            timer = new System.Windows.Forms.Timer { Interval = 1500 };
            timer.Tick += (s, e) => Check();
            this.corners.PlayerWindowAppeared += () => {
                if (disposed || worker != null || restarting != null) return;
                SetInterval(80);
            };
            timer.Start();

            if (mode == "--restart-connect")
            {
                bool elevated;
                var active = ActivePlayers(out elevated);
                try { if (active.Count > 0) Restart(active, true); else SafeOpen(); }
                finally { active.ForEach(process => process.Dispose()); }
            }
        }

        static string FormatStatus(string detail)
        {
            return "MeloLyrics " + ResourceArchive.Version + " · " + detail;
        }

        static string OpenLogPath(string root)
        {
            string primary = Path.Combine(root, "MeloLyrics.log");
            if (TryRotateLog(primary)) return primary;
            string fallbackDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MeloLyrics-Windows");
            Directory.CreateDirectory(fallbackDir);
            string fallback = Path.Combine(fallbackDir, "MeloLyrics.log");
            TryRotateLog(fallback);
            return fallback;
        }

        static bool TryRotateLog(string path)
        {
            try
            {
                if (File.Exists(path) && new FileInfo(path).Length > 0)
                {
                    string prev = Path.Combine(Path.GetDirectoryName(path), "MeloLyrics.prev.log");
                    if (File.Exists(prev)) File.Delete(prev);
                    File.Move(path, prev);
                }
                using (File.Open(path, FileMode.Create, FileAccess.Write, FileShare.Read)) { }
                return true;
            }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
        }

        void WriteLog(string message)
        {
            lock (logGate)
            {
                if (!disposed) log.WriteLine(DateTime.Now.ToString("s") + " " + message);
            }
        }

        void OnSessionEnding(object sender, SessionEndingEventArgs e)
        {
            restoreOnExit = false;
            ExitThread();
        }

        void OpenPath(string target)
        {
            try { Process.Start(new ProcessStartInfo(target) { UseShellExecute = true }); }
            catch (Exception error) { Notify(error.Message); }
        }

        void ToggleStartup()
        {
            try
            {
                var locations = ShortcutIntegration.Locations.Current();
                bool currentlyEnabled = ShortcutIntegration.IsStartupEnabled(locations, SelfPath());
                Notify(ShortcutIntegration.Startup(!currentlyEnabled, locations, SelfPath()));
            }
            catch (Exception error) { Notify(error.Message); }
        }

        void SafeOpen()
        {
            try { OpenPlayer(); }
            catch (Exception error) { Notify(error.Message); }
        }

        void SafeReconnect()
        {
            try
            {
                bool elevated;
                var active = ActivePlayers(out elevated);
                try
                {
                    if (active.Count == 0)
                    {
                        if (elevated) Notify("网易云正以管理员权限运行，请以普通权限重开网易云。");
                        else OpenPlayer();
                        return;
                    }
                    Restart(active, true);
                }
                finally { active.ForEach(p => p.Dispose()); }
            }
            catch (Exception error) { Notify(error.Message); }
        }

        void HandleActivate()
        {
            bool elevated;
            var active = ActivePlayers(out elevated);
            try
            {
                if (active.Count > 0)
                {
                    FocusPlayer(active);
                    Notify("MeloLyrics 已在后台托盘运行。");
                }
                else if (elevated)
                {
                    Notify("网易云正以管理员权限运行，请以普通权限重开网易云。");
                }
                else
                {
                    SafeOpen();
                }
            }
            finally { active.ForEach(p => p.Dispose()); }
        }

        void OpenPlayer()
        {
            bool elevated;
            var active = ActivePlayers(out elevated);
            try
            {
                if (restarting != null) return;
                if (worker != null && worker.IsRunning) { FocusPlayer(active); return; }
                if (worker != null) FinishWorker();
                if (active.Count == 0)
                {
                    if (elevated) { Notify("网易云正以管理员权限运行，请以普通权限重开网易云。"); return; }
                    StartWorker(null, AllocateFreePort(), true);
                    return;
                }
                FocusPlayer(active);
                int existingPort = FindExistingDebugPort(active, activePort);
                if (existingPort > 0) StartWorker(active.Select(p => p.Id).OrderBy(id => id).ToArray(), existingPort, true);
                else Restart(active, true);
            }
            finally { active.ForEach(p => p.Dispose()); }
        }

        void SetInterval(int ms)
        {
            if (timer.Interval != ms) timer.Interval = ms;
        }

        void Check()
        {
            if (restorePage.WaitOne(0)) { restoreOnExit = true; ExitThread(); return; }
            if (exitRequest.WaitOne(0)) { ExitThread(); return; }
            if (activateRequest.WaitOne(0)) { HandleActivate(); }
            try
            {
                if (restarting != null)
                {
                    SetInterval(100);
                    ContinueRestart();
                    return;
                }
                if (worker != null)
                {
                    if (worker.IsRunning)
                    {
                        if (worker.PlayerPid > 0 && ownPid == 0) ownPid = worker.PlayerPid;
                        reconnectItem.Visible = false;
                        if (worker.Attached)
                        {
                            consecutiveFailures = 0;
                            statusItem.Text = FormatStatus("已连接 · 127.0.0.1:" + activePort);
                            corners.SyncIfNeeded();
                            SetInterval(3000);
                        }
                        else
                        {
                            statusItem.Text = FormatStatus("正在接入网易云");
                            SetInterval(500);
                        }
                        return;
                    }
                    FinishWorker();
                }

                SetInterval(1500);
                bool elevated;
                var active = ActivePlayers(out elevated);
                try
                {
                    if (active.Count == 0)
                    {
                        lastCandidates = null;
                        consecutiveFailures = 0;
                        reconnectItem.Visible = false;
                        statusItem.Text = FormatStatus(elevated ? "网易云以管理员运行，请普通权限重开" : "等待网易云启动");
                        return;
                    }
                    int existingPort = FindExistingDebugPort(active, activePort);
                    if (existingPort > 0)
                    {
                        reconnectItem.Visible = false;
                        statusItem.Text = FormatStatus("发现网易云本机端口");
                        var pids = active.Select(p => p.Id).OrderBy(id => id).ToArray();
                        var ids = String.Join(",", pids);
                        if (ids != lastCandidates || DateTime.UtcNow >= deferredUntil)
                            StartWorker(pids, existingPort, false);
                        return;
                    }

                    Process oldest = null;
                    DateTime launched = DateTime.MaxValue;
                    foreach (var p in active)
                    {
                        try
                        {
                            var t = p.StartTime.ToUniversalTime();
                            if (t < launched) { launched = t; oldest = p; }
                        }
                        catch (InvalidOperationException) { }
                        catch (System.ComponentModel.Win32Exception) { }
                    }
                    if (oldest == null) return;

                    if (launched < watchStarted)
                    {
                        reconnectItem.Visible = true;
                        statusItem.Text = FormatStatus("网易云已在运行（点击重开接入）");
                        return;
                    }

                    reconnectItem.Visible = true;
                    statusItem.Text = FormatStatus("等待网易云本机端口");
                    var age = DateTime.UtcNow - launched;
                    if (age.TotalSeconds < 0.35) { SetInterval(120); return; }
                    if (DateTime.UtcNow >= deferredUntil &&
                        !(oldest.Id == ownPid && Math.Abs((launched - ownLaunch).TotalSeconds) < 10) &&
                        (attemptedPid != oldest.Id || attemptedStart != launched))
                    {
                        Restart(active, false, age.TotalSeconds < 3.0);
                    }
                }
                finally { active.ForEach(p => p.Dispose()); }
            }
            catch (Exception error) { WriteLog(error.Message); }
        }

        void Restart(List<Process> active, bool requested, bool fastColdStart = false)
        {
            if (restarting != null) return;
            int existingPort = FindExistingDebugPort(active, activePort);
            if (existingPort > 0)
            {
                StartWorker(active.Select(p => p.Id).OrderBy(id => id).ToArray(), existingPort, requested);
                return;
            }
            Process first = null;
            DateTime firstStart = DateTime.MaxValue;
            foreach (var p in active)
            {
                try
                {
                    var t = p.StartTime.ToUniversalTime();
                    if (t < firstStart) { firstStart = t; first = p; }
                }
                catch (InvalidOperationException) { }
                catch (System.ComponentModel.Win32Exception) { }
            }
            if (first == null) return;
            restartPath = first.MainModule.FileName;
            attemptedPid = first.Id;
            attemptedStart = firstStart;
            restartRequested = requested;
            var candidates = new List<Process>();
            foreach (var candidate in active)
            {
                Process owned = null;
                try
                {
                    if (!String.Equals(candidate.MainModule.FileName, restartPath, StringComparison.OrdinalIgnoreCase)) continue;
                    owned = Process.GetProcessById(candidate.Id);
                    if (owned.StartTime.ToUniversalTime() == candidate.StartTime.ToUniversalTime()) { candidates.Add(owned); owned = null; }
                }
                catch (ArgumentException) { }
                catch (InvalidOperationException) { }
                catch (System.ComponentModel.Win32Exception) { }
                finally { if (owned != null) owned.Dispose(); }
            }
            if (candidates.Count == 0) return;
            restarting = candidates;
            restartForced = false;
            restartAt = DateTime.UtcNow.AddMilliseconds(fastColdStart ? 550 : 2000);
            restartDeadline = restartAt.AddSeconds(4);
            SetInterval(100);
            reconnectItem.Visible = false;
            statusItem.Text = FormatStatus("正在重开网易云以接入");
            WriteLog("正在重开已验证的网易云客户端（" + PlayerVersionText(restartPath) + "）。");
            foreach (var candidate in restarting)
                CloseWindow(candidate);
        }

        static void CloseWindow(Process process)
        {
            try { if (!process.HasExited) process.CloseMainWindow(); }
            catch (InvalidOperationException) { }
            catch (System.ComponentModel.Win32Exception) { }
        }

        void ContinueRestart()
        {
            if (restarting.All(process => process.HasExited))
            {
                bool elevated;
                var active = ActivePlayers(out elevated);
                try
                {
                    if (active.Count == 0)
                    {
                        bool req = restartRequested;
                        EndRestart();
                        player = restartPath;
                        StartWorker(null, AllocateFreePort(), req);
                        return;
                    }
                    int existingPort = FindExistingDebugPort(active, activePort);
                    if (existingPort > 0)
                    {
                        bool req = restartRequested;
                        EndRestart();
                        StartWorker(active.Select(p => p.Id).OrderBy(id => id).ToArray(), existingPort, req);
                        return;
                    }
                }
                finally { active.ForEach(process => process.Dispose()); }
            }
            if (!restartForced && DateTime.UtcNow >= restartAt)
            {
                restartForced = true;
                foreach (var process in restarting)
                {
                    try { if (!process.HasExited) process.Kill(); }
                    catch (InvalidOperationException) { }
                    catch (System.ComponentModel.Win32Exception error) { WriteLog(error.Message); }
                }
            }
            if (DateTime.UtcNow >= restartDeadline)
            {
                bool req = restartRequested;
                EndRestart();
                deferredUntil = DateTime.UtcNow.AddSeconds(30);
                if (req) Notify("网易云仍在运行。请从托盘退出后再打开。");
                else WriteLog("网易云未能退出，已延后重试。");
            }
        }

        void EndRestart()
        {
            if (restarting == null) return;
            restarting.ForEach(process => process.Dispose());
            restarting = null;
        }

        static void FocusPlayer(List<Process> players)
        {
            var window = players.Select(p => p.MainWindowHandle).FirstOrDefault(handle => handle != IntPtr.Zero);
            if (window == IntPtr.Zero) return;
            ShowWindowAsync(window, IsIconic(window) ? 9 : 5);
            SetForegroundWindow(window);
        }

        void StartWorker(int[] existingPids, int port, bool requested)
        {
            bool fresh = existingPids == null || existingPids.Length == 0;
            if (fresh)
            {
                ownLaunch = DateTime.UtcNow;
                ownPid = 0;
                if (!IsSignedNetEase(player)) player = FindPlayer();
                WriteLog("启动网易云：" + player + "（版本 " + PlayerVersionText(player) + "），动态端口 127.0.0.1:" + port + "。");
            }
            else
            {
                WriteLog("接入已运行的网易云（PID " + String.Join(",", existingPids) + "），端口 127.0.0.1:" + port + "。");
            }
            activePort = port;
            userRequested = requested;
            lastCandidates = fresh ? "" : String.Join(",", existingPids);
            worker = new NativeWorker(root, player, port, existingPids, WriteLog, (tl, tr, bl, br) => corners.SetCornerColors(tl, tr, bl, br));
            reconnectItem.Visible = false;
            statusItem.Text = FormatStatus("正在接入网易云");
            SetInterval(500);
        }

        void FinishWorker()
        {
            bool failed = worker.Failed;
            string msg = worker.ErrorMessage;
            worker.Dispose();
            worker = null;
            if (failed)
            {
                consecutiveFailures = Math.Min(consecutiveFailures + 1, 6);
                int backoff = new[] { 2, 5, 15, 30, 60, 60, 60 }[consecutiveFailures];
                deferredUntil = DateTime.UtcNow.AddSeconds(backoff);
                if (userRequested) Notify(msg ?? "未能接入网易云，请查看 MeloLyrics.log。");
            }
            else
            {
                consecutiveFailures = 0;
                deferredUntil = DateTime.UtcNow.AddSeconds(2);
                WriteLog("网易云已退出，托盘继续监听。");
            }
            TrimWorkingSet();
        }

        void Notify(string message)
        {
            WriteLog(message);
            tray.ShowBalloonTip(4500, "MeloLyrics Windows", message, ToolTipIcon.Info);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && !disposed)
            {
                SystemEvents.SessionEnding -= OnSessionEnding;
                timer.Dispose();
                EndRestart();
                tray.Visible = false;
                tray.Dispose();
                if (ownedIcon != null && ownedIcon != SystemIcons.Application) ownedIcon.Dispose();
                restorePage.Dispose();
                menu.Dispose();
                if (worker != null)
                {
                    worker.Stop(restoreOnExit);
                    worker.Dispose();
                    worker = null;
                }
                lock (logGate)
                {
                    disposed = true;
                    log.Dispose();
                }
            }
            base.Dispose(disposing);
        }
    }

    // ============ Loopback TCP Listener Inspection (IP Helper API, zero subprocesses) ============
    [StructLayout(LayoutKind.Sequential)]
    struct MibTcpRowOwnerPid
    {
        public uint State;
        public uint LocalAddr;
        public uint LocalPort;
        public uint RemoteAddr;
        public uint RemotePort;
        public uint OwningPid;
    }

    [DllImport("iphlpapi.dll", SetLastError = true)]
    static extern uint GetExtendedTcpTable(IntPtr table, ref int size, bool order, int ipVersion, int tableClass, uint reserved);

    static List<Tuple<int, int>> AllLoopbackListeners()
    {
        var result = new List<Tuple<int, int>>();
        int size = 0;
        const int AF_INET = 2;
        const int TCP_TABLE_OWNER_PID_LISTENER = 3;
        GetExtendedTcpTable(IntPtr.Zero, ref size, false, AF_INET, TCP_TABLE_OWNER_PID_LISTENER, 0);
        if (size <= 4) return result;
        IntPtr buffer = Marshal.AllocHGlobal(size);
        try
        {
            if (GetExtendedTcpTable(buffer, ref size, false, AF_INET, TCP_TABLE_OWNER_PID_LISTENER, 0) != 0) return result;
            int count = Marshal.ReadInt32(buffer);
            int rowSize = Marshal.SizeOf(typeof(MibTcpRowOwnerPid));
            IntPtr cursor = IntPtr.Add(buffer, 4);
            for (int i = 0; i < count; i++)
            {
                var row = (MibTcpRowOwnerPid)Marshal.PtrToStructure(cursor, typeof(MibTcpRowOwnerPid));
                cursor = IntPtr.Add(cursor, rowSize);
                if (row.LocalAddr != 0x0100007Fu) continue;
                int port = (int)(((row.LocalPort & 0xFFu) << 8) | ((row.LocalPort >> 8) & 0xFFu));
                if (port >= 1024 && port <= 65535) result.Add(Tuple.Create(port, (int)row.OwningPid));
            }
        }
        finally { Marshal.FreeHGlobal(buffer); }
        return result;
    }

    internal static int FindOwnerPidForLoopbackPort(int port, IEnumerable<int> expectedPids)
    {
        var expected = new HashSet<int>(expectedPids);
        var matches = AllLoopbackListeners().Where(entry => entry.Item1 == port).ToList();
        if (matches.Count != 1) return 0;
        return expected.Contains(matches[0].Item2) ? matches[0].Item2 : 0;
    }

    static bool IsDevToolsPort(int port)
    {
        try
        {
            var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/json/version");
            req.Proxy = null;
            req.Timeout = 400;
            req.ReadWriteTimeout = 400;
            req.KeepAlive = false;
            req.AllowAutoRedirect = false;
            using (var res = (HttpWebResponse)req.GetResponse())
            {
                if (res.StatusCode != HttpStatusCode.OK) return false;
                using (var reader = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
                {
                    string body = reader.ReadToEnd();
                    return body.Contains("Browser") || body.Contains("webSocketDebuggerUrl");
                }
            }
        }
        catch { return false; }
    }

    static int FindExistingDebugPort(List<Process> active, int preferredPort)
    {
        var pids = new HashSet<int>(active.Select(p => p.Id));
        var candidates = AllLoopbackListeners().Where(e => pids.Contains(e.Item2)).Select(e => e.Item1).Distinct().ToList();
        if (candidates.Count == 0) return 0;
        if (preferredPort > 0 && candidates.Contains(preferredPort) && IsDevToolsPort(preferredPort)) return preferredPort;
        if (candidates.Contains(LegacyPort) && IsDevToolsPort(LegacyPort)) return LegacyPort;
        foreach (int port in candidates)
            if (port != preferredPort && port != LegacyPort && IsDevToolsPort(port)) return port;
        return 0;
    }

    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);

    static Version PlayerVersion(string file)
    {
        var version = FileVersionInfo.GetVersionInfo(file);
        return new Version(version.FileMajorPart, version.FileMinorPart, version.FileBuildPart, version.FilePrivatePart);
    }

    static string PlayerVersionText(string file)
    {
        try { return PlayerVersion(file).ToString(); }
        catch { return "未知"; }
    }

    static List<Process> ActivePlayers(out bool elevatedFound)
    {
        elevatedFound = false;
        var found = new List<Process>();
        int session;
        using (var self = Process.GetCurrentProcess()) session = self.SessionId;
        foreach (var process in Process.GetProcessesByName("cloudmusic"))
        {
            try
            {
                if (process.SessionId != session) { process.Dispose(); continue; }
                string path = process.MainModule.FileName;
                if (IsSignedNetEase(path))
                {
                    found.Add(process);
                    continue;
                }
            }
            catch (System.ComponentModel.Win32Exception) { elevatedFound = true; }
            catch (InvalidOperationException) { }
            process.Dispose();
        }
        return found;
    }

    static readonly Dictionary<string, Tuple<long, DateTime, bool>> Signatures =
        new Dictionary<string, Tuple<long, DateTime, bool>>(StringComparer.OrdinalIgnoreCase);

    internal static bool IsSignedNetEase(string path)
    {
        if (String.IsNullOrEmpty(path) || !Path.IsPathRooted(path) ||
            !String.Equals(Path.GetFileName(path), "cloudmusic.exe", StringComparison.OrdinalIgnoreCase)) return false;
        var file = new FileInfo(path);
        if (!file.Exists) return false;
        Tuple<long, DateTime, bool> previous;
        lock (Signatures)
        {
            if (Signatures.TryGetValue(file.FullName, out previous) &&
                previous.Item1 == file.Length && previous.Item2 == file.LastWriteTimeUtc) return previous.Item3;
        }
        bool result = HasNetEaseSignature(file.FullName);
        lock (Signatures)
            Signatures[file.FullName] = Tuple.Create(file.Length, file.LastWriteTimeUtc, result);
        return result;
    }

    internal static string FindPlayer()
    {
        bool elevated;
        var active = ActivePlayers(out elevated);
        try
        {
            var current = active.OrderBy(process => process.StartTime).FirstOrDefault();
            if (current != null) return current.MainModule.FileName;
        }
        finally { active.ForEach(process => process.Dispose()); }

        var candidates = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine })
        foreach (var view in new[] { RegistryView.Registry32, RegistryView.Registry64 })
        {
            using (var baseKey = RegistryKey.OpenBaseKey(hive, view))
            {
                foreach (var key in new[] { @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall", @"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall" })
                using (var uninstall = baseKey.OpenSubKey(key))
                {
                    if (uninstall == null) continue;
                    foreach (var name in uninstall.GetSubKeyNames())
                    using (var entry = uninstall.OpenSubKey(name))
                    {
                        if (entry == null) continue;
                        var label = entry.GetValue("DisplayName") as string ?? "";
                        if (!label.Contains("网易云音乐") && !label.StartsWith("NetEase Cloud Music", StringComparison.OrdinalIgnoreCase)) continue;
                        var icon = (entry.GetValue("DisplayIcon") as string ?? "").Trim();
                        var exeEnd = icon.LastIndexOf(".exe", StringComparison.OrdinalIgnoreCase);
                        if (exeEnd >= 0) AddPlayer(candidates, icon.Substring(0, exeEnd + 4).Trim('"'));
                        var location = entry.GetValue("InstallLocation") as string;
                        if (!String.IsNullOrWhiteSpace(location)) AddPlayer(candidates, Path.Combine(location.Trim('"'), "cloudmusic.exe"));
                    }
                }
                using (var appPath = baseKey.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\cloudmusic.exe"))
                {
                    var val = appPath == null ? null : appPath.GetValue("") as string;
                    if (!String.IsNullOrWhiteSpace(val)) AddPlayer(candidates, val.Trim('"'));
                }
                using (var netease = baseKey.OpenSubKey(@"SOFTWARE\NetEase\CloudMusic"))
                {
                    var dir = netease == null ? null : (netease.GetValue("install_dir") as string ?? netease.GetValue("InstallPath") as string);
                    if (!String.IsNullOrWhiteSpace(dir)) AddPlayer(candidates, Path.Combine(dir.Trim('"'), "cloudmusic.exe"));
                }
            }
        }
        foreach (var folder in new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86,
                                       Environment.SpecialFolder.LocalApplicationData })
            AddPlayer(candidates, Path.Combine(Environment.GetFolderPath(folder), "NetEase", "CloudMusic", "cloudmusic.exe"));
        foreach (var drive in DriveInfo.GetDrives().Where(drive => drive.DriveType == DriveType.Fixed && drive.IsReady))
        foreach (var folder in new[] { "Program Files", "Program Files (x86)" })
            AddPlayer(candidates, Path.Combine(drive.RootDirectory.FullName, folder, "NetEase", "CloudMusic", "cloudmusic.exe"));
        string selected = SelectInstalledPlayer(candidates);
        if (selected != null) return selected;
        throw new InvalidOperationException("找不到具有有效网易签名的 Windows 网易云音乐。请安装官方桌面版。");
    }

    internal static string SelectInstalledPlayer(IEnumerable<string> candidates)
    {
        return candidates.Where(IsSignedNetEase).OrderByDescending(PlayerVersion)
            .ThenBy(candidate => candidate, StringComparer.OrdinalIgnoreCase).FirstOrDefault();
    }

    static void AddPlayer(HashSet<string> candidates, string path)
    {
        if (String.IsNullOrWhiteSpace(path)) return;
        path = Environment.ExpandEnvironmentVariables(path);
        if (Path.IsPathRooted(path) && Path.GetFileName(path).Equals("cloudmusic.exe", StringComparison.OrdinalIgnoreCase) &&
            File.Exists(path)) candidates.Add(Path.GetFullPath(path));
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WinTrustFile
    {
        public uint Size;
        [MarshalAs(UnmanagedType.LPWStr)] public string Path;
        public IntPtr Handle, KnownSubject;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct WinTrustData
    {
        public uint Size;
        public IntPtr PolicyCallback, SipClient;
        public uint UiChoice, RevocationChecks, UnionChoice;
        public IntPtr File;
        public uint StateAction;
        public IntPtr StateData, UrlReference;
        public uint ProviderFlags, UiContext;
        public IntPtr SignatureSettings;
    }

    [DllImport("wintrust.dll", ExactSpelling = true)]
    static extern int WinVerifyTrust(IntPtr window, ref Guid action, ref WinTrustData data);

    static bool HasNetEaseSignature(string path)
    {
        var action = new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE"); // WINTRUST_ACTION_GENERIC_VERIFY_V2
        var file = new WinTrustFile { Size = (uint)Marshal.SizeOf(typeof(WinTrustFile)), Path = path };
        IntPtr filePointer = Marshal.AllocHGlobal((int)file.Size);
        Marshal.StructureToPtr(file, filePointer, false);
        var data = new WinTrustData {
            Size = (uint)Marshal.SizeOf(typeof(WinTrustData)),
            UiChoice = 2, // WTD_UI_NONE
            UnionChoice = 1, // WTD_CHOICE_FILE
            File = filePointer,
            StateAction = 1, // WTD_STATEACTION_VERIFY
            ProviderFlags = 0x1000 // WTD_CACHE_ONLY_URL_RETRIEVAL
        };
        try
        {
            if (WinVerifyTrust(new IntPtr(-1), ref action, ref data) != 0) return false;
            using (var cert = new X509Certificate2(X509Certificate.CreateFromSignedFile(path)))
            {
                string simple = cert.GetNameInfo(X509NameType.SimpleName, false) ?? "";
                return simple.IndexOf("NetEase", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    simple.Contains("网易");
            }
        }
        catch (CryptographicException) { return false; }
        finally
        {
            data.StateAction = 2; // WTD_STATEACTION_CLOSE
            WinVerifyTrust(new IntPtr(-1), ref action, ref data);
            Marshal.DestroyStructure(filePointer, typeof(WinTrustFile));
            Marshal.FreeHGlobal(filePointer);
        }
    }

    static int Fail(string message)
    {
        try
        {
            File.AppendAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "MeloLyrics.log"),
                DateTime.Now.ToString("s") + " " + message + Environment.NewLine, new UTF8Encoding(false));
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        MessageBox.Show(message, "MeloLyrics Windows", MessageBoxButtons.OK, MessageBoxIcon.Information);
        return 1;
    }

    internal static string Quote(string value)
    {
        if (value == null) return "\"\"";
        var sb = new StringBuilder("\"");
        int backslashes = 0;
        foreach (char c in value)
        {
            if (c == '\\') { backslashes++; continue; }
            if (c == '"')
            {
                sb.Append('\\', backslashes * 2 + 1);
                sb.Append('"');
            }
            else
            {
                if (backslashes > 0) sb.Append('\\', backslashes);
                sb.Append(c);
            }
            backslashes = 0;
        }
        if (backslashes > 0) sb.Append('\\', backslashes * 2);
        sb.Append('"');
        return sb.ToString();
    }
}
