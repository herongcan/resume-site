#!/usr/bin/env node
/**
 * 本地文案编辑器 —— 零依赖，只读写 src/data/resume.json
 *
 * 用法：npm run edit   （另开一个终端保持 npm run dev）
 * 只绑定 127.0.0.1，不对外网暴露；无鉴权、无数据库、无攻击面。
 *
 * 接口：
 *   GET  /             单页表单
 *   GET  /api/data     读取当前 JSON
 *   POST /api/data     校验 → 备份 resume.json.bak → 写回
 *   POST /api/avatar   上传头像（body 为图片二进制）→ 写入 public/avatar.<ext> → 回写 profile.avatar
 */
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, copyFileSync, existsSync, mkdirSync, unlinkSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseResumeMd, diffResume, resolveTarget } from './lib/md-resume.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const JSON_PATH = path.join(ROOT, 'src/data/resume.json');
const PUBLIC_DIR = path.join(ROOT, 'public');
const UI_PATH = path.join(import.meta.dirname, 'editor-ui.html');

const HOST = process.env.EDIT_HOST ?? '127.0.0.1';
const PORT = Number(process.env.EDIT_PORT ?? 4399);
const PREVIEW = process.env.PREVIEW_URL ?? 'http://localhost:4321/resume/';
const MAX_BODY = 2 * 1024 * 1024;
const MAX_AVATAR = 6 * 1024 * 1024;

const readData = () => JSON.parse(readFileSync(JSON_PATH, 'utf8'));

/** 只认文件头，不信任 content-type 与扩展名；顺带把格式定成白名单 */
function sniffImage(buf) {
  if (buf.length > 8 && buf[0] === 0x89 && buf.subarray(1, 4).toString('ascii') === 'PNG') return 'png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (
    buf.length > 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  return '';
}

/** 新增条目补齐站点必需的字段，避免渲染出 undefined 路由 */
function completeEntry(listName, md) {
  const item = JSON.parse(JSON.stringify(md ?? {}));

  if (listName === 'projects') {
    const inner = String(item.title ?? '').match(/[（(]([^）)]+)[）)]/);
    const guess = inner?.[1]?.match(/[a-z][a-z0-9-]{1,}/i)?.[0]?.toLowerCase();
    item.slug = item.slug || guess || `new-project-${Date.now().toString(36).slice(-4)}`;
    item.tagline = item.tagline || '（待补一句定位）';
    item.featured = item.featured ?? item._kind !== 'side';
    // tier 决定打印版归到哪一节：core（核心项目）/ personal（个人项目）/ minor（其他项目）
    item.tier = item.tier || 'personal';
  }
  if (listName === 'experiences') {
    if (!item.company || item.company === item.companyLegal) {
      item.company =
        String(item.companyLegal ?? '')
          .replace(/^深圳市?/, '')
          .replace(/股份有限公司$|科技有限公司$|有限公司$/, '') || '（待填简称）';
    }
  }
  if (listName === 'skills') {
    item.weight = item.weight ?? 0.6;
    item.proof = item.proof || '（待补：该技能对应的项目佐证）';
  }

  delete item._kind;
  delete item._meta;
  return item;
}

function send(res, status, payload, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof payload === 'string' || Buffer.isBuffer(payload) ? payload : JSON.stringify(payload));
}

const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

/** public/ 下的静态文件（目前只有头像），带路径穿越防护 */
function servePublic(url, res) {
  let rel;
  try {
    rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  } catch {
    return false;
  }
  if (!rel || rel.includes('..') || rel.includes('\0')) return false;

  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep) || !existsSync(file)) return false;
  if (!statSync(file).isFile()) return false;

  res.writeHead(200, {
    'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'cache-control': 'no-store',
  });
  res.end(readFileSync(file));
  return true;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `${HOST}:${PORT}`}`);

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    try {
      const html = readFileSync(UI_PATH, 'utf8').replaceAll('__PREVIEW_URL__', PREVIEW);
      return send(res, 200, html, 'text/html; charset=utf-8');
    } catch (err) {
      return send(res, 500, { ok: false, error: `页面读取失败：${err.message}` });
    }
  }

  if (req.method === 'GET' && url.pathname !== '/' && !url.pathname.startsWith('/api/')) {
    if (servePublic(url, res)) return;
  }

  if (url.pathname === '/api/data' && req.method === 'GET') {
    try {
      return send(res, 200, { ok: true, data: readData() });
    } catch (err) {
      return send(res, 500, { ok: false, error: `读取失败：${err.message}` });
    }
  }

  if (url.pathname === '/api/import' && req.method === 'POST') {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) {
        req.destroy();
        return send(res, 413, { ok: false, error: 'Markdown 超过 2MB' });
      }
      chunks.push(chunk);
    }

    let payload;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (err) {
      return send(res, 400, { ok: false, error: `请求解析失败：${err.message}` });
    }

    const markdown = payload?.markdown;
    if (typeof markdown !== 'string' || !markdown.trim()) {
      return send(res, 400, { ok: false, error: '没有收到 markdown 内容' });
    }

    try {
      const current = readData();
      const { parsed, warnings } = parseResumeMd(markdown);
      const { items, stats } = diffResume(parsed, current);
      return send(res, 200, {
        ok: true,
        filename: payload?.filename ?? '(未命名).md',
        warnings,
        stats,
        items,
      });
    } catch (err) {
      return send(res, 500, { ok: false, error: `解析失败：${err.message}` });
    }
  }

  if (url.pathname === '/api/apply-import' && req.method === 'POST') {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) {
        req.destroy();
        return send(res, 413, { ok: false, error: '请求体过大' });
      }
      chunks.push(chunk);
    }

    let payload;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (err) {
      return send(res, 400, { ok: false, error: `请求解析失败：${err.message}` });
    }

    const selected = Array.isArray(payload?.items) ? payload.items : [];
    if (!selected.length) {
      return send(res, 400, { ok: false, error: '没有选中任何条目' });
    }

    try {
      const data = readData();
      let applied = 0;
      const skipped = [];

      for (const it of selected) {
        if (!it?.kind) continue;

        if (it.kind === 'entry') {
          const listName = it.listName ?? String(it.path ?? '').replace('[]', '');
          if (!Array.isArray(data[listName])) {
            skipped.push(`${it.path}（未知列表）`);
            continue;
          }
          data[listName].push(completeEntry(listName, it.md));
          applied += 1;
        } else {
          const target = resolveTarget(data, it.path);
          if (!target) {
            skipped.push(it.path);
            continue;
          }
          target.node[target.key] = it.md;
          applied += 1;
        }
      }

      // 只回传数据，不落盘 —— 让用户在编辑器里预览确认后再 ⌘S
      return send(res, 200, { ok: true, applied, skipped, data });
    } catch (err) {
      return send(res, 500, { ok: false, error: `应用失败：${err.message}` });
    }
  }

  if (url.pathname === '/api/avatar' && req.method === 'POST') {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_AVATAR) {
        // 先回响应再掐断，否则客户端只看到连接被重置
        send(res, 413, { ok: false, error: '图片超过 6MB，请先压缩再传' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    }

    const buf = Buffer.concat(chunks);
    if (!buf.length) return send(res, 400, { ok: false, error: '没有收到图片数据' });

    const ext = sniffImage(buf);
    if (!ext) return send(res, 415, { ok: false, error: '只支持 PNG / JPG / WebP 图片' });

    try {
      mkdirSync(PUBLIC_DIR, { recursive: true });
      const avatar = `avatar.${ext}`;
      const target = path.join(PUBLIC_DIR, avatar);
      const replaced = existsSync(target);
      writeFileSync(target, buf);

      // 换格式时清掉旧扩展名，避免 public 里堆 avatar.png / avatar.jpg 两份
      for (const other of ['png', 'jpg', 'webp']) {
        if (other === ext) continue;
        const stale = path.join(PUBLIC_DIR, `avatar.${other}`);
        if (existsSync(stale)) unlinkSync(stale);
      }

      // 只用磁盘上的数据改一个字段，其余交给用户后续 ⌘S
      const data = readData();
      data.profile.avatar = avatar;
      copyFileSync(JSON_PATH, `${JSON_PATH}.bak`);
      writeFileSync(JSON_PATH, `${JSON.stringify(data, null, 2)}\n`, 'utf8');

      return send(res, 200, { ok: true, avatar, bytes: buf.length, replaced });
    } catch (err) {
      return send(res, 500, { ok: false, error: `写入失败：${err.message}` });
    }
  }

  if (url.pathname === '/api/data' && req.method === 'POST') {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) {
        req.destroy();
        return send(res, 413, { ok: false, error: '请求体超过 2MB' });
      }
      chunks.push(chunk);
    }

    let incoming;
    try {
      incoming = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (err) {
      return send(res, 400, { ok: false, error: `JSON 解析失败：${err.message}` });
    }

    try {
      const current = readData();

      // 结构守卫：顶层键必须完全对应，避免误删整块或写进不存在的字段
      const expected = Object.keys(current);
      const got = Object.keys(incoming ?? {});
      const missing = expected.filter((k) => !got.includes(k));
      const extra = got.filter((k) => !expected.includes(k));
      if (missing.length > 0 || extra.length > 0) {
        return send(res, 422, {
          ok: false,
          error: `顶层结构不合法｜缺少 [${missing.join(', ')}]｜多出 [${extra.join(', ')}]`,
        });
      }

      // 键顺序跟随原文件，保证 git diff 干净
      const ordered = Object.fromEntries(expected.map((k) => [k, incoming[k]]));
      const text = `${JSON.stringify(ordered, null, 2)}\n`;

      copyFileSync(JSON_PATH, `${JSON_PATH}.bak`);
      writeFileSync(JSON_PATH, text, 'utf8');

      return send(res, 200, {
        ok: true,
        bytes: Buffer.byteLength(text),
        lines: text.split('\n').length - 1,
        at: new Date().toISOString(),
      });
    } catch (err) {
      return send(res, 500, { ok: false, error: `写入失败：${err.message}` });
    }
  }

  return send(res, 404, { ok: false, error: `未找到 ${req.method} ${url.pathname}` });
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n✗ 端口 ${PORT} 已被占用。换一个：EDIT_PORT=4400 npm run edit\n`);
  } else {
    console.error(`\n✗ 启动失败：${err.message}\n`);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`
  文案编辑器   http://${HOST}:${PORT}
  预览地址     ${PREVIEW}
  数据文件     ${path.relative(ROOT, JSON_PATH)}
  自动备份     ${path.relative(ROOT, `${JSON_PATH}.bak`)}

  保存后 Astro 会热更新预览；Ctrl+C 退出。
`);
});
