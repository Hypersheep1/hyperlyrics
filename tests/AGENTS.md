# tests/

> L2 | Parent: ../AGENTS.md

- `lyric-browse.html` 从浏览器加载真实渲染器。检查双向滚动后的回位时机、行序、位移和点击传播方向。从仓库根目录提供静态文件后，在前台浏览器打开此页。
- `playback-controls.html` 检查进度和歌词共用时钟、暂停、拖动与切歌。覆盖标签晚到、页脚换页、舞台与滑块反复替换。验证顶部标签、译文开关、队列异步切换、连续反向点击与减少动态效果。
- `portrait-layout.html` 检查 360×760 和 390×844 的布局、点击命中及原版往返。
- `resize-rendering.html` 用真实 WebGL 记录连续缩放时的画布分配、节拍订阅与歌词高度读取。用真实尺寸通知和可控时钟检查 109 毫秒冻结与 110 毫秒恢复。停稳后校验位图分辨率和排版。读回纯色封面的每个像素，并用双色网格验证正反位移。
- `word-emphasis.html` 按发布入口的函数序列化形式注入。校验慢唱渐变在词界的速度和位置、跨字宽度、自然换行、停顿、半速与回拖。
- `beat-tap.test.mjs` 用合成音频检查静音前奏、样本格式、跨包节拍与回弹时机。检查 Mac 官方节拍区间、页脚量化时钟、暂停定位和取消请求。用 node --test 运行。

[PROTOCOL]: Update this header on change, then check AGENTS.md
