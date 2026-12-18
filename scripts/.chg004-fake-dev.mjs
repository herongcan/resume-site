// CHG-004 测试用假 dev server：只记录启动，保持存活直到被 kill
import { writeFileSync, appendFileSync } from 'node:fs';
const log = process.env.FAKE_DEV_LOG;
if (log) appendFileSync(log, `start:${process.env.BASE_PATH}:${process.env.SITE_URL}:${Date.now()}\n`);
setInterval(() => {}, 1000);
