// CHG-002 测试替身：模拟发布构建，行为由同目录 ctrl.json 控制
import { writeFileSync, mkdirSync, appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// CHG-003 起支持 PUBLISH_CTRL 指定独立控制文件，默认仍用 ctrl.json（兼容 CHG-002）
const ctrlPath = process.env.PUBLISH_CTRL ?? path.join(here, 'ctrl.json');
const ctrl = JSON.parse(readFileSync(ctrlPath, 'utf8'));
const out = process.env.PUBLISH_OUT;
const log = process.env.PUBLISH_LOG;
const tag = ctrl.tag ?? 'v1';

appendFileSync(log, `start:${tag}:${Date.now()}\n`);
mkdirSync(out, { recursive: true });
await new Promise((r) => setTimeout(r, ctrl.sleep ?? 0));
if (ctrl.fail) {
  appendFileSync(log, `fail:${tag}:${Date.now()}\n`);
  process.exit(3);
}
writeFileSync(path.join(out, 'index.html'), `<html>${tag}</html>`);
appendFileSync(log, `end:${tag}:${Date.now()}\n`);
