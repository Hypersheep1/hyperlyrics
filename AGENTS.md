# HyperLyrics

macOS 14+ · AppKit · WebGL · LaunchServices · launchd · Node.js 22+ · Chromium DevTools Protocol

<directory>
src/ - 启动器、Dock 监听器与播放页。歌词详情沿用官方主窗尺寸限制。修改运行行为时先读 src/AGENTS.md。
tests/ - 歌词、播放控件与音频节拍回归。运行方式见 tests/AGENTS.md。
dist/ - 构建脚本生成含部署与卸载命令的通用 ZIP 和 SHA-256 校验文件。Git 忽略此目录。
</directory>

<config>
src/Info.plist - 定义应用标识、版本和最低系统版本。构建脚本由此读取发布参数。
build.zsh - 有 Node.js 22+ 时先执行语法和单元检查。编译两个架构，签名应用，验证解压后的发布包。四个助手均以 macOS 14 为最低目标。
一键部署.command - 解压后双击部署。优先使用现有 Node，缺少时校验并安装用户级运行时。
一键卸载.command - 双击清理用户部署，保留原有网易云 Dock 位置。
LICENSE - GNU GPL 第 3 版全文。README 指定 GPL-3.0-only，发布包附带同一份原文。
README.md - 介绍播放页、一键与手动安装、Dock 入口、调试端口、日志、卸载及已知问题。
playback-preview.png - README 使用的旧版宽窗播放页实机截图。
.gitignore - 排除构建产物、解压后的应用与 Finder 目录元数据。
</config>
