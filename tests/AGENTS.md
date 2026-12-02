# tests/

> L2 | Parent: ../AGENTS.md

- `lyric-browse.html` 从浏览器加载真实渲染器。检查双向滚动后的回位时机、行序、位移和点击传播方向。从仓库根目录提供静态文件后，在前台浏览器打开此页。
- `playback-controls.html` 检查连续进度、暂停、拖动与切歌，以及原有顶部标签、译文开关、队列异步切换、连续反向点击与减少动态效果。
- `portrait-layout.html` 检查 360×760 和 390×844 的布局、点击命中及原版往返。
- `resize-rendering.html` 用真实 WebGL 记录连续缩放时的画布分配、节拍订阅与歌词高度读取。用真实尺寸通知和可控时钟检查 109 毫秒冻结与 110 毫秒恢复。停稳后校验位图分辨率和排版。核对回弹 uniform 与减少动态。
- `word-emphasis.html` 按发布入口的函数序列化形式注入。校验相邻字形亮度、真实单字时间片、词内音节、换行、休止、半速与回拖。
- `beat-tap.test.mjs` 用合成音频检查静音前奏、样本格式、跨包节拍与回弹时机。检查 Mac 官方节拍区间、页脚量化时钟、暂停定位和取消请求。用 node --test 运行。

[PROTOCOL]: Update this header on change, then check AGENTS.md
