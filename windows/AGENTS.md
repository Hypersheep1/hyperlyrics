# windows/

> L2 | Parent: ../AGENTS.md

Windows x64 版。C# 原生托盘程序在进程内经 ClientWebSocket 接入网易云的 CEF 页面，用户机器不需要 Node.js。页面代码与 macOS 共用 src/ 的模块。

网易云 Windows 版的网页内核是 CEF 91，不支持 `:has`、独立的 `translate` 属性与 `linear()`。共用模块读取 `host.windows` 分支处理，macOS 行为不得因此改变。Windows 专属的页面改动一律放在 `host.windows` 判断内。

C# 文件来自外部移植，还没有 L3 头部。Launcher.cs 与 PlayerCorners.cs 已超过 800 行。下次修改这两个文件时先拆分，并补齐 L3 头部。

- `page-bundle.mjs` 构建期入口，只由 build.ps1 调用。复用 src/page-source.mjs 的字体巡检与模块装入，生成 host.windows 为真的 windows/page-bundle.js。字体列表留作占位符，NativeBridge.cs 运行时填入。
- `client-theme.mjs` 页面模块。按 NativeBridge 交来的字体列表注册 @font-face，字体栈依次为 SF Pro、Inter、苹方、思源黑体、Segoe UI 与微软雅黑。西文字族限定西文 unicode-range，中文落到中文字族。歌词另注册西文与中文两个 700 字重字族。网易云全部页面统一使用这一组字体栈。注入 kit/ 的圆角与图标样式。
- `kit/radius.css` 圆角变量与规则的唯一来源，数值与 macOS 版一致。
- `kit/icons.css` 17 张独立遮罩图，替换 playback-style.mjs 的图集写法。Windows 125%/150% 缩放下切图集会采样到相邻格产生竖线。macOS 由 render-symbols 在本机生成图集。
- `kit/client.css` 网易云外壳与各页面内容的字体与外观规则，覆盖导航后挂载的控件。保留图标字体与等宽文本。
- `Launcher.cs` 托盘入口。定时巡检网易云进程，按需以本机调试端口重开客户端，经 NativeBridge.cs 接入页面。冷启动时缩短重开等待。管理登录自启、重连与日志。
- `NativeBridge.cs` 进程内 CDP 会话与回环字体服务。校验端口归属，只连接 127.0.0.1 上的 orpheus 页面，不走系统代理。读取 windows/page-bundle.js 并填入字体列表。每次会话新建字体服务，按 %LOCALAPPDATA%\MeloLyrics-Windows\fonts、windows\fonts、用户字体目录、系统字体目录的顺序查找用户自备的 SF Pro 与苹方，以及随包的 Inter 与思源黑体可变字体。
- `PlayerCorners.cs` 用事件钩子维护主窗口的连续曲率圆角与四个抗锯齿角帽。拖动期间隐藏角帽，最小化与过渡态不改窗口区域。
- `SharedAssets.cs` 首次运行时用 .NET 内置解压展开 fonts.zip，按构建期哈希逐个校验字体。
- `Setup.cs` 当前用户的离线安装程序。/verify 把同一份载荷解到新的隔离目录检查。
- `Uninstall.cs` 图形卸载程序，只删除本构建拥有的文件，支持 /S 静默卸载。
- `ShortcutIntegration.cs` 登录自启、开始菜单入口与旧快捷方式的备份和还原。
- `build.ps1` 用 Node 生成页面脚本，用系统 .NET Framework 编译 MeloLyrics.exe、Setup.exe 与 Uninstall.exe。传入 -FontsDir 时把目录中的 .ttf 打进 fonts.zip，同目录的 OFL-*.txt 放进安装包。发布包只放可再分发的字体。
- `app.manifest` 声明 PerMonitorV2 DPI 感知与 Windows 10/11 兼容性。
- `MeloLyrics.ico` 程序与托盘图标。
- `README-Windows.md` 随 Windows 包分发的说明：免安装与安装、卸载、日志、字体查找顺序、构建与许可。
- `THIRD-PARTY-NOTICES.txt` 程序的 GPL 声明，随包 Inter 与思源黑体的 OFL 1.1 声明，以及用户自备字体的说明。发布包不含专有字体。

[PROTOCOL]: Update this header on change, then check AGENTS.md
