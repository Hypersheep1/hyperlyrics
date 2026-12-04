# tests/

> L2 | Parent: ../AGENTS.md

- `injection.test.mjs` 用正式页面源码检查两种启动时机的故障隔离、去重、等长替换中间规则和嵌套声明更新。
- `host-compat.test.mjs` 检查正式注入源码的 Chromium 116 兼容写法及 CSS 过滤对照。允许同一规则内有效的 `-webkit-background-clip:text` 后备。
- `compat-css.mjs` 从注入模板提取 CSS。静态扫描与回环响应过滤共用已确认的版本规则。
- `run-browser.mjs` 启动本机 Chromium，用独立配置和回环端口运行全部 HTML 夹具。JSON 记录请求的图形后端配置。每格记录实测视口、媒体偏好、异常、日志和断言。标准错误输出进度。
- `fallback-clip.html` 使用正式逐词后备样式。用矩阵入口读取截图，确认亮字形及黑色空白同时存在。
- `official-paths.test.mjs` 在临时目录模拟 App Store 新装的 NeteaseMusic.app，检查官方目录与主程序还原成磁盘拼写。目录缺失时保留原路径。
- `update-bridge.test.mjs` 检查包内版本读取、旧副本状态的处理、连接与问候时推送、状态文件替换后推送给所有页面，以及检查请求的转交。
- `updater.test.swift` 用假传输层和临时签名应用检查版本比较、暂存、原子替换、校验和不符、标识不符、同版本、HTTP 资产地址与部署锁占用。build.zsh 在编译助手前把它与 src/updater.swift 一起编译运行。
- `lyric-timing.html` 序列化正式歌词渲染器。核对稀疏或完整的重复逐词记录、相邻行归属、容差边界、点击定位和乱序原生时间索引。核对暂停后恢复首帧、半速外推和面板重建时的外推上限。对照粗细滑块步长、真实输入、跳转及仅滑块环境。
- `lyric-visibility.html` 用正式播放页样式检查暂停歌词的淡出、稳定隐藏、初次即隐藏、切回首帧填色与共享时钟。隐藏时仍播放的用例保留逐词绘制。
- `lyric-browse.html` 从浏览器加载真实渲染器。检查双向滚动后的回位时机、行序、位移和点击传播方向。核对无布局时 10 秒内的唤醒次数。用计算样式采样自然换行的起点、终点及 200 和 560 毫秒的位移，统一 Chromium 116 的坐标量纲。从仓库根目录提供静态文件后，在前台浏览器打开此页。
- `playback-controls.html` 检查进度和歌词共用时钟、暂停、拖动与切歌。覆盖标签晚到、页脚换页、舞台与滑块反复替换。验证顶部标签与右上角模式键的显示边界、离开边界和指针离窗。验证「更多」菜单末尾的版本行、可点状态和检查请求。验证控件封面缺失、解码失败、恢复和迟到旧高清请求。验证译文开关、队列异步切换、连续反向点击、系统菜单重连与减少动态效果。核对完整、部分与空图集的原生图标和自定义标记。
- `idle-footer.html` 在同尺寸 iframe 内注入真实播放控件和样式。用假宿主时钟检查最后移动后 4999、5000 和 7000 毫秒，交叉宿主模式、三种皮肤视图及闲置例外。验证页脚子节点重建后控件重新连接。验证两种 DOM 提交顺序下，移动前的进度、播放与音量可操作。原版和卸载对照保留宿主隐藏。多个订阅共用同一 store 时，分别验证同步接受、延迟接受和忽略恢复的动作上限。输出动作次数、节点状态、矩形及命中。
- `portrait-layout.html` 检查 360×760、390×844、800×900 和 1000×800 的纵向布局、点击命中及原版往返。核对原生队列位移、标签导航、待挂载队列清除与换锚点。
- `resize-rendering.html` 给歌词传入真实填色工厂，给背景传入假节拍工厂。未处理的页面异常或 Promise 拒绝使测试失败。用真实 WebGL 记录连续缩放时的画布分配、节拍订阅与歌词高度读取。用真实尺寸通知和可控时钟检查 109 毫秒冻结与 110 毫秒恢复。停稳后校验位图分辨率和排版。读回纯色封面的每个像素。检查内外圈同时起振、反向回弹、0.62 秒后逐像素静止，以及全屏明度。验证稳态绘制频率、GPU 丢失恢复、缺失或失败封面的回退、迟到旧图和正常换图淡变。
- `word-emphasis.html` 按发布入口的函数序列化形式注入。校验慢唱渐变在词界的速度和位置、跨字宽度、自然换行、停顿、半速与回拖。核对长音的字形起落、光晕和整行时标的起唱。确认光晕只随慢唱出现并随实唱时长增强，当前行没有常亮光晕。慢唱波前不逐字冲刺，相邻字重叠升起。
- `beat-tap.test.mjs` 检查官方节拍区间、鼓段起始拍、小节重拍、页脚时钟、两拍叠加、暂停定位、无效缓存回退、请求取消和恢复。用 node --test tests/*.test.mjs 运行单元测试。

- `live-smoke.mjs` 独占巡检已运行的官方网易云。只连接官方主进程持有的回环端口与唯一的 `orpheus:` 页面。运行 `node tests/live-smoke.mjs` 将 JSON 输出到指定证据文件。先只读采样，再逐格核对样式、页面错误、控件、歌词和顶部标签。每格恢复后核对视图、媒体特性与窗口读数。页面隐藏但焦点仍在时允许已确认的反向操作。原生模式菜单或双向按钮缺少可核验语义时跳过该操作。闲置保留控件读数。页面离开前台或检测到输入时标记跳过。原生窗口与页面视口分开记录。报告区分页内版本与磁盘部署版本，缺少部分填色词时说明没有像素样本。浏览器性能域只提供主线程计数。顶层状态按整格汇总。全部跳过为 skipped，部分通过且其余跳过为 partial，整格全过为 passed。格失败、页面错误、恢复失败或中断为 failed。仅 failed 的退出码为 1。
- `live-smoke-fixture.mjs` 运行 `node tests/live-smoke-fixture.mjs <已有 Chrome 可执行文件> <隔离输出目录> [--headful]`。每组串行运行独立配置和回环页面。Chromium 116 无头模式缺少窗口能力时用前台窗口复验。保存正常、白块与闲置缺陷、切换后异常三组 JSON 和适用的 PNG。检查正例全绿、经典模式闲置对照通过、模拟缺陷有预期红例，以及媒体特性、原生模式、歌词设置与窗口恢复。
- `live-smoke.test.mjs` 用隔离会话复验全跳过。检查覆盖汇总和失败优先级。

- `watch-startup.test.mjs` 用虚拟时钟和假进程、端口与页面检查首次接管、退避、退出、独立启动和手动更新能力。用假 WebSocket 验证真实接管函数的暂时连接故障与重试上限。

- `watch-session.test.py` 编译隔离的 Watcher。运行 `python3 tests/watch-session.test.py <scratchpad 目录>` 检查会话身份与串行派发。附加 `--updates` 验证退出、重开与空闲应用。用虚拟时钟和信号桩检查定时、手动重排与唤醒。
- `watch-session-fixture.swift.in` 提供假工作区、子进程、更新器和虚拟时钟。

- `watch-health.test.py` 运行隔离的 single-dock 和 Finder 入口。用假 launchd、Dock 和签名验证运行状态、启动上限、同名任务保护与查询失败保护。运行 `python3 tests/watch-health.test.py <scratchpad 目录>`。

## 浏览器矩阵

在仓库根目录运行 `node tests/run-browser.mjs`。默认用系统 Chrome，跑两种动效和常规、窄、矮视口。
用 `node tests/run-browser.mjs fallback-clip --compat both --motion reduce --viewport 360x760` 单独对照像素。
设置 `MELO_CHROME116` 为本机旧版浏览器可执行文件，再加 `--engine chromium116` 跑原生 116。
重复 `--engine` 对照多引擎。自定义 Chromium 路径用 `--browser`。用 `--help` 查询尺寸、端口及超时选项。
`--graphics default` 由浏览器选择图形后端。`--graphics swiftshader` 强制请求 SwiftShader，供软件渲染对照。JSON 的 `graphics` 记录请求值。
用 `--artifacts` 保存像素夹具 PNG。退出码 0 表示全部格通过。
`--compat 116` 过滤响应内的 CSS 模板、样式块和样式表。原生 116 用于检查解析及运行行为。

[PROTOCOL]: Update this header on change, then check AGENTS.md
