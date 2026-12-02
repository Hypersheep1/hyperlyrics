# HyperLyrics

macOS 14+ · AppKit · SwiftUI（macOS 26 玻璃控件） · WebGL · LaunchServices · launchd · Node.js 22+ · Chromium DevTools Protocol

<directory>
src/ - 启动器、Dock 监听器与播放页。修改运行行为时先读 src/AGENTS.md。
tests/ - 歌词、播放控件与音频节拍回归。运行方式见 tests/AGENTS.md。
dist/ - 构建脚本生成含一键部署命令的通用 ZIP 和 SHA-256 校验文件。Git 忽略此目录。
</directory>

<config>
src/Info.plist - 定义应用标识、版本和最低系统版本。构建脚本由此读取发布参数。
build.zsh - 编译两个架构，签名应用，验证解压后的发布包。glass-controls 单独以 macOS 26 为构建目标。
一键部署.command - 解压后双击部署。优先使用现有 Node，缺少时校验并安装用户级运行时。
README.md - 介绍播放页、一键与手动安装、Dock 入口、卸载及已知问题。
playback-preview.png - README 使用的旧版宽窗播放页实机截图。
.gitignore - 排除构建产物与 Finder 目录元数据。
</config>
