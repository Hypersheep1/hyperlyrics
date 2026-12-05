# MeloLyrics

原名 HyperLyrics。应用标识 io.github.hypersheep1.hyperlyrics、登录项标签、部署目录和页面的 hl- 前缀属于内部标识，沿用旧名。改动它们会使已部署的登录项、目录与卸载失配。

网易云 3.1.12 的网页内核是 Chromium 116，测试用的系统 Chrome 远比它新。注入的页面代码与样式只用 Chromium 116 支持的写法。例如 background-clip:text 必须同时写 -webkit- 前缀，未加前缀的写法到 Chromium 120 才支持。tests/host-compat.test.mjs 检查这一条。

页面模块以 fn.toString() 注入，函数体内不能引用模块外的变量。依赖一律作为参数传入，由 src/page-modules.mjs 统一生成注入调用。正式注入与浏览器夹具都用它，不要在夹具里手写序列化。

single-dock 解析 `launchctl print` 的文本输出判断登录项状态。该输出没有稳定格式承诺。系统升级后 health 或 Install 报登录项状态未知时，先核对这段解析。

macOS 14+ · AppKit · WebGL · LaunchServices · launchd · Node.js 22+ · Chromium DevTools Protocol

<directory>
src/ - 启动器、Dock 监听器、自动更新与播放页。歌词详情沿用官方主窗尺寸限制。修改运行行为时先读 src/AGENTS.md。
tests/ - 歌词、播放控件、音频节拍与自动更新回归。运行方式见 tests/AGENTS.md。
dist/ - 构建脚本生成含部署与卸载命令的通用 ZIP 和 SHA-256 校验文件。Git 忽略此目录。
</directory>

<config>
src/Info.plist - 定义应用标识、版本和最低系统版本。构建脚本由此读取发布参数。用文本替换改版本号，PlistBuddy 写回会丢掉 L3 注释。
build.zsh - 有 Node.js 22+ 时先执行语法和单元检查。用假发布源运行更新器测试。编译两个架构，签名应用，验证解压后的发布包。四个助手均以 macOS 14 为最低目标。
Install.command - 解压后双击部署。用户放行一次后，脚本解除应用与卸载命令的下载隔离。复用 single-dock 选取唯一的官方网易云目录，再退出重开。优先使用绝对路径中的 Node 22 或以上版本，缺少时校验并安装用户级运行时。用户级运行时卸载后保留，重新部署直接复用。发布包内文件名只用 ASCII，部分解压工具会把中文文件名解成乱码。
Uninstall.command - 双击清理用户部署，保留原有网易云 Dock 位置和用户级 Node 运行时。运行 single-dock 前解除应用的下载隔离。仓库源码中没有应用时，与 Install.command 一样经 build.zsh 构建。
LICENSE - GNU GPL 第 3 版全文。README 指定 GPL-3.0-only，发布包附带同一份原文。
README.md - 介绍更名、播放页、安装准备、一键与手动安装、隔离标记排障、自动与手动升级、Dock 入口、卸载、改动的文件、调试端口、网络与隐私、日志、已知问题、反馈方式与使用须知。截图使用 GitHub 附件地址。下载链接和示例路径写有版本号，发布新版时与 Info.plist 同步。
playback-preview.png - 旧版宽窗播放页实机截图，仅作存档。README 与发布包都不使用；放回发布包会让 ZIP 增大约五倍。
.gitignore - 排除构建产物、解压后的应用与 Finder 目录元数据。
CONTRIBUTING.md - 贡献指南。开发环境、项目约定、测试命令与 PR 要求。改动测试入口或约定时同步此文件。
CODE_OF_CONDUCT.md - 行为准则，改编自 Contributor Covenant 2.1。举报走 GitHub「Report content」，不公开维护者邮箱。
SECURITY.md - 安全策略。只修复最新版本。漏洞经 GitHub 私密漏洞报告提交。列出调试端口、自动更新与安装脚本三条安全边界。
.github/ISSUE_TEMPLATE/ - 问题反馈与功能建议表单，关闭空白 Issue。问题反馈字段与 README「反馈问题」一节同步。
.github/pull_request_template.md - PR 描述模板。检查项与 CONTRIBUTING.md 同步。
</config>
