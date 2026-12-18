# 简历站与在线文案编辑器

当前版本 v2。适用范围：基于本仓库给朋友同事自定义个人简历站——管理员手动开号，用户登录网页改简历并手动发布到独立子路径；同时保留本地单用户开发工作流。

## 已接受的规则

- R-01 单一数据源：站点的全部文案与结构来自一份 `resume.json`。本地模式为 `src/data/resume.json`；多用户模式为 `DATA_ROOT/users/<id>/resume.json`，发布时临时同步到源文件再构建、构建后恢复。
- R-02 双模式编辑器：默认单用户模式（4399，绑 127.0.0.1，`npm run edit`）；`MULTI_USER=1` 启用多用户模式，服务仍只监听 127.0.0.1，经 Nginx `/edit/` 对外。两种模式保存前都校验 rev、备份 `.bak`、再写回。
- R-03 编辑器能力：字段中文标签、Markdown 导入导出、头像上传（文件头白名单）、项目拖拽排序（组内 / 跨组改 tier / 组序）、`visible` 递归隐藏、`stackHidden` 整行隐藏技术栈、`pageBreak` 强制分页、保存后预览保持滚动位置。顺序由 `projects` 数组 + `projectTierOrder` 决定，无 `priority`。
- R-04 站点输出：Astro 静态站，`BASE_PATH` / `SITE_URL` 可切子路径；`/resume/` 藏蓝白纸打印风、A4 两页，个人项目展示 period / summary / highlights / value / links 完整结构，外链标签为中文「源码地址 / 在线演示」。
- R-05 多用户账号与隔离：管理员用 `scripts/add-user.mjs <id>` 开号，随机口令只显示一次，`users.json` 只存 salt + sha256(salt:口令)；id 限 `^[a-z0-9-]{2,32}$`。登录签 `rt_session=<id>.<hmac>` cookie（HttpOnly/SameSite=Lax），服务端按 cookie 身份定位数据目录，忽略前端传入的 id 参数。未登录访问 API 返回 401。
- R-06 发布：登录用户点「发布站点」，先保存未提交改动，再由全局串行队列构建；按 `BASE_PATH=/u/<id>` 输出到 `DATA_ROOT/sites/<id>/`，对外 `https://resume.herongcan.icu/u/<id>/`。构建失败保留旧站点，成功才原子切换并记 `publishedAt`。队列保证同一时刻只跑一个构建（服务器 1.8G 内存）。
- R-07 部署形态：域名 `resume.herongcan.icu` 已备案、HTTPS 证书就位；Nginx 在原有简历站配置上新增 `/edit/` 反代到 127.0.0.1:4399（读超时 180s）和 `/u/` 静态到 `sites/`，原主站配置不变。systemd 单元 `resume-tool` 常驻编辑器并开机自启；服务器 Node 22.23.4 装在 `/opt/node22`（Astro 需 ≥22.12）。
- 范围外：自助注册、自定义域名、多人协作、在线 Markdown 写作、账号找回。

## 验收

| 编号 | 场景 | 预期 | 测试或手工验证证据 |
| --- | --- | --- | --- |
| AC-01 | 修改 `resume.json` 后构建 | 首页 / 简历页 / 项目页 / 详情页文案同步变化，无硬编码残留 | `npm run build` 后检视 `dist/`，2026-12-18 实测外链标签改动全站生效 |
| AC-02 | 编辑器打开旧页面后磁盘已被改，再保存 | 返回 409 STALE，拒绝覆盖 | rev 校验；伪造 rev 提交返回 409（CHG-002 AC-09） |
| AC-03 | 编辑器项目列表与排序弹窗拖拽 | 组内换序、跨组改 tier、分组标题改组序均生效 | 无头 Chrome 真实鼠标事件实测，2026-12-18 |
| AC-04 | `/resume/` 打印为 PDF | 藏蓝白纸风、A4 两页、要点缩进、强制分页生效 | 无头 Chrome CDP 打印，`/tmp/resume-navy-print.pdf` |
| AC-05 | 本地 `npm run build` | 类型检查与构建通过，`dist/` 完整 | `npx tsc --noEmit && npm run build`，2026-12-18 通过 |
| AC-06 | 管理员开号 | 口令只显示一次，库无明文，非法 id 被拒 | `add-user.mjs` 实测，CHG-002 AC-06/AC-12 |
| AC-07 | 登录与会话 | 未登录见登录页、错口令 401；正确口令拿签名 cookie | 本地测试 + 服务器 HTTPS 实测 |
| AC-08 | 用户数据隔离 | 按 cookie 身份定位，伪造 id 参数无效 | `/api/data?id=admin` 返回本人数据（CHG-002 AC-08 + 服务器实测） |
| AC-10 | 发布站点 | 构建到 `/u/<id>/`，页面含 base 前缀、显示新内容 | 本地假构建 + 服务器真机构建，8 页、base 正确 |
| AC-11 | 并发发布与失败 | 串行执行；失败保留旧站点 | 日志无 `start,start` 相邻；失败 500 且旧文件未覆盖 |
| AC-13 | 服务器部署 | `nginx -t` 通过、服务自启、只监听内网 | 2026-12-18 服务器实测，主站未受影响 |

复现命令或步骤：本地 `npm run dev` + `npm run edit`；多用户端到端 `node scripts/test-chg002.mjs`（8/8）；服务器 `https://resume.herongcan.icu/edit/` 登录后发布，访问 `/u/<id>/`。打印验证用本地 http 服务 8799 + CDP `Page.printToPDF`。
