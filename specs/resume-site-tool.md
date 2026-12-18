# 简历站与本地文案编辑器

当前版本 v1。适用范围：何荣璨个人简历站的本地开发与文案维护，`/Users/herc/IdeaProjects/resume-site`，Astro 静态站 + Node 零依赖编辑器。

## 已接受的规则

- R-01 单一数据源：`src/data/resume.json` 是全部文案与结构的唯一来源；`/`、`/resume/`、`/projects/`、`/projects/[slug]/` 均由它渲染，禁止在模板里硬编码文案。
- R-02 本地工具链：`npm run dev` 启 Astro 预览（4321），`npm run edit` 启文案编辑器（4399，只绑 127.0.0.1）；编辑器保存前校验 rev、备份 `.bak`、再写回，防止并发覆盖。
- R-03 编辑器能力：字段中文标签、Markdown 导入导出、头像上传（文件头白名单）、项目拖拽排序（组内 / 跨组改 tier / 组序）、`visible` 递归隐藏、`stackHidden` 整行隐藏技术栈、`pageBreak` 强制分页、保存后预览保持滚动位置。项目顺序由 `projects` 数组顺序 + `projectTierOrder` 决定，无 `priority` 数字打分。
- R-04 站点输出：Astro 静态站，`BASE_PATH` / `SITE_URL` 可切子路径部署；`/resume/` 为藏蓝白纸打印风、A4 两页，个人项目展示 period / summary / highlights / value / links 完整结构，外链标签为中文「源码地址 / 在线演示」。
- R-05 部署现状：单用户、纯本地工作流；线上 `47.112.215.31` 用 rsync 把 `dist/` 推到 `/var/www/resume-site/current/`，域名 `herongcan.icu` 未备案，暂以 IP 访问。
- 范围外：多用户、在线鉴权、网页端一键发布、自定义域名、自助注册。

## 验收

| 编号 | 场景 | 预期 | 测试或手工验证证据 |
| --- | --- | --- | --- |
| AC-01 | 修改 `resume.json` 后构建 | 首页 / 简历页 / 项目页 / 详情页文案同步变化，无硬编码残留 | `npm run build` 后检视 `dist/`，2026-12-18 实测外链标签改动全站生效 |
| AC-02 | 编辑器打开旧页面后磁盘已被改，再保存 | 返回 409 STALE，拒绝覆盖 | rev 校验代码路径；`<resume.json>.bak` 由每次保存自动生成 |
| AC-03 | 编辑器项目列表与排序弹窗拖拽 | 组内换序、跨组改 tier、分组标题改组序均生效 | 无头 Chrome 真实鼠标事件实测，2026-12-18 记录于工作日志 |
| AC-04 | `/resume/` 打印为 PDF | 藏蓝白纸风、A4 两页、要点缩进、强制分页生效 | 无头 Chrome CDP 打印 `dist/resume/`，`/tmp/resume-navy-print.pdf` |
| AC-05 | 本地 `npm run build` | 类型检查与构建通过，`dist/` 完整 | `npx tsc --noEmit && npm run build`，2026-12-18 通过 |

复现命令或步骤：项目根目录 `npm run dev` + `npm run edit`，浏览器打开 `http://127.0.0.1:4399/`；打印验证用 `python3 -m http.server 8799 -d dist` 后 CDP `Page.printToPDF`（`file://` 下打印样式不可靠）。
