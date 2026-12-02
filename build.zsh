#!/bin/zsh
# [INPUT]: src/ 提供启动器源码与播放页样式，macOS 开发工具提供两个架构的编译器与签名工具。
# [OUTPUT]: dist/ 中生成含一键部署、卸载命令和使用说明的通用 ZIP 及校验文件。
# [POS]: 在仓库内独立构建发布包，并复核解压后的签名。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
set -euo pipefail
cd "${0:A:h}"
release_version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' src/Info.plist)
min_macos=$(/usr/libexec/PlistBuddy -c 'Print :LSMinimumSystemVersion' src/Info.plist)
archive="HyperLyrics-${release_version}-macOS-universal.zip"
/bin/mkdir -p dist
work=$(/usr/bin/mktemp -d "$PWD/dist/.building.XXXXXXXX")
trap '/bin/rm -rf -- "$work"' EXIT
contents="$work/package/HyperLyrics.app/Contents"
/bin/mkdir -p "$contents/MacOS" "$contents/Resources" "$work/unpacked"
/usr/bin/install -m 644 src/Info.plist "$contents/Info.plist"
/usr/bin/install -m 755 src/launch "$contents/MacOS/launch"
/usr/bin/install -m 644 src/{apply-fonts,playback,playback-style,lyric-window,lyric-motion,word-emphasis,backdrop,beat-tap,glass-bridge,resize-guard}.mjs "$contents/Resources/"
/usr/bin/install -m 644 README.md playback-preview.png "$work/package/"
/usr/bin/install -m 755 一键部署.command 一键卸载.command "$work/package/"

for helper in watch-player single-dock render-symbols glass-controls; do
  for arch in arm64 x86_64; do
    /usr/bin/xcrun swiftc -O -swift-version 5 -target "${arch}-apple-macosx${min_macos}" \
      -module-cache-path "$work/modules" "src/${helper}.swift" -o "$work/${helper}-${arch}"
  done
  /usr/bin/lipo -create "$work/${helper}-arm64" "$work/${helper}-x86_64" -output "$contents/MacOS/$helper"
  /usr/bin/codesign --force --sign - "$contents/MacOS/$helper"
  for arch in arm64 x86_64; do
    /usr/bin/lipo "$contents/MacOS/$helper" -verify_arch "$arch"
  done
done
/usr/bin/codesign --force --sign - "$work/package/HyperLyrics.app"
/usr/bin/ditto -c -k --norsrc --noextattr --noqtn "$work/package" "$work/$archive"
/usr/bin/ditto -x -k "$work/$archive" "$work/unpacked"
/usr/bin/codesign --verify --deep --strict "$work/unpacked/HyperLyrics.app"
for command_file in 一键部署.command 一键卸载.command; do
  [[ -x "$work/unpacked/$command_file" ]]
  /bin/zsh -n "$work/unpacked/$command_file"
done
(cd "$work" && /usr/bin/shasum -a 256 "$archive" > "$archive.sha256")
/bin/mv -f "$work/$archive" "$work/$archive.sha256" dist/
print -r -- "dist/$archive"
