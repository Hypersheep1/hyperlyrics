#!/bin/zsh
# [INPUT]: src/ 提供播放页、原生助手和更新器。Node 22 生成页面脚本并运行语法和单元检查。macOS 开发工具编译、测试并签名。
# [OUTPUT]: dist/ 中生成含许可证、Install.command 和 Uninstall.command 的通用 ZIP 及校验文件。包内文件名只用 ASCII。
#           Resources 只含 page.js 与只有注释的 apply-fonts.mjs。后者让 1.0.3 至 1.1.0 的更新器接受新包。
# [POS]: 在仓库内独立构建发布包。Node 只在构建期需要。先跑更新器与接管测试，再复核解压后的签名。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
set -euo pipefail
cd "${0:A:h}"
if ! command -v node >/dev/null || ! node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)"; then
  print -u2 '构建需要 Node.js 22 或更新版本，用来生成页面脚本。用户机器不需要 Node.js。'
  exit 1
fi
for module in src/*.mjs; do node --check "$module"; done
node --test tests/*.test.mjs
release_version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' src/Info.plist)
min_macos=$(/usr/libexec/PlistBuddy -c 'Print :LSMinimumSystemVersion' src/Info.plist)
archive="MeloLyrics-${release_version}-macOS-universal.zip"
/bin/mkdir -p dist
work=$(/usr/bin/mktemp -d "$PWD/dist/.building.XXXXXXXX")
trap '/bin/rm -rf -- "$work"' EXIT
contents="$work/package/MeloLyrics.app/Contents"
/bin/mkdir -p "$contents/MacOS" "$contents/Resources" "$work/unpacked" "$work/updater-test" "$work/attach-test"
# 自动更新会替换后台副本。先用假发布源验证校验、暂存、替换与锁，失败即停止构建。
/bin/cp tests/updater.test.swift "$work/updater-test/main.swift"
/usr/bin/xcrun swiftc -swift-version 5 -module-cache-path "$work/modules" \
  "$work/updater-test/main.swift" src/updater.swift -o "$work/updater-test/run"
# 接管协议用虚拟时钟验证首次接管、退避、错误隔离与参数解析。
attach_sources=(src/attach-loop.swift src/cdp-connection.swift src/page-bridges.swift src/official-player.swift)
/bin/cp tests/attach-loop.test.swift "$work/attach-test/main.swift"
/usr/bin/xcrun swiftc -swift-version 5 -module-cache-path "$work/modules" \
  "$work/attach-test/main.swift" "${attach_sources[@]}" -o "$work/attach-test/run"
"$work/attach-test/run"
"$work/updater-test/run"
/usr/bin/install -m 644 src/Info.plist "$contents/Info.plist"
/usr/bin/install -m 755 src/launch "$contents/MacOS/launch"
node src/bundle-page.mjs "$release_version" "$contents/Resources/page.js"
/bin/chmod 644 "$contents/Resources/page.js"
print -r -- '// MeloLyrics 1.1.1 起由 attach-player 注入 page.js。此文件只让 1.0.3 至 1.1.0 的更新器接受新包。' > "$contents/Resources/apply-fonts.mjs"
/usr/bin/install -m 644 README.md LICENSE "$work/package/"
/usr/bin/install -m 755 Install.command Uninstall.command "$work/package/"

for helper in watch-player attach-player single-dock render-symbols glass-controls; do
  /bin/cp "src/${helper}.swift" "$work/main.swift"
  sources=("$work/main.swift")
  if [[ "$helper" == watch-player || "$helper" == single-dock ]]; then sources+=(src/official-player.swift); fi
  if [[ "$helper" == attach-player ]]; then sources+=("${attach_sources[@]}"); fi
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
