<!-- [POS]: PR 描述模板。检查项与 CONTRIBUTING.md 一致。 -->
<!-- [PROTOCOL]: Update this header on change, then check AGENTS.md -->

## 改了什么

<!-- 一两句话说明改动和原因。关联的 Issue 写成 Fixes #编号。 -->

## 验证

<!-- 写明运行过的测试与结果。界面改动附截图或录屏。 -->

## 检查

- [ ] `node --test tests/*.test.mjs` 通过
- [ ] 改动页面代码或样式时，相关浏览器夹具通过，注入代码只用 Chromium 116 支持的写法
- [ ] 改动的文件头部说明与所在目录的 AGENTS.md 已同步
- [ ] `./build.zsh` 能完成构建
