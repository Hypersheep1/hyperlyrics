/**
 * [INPUT]: page-source.mjs 提供带图标占位符的页面源码。build.zsh 传入版本号与输出路径。
 * [OUTPUT]: 写出 Resources/page.js。文件只含一个 __HL_ICONS__ 占位符，由 attach-player 在用户本机填入图标 JSON。
 * [POS]: 构建期入口。Node 只在构建与测试时需要，用户机器不运行它。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { writeFileSync } from 'node:fs';
import { bundleSource } from './page-source.mjs';

const [version, output] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version || '') || !output) {
  console.error('用法：node src/bundle-page.mjs <版本> <输出路径>');
  process.exit(64);
}
writeFileSync(output, bundleSource(version));
