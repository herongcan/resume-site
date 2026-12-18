#!/usr/bin/env node
/**
 * CHG-002 多用户编辑器：开号 / 改密。零依赖。
 *
 *   DATA_ROOT=/var/www/resume-tool node scripts/add-user.mjs <id> [--json] [--force]
 *
 * 口令只在本命令 stdout 显示一次；users.json 只存 salt + sha256(salt:password)。
 * id 必须符合 ^[a-z0-9-]{2,32}$，挡掉路径穿越。
 */
import { randomBytes, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';
import path from 'node:path';

const DATA_ROOT = process.env.DATA_ROOT;
if (!DATA_ROOT) {
  console.error('请设置 DATA_ROOT（数据根目录）');
  process.exit(2);
}
const USERS_DB = path.join(DATA_ROOT, 'users.json');
const ID_RE = /^[a-z0-9-]{2,32}$/;
const id = process.argv[2];
const asJson = process.argv.includes('--json');
const force = process.argv.includes('--force');
const isReset = process.argv.includes('--reset');

if (!id || !ID_RE.test(id)) {
  const msg = 'id 非法：只允许 2-32 位小写字母、数字和连字符';
  if (asJson) console.log(JSON.stringify({ ok: false, error: msg }));
  else console.error(msg);
  process.exit(2);
}

let users = {};
if (existsSync(USERS_DB)) {
  try {
    users = JSON.parse(readFileSync(USERS_DB, 'utf8'));
  } catch (e) {
    console.error('users.json 解析失败：' + e.message);
    process.exit(2);
  }
}

if (users[id] && !force && !isReset) {
  const msg = `用户 ${id} 已存在；改密请加 --reset，覆盖请加 --force`;
  if (asJson) console.log(JSON.stringify({ ok: false, error: msg }));
  else console.error(msg);
  process.exit(3);
}

const password = randomBytes(9).toString('base64url'); // 12 字符
const salt = randomBytes(16).toString('hex');
const hash = createHash('sha256').update(`${salt}:${password}`).digest('hex');
users[id] = { salt, hash, createdAt: users[id]?.createdAt ?? new Date().toISOString() };

mkdirSync(DATA_ROOT, { recursive: true });
writeFileSync(USERS_DB, `${JSON.stringify(users, null, 2)}\n`, 'utf8');

// 初始化该用户的数据目录与 resume.json（首次建号时）
if (!isReset) {
  const userDir = path.join(DATA_ROOT, 'users', id);
  const jsonPath = path.join(userDir, 'resume.json');
  mkdirSync(userDir, { recursive: true });
  if (!existsSync(jsonPath)) {
    const template = path.resolve(import.meta.dirname, '../src/data/resume.json');
    copyFileSync(template, jsonPath);
  }
}

if (asJson) {
  console.log(JSON.stringify({ ok: true, id, password }));
} else {
  console.log(`用户 ${id} 已创建/更新。口令只显示一次：\n\n  ${password}\n`);
}
