#!/bin/zsh
# [INPUT]: src/ 提供播放页、启动器和更新器。Node 运行语法和单元检查。macOS 开发工具编译、测试并签名。
# [OUTPUT]: dist/ 中生成含许可证、Install.command 和 Uninstall.command 的通用 ZIP 及校验文件。包内文件名只用 ASCII。
# [POS]: 在仓库内独立构建发布包。先跑更新器测试，再复核解压后的签名。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
set -euo pipefail
cd "${0:A:h}"
if command -v node >/dev/null && node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)"; then
  for module in src/*.mjs; do node --check "$module"; done
  node --test tests/*.test.mjs
else
  print -u2 '未找到 Node.js 22 或更新版本，跳过语法检查和单元测试。'
fi
release_version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' src/Info.plist)
min_macos=$(/usr/libexec/PlistBuddy -c 'Print :LSMinimumSystemVersion' src/Info.plist)
archive="MeloLyrics-${release_version}-macOS-universal.zip"
/bin/mkdir -p dist
work=$(/usr/bin/mktemp -d "$PWD/dist/.building.XXXXXXXX")
trap '/bin/rm -rf -- "$work"' EXIT
contents="$work/package/MeloLyrics.app/Contents"
/bin/mkdir -p "$contents/MacOS" "$contents/Resources" "$work/unpacked" "$work/updater-test"
# 自动更新会替换后台副本。先用假发布源验证校验、暂存、替换与锁，失败即停止构建。
/bin/cp tests/updater.test.swift "$work/updater-test/main.swift"
/usr/bin/xcrun swiftc -swift-version 5 -module-cache-path "$work/modules" \
  "$work/updater-test/main.swift" src/updater.swift -o "$work/updater-test/run"
"$work/updater-test/run"
/usr/bin/install -m 644 src/Info.plist "$contents/Info.plist"
/usr/bin/install -m 755 src/launch "$contents/MacOS/launch"
/usr/bin/install -m 644 src/*.mjs "$contents/Resources/"
/usr/bin/install -m 644 README.md LICENSE "$work/package/"
/usr/bin/install -m 755 Install.command Uninstall.command "$work/package/"

for helper in watch-player single-dock render-symbols glass-controls; do
  /bin/cp "src/${helper}.swift" "$work/main.swift"
  sources=("$work/main.swift")
  if [[ "$helper" == watch-player || "$helper" == single-dock ]]; then sources+=(src/node-runtime.swift src/official-player.swift); fi
  if [[ "$helper" == watch-player ]]; then sources+=(src/updater.swift); fi
  for arch in arm64 x86_64; do
    /usr/bin/xcrun swiftc -O -swift-version 5 -target "${arch}-apple-macosx${min_macos}" \
      -module-cache-path "$work/modules" "${sources[@]}" -o "$work/${helper}-${arch}"
  done
  /usr/bin/lipo -create "$work/${helper}-arm64" "$work/${helper}-x86_64" -output "$contents/MacOS/$helper"
  /usr/bin/codesign --force --sign - "$contents/MacOS/$helper"
  for arch in arm64 x86_64; do
    /usr/bin/lipo "$contents/MacOS/$helper" -verify_arch "$arch"
  done
done
/usr/bin/codesign --force --sign - "$work/package/MeloLyrics.app"
/usr/bin/ditto -c -k --norsrc --noextattr --noqtn "$work/package" "$work/$archive"
/usr/bin/ditto -x -k "$work/$archive" "$work/unpacked"
/usr/bin/codesign --verify --deep --strict "$work/unpacked/MeloLyrics.app"
for command_file in Install.command Uninstall.command; do
  [[ -x "$work/unpacked/$command_file" ]]
  /bin/zsh -n "$work/unpacked/$command_file"
done
(cd "$work" && /usr/bin/shasum -a 256 "$archive" > "$archive.sha256")
/bin/mv -f "$work/$archive" "$work/$archive.sha256" dist/
print -r -- "dist/$archive"
