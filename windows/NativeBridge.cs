// Zero-Node native CDP bridge and loopback font server.
// Runs completely in-process inside MeloLyrics.exe: 0 node.exe processes, 0 netstat.exe spawns,
// 0% idle CPU, minimal memory footprint, and immune to system HTTP/SOCKS proxies.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

sealed class LoopbackFontServer : IDisposable
{
    sealed class FontCandidate
    {
        public string Family, Weight, RouteName;
        public string[] FileNames;
        public string Wildcard;
        public bool IsApple;
    }

    static readonly FontCandidate[] AppleCandidates = {
        new FontCandidate {
            Family = "SF Pro", Weight = "1 1000", RouteName = "SF-Pro.ttf", IsApple = true,
            FileNames = new[] { "SF-Pro.ttf" }, Wildcard = "SF-Pro*.ttf"
        },
        new FontCandidate {
            Family = "PingFang SC", Weight = "400", RouteName = "PingFangSC-Regular.ttf", IsApple = true,
            FileNames = new[] { "PingFangSC-Regular.ttf", "PingFang Regular.ttf" }
        },
        new FontCandidate {
            Family = "PingFang SC", Weight = "500 600", RouteName = "PingFangSC-Medium.ttf", IsApple = true,
            FileNames = new[] { "PingFangSC-Medium.ttf", "PingFang Medium.ttf" }
        },
        new FontCandidate {
            Family = "PingFang SC", Weight = "700", RouteName = "PingFangSC-Bold.ttf", IsApple = true,
            FileNames = new[] { "PingFangSC-Bold.ttf", "PingFang Bold.ttf" }
        }
    };

    static readonly FontCandidate[] OpenCandidates = {
        new FontCandidate {
            Family = "Inter", Weight = "100 900", RouteName = "Inter-Variable.ttf", IsApple = false,
            FileNames = new[] { "Inter-Variable.ttf", "InterVariable.ttf", "Inter[opsz,wght].ttf" }
        },
        new FontCandidate {
            Family = "Source Han Sans SC", Weight = "250 900", RouteName = "SourceHanSansCN-VF.ttf", IsApple = false,
            FileNames = new[] { "SourceHanSansCN-VF.ttf", "SourceHanSansSC-VF.ttf", "NotoSansSC-VF.ttf" }
        }
    };

    readonly Dictionary<string, string> routes = new Dictionary<string, string>(StringComparer.Ordinal);
    readonly CancellationTokenSource cts = new CancellationTokenSource();
    readonly Action<string> log;
    readonly Action<Color, Color, Color, Color> onCorners;
    readonly string cornersPath;
    TcpListener listener;
    bool disposed;

    public string FacesJson { get; private set; }
    public string BaseUrl { get; private set; }

    public LoopbackFontServer(string appRoot, Action<string> log, Action<Color, Color, Color, Color> onCorners = null)
    {
        this.log = log;
        this.onCorners = onCorners;
        string token = GenerateToken();
        cornersPath = "/" + token + "/corners";
        var searchDirs = BuildFontSearchDirs(appRoot);
        var available = new List<FontCandidate>();
        bool hasAppleLatin = false, hasAppleCjk = false;

        foreach (var item in AppleCandidates)
        {
            string file = ResolveFontFile(searchDirs, item);
            if (file == null) continue;
            available.Add(item);
            routes["/" + token + "/" + item.RouteName] = file;
            if (item.Family == "SF Pro") hasAppleLatin = true;
            if (item.Family == "PingFang SC") hasAppleCjk = true;
        }
        foreach (var item in OpenCandidates)
        {
            string file = ResolveFontFile(searchDirs, item);
            if (file == null) continue;
            available.Add(item);
            routes["/" + token + "/" + item.RouteName] = file;
        }

        if (hasAppleLatin && hasAppleCjk)
            log("字体引擎：检测到本机 Apple 字体（SF Pro + PingFang SC），已优先启用。");
        else if (hasAppleLatin || hasAppleCjk)
            log("字体引擎：检测到部分 Apple 字体，缺失字族自动回退至 Inter / 思源黑体。");
        else
            log("字体引擎：未检测到本机 Apple TTF，优先匹配系统 Apple 字体并自动回退至开源字体（Inter + 思源黑体）。");

        listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start(16);
        int port = ((IPEndPoint)listener.LocalEndpoint).Port;
        BaseUrl = "http://127.0.0.1:" + port + "/" + token + "/";
        if (available.Count == 0)
        {
            FacesJson = "[]";
        }
        else
        {
            var serializer = new JavaScriptSerializer();
            var faces = available.Select(f => new[] { f.Family, f.Weight, BaseUrl + f.RouteName }).ToArray();
            FacesJson = serializer.Serialize(faces);
        }
        Task.Run(() => AcceptLoopAsync(cts.Token));
    }

    static string GenerateToken()
    {
        var bytes = new byte[24];
        using (var rng = new RNGCryptoServiceProvider()) rng.GetBytes(bytes);
        return BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
    }

    static List<string> BuildFontSearchDirs(string appRoot)
    {
        var dirs = new List<string>();
        string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        // Priority: 1. MeloLyrics user font pack dir, 2. App bundled windows/fonts,
        // 3. Windows per-user Fonts dir, 4. Windows system Fonts dir.
        if (!String.IsNullOrEmpty(localApp))
            dirs.Add(Path.Combine(localApp, "MeloLyrics-Windows", "fonts"));
        if (!String.IsNullOrEmpty(appRoot))
            dirs.Add(Path.Combine(appRoot, "windows", "fonts"));
        if (!String.IsNullOrEmpty(localApp))
            dirs.Add(Path.Combine(localApp, "Microsoft", "Windows", "Fonts"));
        string winDir = Environment.GetFolderPath(Environment.SpecialFolder.Fonts);
        if (!String.IsNullOrEmpty(winDir)) dirs.Add(winDir);
        return dirs;
    }

    static string ResolveFontFile(List<string> dirs, FontCandidate item)
    {
        foreach (string dir in dirs)
        {
            if (String.IsNullOrEmpty(dir) || !Directory.Exists(dir)) continue;
            foreach (string name in item.FileNames)
            {
                string full = Path.Combine(dir, name);
                if (File.Exists(full)) return full;
            }
            if (!String.IsNullOrEmpty(item.Wildcard))
            {
                try
                {
                    foreach (string full in Directory.EnumerateFiles(dir, item.Wildcard))
                    {
                        string fn = Path.GetFileName(full);
                        if (fn.IndexOf("Italic", StringComparison.OrdinalIgnoreCase) >= 0 ||
                            fn.IndexOf("Rounded", StringComparison.OrdinalIgnoreCase) >= 0 ||
                            fn.IndexOf("Mono", StringComparison.OrdinalIgnoreCase) >= 0)
                            continue;
                        return full;
                    }
                }
                catch { }
            }
        }
        return null;
    }

    async Task AcceptLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            TcpClient client;
            try { client = await listener.AcceptTcpClientAsync().ConfigureAwait(false); }
            catch { break; }
            var unused = Task.Run(() => HandleClientAsync(client, ct));
        }
    }

    async Task HandleClientAsync(TcpClient client, CancellationToken ct)
    {
        using (client)
        {
            client.NoDelay = true;
            client.ReceiveTimeout = 3000;
            client.SendTimeout = 10000;
            try
            {
                using (var stream = client.GetStream())
                {
                    var reqBuf = new byte[4096];
                    int total = 0;
                    while (total < reqBuf.Length)
                    {
                        int n = await stream.ReadAsync(reqBuf, total, reqBuf.Length - total, ct).ConfigureAwait(false);
                        if (n <= 0) return;
                        total += n;
                        string text = Encoding.ASCII.GetString(reqBuf, 0, total);
                        if (text.IndexOf("\r\n\r\n", StringComparison.Ordinal) >= 0) break;
                    }
                    string headerText = Encoding.ASCII.GetString(reqBuf, 0, total);
                    int lineEnd = headerText.IndexOf("\r\n", StringComparison.Ordinal);
                    if (lineEnd <= 0) return;
                    string[] parts = headerText.Substring(0, lineEnd).Split(' ');
                    if (parts.Length < 2) return;
                    string method = parts[0];
                    string url = parts[1];
                    if (method == "GET" && url.StartsWith(cornersPath + "?c=", StringComparison.Ordinal))
                    {
                        TryDispatchCorners(url.Substring(cornersPath.Length + 3));
                        byte[] ok = Encoding.ASCII.GetBytes(
                            "HTTP/1.1 204 No Content\r\n" +
                            "Access-Control-Allow-Origin: *\r\n" +
                            "Cache-Control: no-store\r\n" +
                            "Connection: close\r\n\r\n");
                        await stream.WriteAsync(ok, 0, ok.Length, ct).ConfigureAwait(false);
                        await stream.FlushAsync(ct).ConfigureAwait(false);
                        return;
                    }
                    string filePath;
                    if ((method != "GET" && method != "HEAD") || !routes.TryGetValue(url, out filePath) || !File.Exists(filePath))
                    {
                        byte[] notFound = Encoding.ASCII.GetBytes("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                        await stream.WriteAsync(notFound, 0, notFound.Length, ct).ConfigureAwait(false);
                        return;
                    }
                    var info = new FileInfo(filePath);
                    string responseHeaders =
                        "HTTP/1.1 200 OK\r\n" +
                        "Content-Type: font/ttf\r\n" +
                        "Content-Length: " + info.Length + "\r\n" +
                        "Access-Control-Allow-Origin: *\r\n" +
                        "Cross-Origin-Resource-Policy: cross-origin\r\n" +
                        "Cache-Control: private, max-age=31536000, immutable\r\n" +
                        "Connection: close\r\n\r\n";
                    byte[] hBytes = Encoding.ASCII.GetBytes(responseHeaders);
                    await stream.WriteAsync(hBytes, 0, hBytes.Length, ct).ConfigureAwait(false);
                    if (method == "GET")
                    {
                        using (var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.Read, 65536, true))
                            await fs.CopyToAsync(stream, 65536, ct).ConfigureAwait(false);
                    }
                    await stream.FlushAsync(ct).ConfigureAwait(false);
                }
            }
            catch (OperationCanceledException) { }
            catch (IOException) { }
            catch (SocketException) { }
            catch (Exception ex) { log("外部字体服务异常：" + ex.Message); }
        }
    }

    void TryDispatchCorners(string hexCsv)
    {
        if (onCorners == null || String.IsNullOrEmpty(hexCsv)) return;
        string[] hexes = hexCsv.Split(',');
        if (hexes.Length != 4) return;
        var colors = new Color[4];
        for (int i = 0; i < 4; i++)
        {
            int rgb;
            if (hexes[i].Length != 6 || !int.TryParse(hexes[i], System.Globalization.NumberStyles.HexNumber, System.Globalization.CultureInfo.InvariantCulture, out rgb))
                return;
            colors[i] = Color.FromArgb(255, (rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255);
        }
        onCorners(colors[0], colors[1], colors[2], colors[3]);
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        try { cts.Cancel(); } catch { }
        try { if (listener != null) listener.Stop(); } catch { }
        cts.Dispose();
    }
}

sealed class RetryableCdpException : Exception
{
    public RetryableCdpException(string message) : base(message) { }
}

sealed class CdpPageSession : IDisposable
{
    readonly ClientWebSocket socket = new ClientWebSocket();
    readonly SemaphoreSlim sendLock = new SemaphoreSlim(1, 1);
    readonly ConcurrentDictionary<int, TaskCompletionSource<Dictionary<string, object>>> pending =
        new ConcurrentDictionary<int, TaskCompletionSource<Dictionary<string, object>>>();
    readonly CancellationTokenSource cts = new CancellationTokenSource();
    readonly Action<string> log;
    int serial;
    string registrationId;
    bool disposed;

    public bool IsOpen { get { return !disposed && socket.State == WebSocketState.Open; } }

    CdpPageSession(Action<string> log)
    {
        this.log = log;
        socket.Options.Proxy = null;
        socket.Options.KeepAliveInterval = TimeSpan.FromSeconds(30);
    }

    public static async Task<CdpPageSession> AttachAsync(Uri wsUri, string pageSource, Action<string> log, CancellationToken ct)
    {
        var session = new CdpPageSession(log);
        bool canRetry = true;
        try
        {
            using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct))
            {
                timeout.CancelAfter(3000);
                try { await session.socket.ConnectAsync(wsUri, timeout.Token).ConfigureAwait(false); }
                catch (OperationCanceledException) { throw new RetryableCdpException("连接 DevTools 超时"); }
                catch (WebSocketException ex) { throw new RetryableCdpException("无法连接 DevTools：" + ex.Message); }
            }
            var unused = Task.Run(() => session.ReceiveLoopAsync(session.cts.Token));

            await session.SendAsync("Page.enable", new Dictionary<string, object>(), canRetry, ct).ConfigureAwait(false);
            await session.SendAsync("Runtime.enable", new Dictionary<string, object>(), canRetry, ct).ConfigureAwait(false);
            await session.SendAsync("Runtime.addBinding", new Dictionary<string, object> { { "name", "hlModuleFailed" } }, canRetry, ct).ConfigureAwait(false);

            canRetry = false;
            var reg = await session.SendAsync("Page.addScriptToEvaluateOnNewDocument",
                new Dictionary<string, object> { { "source", pageSource } }, false, ct).ConfigureAwait(false);
            object idObj;
            if (reg != null && reg.TryGetValue("identifier", out idObj))
                session.registrationId = idObj as string;

            var eval = await session.SendAsync("Runtime.evaluate",
                new Dictionary<string, object> { { "expression", pageSource }, { "returnByValue", true } }, false, ct).ConfigureAwait(false);
            object exDetails;
            if (eval != null && eval.TryGetValue("exceptionDetails", out exDetails) && exDetails != null)
                throw new Exception("页面脚本无法解析：" + FormatExceptionDetails(exDetails));
            return session;
        }
        catch
        {
            session.Dispose();
            throw;
        }
    }

    static string FormatExceptionDetails(object detailsObj)
    {
        var dict = detailsObj as Dictionary<string, object>;
        if (dict == null) return detailsObj.ToString();
        object exObj;
        if (dict.TryGetValue("exception", out exObj))
        {
            var exDict = exObj as Dictionary<string, object>;
            object desc;
            if (exDict != null && exDict.TryGetValue("description", out desc) && desc != null) return desc.ToString();
        }
        object text;
        return dict.TryGetValue("text", out text) && text != null ? text.ToString() : "未知脚本错误";
    }

    public async Task RestorePageAsync()
    {
        if (!IsOpen) return;
        try
        {
            using (var timeout = new CancellationTokenSource(2500))
            {
                if (!String.IsNullOrEmpty(registrationId))
                {
                    await SendAsync("Page.removeScriptToEvaluateOnNewDocument",
                        new Dictionary<string, object> { { "identifier", registrationId } }, false, timeout.Token).ConfigureAwait(false);
                }
                await SendAsync("Page.reload", new Dictionary<string, object>(), false, timeout.Token).ConfigureAwait(false);
            }
        }
        catch { }
    }

    async Task<Dictionary<string, object>> SendAsync(string method, Dictionary<string, object> parameters, bool retryable, CancellationToken ct)
    {
        int id = Interlocked.Increment(ref serial);
        var tcs = new TaskCompletionSource<Dictionary<string, object>>(TaskCreationOptions.RunContinuationsAsynchronously);
        pending[id] = tcs;
        var serializer = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
        string payload = serializer.Serialize(new Dictionary<string, object> {
            { "id", id },
            { "method", method },
            { "params", parameters }
        });
        byte[] bytes = Encoding.UTF8.GetBytes(payload);
        try
        {
            await sendLock.WaitAsync(ct).ConfigureAwait(false);
            try
            {
                await socket.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, ct).ConfigureAwait(false);
            }
            finally { sendLock.Release(); }

            var delayTask = Task.Delay(3000, ct);
            var completed = await Task.WhenAny(tcs.Task, delayTask).ConfigureAwait(false);
            if (completed != tcs.Task)
            {
                string msg = method + " 超时";
                throw retryable ? (Exception)new RetryableCdpException(msg) : new Exception(msg);
            }
            return await tcs.Task.ConfigureAwait(false);
        }
        finally
        {
            TaskCompletionSource<Dictionary<string, object>> removed;
            pending.TryRemove(id, out removed);
        }
    }

    async Task ReceiveLoopAsync(CancellationToken ct)
    {
        var buffer = new byte[16384];
        var serializer = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
        try
        {
            while (!ct.IsCancellationRequested && socket.State == WebSocketState.Open)
            {
                using (var ms = new MemoryStream())
                {
                    WebSocketReceiveResult result;
                    do
                    {
                        result = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), ct).ConfigureAwait(false);
                        if (result.MessageType == WebSocketMessageType.Close) return;
                        if (result.Count > 0) ms.Write(buffer, 0, result.Count);
                    } while (!result.EndOfMessage);

                    if (result.MessageType != WebSocketMessageType.Text) continue;
                    string json = Encoding.UTF8.GetString(ms.ToArray());
                    var msg = serializer.DeserializeObject(json) as Dictionary<string, object>;
                    if (msg == null) continue;

                    object methodObj;
                    if (msg.TryGetValue("method", out methodObj) && String.Equals(methodObj as string, "Runtime.bindingCalled", StringComparison.Ordinal))
                    {
                        object paramsObj;
                        var p = msg.TryGetValue("params", out paramsObj) ? paramsObj as Dictionary<string, object> : null;
                        object nameObj, payloadObj;
                        if (p != null && p.TryGetValue("name", out nameObj) && String.Equals(nameObj as string, "hlModuleFailed", StringComparison.Ordinal) &&
                            p.TryGetValue("payload", out payloadObj) && payloadObj != null)
                        {
                            string text = payloadObj.ToString().Replace('\r', ' ').Replace('\n', ' ');
                            if (text.Length > 540) text = text.Substring(0, 540);
                            log(text);
                        }
                        continue;
                    }

                    object idObj;
                    if (msg.TryGetValue("id", out idObj) && idObj != null)
                    {
                        int id = Convert.ToInt32(idObj);
                        TaskCompletionSource<Dictionary<string, object>> tcs;
                        if (pending.TryRemove(id, out tcs))
                        {
                            object errObj;
                            if (msg.TryGetValue("error", out errObj) && errObj != null)
                            {
                                var errDict = errObj as Dictionary<string, object>;
                                object errMsg;
                                string text = errDict != null && errDict.TryGetValue("message", out errMsg) && errMsg != null
                                    ? errMsg.ToString() : "CDP 错误";
                                tcs.TrySetException(new Exception(text));
                            }
                            else
                            {
                                object resObj;
                                msg.TryGetValue("result", out resObj);
                                tcs.TrySetResult(resObj as Dictionary<string, object>);
                            }
                        }
                    }
                }
            }
        }
        catch { }
        finally
        {
            foreach (var kv in pending)
                kv.Value.TrySetException(new RetryableCdpException("DevTools 连接已关闭"));
            pending.Clear();
        }
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        try { cts.Cancel(); } catch { }
        try { socket.Abort(); } catch { }
        socket.Dispose();
        sendLock.Dispose();
        cts.Dispose();
    }
}

sealed class NativeWorker : IDisposable
{
    static readonly Regex PageSocketPath = new Regex(@"^/devtools/page/[a-z0-9-]+$", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    static string cachedTemplate;

    readonly string root;
    readonly string exePath;
    readonly int port;
    readonly int[] existingPids;
    readonly Action<string> log;
    readonly Action<Color, Color, Color, Color> onCorners;
    readonly CancellationTokenSource cts = new CancellationTokenSource();
    readonly object sessionGate = new object();
    readonly Dictionary<string, CdpPageSession> sessions = new Dictionary<string, CdpPageSession>(StringComparer.Ordinal);
    readonly HashSet<string> failedTargets = new HashSet<string>(StringComparer.Ordinal);
    readonly Task runTask;

    LoopbackFontServer fontServer;
    Process spawnedPlayer;
    volatile int targetPid;
    volatile bool attached;
    volatile bool running = true;
    volatile bool failed;
    volatile string errorMessage;
    volatile bool restoreRequested;

    public bool IsRunning { get { return running; } }
    public bool Attached { get { return attached; } }
    public bool Failed { get { return failed; } }
    public string ErrorMessage { get { return errorMessage; } }
    public int PlayerPid { get { return targetPid; } }
    public int Port { get { return port; } }

    public NativeWorker(string root, string exePath, int port, int[] existingPids, Action<string> log, Action<Color, Color, Color, Color> onCorners = null)
    {
        this.root = root;
        this.exePath = exePath;
        this.port = port;
        this.existingPids = existingPids ?? new int[0];
        this.log = log;
        this.onCorners = onCorners;
        runTask = Task.Run(() => RunAsync(cts.Token));
    }

    static string LoadTemplate(string root)
    {
        if (cachedTemplate != null) return cachedTemplate;
        string path = Path.Combine(root, "windows", "page-bundle.js");
        if (!File.Exists(path)) throw new IOException("缺少页面注入脚本 windows/page-bundle.js，请重新安装完整包。");
        cachedTemplate = File.ReadAllText(path, Encoding.UTF8);
        return cachedTemplate;
    }

    static Uri ParsePageSocket(Dictionary<string, object> target, string authority)
    {
        try
        {
            object typeObj, urlObj, wsObj;
            if (!target.TryGetValue("type", out typeObj) || !String.Equals(typeObj as string, "page", StringComparison.Ordinal)) return null;
            if (!target.TryGetValue("url", out urlObj) || !(urlObj is string)) return null;
            var page = new Uri((string)urlObj);
            if (!String.Equals(page.Scheme, "orpheus", StringComparison.OrdinalIgnoreCase) ||
                !String.Equals(page.Host, "orpheus", StringComparison.OrdinalIgnoreCase) ||
                !String.Equals(page.AbsolutePath, "/pub/app.html", StringComparison.OrdinalIgnoreCase)) return null;
            if (!target.TryGetValue("webSocketDebuggerUrl", out wsObj) || !(wsObj is string)) return null;
            var ws = new Uri((string)wsObj);
            if (String.Equals(ws.Scheme, "ws", StringComparison.OrdinalIgnoreCase) &&
                String.Equals(ws.Authority, authority, StringComparison.OrdinalIgnoreCase) &&
                String.IsNullOrEmpty(ws.UserInfo) && PageSocketPath.IsMatch(ws.AbsolutePath))
                return ws;
        }
        catch { }
        return null;
    }

    static string HttpGetLocal(string url, int timeoutMs)
    {
        var req = (HttpWebRequest)WebRequest.Create(url);
        req.Proxy = null;
        req.Timeout = timeoutMs;
        req.ReadWriteTimeout = timeoutMs;
        req.KeepAlive = false;
        req.AllowAutoRedirect = false;
        using (var res = (HttpWebResponse)req.GetResponse())
        {
            if (res.StatusCode != HttpStatusCode.OK) return null;
            using (var reader = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
                return reader.ReadToEnd();
        }
    }

    bool IsPlayerAlive()
    {
        if (spawnedPlayer != null)
        {
            try { return !spawnedPlayer.HasExited; }
            catch { return false; }
        }
        if (targetPid <= 0) return false;
        try { using (var p = Process.GetProcessById(targetPid)) return !p.HasExited; }
        catch { return false; }
    }

    async Task RunAsync(CancellationToken ct)
    {
        string authority = "127.0.0.1:" + port;
        string endpoint = "http://" + authority;
        try
        {
            string template = LoadTemplate(root);
            if (existingPids.Length > 0)
            {
                int owner = Launcher.FindOwnerPidForLoopbackPort(port, existingPids);
                if (owner <= 0) return;
                targetPid = owner;
            }
            else
            {
                var psi = new ProcessStartInfo(exePath, "--remote-debugging-address=127.0.0.1 --remote-debugging-port=" + port) {
                    WorkingDirectory = Path.GetDirectoryName(exePath),
                    UseShellExecute = false
                };
                spawnedPlayer = Process.Start(psi);
                if (spawnedPlayer == null) throw new IOException("无法启动网易云音乐。");
                targetPid = spawnedPlayer.Id;
            }

            log("等待网易云进程 " + targetPid + "，端口 " + port + "。");
            fontServer = new LoopbackFontServer(root, log, onCorners);
            var serializer = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };
            string cornerPreamble = "window.__hlCornerBridge=" + serializer.Serialize(fontServer.BaseUrl) + ";\n";
            string pageSource = cornerPreamble + template.Replace("\"__HL_BUNDLED_FONTS_PLACEHOLDER__\"", fontServer.FacesJson);

            DateTime deadline = DateTime.UtcNow.AddSeconds(25);
            bool verified = false;
            bool loggedBrowser = false;

            while (!ct.IsCancellationRequested && IsPlayerAlive())
            {
                if (!attached && DateTime.UtcNow > deadline)
                    throw new Exception("未能接入网易云播放页。请从托盘退出网易云后再试。");

                try
                {
                    if (!verified)
                        verified = Launcher.FindOwnerPidForLoopbackPort(port, new[] { targetPid }) == targetPid;

                    if (verified)
                    {
                        string listJson = null;
                        try { listJson = HttpGetLocal(endpoint + "/json/list", 1400); }
                        catch { verified = false; }

                        var targets = listJson == null ? null : serializer.DeserializeObject(listJson) as object[];
                        if (targets != null)
                        {
                            if (!loggedBrowser)
                            {
                                loggedBrowser = true;
                                try
                                {
                                    string verJson = HttpGetLocal(endpoint + "/json/version", 800);
                                    var verDict = verJson == null ? null : serializer.DeserializeObject(verJson) as Dictionary<string, object>;
                                    object bObj;
                                    if (verDict != null && verDict.TryGetValue("Browser", out bObj) && bObj != null)
                                        log("宿主内核：" + bObj);
                                }
                                catch { }
                            }

                            var present = new HashSet<string>(StringComparer.Ordinal);
                            foreach (var raw in targets)
                            {
                                var t = raw as Dictionary<string, object>;
                                object idObj;
                                if (t != null && t.TryGetValue("id", out idObj) && idObj is string) present.Add((string)idObj);
                            }

                            lock (sessionGate)
                            {
                                foreach (string deadId in sessions.Keys.Where(k => !present.Contains(k)).ToArray())
                                {
                                    sessions[deadId].Dispose();
                                    sessions.Remove(deadId);
                                }
                            }
                            failedTargets.RemoveWhere(id => !present.Contains(id));

                            foreach (var raw in targets)
                            {
                                var target = raw as Dictionary<string, object>;
                                if (target == null) continue;
                                object idObj;
                                if (!target.TryGetValue("id", out idObj) || !(idObj is string)) continue;
                                string id = (string)idObj;
                                if (String.IsNullOrEmpty(id) || failedTargets.Contains(id)) continue;
                                lock (sessionGate)
                                {
                                    CdpPageSession existing;
                                    if (sessions.TryGetValue(id, out existing) && existing.IsOpen) continue;
                                }
                                Uri wsUri = ParsePageSocket(target, authority);
                                if (wsUri == null) continue;
                                if (Launcher.FindOwnerPidForLoopbackPort(port, new[] { targetPid }) != targetPid)
                                {
                                    verified = false;
                                    break;
                                }
                                try
                                {
                                    var session = await CdpPageSession.AttachAsync(wsUri, pageSource, log, ct).ConfigureAwait(false);
                                    lock (sessionGate)
                                    {
                                        CdpPageSession old;
                                        if (sessions.TryGetValue(id, out old)) old.Dispose();
                                        sessions[id] = session;
                                    }
                                    if (!attached)
                                    {
                                        attached = true;
                                        log("Windows 播放页已接入（原生零 Node 引擎）。");
                                        Launcher.TrimWorkingSet();
                                    }
                                }
                                catch (RetryableCdpException) { }
                                catch (OperationCanceledException) { break; }
                                catch (Exception ex)
                                {
                                    log("播放页初始化失败：" + ex.Message);
                                    failedTargets.Add(id);
                                }
                            }
                        }
                    }
                }
                catch (OperationCanceledException) { break; }
                catch (Exception ex)
                {
                    verified = false;
                    if (!attached) log("接入探测重试：" + ex.Message);
                }

                try { await Task.Delay(attached ? 2500 : 300, ct).ConfigureAwait(false); }
                catch (OperationCanceledException) { break; }
            }

            if (!ct.IsCancellationRequested && !attached)
                throw new Exception("网易云在接入前退出。请确认托盘中没有其他网易云实例。");
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            failed = true;
            errorMessage = ex.Message;
            log(ex.Message);
        }
        finally
        {
            CdpPageSession[] openSessions;
            lock (sessionGate)
            {
                openSessions = sessions.Values.ToArray();
                sessions.Clear();
            }
            if (restoreRequested && openSessions.Length > 0)
            {
                try
                {
                    Task.WhenAll(openSessions.Where(s => s.IsOpen).Select(s => s.RestorePageAsync())).Wait(3500);
                }
                catch { }
            }
            foreach (var s in openSessions) s.Dispose();
            if (fontServer != null) { fontServer.Dispose(); fontServer = null; }
            if (spawnedPlayer != null) { spawnedPlayer.Dispose(); spawnedPlayer = null; }
            running = false;
        }
    }

    public void Stop(bool restorePage)
    {
        restoreRequested = restorePage;
        try { cts.Cancel(); } catch { }
        try { runTask.Wait(restorePage ? 6000 : 2000); } catch { }
    }

    public void Dispose()
    {
        Stop(false);
        cts.Dispose();
    }
}
