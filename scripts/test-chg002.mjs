// CHG-002 验收测试：多用户在线编辑器。先于实现编写，旧代码应失败。
// 运行：node scripts/test-chg002.mjs
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, copyFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA_ROOT = mkdtempSync(path.join(os.tmpdir(), 'chg002-'));
const PORT = 4400 + Math.floor(Math.random() * 300);
const BASE = `http://127.0.0.1:${PORT}`;
const SECRET = 'chg002-test-secret';
const FAKE_BUILD = path.join(ROOT, 'scripts', '.chg002-fake-build.mjs');
const ctrlPath = path.join(ROOT, 'scripts', 'ctrl.json');
const publishLog = path.join(process.env.TMPDIR ?? '/tmp', 'chg002-publish.log');
process.env.PUBLISH_LOG = publishLog;

const results = [];
const check = (ac, name, ok, detail = '') => {
  results.push({ ac, name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${ac} ${name}${detail ? '  ' + detail : ''}`);
};

const setCtrl = (o) => writeFileSync(ctrlPath, JSON.stringify(o));
setCtrl({ tag: 'v1', sleep: 0, fail: false });
try { rmSync(publishLog); } catch { /* ignore */ }

// ── AC-06 建号：口令只显示一次、lib 不存明文、非法 id 被拒 ──
function addUser(id, json = true) {
  const args = [path.join(ROOT, 'scripts', 'add-user.mjs'), id, ...(json ? ['--json'] : [])];
  return spawnSync(process.execPath, args, {
    cwd: ROOT,
    env: { ...process.env, DATA_ROOT, AUTH_SECRET: SECRET },
    encoding: 'utf8',
  });
}
let alicePwd = '';
let bobPwd = '';
try {
  const a = addUser('alice');
  const b = addUser('bob');
  const okRun = a.status === 0 && b.status === 0;
  try {
    alicePwd = JSON.parse(a.stdout).password;
    bobPwd = JSON.parse(b.stdout).password;
  } catch { /* 解析失败即视为未拿到口令 */ }
  const lib = JSON.parse(readFileSync(path.join(DATA_ROOT, 'users.json'), 'utf8'));
  const noPlain = !JSON.stringify(lib).includes(alicePwd) && !JSON.stringify(lib).includes(bobPwd);
  check('AC-06', '建号生成口令且不存明文', okRun && !!alicePwd && !!bobPwd && noPlain,
    `status=${a.status}/${b.status} pwd=${!!alicePwd && !!bobPwd} noPlain=${noPlain}`);
  const bad = addUser('../admin');
  const bad2 = addUser('A');
  check('AC-12', '非法 id 被拒', bad.status !== 0 && bad2.status !== 0,
    `../admin=${bad.status} A=${bad2.status}`);
} catch (e) {
  check('AC-06', '建号生成口令且不存明文', false, e.message);
  check('AC-12', '非法 id 被拒', false, e.message);
}

// 启动服务（多用户模式）
const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'editor-server.mjs')], {
  cwd: ROOT,
  env: {
    ...process.env,
    MULTI_USER: '1',
    DATA_ROOT,
    AUTH_SECRET: SECRET,
    EDIT_HOST: '127.0.0.1',
    EDIT_PORT: String(PORT),
    PREVIEW_URL: `${BASE}/u/alice/`,
    SITE_BASE_URL: BASE,
    PUBLISH_CMD: `${process.execPath} ${FAKE_BUILD}`,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (c) => (serverLog += c));
child.stderr.on('data', (c) => (serverLog += c));

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/whoami'); if (r.ok || r.status === 401) return; } catch { /* not up */ }
    await sleep(100);
  }
  throw new Error('server did not start: ' + serverLog.slice(-500));
}
const req = async (p, opts = {}) => fetch(BASE + p, { redirect: 'manual', ...opts });

try {
  await waitUp();

  // ── AC-07 登录页 / 错误口令 ──
  const rootRes = await req('/');
  const html = await rootRes.text();
  const hasLogin = html.includes('api/login') || html.includes('登录');
  const wrong = await req('/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'alice', password: 'wrong-password' }),
  });
  check('AC-07', '未登录见登录页且错口令被拒', rootRes.ok && hasLogin && wrong.status === 401,
    `root=${rootRes.status} loginForm=${hasLogin} wrong=${wrong.status}`);

  // 正确登录，拿 cookie
  const login = await req('/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'alice', password: alicePwd }),
  });
  const setCookie = login.headers.get('set-cookie') ?? '';
  const cookieA = setCookie.split(';')[0];
  const who = await req('/api/whoami', { headers: { cookie: cookieA } });
  const whoJson = await who.json().catch(() => ({}));
  check('AC-07', '正确口令登录并返回会话', login.ok && who.ok && whoJson.id === 'alice',
    `login=${login.status} who=${who.status} id=${whoJson.id}`);

  // ── AC-08 用户隔离（含伪造 id 参数）──
  const dataA = await req('/api/data', { headers: { cookie: cookieA } });
  const jsonA = await dataA.json().catch(() => ({}));
  const fakeParam = await req('/api/data?id=bob', { headers: { cookie: cookieA } });
  const fakeJson = await fakeParam.json().catch(() => ({}));
  const isolated = dataA.ok && fakeParam.ok &&
    JSON.stringify(jsonA) === JSON.stringify(fakeJson) &&
    JSON.stringify(jsonA.data ?? jsonA).length > 100;
  check('AC-08', '按会话隔离且忽略伪造 id', isolated,
    `data=${dataA.status} fake=${fakeParam.status} same=${JSON.stringify(jsonA) === JSON.stringify(fakeJson)}`);

  // ── AC-09 rev 防覆盖 + .bak ──
  const rev = jsonA.rev;
  const save1 = await req('/api/data', {
    method: 'POST', headers: { cookie: cookieA, 'content-type': 'application/json' },
    body: JSON.stringify({ data: jsonA.data, rev }),
  });
  const save1Json = await save1.json().catch(() => ({}));
  const save2 = await req('/api/data', {
    method: 'POST', headers: { cookie: cookieA, 'content-type': 'application/json' },
    body: JSON.stringify({ data: jsonA.data, rev: String(rev) + '-stale' }),
  });
  const bakExists = existsSync(path.join(DATA_ROOT, 'users', 'alice', 'resume.json.bak'));
  check('AC-09', '保存生成 .bak 且旧 rev 被 409 拒绝',
    save1.ok && save2.status === 409 && bakExists,
    `save1=${save1.status} stale=${save2.status} bak=${bakExists}`);

  // ── AC-10 发布产出站点、路径带前缀 ──
  setCtrl({ tag: 'v1', sleep: 60, fail: false });
  const pub1 = await req('/api/publish', { method: 'POST', headers: { cookie: cookieA } });
  const pubJson = await pub1.json().catch(() => ({}));
  const siteFile = path.join(DATA_ROOT, 'sites', 'alice', 'index.html');
  const siteOk = pub1.ok && existsSync(siteFile) && readFileSync(siteFile, 'utf8').includes('v1') &&
    String(pubJson.url ?? '').includes('/u/alice/');
  check('AC-10', '发布产出站点且链接带 /u/<id>/', siteOk,
    `pub=${pub1.status} file=${existsSync(siteFile)} url=${pubJson.url} err=${String(pubJson.error).slice(-800)}`);

  // ── AC-11 并发串行 + 失败保留旧站点 ──
  setCtrl({ tag: 'v2', sleep: 160, fail: false });
  const p1 = req('/api/publish', { method: 'POST', headers: { cookie: cookieA } });
  setCtrl({ tag: 'v3', sleep: 0, fail: false });
  const p2 = req('/api/publish', { method: 'POST', headers: { cookie: cookieA } });
  await Promise.all([p1, p2]);
  const log = readFileSync(publishLog, 'utf8').trim().split('\n');
  // 串行 = 每条 start 后紧跟 end，无 start,start 相邻
  let serial = true;
  for (let i = 0; i < log.length; i++) {
    if (log[i].startsWith('start:') && i + 1 < log.length && log[i + 1].startsWith('start:')) serial = false;
  }
  setCtrl({ tag: 'broken', sleep: 0, fail: true });
  const pubFail = await req('/api/publish', { method: 'POST', headers: { cookie: cookieA } });
  const afterFail = readFileSync(siteFile, 'utf8');
  check('AC-11', '发布串行且失败保留旧站点', serial && pubFail.status >= 400 && !afterFail.includes('broken'),
    `serial=${serial} fail=${pubFail.status} kept=${!afterFail.includes('broken')} log=${log.slice(-4).join(',')}`);
} catch (e) {
  check('AC-TEST', '测试执行异常', false, e.message);
}

child.kill('SIGTERM');
await sleep(200);
try { rmSync(ctrlPath); } catch { /* ignore */ }
try { rmSync(DATA_ROOT, { recursive: true, force: true }); } catch { /* ignore */ }

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
