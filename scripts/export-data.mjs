#!/usr/bin/env node
/**
 * 一次性迁移脚本：把 src/data/resume.ts 里的数据对象导出为 src/data/resume.json
 *
 * 前提：Node >= 22.18（默认启用 TS type stripping，可直接 import .ts）
 * 用法：node scripts/export-data.mjs
 *
 * 幂等：重复执行会覆盖 resume.json，并把上一版备份为 resume.json.bak
 */
import { writeFileSync, existsSync, copyFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const srcTs = path.join(root, 'src/data/resume.ts');
const outJson = path.join(root, 'src/data/resume.json');

/** 顶层导出键，顺序要与原文件一致，便于人工核对 */
const EXPORTS = [
  'meta',
  'profile',
  'education',
  'links',
  'advantages',
  'skills',
  'experiences',
  'projects',
  'minorProjects',
  'capabilityMigration',
  'fullstackDeliveries',
  'techSummary',
];

const mod = await import(pathToFileURL(srcTs).href);

const missing = EXPORTS.filter((key) => !(key in mod));
if (missing.length > 0) {
  console.error(`✗ resume.ts 缺少导出：${missing.join(', ')}`);
  process.exit(1);
}

const data = Object.fromEntries(EXPORTS.map((key) => [key, mod[key]]));
const json = `${JSON.stringify(data, null, 2)}\n`;

if (existsSync(outJson)) {
  copyFileSync(outJson, `${outJson}.bak`);
  console.log(`· 旧版已备份为 ${path.relative(root, outJson)}.bak`);
}

writeFileSync(outJson, json, 'utf8');

console.log(
  `✓ 写出 ${path.relative(root, outJson)}：${Buffer.byteLength(json)} 字节 / ${EXPORTS.length} 个顶层键`,
);
