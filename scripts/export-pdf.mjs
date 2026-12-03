#!/usr/bin/env node
/**
 * 把 /resume 页面导出成干净的 A4 PDF（无浏览器页眉页脚）。
 *
 * 用法：
 *   npm run pdf                     → print/何荣璨-简历-YYYY-MM-DD.pdf
 *   npm run pdf -- ./out/resume.pdf → 指定输出路径
 *
 * 依赖：本机已装 Chrome（或用 CHROME_PATH 指定），且已跑过 npm run build。
 */
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, statSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const CHROME =
  process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

if (!existsSync(path.join(DIST, 'resume', 'index.html'))) {
  console.error('✗ 未找到 dist/resume/index.html，请先执行 npm run build');
  process.exit(1);
}
if (!existsSync(CHROME)) {
  console.error(`✗ 未找到 Chrome：${CHROME}\n  可用 CHROME_PATH=/path/to/chrome 指定`);
  process.exit(1);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8',
};

const server = createServer((req, res) => {
  let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = path.join(DIST, rel);
  if (!file.startsWith(DIST)) {
    res.writeHead(403).end();
    return;
  }
  try {
    if (statSync(file).isDirectory()) file = path.join(file, 'index.html');
  } catch {
    /* 交给 readFileSync 报错 */
  }
  try {
    const body = readFileSync(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { port } = server.address();

const name = process.env.PDF_NAME || '何荣璨-简历';
const out = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(ROOT, 'print', `${name}-${new Date().toISOString().slice(0, 10)}.pdf`);
mkdirSync(path.dirname(out), { recursive: true });

// 独立 profile，避免被本机已运行的 Chrome 实例接管
const profile = path.join(tmpdir(), `resume-pdf-${process.pid}`);
// 先删旧产物：否则下面的轮询会立刻读到旧文件大小并误判为「已生成完成」
rmSync(out, { force: true });
const child = spawn(
  CHROME,
  [
    '--headless',
    '--disable-gpu',
    '--no-sandbox',
    `--user-data-dir=${profile}`,
    '--no-pdf-header-footer',
    '--virtual-time-budget=5000',
    `--print-to-pdf=${out}`,
    `http://127.0.0.1:${port}/resume/`,
  ],
  { stdio: 'ignore' },
);

// 新版 Chrome 打印完成后不一定自己退出，改为轮询产物文件大小稳定
await new Promise((resolve) => {
  let last = -1;
  let stable = 0;
  const timer = setInterval(() => {
    let size = 0;
    try {
      size = statSync(out).size;
    } catch {
      return;
    }
    if (size > 0 && size === last) {
      if (++stable >= 2) {
        clearInterval(timer);
        resolve();
      }
    } else {
      last = size;
      stable = 0;
    }
  }, 400);
  setTimeout(() => {
    clearInterval(timer);
    resolve();
  }, 45_000);
});

// 先确保 Chrome 真的退出，再清理临时 profile（否则 rmdir 会因文件被占用而抛错）
try {
  child.kill('SIGTERM');
} catch {
  /* 已退出 */
}
await new Promise((r) => {
  if (child.exitCode !== null) return r();
  const t = setTimeout(() => {
    try {
      child.kill('SIGKILL');
    } catch {
      /* 已退出 */
    }
    r();
  }, 3000);
  child.once('exit', () => {
    clearTimeout(t);
    r();
  });
});
server.close();
try {
  rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
} catch {
  /* 清理失败不影响产物，系统临时目录会自行回收 */
}

if (!existsSync(out)) {
  console.error('✗ 生成失败，Chrome 没有输出文件');
  process.exit(1);
}

const buf = readFileSync(out);
const pages = Number(buf.toString('latin1').match(/\/Count\s+(\d+)/)?.[1] ?? 0);
const kb = (buf.length / 1024).toFixed(0);
console.log(`✓ ${out}`);
console.log(`  页数 ${pages} · ${kb} KB · 无页眉页脚`);
if (pages > 2) console.log('  ⚠ 超过 2 页，检查 src/data/resume.json 文案长度或 @media print 间距');
