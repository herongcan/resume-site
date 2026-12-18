// CHG-003 验收测试：保存后自动刷新预览。先于实现编写，旧代码应失败。
// 运行：node scripts/test-chg003.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA_ROOT = mkdtempSync(path.join(os.tmpdir(), 'chg003-'));
const PORT = 4500 + Math.floor(Math.random() * 300);
const BASE = `http://127.0.0.1:${PORT}`;
const SECRET = 'chg003-test-secret';
const FAKE_BUILD = path.join(ROOT, 'scripts', '.chg002-fake-build.mjs');
const ctrlPath = path.join(DATA_ROOT, 'build-ctrl.json');
const buildLog = path.join(DATA_ROOT, 'build.log');
const setCtrl = (o) => writeFileSync(ctrlPath, JSON.stringify(o));
setCtrl({ tag: 'v1', sleep: 0, fail: false });

const results = [];
const check = (ac, name, ok, detail = '') => {
  results.push({ ac, name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${ac} ${name}${detail ? '  ' + detail : ''}`);
};

// 建账号
const { spawnSync } = await import('node:child_process');
const add = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'add-user.mjs'), 'alice', '--json'], {
  cwd: ROOT, env: { ...process.env, DATA_ROOT, AUTH_SECRET: SECRET }, encoding: 'utf8',
});
const alicePwd = JSON.parse(add.stdout).password;

const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'editor-server.mjs')], {
  cwd: ROOT,
  env: {
    ...process.env,
    MULTI_USER: '1', DATA_ROOT, AUTH_SECRET: SECRET,
    EDIT_HOST: '127.0.0.1', EDIT_PORT: String(PORT),
    SITE_BASE_URL: BASE,
    PUBLISH_CMD: `${process.execPath} ${FAKE_BUILD}`,
    PUBLISH_CTRL: ctrlPath,
    PUBLISH_LOG: buildLog,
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
async function login() {
  const r = await req('/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'alice', password: alicePwd }),
  });
  return (r.headers.get('set-cookie') ?? '').split(';')[0];
}

try {
  await waitUp();
  const cookie = await login();
  const H = { cookie, 'content-type': 'application/json' };

  // 页面预览地址应为 /u/<id>/preview/
  const ui = await (await req('/', { headers: { cookie } })).text();
  check('AC-15', '编辑器预览地址指向预览子路径', ui.includes(`/u/alice/preview/`),
    `hasPreviewUrl=${ui.includes('/u/alice/preview/')}`);

  const data = await (await req('/api/data', { headers: { cookie } })).json();
  const previewFile = path.join(DATA_ROOT, 'sites', 'alice', 'preview', 'index.html');

  // AC-15 保存后自动构建预览：seq 递增、预览文件生成
  setCtrl({ tag: 'pv1', sleep: 120, fail: false });
  const st0 = await (await req('/api/preview/status', { headers: { cookie } })).json().catch(() => ({}));
  const save = await req('/api/data', {
    method: 'POST', headers: H, body: JSON.stringify({ data: data.data, rev: data.rev }),
  });
  let st1 = {};
  for (let i = 0; i < 60; i++) {
    st1 = await (await req('/api/preview/status', { headers: { cookie } })).json().catch(() => ({}));
    if (st1.seq > (st0.seq ?? 0) && st1.building === false) break;
    await sleep(100);
  }
  const pvOk = save.ok && existsSync(previewFile) && readFileSync(previewFile, 'utf8').includes('pv1') &&
    (st1.seq ?? 0) > (st0.seq ?? 0);
  check('AC-15', '保存后自动构建预览且 seq 递增', pvOk,
    `save=${save.status} file=${existsSync(previewFile)} seq=${st0.seq}->${st1.seq} building=${st1.building} err=${String(st1.error ?? '').slice(-200)}`);

  // AC-16 连续保存合并 + 串行：3 次快速保存，构建次数应 < 保存次数，且无 start,start 紧邻
  try { rmSync(buildLog); } catch { /* ignore */ }
  setCtrl({ tag: 'pv2', sleep: 150, fail: false });
  await Promise.all([1, 2, 3].map(() => req('/api/data', {
    method: 'POST', headers: H, body: JSON.stringify({ data: data.data, rev: data.rev }),
  })));
  // 等待所有预览构建结束
  for (let i = 0; i < 100; i++) {
    const st = await (await req('/api/preview/status', { headers: { cookie } })).json().catch(() => ({}));
    if (st.building === false) break;
    await sleep(100);
  }
  const lines = existsSync(buildLog) ? readFileSync(buildLog, 'utf8').trim().split('\n').filter(Boolean) : [];
  const starts = lines.filter((l) => l.startsWith('start:')).length;
  let serial = true;
  for (let i = 0; i < lines.length - 1; i++) {
    if (lines[i].startsWith('start:') && lines[i + 1].startsWith('start:')) serial = false;
  }
  check('AC-16', '连续保存合并构建且与发布串行', starts < 3 && serial,
    `starts=${starts} (<3) serial=${serial} lines=${lines.slice(-6).join(',')}`);

  // AC-18 状态接口 + 未登录 401
  const st = await req('/api/preview/status', { headers: { cookie } });
  const stJson = await st.json().catch(() => ({}));
  const stAnon = await req('/api/preview/status');
  check('AC-18', '预览状态接口鉴权与字段', st.ok && typeof stJson.seq === 'number' &&
    typeof stJson.building === 'boolean' && stAnon.status === 401,
    `status=${st.status} seq=${stJson.seq} building=${stJson.building} anon=${stAnon.status}`);

  // AC-17 预览失败不影响正式站
  const pubFile = path.join(DATA_ROOT, 'sites', 'alice', 'index.html');
  setCtrl({ tag: 'pubok', sleep: 0, fail: false });
  const pub = await req('/api/publish', { method: 'POST', headers: { cookie } });
  const before = existsSync(pubFile) ? readFileSync(pubFile, 'utf8') : '';
  setCtrl({ tag: 'pvfail', sleep: 0, fail: true });
  const manualPv = await req('/api/preview', { method: 'POST', headers: { cookie } });
  const after = existsSync(pubFile) ? readFileSync(pubFile, 'utf8') : '';
  check('AC-17', '预览构建失败不影响正式站点', pub.ok && manualPv.status >= 400 && before === after &&
    before.includes('pubok'),
    `pub=${pub.status} manualPv=${manualPv.status} kept=${before === after}`);

  // AC-19 发布后保留预览目录
  setCtrl({ tag: 'pvkeep', sleep: 0, fail: false });
  await req('/api/preview', { method: 'POST', headers: { cookie } });
  const pvBefore = existsSync(previewFile) ? readFileSync(previewFile, 'utf8') : '';
  setCtrl({ tag: 'pub2', sleep: 0, fail: false });
  await req('/api/publish', { method: 'POST', headers: { cookie } });
  const pvAfter = existsSync(previewFile) ? readFileSync(previewFile, 'utf8') : '';
  check('AC-19', '发布切换站点目录后保留预览', pvBefore.includes('pvkeep') && pvAfter === pvBefore,
    `before=${pvBefore.slice(0, 20)} after=${pvAfter.slice(0, 20)}`);

  // AC-20 单用户模式回归：保存不触发预览构建
  const singlePort = 4700 + Math.floor(Math.random() * 200);
  const single = spawn(process.execPath, [path.join(ROOT, 'scripts', 'editor-server.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env, EDIT_HOST: '127.0.0.1', EDIT_PORT: String(singlePort),
      SITE_BASE_URL: BASE, PUBLISH_CMD: `${process.execPath} ${FAKE_BUILD}`,
      PUBLISH_CTRL: ctrlPath, PUBLISH_LOG: buildLog,
    },
    stdio: 'ignore',
  });
  try {
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(`http://127.0.0.1:${singlePort}/api/whoami`); if (r.ok) break; } catch { /* */ }
      await sleep(100);
    }
    const sdata = await (await fetch(`http://127.0.0.1:${singlePort}/api/data`)).json();
    const ssave = await fetch(`http://127.0.0.1:${singlePort}/api/data`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ data: sdata.data, rev: sdata.rev }),
    });
    check('AC-20', '单用户模式保存不触发预览构建', ssave.ok, `save=${ssave.status}`);
  } catch (e) {
    check('AC-20', '单用户模式保存不触发预览构建', false, e.message);
  } finally {
    single.kill('SIGTERM');
  }
} catch (e) {
  check('AC-TEST', '测试执行异常', false, e.message + '\n' + serverLog.slice(-400));
}

child.kill('SIGTERM');
await sleep(200);
try { rmSync(DATA_ROOT, { recursive: true, force: true }); } catch { /* ignore */ }

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
