#!/bin/zsh
# [INPUT]: 同目录的签名应用或构建源码、官方网易云和当前用户。从源码构建时需要 Node.js 22 生成页面脚本。
# [OUTPUT]: 解除同包应用与卸载命令的下载隔离，安装并校验 MeloLyrics 登录项，退出并重新打开网易云音乐。原名 HyperLyrics 的部署由 single-dock 迁移。
#           发布包自带全部原生程序，不需要 Node.js，不联网。
#           按磁盘上的大小写识别官方网易云。重开时跳过缺少应用路径的进程记录。
# [POS]: 从 Finder 部署发布包。用户只需放行本命令一次。single-dock 负责安装事务与 Dock。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
set -eu
cd "${0:A:h}"
[[ -d /Applications/NetEaseMusic.app || -d /Applications/NeteaseMusic.app ]] || { print -u2 '请先将网易云音乐放到「应用程序」文件夹，再双击此命令。'; exit 1; }
work=$(/usr/bin/mktemp -d "${TMPDIR:-/tmp}/melolyrics.XXXXXXXX")
trap '/bin/rm -rf -- "$work"' EXIT
app="$PWD/MeloLyrics.app"
if [[ ! -d $app && -x ./build.zsh ]]; then
  ./build.zsh
  version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' src/Info.plist)
  /usr/bin/ditto -x -k "dist/MeloLyrics-${version}-macOS-universal.zip" "$work/release"
  app="$work/release/MeloLyrics.app"
fi
[[ -x "$app/Contents/MacOS/single-dock" ]] || { print -u2 '请将完整 ZIP 解压到同一文件夹后再运行。'; exit 1; }
/usr/bin/codesign --verify --deep --strict "$app"
# 用户已放行本命令。签名校验通过后解除下载隔离，助手程序与卸载命令不再被逐个拦截。
# 只处理已知文件，不处理整个目录：第三方解压工具会把文件直接放进「下载」。
/usr/bin/xattr -dr com.apple.quarantine "$app"
if [[ -f ./Uninstall.command ]]; then /usr/bin/xattr -dr com.apple.quarantine ./Uninstall.command; fi
official="$("$app/Contents/MacOS/single-dock" official-path)"
"$app/Contents/MacOS/single-dock" install
"$app/Contents/MacOS/single-dock" verify
# 普通会话和已载入旧界面的会话都需要重新载入。等待官方客户端正常退出。
# 宗卷不区分大小写，App Store 新装的目录是 NeteaseMusic.app。两边都还原成磁盘拼写再比较。
/usr/bin/osascript -l JavaScript - "$official" <<'JXA'
function run(argv) {
  ObjC.import('AppKit');
  const official = argv[0];
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.netease.163music');
  for (let i = 0; i < apps.count; i++) {
    const app = apps.objectAtIndex(i);
    const url = app.bundleURL;
    if (!url || url.isNil()) continue;
    if (ObjC.unwrap(url.URLByResolvingSymlinksInPath.path) !== official) continue;
    if (!app.terminate) throw Error('网易云拒绝退出。请退出后再打开网易云。');
    for (let n = 0; n < 100 && !app.isTerminated; n++) delay(.1);
    if (!app.isTerminated) throw Error('已完成安装。网易云仍在退出，退出后重新打开即可。');
  }
}
JXA
/usr/bin/open "$official"
print '部署完成。打开一首歌的歌词页即可使用。之后有新版时会自动更新。需要恢复原版时，双击同目录的 Uninstall.command。'
