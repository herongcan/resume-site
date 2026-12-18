#!/usr/bin/env node
/**
 * CHG-002 发布构建：把指定用户的 resume.json 临时同步为站点数据源，
 * 以 BASE_PATH=/u/<id> 构建到 PUBLISH_OUT，最后恢复模板源文件。
 *
 * 由 editor-server 的 /api/publish 调用；环境变量：
 *   RESUME_DATA_FILE  用户数据文件（必填）
 *   PUBLISH_OUT       构建输出目录（必填）
 *   BASE_PATH / SITE_URL  Astro 站点前缀（由 server 注入）
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, 'src/data/resume.json');
const dataFile = process.env.RESUME_DATA_FILE;
const out = process.env.PUBLISH_OUT;
if (!dataFile || !out) {
  console.error('需要 RESUME_DATA_FILE 与 PUBLISH_OUT');
  process.exit(2);
}
if (!path.resolve(dataFile).startsWith(path.resolve(ROOT) + path.sep) &&
    !path.resolve(dataFile).startsWith(path.resolve(process.env.DATA_ROOT ?? '/nonexist') + path.sep)) {
  console.error('RESUME_DATA_FILE 路径不在允许范围');
  process.exit(2);
}

const backup = `${SRC}.publishing-backup`;
const restore = () => {
  if (existsSync(backup)) {
    copyFileSync(backup, SRC);
    rmSync(backup);
  }
};

copyFileSync(SRC, backup);
mkdirSync(out, { recursive: true });
let code = 0;
try {
  copyFileSync(dataFile, SRC);
  const r = spawnSync(process.execPath, [
    path.join(ROOT, 'node_modules/astro/bin/astro.mjs'), 'build',
    '--outDir', out,
    '--base', process.env.BASE_PATH ?? '/',
    '--site', process.env.SITE_BASE_URL ?? process.env.SITE_URL ?? '',
  ], { cwd: ROOT, env: process.env, stdio: 'inherit' });
  code = r.status ?? 1;
} finally {
  restore();
}
process.exit(code);
