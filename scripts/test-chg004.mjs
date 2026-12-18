// CHG-004 验收测试：单实例 dev 预览 —— 保存即同步共享源、HMR 模式秒级、用户隔离让位于共享。
// 运行：node scripts/test-chg004.mjs
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA_ROOT = mkdtempSync(path.join(os.tmpdir(), 'chg004-'));
const PORT = 4700 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;
const SECRET = 'chg004-test-secret';
const FAKE_DEV = path.join(ROOT, 'scripts', '.chg004-fake-dev.mjs');
const devLog = path.join(DATA_ROOT, 'dev.log');
const SHARED_DATA = path.join(ROOT, 'src/data/resume.json');
const backup = readFileSync(SHARED_DATA);

const results = [];
const check = (ac, name, ok, detail = '') => {
  results.push({ ac, name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${ac} ${name}${detail ? '  ' + detail : ''}`);
};

const mkUser = (id) => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'add-user.mjs'), id, '--json'], {
    cwd: ROOT, env: { ...process.env, DATA_ROOT, AUTH_SECRET: SECRET }, encoding: 'utf8',
  });
  return JSON.parse(r.stdout).password;
};
const alicePwd = mkUser('alice');
const bobPwd = mkUser('bob');

const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'editor-server.mjs')], {
  cwd: ROOT,
  env: {
    ...process.env,
    MULTI_USER: '1', DATA_ROOT, AUTH_SECRET: SECRET,
    EDIT_HOST: '127.0.0.1', EDIT_PORT: String(PORT),
    SITE_BASE_URL: BASE,
    PREVIEW_MODE: 'dev',
    DEV_CMD: `${process.execPath} ${FAKE_DEV}`,
    FAKE_DEV_LOG: devLog,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
child.stdout.on('data', (c) => (serverLog += c));
child.stderr.on('data', (c) => (serverLog += c));

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/whoami'); if (r.ok || r.status === 401) return; } catch {}
    await sleep(100);
  }
  throw new Error('server did not start: ' + serverLog.slice(-500));
}
const req = async (p, opts = {}) => fetch(BASE + p, { redirect: 'manual', ...opts });
async function login(id, pwd) {
  const r = await req('/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, password: pwd }),
  });
  return (r.headers.get('set-cookie') ?? '').split(';')[0];
}

try {
  await waitUp();
  const aliceCookie = await login('alice', alicePwd);
  const HA = { cookie: aliceCookie, 'content-type': 'application/json' };

  // AC-21 页面与状态接口指向 /preview/resume/，并返回 mode=dev
  const ui = await (await req('/', { headers: HA })).text();
  check('AC-21', '预览地址指向 dev 子路径', ui.includes('/preview/resume/'),
    `hasUrl=${ui.includes('/preview/resume/')}`);
  let st = await (await req('/api/preview/status', { headers: HA })).json();
  check('AC-21', '状态接口返回 mode=dev', st.mode === 'dev' && st.url.endsWith('/preview/resume/'),
    `mode=${st.mode} url=${st.url}`);

  // AC-22 保存即同步共享源：不跑 build（无 preview 文件），seq 递增
  const data = await (await req('/api/data', { headers: HA })).json();
  data.data.profile.name = 'Alice-DEV';
  const save = await (await req('/api/data', {
    method: 'POST', headers: HA, body: JSON.stringify({ data: data.data, rev: data.rev }),
  })).json();
  await sleep(100);
  const shared = JSON.parse(readFileSync(SHARED_DATA, 'utf8'));
  const previewFile = path.join(DATA_ROOT, 'sites', 'alice', 'preview', 'index.html');
  st = await (await req('/api/preview/status', { headers: HA })).json();
  check('AC-22', '保存即同步共享源且 seq 递增', save.ok && shared.profile.name === 'Alice-DEV' && st.seq >= 1,
    `name=${shared.profile.name} seq=${st.seq}`);
  check('AC-22', 'dev 模式不触发 build（无预览产物）', !existsSync(previewFile),
    `previewFile=${existsSync(previewFile)}`);

  // AC-23 dev server 单实例拉起，携带 base/site 环境
  const devStarted = existsSync(devLog) && readFileSync(devLog, 'utf8').includes('start:/preview:');
  check('AC-23', 'dev server 被拉起且带 base=/preview', devStarted,
    `log=${existsSync(devLog) ? readFileSync(devLog, 'utf8').trim() : '(none)'}`);

  // AC-24 共享语义：Bob 保存后共享源切到 Bob 数据（最后保存者决定预览）
  const bobCookie = await login('bob', bobPwd);
  const HB = { cookie: bobCookie, 'content-type': 'application/json' };
  const bdata = await (await req('/api/data', { headers: HB })).json();
  bdata.data.profile.name = 'Bob-DEV';
  await req('/api/data', {
    method: 'POST', headers: HB, body: JSON.stringify({ data: bdata.data, rev: bdata.rev }),
  });
  await sleep(100);
  const shared2 = JSON.parse(readFileSync(SHARED_DATA, 'utf8'));
  const ada = await (await req('/api/data', { headers: HA })).json();
  check('AC-24', '共享源切到最后保存者且用户数据仍隔离', shared2.profile.name === 'Bob-DEV' && ada.data.profile.name === 'Alice-DEV',
    `shared=${shared2.profile.name} aliceOwn=${ada.data.profile.name}`);

  // AC-25 手动刷新接口 dev 分支
  const manual = await (await req('/api/preview', { method: 'POST', headers: HA })).json();
  check('AC-25', '手动预览在 dev 模式即时返回', manual.ok && manual.mode === 'dev', `mode=${manual.mode}`);
} catch (err) {
  check('FATAL', '测试执行异常', false, err.message);
} finally {
  writeFileSync(SHARED_DATA, backup);
  child.kill('SIGTERM');
  await sleep(150);
}

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
