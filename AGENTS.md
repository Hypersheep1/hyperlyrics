# HyperLyrics

macOS 14+ · AppKit · WebGL · LaunchServices · launchd · Node.js 22+ · Chromium DevTools Protocol

<directory>
src/ - 启动器、Dock 监听器与播放页。歌词详情沿用官方主窗尺寸限制。修改运行行为时先读 src/AGENTS.md。
tests/ - 歌词、播放控件与音频节拍回归。运行方式见 tests/AGENTS.md。
dist/ - 构建脚本生成含部署与卸载命令的通用 ZIP 和 SHA-256 校验文件。Git 忽略此目录。
</directory>

<config>
src/Info.plist - 定义应用标识、版本和最低系统版本。构建脚本由此读取发布参数。用文本替换改版本号，PlistBuddy 写回会丢掉 L3 注释。
build.zsh - 有 Node.js 22+ 时先执行语法和单元检查。编译两个架构，签名应用，验证解压后的发布包。四个助手均以 macOS 14 为最低目标。
一键部署.command - 解压后双击部署。用户放行一次后，脚本解除应用与卸载命令的下载隔离。优先使用现有 Node，缺少时校验并安装用户级运行时。
一键卸载.command - 双击清理用户部署，保留原有网易云 Dock 位置。运行 single-dock 前解除应用的下载隔离。仓库源码中没有应用时，与一键部署一样经 build.zsh 构建。
LICENSE - GNU GPL 第 3 版全文。README 指定 GPL-3.0-only，发布包附带同一份原文。
README.md - 介绍播放页、安装准备、一键与手动安装、隔离标记排障、升级、Dock 入口、卸载、改动的文件、调试端口、网络与隐私、日志、已知问题、反馈方式与使用须知。截图使用 GitHub 附件地址。下载链接和示例路径写有版本号，发布新版时与 Info.plist 同步。
playback-preview.png - 旧版宽窗播放页实机截图，仅作存档。README 与发布包都不使用；放回发布包会让 ZIP 增大约五倍。
.gitignore - 排除构建产物、解压后的应用与 Finder 目录元数据。
</config>
