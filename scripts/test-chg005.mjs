// CHG-005 验收测试：未填写的 value / stack / links 不渲染（首页、详情页、打印版）
// 运行：node scripts/test-chg005.mjs
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA = path.join(ROOT, 'src/data/resume.json');
const ASTRO = path.join(ROOT, 'node_modules/astro/bin/astro.mjs');
const original = readFileSync(DATA, 'utf8');
const originalData = JSON.parse(original);
const tmp = mkdtempSync(path.join(os.tmpdir(), 'chg005-'));

const results = [];
const check = (ac, name, ok, detail = '') => {
  results.push({ ac, name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${ac} ${name}${detail ? '  ' + detail : ''}`);
};

const buildTo = (outDir) => {
  const r = spawnSync(process.execPath, [ASTRO, 'build', '--outDir', outDir], {
    cwd: ROOT, encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error('astro build failed:\n' + (r.stderr || r.stdout).slice(-1500));
};

/** 把项目三类可空字段改成各种「未填写」形态 */
const blankProjectFields = (d) => {
  for (const p of [...(d.projects || []), ...(d.minorProjects || [])]) {
    p.stack = ['', '   ', null, undefined];
    p.value = ['', '  '];
    p.links = [{ label: '', href: '' }, { label: '  ', href: null }, null];
  }
  return d;
};

try {
  // 1) 全空数据集构建
  const blankFile = path.join(tmp, 'blank.json');
  writeFileSync(blankFile, JSON.stringify(blankProjectFields(structuredClone(originalData)), null, 2));
  writeFileSync(DATA, readFileSync(blankFile));
  const outBlank = path.join(tmp, 'dist-blank');
  buildTo(outBlank);

  const home = readFileSync(path.join(outBlank, 'index.html'), 'utf8');
  const sheet = readFileSync(path.join(outBlank, 'resume/index.html'), 'utf8');
  const detailFiles = originalData.projects
    .filter((p) => p.visible !== false)
    .map((p) => path.join(outBlank, 'projects', p.slug, 'index.html'));
  const details = detailFiles.filter(existsSync).map((f) => readFileSync(f, 'utf8')).join('\n');

  const forbidden = [
    ['首页技术栈容器', /class="project__stack"/, home],
    ['首页项目价值列表', /<ul class="value">/, home],
    ['首页链接容器', /class="project__links"/, home],
    ['首页链接计数', /个链接/, home],
    ['详情页价值与结果标题', /价值与结果/, details],
    ['详情页相关链接标题', /相关链接/, details],
    ['详情页价值列表', /<ul class="value">/, details],
    ['详情页链接容器', /class="project__links"/, details],
    ['打印版技术栈行', /class="sheet__field sheet__stack"/, sheet],
    ['打印版项目价值行', /class="sheet__value"/, sheet],
    ['打印版链接行', /class="sheet__links"/, sheet],
    ['打印版「项目价值」标签', /<span class="sheet__label">项目价值<\/span>/, sheet],
  ];

  for (const [name, re, html] of forbidden) {
    check('AC-27', `空值不渲染 · ${name}`, !re.test(html), re.test(html) ? '仍有残留' : '');
  }
  check('AC-27', '空数据集仍生成全部详情页', detailFiles.every(existsSync));

  // 2) 原始数据集对照构建：非空字段必须照常渲染
  writeFileSync(DATA, original);
  const outFull = path.join(tmp, 'dist-full');
  buildTo(outFull);
  const homeFull = readFileSync(path.join(outFull, 'index.html'), 'utf8');
  const sheetFull = readFileSync(path.join(outFull, 'resume/index.html'), 'utf8');
  const slug0 = originalData.projects[0].slug;
  const detailFull = readFileSync(path.join(outFull, 'projects', slug0, 'index.html'), 'utf8');

  check('AC-28', '回归 · 首页技术栈照常渲染', /class="project__stack"/.test(homeFull));
  check('AC-28', '回归 · 首页项目价值照常渲染', /<ul class="value">/.test(homeFull));
  check('AC-28', '回归 · 首页链接照常渲染', /class="project__links"/.test(homeFull));
  check('AC-28', '回归 · 详情页价值与结果照常渲染', /价值与结果/.test(detailFull));
  check('AC-28', '回归 · 详情页相关链接照常渲染', /相关链接/.test(detailFull));
  check('AC-28', '回归 · 打印版三字段照常渲染',
    /sheet__stack/.test(sheetFull) && /sheet__value/.test(sheetFull) && /sheet__links/.test(sheetFull));
} finally {
  writeFileSync(DATA, original);
  rmSync(tmp, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(`\nCHG-005: ${results.length - failed.length}/${results.length} 通过`);
if (failed.length) process.exit(1);
