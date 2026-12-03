#!/bin/zsh
# [INPUT]: 同目录的签名应用，或仓库源码经 build.zsh 构建的同版应用。
# [OUTPUT]: 移除当前部署、原名 HyperLyrics 的部署和使用旧应用标识的早期部署，恢复官方 Dock 入口。保留专用 Node 运行环境，重新部署不再下载。
# [POS]: Finder 卸载入口。签名校验通过后解除应用的下载隔离，再由 single-dock 校验路径并执行清理。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
set -eu
cd "${0:A:h}"
work=''
trap 'if [[ -n $work ]]; then /bin/rm -rf -- "$work"; fi' EXIT
app="$PWD/MeloLyrics.app"
if [[ ! -d $app && -x ./build.zsh ]]; then
  # 仓库源码没有现成应用。与 Install.command 相同，交给 build.zsh 构建，助手的源文件组成只在那里维护。
  work=$(/usr/bin/mktemp -d "${TMPDIR:-/tmp}/melolyrics.XXXXXXXX")
  ./build.zsh
  version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' src/Info.plist)
  /usr/bin/ditto -x -k "dist/MeloLyrics-${version}-macOS-universal.zip" "$work/release"
  app="$work/release/MeloLyrics.app"
fi
[[ -x "$app/Contents/MacOS/single-dock" ]] || { print -u2 '请完整解压发布包，将此命令和 MeloLyrics.app 放在同一文件夹。'; exit 1; }
/usr/bin/codesign --verify --deep --strict "$app"
# 未运行过 Install.command 的解压包仍带隔离标记，single-dock 会被拦截。
/usr/bin/xattr -dr com.apple.quarantine "$app"
"$app/Contents/MacOS/single-dock" remove
print '已卸载 MeloLyrics。你可以继续听歌，完全退出网易云时，本次加载的 MeloLyrics 会一并退出。'
print '部署时下载的 Node.js 已保留，重新部署不需要再下载。README「卸载并恢复原版」一节写有删除方法。'
