#!/bin/zsh
# [INPUT]: 解压包的 single-dock 或仓库内的同版 Swift 源码。
# [OUTPUT]: 移除当前部署和使用旧应用标识的早期部署，恢复官方 Dock 入口。
# [POS]: Finder 卸载入口。签名校验通过后解除应用的下载隔离，再由 single-dock 校验路径并执行清理。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
set -eu
cd "${0:A:h}"
if [[ -x ./HyperLyrics.app/Contents/MacOS/single-dock ]]; then
  /usr/bin/codesign --verify --deep --strict ./HyperLyrics.app
  # 未运行过一键部署的解压包仍带隔离标记，single-dock 会被拦截。
  /usr/bin/xattr -dr com.apple.quarantine ./HyperLyrics.app
  ./HyperLyrics.app/Contents/MacOS/single-dock remove
elif [[ -f ./src/single-dock.swift ]]; then
  /usr/bin/swift ./src/single-dock.swift remove
else
  print -u2 '请完整解压发布包，将此命令和 HyperLyrics.app 放在同一文件夹。'
  exit 1
fi
print '已卸载 HyperLyrics。你可以继续听歌，完全退出网易云时，本次加载的 HyperLyrics 会一并退出。'
