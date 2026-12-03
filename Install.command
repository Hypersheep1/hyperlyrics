#!/bin/zsh
# [INPUT]: 同目录的签名应用或构建源码、官方网易云和当前用户的运行环境。
# [OUTPUT]: 解除同包应用与卸载命令的下载隔离，安装并校验 MeloLyrics 登录项，打开网易云音乐。原名 HyperLyrics 的部署由 single-dock 迁移。
# [POS]: 从 Finder 部署发布包。用户只需放行本命令一次。single-dock 负责安装事务与 Dock。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
set -eu
cd "${0:A:h}"
[[ -d /Applications/NetEaseMusic.app ]] || { print -u2 '请先将网易云音乐放到「应用程序」文件夹，再双击此命令。'; exit 1; }
work=$(/usr/bin/mktemp -d "${TMPDIR:-/tmp}/melolyrics.XXXXXXXX")
runtime_stage=''
trap '/bin/rm -rf -- "$work"; if [[ -n $runtime_stage ]]; then /bin/rm -rf -- "$runtime_stage"; fi' EXIT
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
support="$HOME/Library/Application Support/io.github.hypersheep1.hyperlyrics"
export PATH="$support/runtime/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
runtime=''
for dir in "${path[@]}"; do
  candidate="$dir/node"
  if [[ -x $candidate ]] && "$candidate" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then
    runtime="$candidate"
    break
  fi
done
if [[ -z $runtime ]]; then
  case "$(/usr/bin/uname -m)" in
    arm64) arch=arm64; digest=e7131995759b61a0170b646010d2ad35a5d37b4cb0d471f3e8317eac6f742f3d ;;
    x86_64) arch=x64; digest=c53383238206b9ae4db23c5d8a63645e2e753bec8ab51a49cc81939aa64e9422 ;;
    *) print -u2 '此架构不受支持。'; exit 1 ;;
  esac
  name="node-v22.23.5-darwin-$arch"
  print '正在从 Node.js 官网下载运行环境…'
  /usr/bin/curl --fail --show-error --location --retry 2 --proto '=https' --proto-redir '=https' "https://nodejs.org/dist/v22.23.5/$name.tar.gz" -o "$work/node.tgz"
  (cd "$work"; print -r -- "$digest  node.tgz" | /usr/bin/shasum -a 256 -c -)
  /usr/bin/tar -xzf "$work/node.tgz" -C "$work" "$name/bin/node" "$name/LICENSE"
  /bin/mkdir -p "$support/runtime/bin"
  runtime_stage=$(/usr/bin/mktemp -d "$support/runtime/.install.XXXXXXXX")
  /usr/bin/install -m 755 "$work/$name/bin/node" "$runtime_stage/node"
  /usr/bin/install -m 644 "$work/$name/LICENSE" "$runtime_stage/LICENSE"
  /bin/mv -f "$runtime_stage/LICENSE" "$support/runtime/LICENSE"
  /bin/mv -f "$runtime_stage/node" "$support/runtime/bin/node"
  runtime="$support/runtime/bin/node"
fi
export MELOLYRICS_NODE="$runtime"
"$app/Contents/MacOS/single-dock" install
"$app/Contents/MacOS/single-dock" verify
# 普通会话和已载入旧界面的会话都需要重新载入。等待官方客户端正常退出。
/usr/bin/osascript -l JavaScript <<'JXA'
ObjC.import('AppKit');
const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.netease.163music');
for (let i = 0; i < apps.count; i++) {
  const app = apps.objectAtIndex(i);
  if (ObjC.unwrap(app.bundleURL.path) !== '/Applications/NetEaseMusic.app') continue;
  if (!app.terminate) throw Error('网易云拒绝退出。请退出后再打开网易云。');
  for (let n = 0; n < 100 && !app.isTerminated; n++) delay(.1);
  if (!app.isTerminated) throw Error('已完成安装。网易云仍在退出，退出后重新打开即可。');
}
JXA
/usr/bin/open /Applications/NetEaseMusic.app
print '部署完成。打开一首歌的歌词页即可使用。之后有新版时会自动更新。需要恢复原版时，双击同目录的 Uninstall.command。'
