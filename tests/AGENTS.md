# tests/

> L2 | Parent: ../AGENTS.md

- `lyric-browse.html` 从浏览器加载真实渲染器。检查双向滚动后的回位时机、行序、位移和点击传播方向。从仓库根目录提供静态文件后，在前台浏览器打开此页。
- `playback-controls.html` 检查原有顶部标签、译文开关、队列异步切换、连续反向点击与减少动态效果。
- `resize-rendering.html` 用真实 WebGL 记录连续缩放时的画布分配、节拍订阅与歌词高度读取。停稳后校验位图分辨率和排版。
- `beat-tap.test.mjs` 用合成音频检查静音前奏、样本格式与跨包节拍。用 node --test 运行。

[PROTOCOL]: Update this header on change, then check AGENTS.md
