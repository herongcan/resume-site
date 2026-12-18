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
import { createHash, createHmac, timingSafeEqual, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, copyFileSync, existsSync, mkdirSync, unlinkSync, statSync, renameSync, rmSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { parseResumeMd, diffResume, resolveTarget } from './lib/md-resume.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const UI_PATH = path.join(import.meta.dirname, 'editor-ui.html');

const HOST = process.env.EDIT_HOST ?? '127.0.0.1';
const PORT = Number(process.env.EDIT_PORT ?? 4399);
const PREVIEW = process.env.PREVIEW_URL ?? 'http://localhost:4321/resume/';
const MAX_BODY = 2 * 1024 * 1024;
const MAX_AVATAR = 6 * 1024 * 1024;

// ── CHG-002 多用户模式：MULTI_USER=1 时按会话隔离数据目录 ──
const MULTI = process.env.MULTI_USER === '1';
const DATA_ROOT = process.env.DATA_ROOT ?? path.join(ROOT, '.resume-tool');
const USERS_DB = path.join(DATA_ROOT, 'users.json');
const AUTH_SECRET = process.env.AUTH_SECRET ?? randomBytes(24).toString('hex');
const SITE_BASE_URL = process.env.SITE_BASE_URL ?? `http://${HOST}:${PORT}`;
const PUBLISH_CMD = process.env.PUBLISH_CMD ?? `${process.execPath} ${path.join(import.meta.dirname, 'publish-build.mjs')}`;
const ID_RE = /^[a-z0-9-]{2,32}$/;

// ── CHG-004 预览模式 ──
// build（默认，向后兼容）：每次保存跑完整 astro build 到 /u/<id>/preview/，慢但各用户隔离。
// dev：单实例常驻 astro dev server，保存时把当前用户数据同步到共享 resume.json 触发 HMR，秒级。
//      代价：所有会话共享同一份预览数据，最后保存的人决定预览内容（个人工具可接受）。
const PREVIEW_MODE = process.env.PREVIEW_MODE === 'dev' ? 'dev' : 'build';
const DEV_HOST = process.env.DEV_HOST ?? '127.0.0.1';
const DEV_PORT = Number(process.env.DEV_PORT ?? 4321);
const DEV_BASE = process.env.DEV_BASE ?? '/preview';
const DEV_URL = `${SITE_BASE_URL}${DEV_BASE}/resume/`;
// 可替换 dev server 启动命令（测试注入假进程用），默认真实 astro dev
const DEV_CMD = process.env.DEV_CMD;

const users = () => (existsSync(USERS_DB) ? JSON.parse(readFileSync(USERS_DB, 'utf8')) : {});
const userDir = (id) => path.join(DATA_ROOT, 'users', id);
const dataPath = (id) => (MULTI ? path.join(userDir(id), 'resume.json') : path.join(ROOT, 'src/data/resume.json'));
const publicDir = (id) => (MULTI ? path.join(userDir(id), 'public') : path.join(ROOT, 'public'));
const siteDir = (id) => path.join(DATA_ROOT, 'sites', id);

/** HMAC 签名的会话 cookie：rt_session=<id>.<sig> */
function signSession(id) {
  return `${id}.${createHmac('sha256', AUTH_SECRET).update(id).digest('base64url')}`;
}
function readSession(req) {
  const raw = String(req.headers.cookie ?? '')
    .split(';')
    .map((s) => s.trim())
    .find((s) => s.startsWith('rt_session='));
  if (!raw) return null;
  const token = raw.slice('rt_session='.length);
  const dot = token.lastIndexOf('.');
  if (dot < 1) return null;
  const id = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!ID_RE.test(id)) return null;
  const expect = createHmac('sha256', AUTH_SECRET).update(id).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  return a.length === b.length && timingSafeEqual(a, b) ? id : null;
}
/** 当前请求的身份：单用户模式恒为 anonymous；多用户模式需有效 cookie，否则 null */
const identity = (req) => (MULTI ? readSession(req) : 'anonymous');

const readData = (id) => JSON.parse(readFileSync(dataPath(id), 'utf8'));
/** 文件内容指纹：页面保存时带上打开时的指纹，磁盘已变则拒绝，防止旧页面覆盖新内容 */
const fileRev = (id) => createHash('sha256').update(readFileSync(dataPath(id))).digest('hex').slice(0, 16);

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
function servePublic(url, res, id) {
  let rel;
  try {
    rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  } catch {
    return false;
  }
  if (!rel || rel.includes('..') || rel.includes('\0')) return false;

  const dir = publicDir(id);
  const file = path.join(dir, rel);
  if (!file.startsWith(dir + path.sep) || !existsSync(file)) return false;
  if (!statSync(file).isFile()) return false;

  res.writeHead(200, {
    'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'cache-control': 'no-store',
  });
  res.end(readFileSync(file));
  return true;
}

// ── CHG-004 dev 预览：单实例常驻 astro dev，保存时切数据源触发 HMR ──
const SHARED_DATA = path.join(ROOT, 'src/data/resume.json');
const SHARED_PUBLIC = path.join(ROOT, 'public');
let devChild = null;

/** 把某个用户的数据与头像同步到 dev server 读取的共享源（同步，毫秒级） */
function syncDevSource(id) {
  copyFileSync(dataPath(id), SHARED_DATA);
  try {
    mkdirSync(SHARED_PUBLIC, { recursive: true });
    const from = publicDir(id);
    if (existsSync(from)) {
      for (const f of readdirSync(from)) {
        if (/^avatar\.(png|jpg|webp)$/.test(f)) copyFileSync(path.join(from, f), path.join(SHARED_PUBLIC, f));
      }
    }
  } catch {}
}

/** 懒启动 dev server：dev 模式且首次保存/手动触达时才拉起，单实例复用 */
function ensureDevServer() {
  if (devChild || PREVIEW_MODE !== 'dev') return;
  const bin = path.join(ROOT, 'node_modules/astro/bin/astro.mjs');
  const [cmd, ...args] = DEV_CMD
    ? DEV_CMD.split(/\s+/)
    : [process.execPath, bin, 'dev', '--host', DEV_HOST, '--port', String(DEV_PORT)];
  devChild = spawn(cmd, args, {
    cwd: ROOT,
    env: { ...process.env, BASE_PATH: DEV_BASE, SITE_URL: SITE_BASE_URL },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  devChild.stdout.on('data', (d) => process.stdout.write(`[dev] ${d}`));
  devChild.stderr.on('data', (d) => process.stderr.write(`[dev] ${d}`));
  devChild.on('exit', (code) => {
    devChild = null;
    if (code) console.error(`[dev] dev server 异常退出（${code}），下次保存会重启`);
  });
}

function stopDevServer() {
  if (devChild) { try { devChild.kill('SIGTERM'); } catch {} devChild = null; }
}
process.on('exit', stopDevServer);
process.on('SIGINT', () => { stopDevServer(); process.exit(0); });
process.on('SIGTERM', () => { stopDevServer(); process.exit(0); });

// ── CHG-002 发布队列：串行执行，失败保留旧版本 ──
const execFileAsync = promisify(execFile);
let publishTail = Promise.resolve();
function enqueuePublish(id) {
  const job = publishTail.then(() => runPublish(id), () => runPublish(id));
  publishTail = job.catch(() => {});
  return job;
}

// ── CHG-003 预览：保存后自动构建到 /u/<id>/preview/，与发布共用串行队列 ──
const previewDir = (id) => path.join(siteDir(id), 'preview');
/** 每用户预览状态：seq 单调增、building 标记、dirty 合并连续保存 */
const PREVIEW_STATE = new Map();
const previewState = (id) => {
  let st = PREVIEW_STATE.get(id);
  if (!st) { st = { seq: 0, building: false, dirty: false, lastError: '' }; PREVIEW_STATE.set(id, st); }
  return st;
};

/** 入队一次预览构建：已在构建/已脏则只标脏（连续保存合并为一轮），复用发布队列保证不并发 */
function enqueuePreview(id) {
  const st = previewState(id);
  st.dirty = true;
  if (st.building) return Promise.resolve();
  st.building = true;
  let firstError = '';
  const job = publishTail.then(async () => {
    // 消费脏标记：构建期间又来保存则再跑一轮，直到队列干净
    while (st.dirty) {
      st.dirty = false;
      try {
        await buildPreviewOnce(id);
        st.seq += 1;
        st.lastError = '';
      } catch (err) {
        st.lastError = String(err.message ?? err).slice(-500);
        if (!firstError) firstError = st.lastError;
      }
    }
    st.building = false;
    if (firstError) throw new Error(firstError);
  }, () => {
    st.dirty = false;
    st.building = false;
    throw new Error('预览队列被前序任务中断');
  });
  publishTail = job.catch(() => {});
  return job;
}

/** 单轮预览构建：构建到 staging 再原子切换 preview/，不碰正式站点 */
async function buildPreviewOnce(id) {
  const dest = previewDir(id);
  const staging = `${dest}.staging`;
  rmSync(staging, { recursive: true, force: true });
  const [cmd, ...args] = PUBLISH_CMD.split(/\s+/);
  try {
    await execFileAsync(cmd, args, {
      cwd: ROOT,
      env: {
        ...process.env,
        BASE_PATH: `/u/${id}/preview`,
        SITE_URL: `${SITE_BASE_URL}/u/${id}/preview`,
        PUBLISH_OUT: staging,
        RESUME_DATA_FILE: dataPath(id),
      },
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch (err) {
    rmSync(staging, { recursive: true, force: true });
    throw new Error((err.stderr || err.stdout || err.message || '').toString().slice(-600));
  }
  const backup = `${dest}.old`;
  rmSync(backup, { recursive: true, force: true });
  if (existsSync(dest)) renameSync(dest, backup);
  try {
    renameSync(staging, dest);
  } catch (err) {
    if (existsSync(backup)) renameSync(backup, dest);
    throw err;
  }
  rmSync(backup, { recursive: true, force: true });
}

async function runPublish(id) {
  const dest = siteDir(id);
  const staging = `${dest}.staging`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  const [cmd, ...args] = PUBLISH_CMD.split(/\s+/);
  try {
    await execFileAsync(cmd, args, {
      cwd: ROOT,
      env: {
        ...process.env,
        BASE_PATH: `/u/${id}`,
        SITE_URL: `${SITE_BASE_URL}/u/${id}`,
        PUBLISH_OUT: staging,
        RESUME_DATA_FILE: dataPath(id),
      },
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch (err) {
    rmSync(staging, { recursive: true, force: true });
    throw new Error((err.stderr || err.stdout || err.message || '').toString().slice(-600));
  }
  // 原子切换：先删旧站点再改名，两失败都不影响 staging 之外的可用版本
  // CHG-003：旧站点里的 preview/ 子目录要保留，否则发布后预览 404
  const backup = `${dest}.old`;
  const keptPreview = path.join(DATA_ROOT, `.preview-keep-${id}`);
  rmSync(backup, { recursive: true, force: true });
  rmSync(keptPreview, { recursive: true, force: true });
  if (existsSync(previewDir(id))) renameSync(previewDir(id), keptPreview);
  if (existsSync(dest)) renameSync(dest, backup);
  try {
    renameSync(staging, dest);
  } catch (err) {
    if (existsSync(backup)) renameSync(backup, dest);
    if (existsSync(keptPreview)) renameSync(keptPreview, previewDir(id));
    throw err;
  }
  if (existsSync(keptPreview)) renameSync(keptPreview, previewDir(id));
  rmSync(backup, { recursive: true, force: true });
  const db = users();
  if (db[id]) { db[id].publishedAt = new Date().toISOString(); writeFileSync(USERS_DB, `${JSON.stringify(db, null, 2)}\n`, 'utf8'); }
  return { ok: true, url: `${SITE_BASE_URL}/u/${id}/`, publishedAt: db[id]?.publishedAt };
}

const LOGIN_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>简历站编辑器 · 登录</title>
<style>body{font-family:-apple-system,"PingFang SC",sans-serif;background:#0f1114;color:#e8eaed;display:grid;place-items:center;min-height:100vh;margin:0}
form{background:#191c21;border:1px solid #2c3138;border-radius:12px;padding:32px;width:320px}
h1{font-size:18px;margin:0 0 20px}label{display:block;font-size:13px;color:#9aa0a6;margin:12px 0 4px}
input{width:100%;box-sizing:border-box;background:#0f1114;border:1px solid #2c3138;border-radius:6px;color:#e8eaed;padding:10px;font-size:14px}
button{margin-top:20px;width:100%;background:#4c8bf5;border:0;border-radius:6px;color:#fff;padding:11px;font-size:14px;cursor:pointer}
#e{color:#ff7b72;font-size:13px;min-height:18px;margin-top:10px}</style></head><body>
<form id="f"><h1>简历站编辑器</h1><label>用户名</label><input id="u" autocomplete="username" required>
<label>口令</label><input id="p" type="password" autocomplete="current-password" required>
<div id="e"></div><button type="submit">登录</button></form>
<script>document.getElementById('f').addEventListener('submit',async e=>{e.preventDefault();
const e1=document.getElementById('e');e1.textContent='';
try{const r=await fetch('api/login',{method:'POST',headers:{'content-type':'application/json'},
body:JSON.stringify({id:document.getElementById('u').value.trim(),password:document.getElementById('p').value})});
if(r.ok)location.reload();else e1.textContent='用户名或口令错误';}catch{x=>e1.textContent='网络错误';}});</script>
</body></html>`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? `${HOST}:${PORT}`}`);
  const id = identity(req);
  const needAuth = MULTI && !id;

  // ── 多用户鉴权接口 ──
  if (url.pathname === '/api/login' && req.method === 'POST') {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > MAX_BODY) { req.destroy(); return send(res, 413, { ok: false, error: '请求体过大' }); }
      chunks.push(c);
    }
    let payload;
    try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { payload = {}; }
    const uid = String(payload?.id ?? '');
    const db = users();
    const rec = ID_RE.test(uid) ? db[uid] : null;
    const hash = rec ? createHash('sha256').update(`${rec.salt}:${String(payload?.password ?? '')}`).digest() : Buffer.alloc(0);
    const expect = rec ? Buffer.from(rec.hash, 'hex') : Buffer.alloc(1);
    const ok = !!rec && hash.length === expect.length && timingSafeEqual(hash, expect);
    if (!ok) return send(res, 401, { ok: false, error: '用户名或口令错误' });
    res.setHeader('set-cookie', `rt_session=${signSession(uid)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`);
    return send(res, 200, { ok: true, id: uid });
  }
  if (url.pathname === '/api/logout' && req.method === 'POST') {
    res.setHeader('set-cookie', 'rt_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
    return send(res, 200, { ok: true });
  }
  if (url.pathname === '/api/whoami' && req.method === 'GET') {
    return id
      ? send(res, 200, { ok: true, id })
      : (MULTI ? send(res, 401, { ok: false }) : send(res, 200, { ok: true, id: 'anonymous' }));
  }

  if (needAuth && url.pathname === '/') {
    return send(res, 200, LOGIN_HTML, 'text/html; charset=utf-8');
  }
  if (needAuth && !url.pathname.startsWith('/api/')) {
    return send(res, 401, { ok: false, error: '请先登录' });
  }
  if (needAuth && url.pathname.startsWith('/api/') && url.pathname !== '/api/login' && url.pathname !== '/api/whoami') {
    return send(res, 401, { ok: false, error: '会话无效，请重新登录' });
  }

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    try {
      const preview = !MULTI ? PREVIEW : (PREVIEW_MODE === 'dev' ? DEV_URL : `${SITE_BASE_URL}/u/${id}/preview/`);
      const html = readFileSync(UI_PATH, 'utf8').replaceAll('__PREVIEW_URL__', preview);
      return send(res, 200, html, 'text/html; charset=utf-8');
    } catch (err) {
      return send(res, 500, { ok: false, error: `页面读取失败：${err.message}` });
    }
  }

  if (req.method === 'GET' && url.pathname !== '/' && !url.pathname.startsWith('/api/')) {
    if (servePublic(url, res, id)) return;
  }

  if (url.pathname === '/api/data' && req.method === 'GET') {
    try {
      return send(res, 200, { ok: true, data: readData(id), rev: fileRev(id) });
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
      const current = readData(id);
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
      const data = readData(id);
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
      mkdirSync(publicDir(id), { recursive: true });
      const avatar = `avatar.${ext}`;
      const target = path.join(publicDir(id), avatar);
      const replaced = existsSync(target);
      writeFileSync(target, buf);

      // 换格式时清掉旧扩展名，避免 public 里堆 avatar.png / avatar.jpg 两份
      for (const other of ['png', 'jpg', 'webp']) {
        if (other === ext) continue;
        const stale = path.join(publicDir(id), `avatar.${other}`);
        if (existsSync(stale)) unlinkSync(stale);
      }

      // 只用磁盘上的数据改一个字段，其余交给用户后续 ⌘S
      const data = readData(id);
      data.profile.avatar = avatar;
      copyFileSync(dataPath(id), `${dataPath(id)}.bak`);
      writeFileSync(dataPath(id), `${JSON.stringify(data, null, 2)}\n`, 'utf8');

      // dev 模式：头像与数据即时同步到共享源，HMR 刷新预览
      if (MULTI && PREVIEW_MODE === 'dev') {
        syncDevSource(id);
        ensureDevServer();
        previewState(id).seq += 1;
      }

      return send(res, 200, { ok: true, avatar, bytes: buf.length, replaced, rev: fileRev(id) });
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

    // 新协议：{ data, rev }；不带 rev 的旧页面直接拒绝，避免用过期内存覆盖磁盘
    const wrapped = incoming && typeof incoming === 'object' && !Array.isArray(incoming) && 'data' in incoming;
    const rev = wrapped ? incoming.rev : undefined;
    const data = wrapped ? incoming.data : incoming;
    const currentRev = fileRev(id);
    if (typeof rev !== 'string' || rev !== currentRev) {
      return send(res, 409, {
        ok: false,
        code: 'STALE',
        error: '磁盘数据已在别处被修改（或页面版本过旧），本次保存已拒绝。请刷新页面（⌘R）重新载入后再改，避免互相覆盖。',
      });
    }
    incoming = data;

    try {
      const current = readData(id);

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

      copyFileSync(dataPath(id), `${dataPath(id)}.bak`);
      writeFileSync(dataPath(id), text, 'utf8');

      // CHG-003/004：dev 模式保存即同步数据源触发 HMR（秒级）；
      // build 模式异步排队重建预览（fire-and-forget）。单用户模式不触发。
      if (MULTI) {
        if (PREVIEW_MODE === 'dev') {
          syncDevSource(id);
          ensureDevServer();
          const st = previewState(id);
          st.seq += 1;
        } else {
          enqueuePreview(id).catch(() => {});
        }
      }

      return send(res, 200, {
        ok: true,
        bytes: Buffer.byteLength(text),
        lines: text.split('\n').length - 1,
        at: new Date().toISOString(),
        rev: fileRev(id),
      });
    } catch (err) {
      return send(res, 500, { ok: false, error: `写入失败：${err.message}` });
    }
  }

  // ── CHG-002 发布：全局串行队列，失败保留旧站点 ──
  if (url.pathname === '/api/publish' && req.method === 'POST') {
    try {
      const result = await enqueuePublish(id);
      return send(res, 200, result);
    } catch (err) {
      return send(res, 500, { ok: false, error: `发布失败：${err.message}` });
    }
  }

  // ── CHG-003 预览状态：保存后客户端轮询 seq 变化决定是否刷新 iframe ──
  if (url.pathname === '/api/preview/status' && req.method === 'GET') {
    const st = previewState(id);
    const url = PREVIEW_MODE === 'dev' ? DEV_URL : `${SITE_BASE_URL}/u/${id}/preview/`;
    return send(res, 200, {
      ok: true,
      mode: PREVIEW_MODE,
      seq: st.seq,
      building: st.building,
      url,
      ...(st.lastError ? { error: st.lastError } : {}),
    });
  }

  // ── CHG-003 手动重建预览：等待构建完成再返回 ──
  if (url.pathname === '/api/preview' && req.method === 'POST') {
    if (!MULTI) return send(res, 400, { ok: false, error: '单用户模式无需预览构建' });
    if (PREVIEW_MODE === 'dev') {
      syncDevSource(id);
      ensureDevServer();
      const st = previewState(id);
      st.seq += 1;
      return send(res, 200, { ok: true, mode: 'dev', seq: st.seq, url: DEV_URL });
    }
    try {
      await enqueuePreview(id);
      const st = previewState(id);
      return send(res, 200, { ok: true, mode: 'build', seq: st.seq, url: `${SITE_BASE_URL}/u/${id}/preview/`, ...(st.lastError ? { error: st.lastError } : {}) });
    } catch (err) {
      return send(res, 500, { ok: false, error: `预览构建失败：${err.message}` });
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
  if (MULTI) {
    console.log(`
  多用户简历站编辑器  http://${HOST}:${PORT}/edit/
  数据根目录   ${DATA_ROOT}
  站点根目录   ${path.join(DATA_ROOT, 'sites')}
  会话签名     HMAC-SHA256(AUTH_SECRET)

  预览模式     ${PREVIEW_MODE === 'dev' ? 'dev（单实例 HMR，保存即刷新，各会话共享预览数据）' : 'build（每次保存重建，用户隔离）'}
  登录后可编辑、发布到 /u/<id>/；Ctrl+C 退出。
`);
  } else {
    console.log(`
  文案编辑器   http://${HOST}:${PORT}
  预览地址     ${PREVIEW}
  数据文件     ${path.relative(ROOT, dataPath('anonymous'))}
  自动备份     ${path.relative(ROOT, `${dataPath('anonymous')}.bak`)}

  保存后 Astro 会热更新预览；Ctrl+C 退出。
`);
  }
});
