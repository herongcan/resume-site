/**
 * 站点数据源 v0.7 —— 对齐 2026-12-03 版投递简历
 *
 * 数据来源：/Users/herc/IdeaProjects/qiaozuji-flms/何荣璨-高级Java后端-简历.md
 *   头部定调：8 年 Java 后端与微服务｜专注平台研发 / 流程编排 / 系统集成
 *   期望岗位：高级 Java 后端工程师 · 深圳｜统招本科
 *
 * v0.8（2026-12-17）：
 *   项目排序改为「分组 + 数组顺序」：不再用 priority 数字，按 tier 分组 core → personal → minor，
 *   组内顺序 = JSON 数组顺序（编辑器顶栏「项目排序」拖拽写回），谁在前谁先排
 *
 * v0.7（2026-12-03）：
 *   1. 项目新增 tier（core / personal / minor），打印版据此分「核心项目 / 个人项目 / 其他项目」三节
 *   2. cls-news 改写为 RAG + Agent + SSE 口径，技术栈补 Spring AI / SSE
 *   3. 修 freemail upstream 链接（补 .com）、删 boss 的失效 Store 链接
 *   4. icore 描述对齐简历原文
 *
 * v0.5 三项拍板（2026-11-27）：
 *   1. 在职时间改为「2021.10-至今」
 *   2. 「风控」解禁：项目标题用「租赁风控决策平台」
 *   3. 数字口径完全跟随简历：规则数「数百条」
 *
 * ────────────────────────────────────────────────────────────────
 * 【文案改这里 → src/data/resume.json】
 * 本文件不再承载数据，只负责「类型定义 + 具名转出」。
 * ────────────────────────────────────────────────────────────────
 */

import raw from './resume.json';

/** 条目可见开关：false = 站点所有列表、详情页、打印版与导出 md 中都不出现；缺省视为显示 */
export interface Visible {
  visible?: boolean;
}

const isHidden = (x: unknown): boolean =>
  !!x && typeof x === 'object' && (x as Visible).visible === false;

/**
 * 递归过滤可见项：顶层列表与嵌套对象数组（项目 highlights / links / 技术栈等）里的 visible:false 一并剔除。
 * 模板只拿到可见数据；不收紧元素类型，避免弱类型推断报错
 */
const shown = <T>(value: T): T => {
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) if (!isHidden(item)) out.push(shown(item));
    return out as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = shown(v);
    return out as T;
  }
  return value;
};

export interface ProjectLink extends Visible {
  label: string;
  href: string;
}

/** 已填写判定：字符串去空白后非空（null / undefined / 纯空格 / 非字符串均视为未填写） */
const filled = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/**
 * 归一化项目三类可空字段（stack / value / links）：
 * 剔除空字符串、纯空格、null/undefined、空数组及缺少 label 或 href 的链接；
 * 统一收敛为数组，保证模板无需判空即可安全使用，空字段不渲染任何标签或空容器。
 */
export const cleanProjectFields = <T extends { stack?: unknown; value?: unknown; links?: unknown }>(p: T): T => {
  const stack = Array.isArray(p.stack) ? p.stack.filter(filled).map((s) => s.trim()) : [];
  const value = Array.isArray(p.value) ? p.value.filter(filled).map((s) => s.trim()) : [];
  const links = Array.isArray(p.links)
    ? p.links
        .filter((l: unknown): l is ProjectLink =>
          !!l && typeof l === 'object' &&
          filled((l as ProjectLink).label) && filled((l as ProjectLink).href))
        .map((l) => ({ ...l, label: l.label.trim(), href: l.href.trim() } as ProjectLink))
    : [];
  return { ...p, stack, value, links } as T;
};


/** core = 核心项目（工作）｜personal = 个人项目 / 开源｜minor = 其他项目（一行式） */
export type ProjectTier = 'core' | 'personal' | 'minor';

export interface Project extends Visible {
  slug: string;
  title: string;
  tagline: string;
  role: string;
  period: string;
  stack: string[];
  /** true = 整行隐藏技术栈（首页卡片、项目页、详情页、打印版、导出 md 都不展示） */
  stackHidden?: boolean;
  /** true = 打印 / 导出 PDF 时从该项目开始新的一页（只影响 /resume 打印版） */
  pageBreak?: boolean;
  summary: string;
  highlights: ({ title: string; body: string } & Visible)[];
  value: string[];
  links?: ProjectLink[];
  featured: boolean;
  tier: ProjectTier;
}

export interface SkillGroup extends Visible {
  group: string;
  items: string[];
  weight: number;
  proof: string;
}

export const meta = raw.meta;
export const profile = raw.profile;
export const education = raw.education;
export const links = raw.links;
export const advantages = shown(raw.advantages);
export const skills: SkillGroup[] = shown(raw.skills);
export const experiences = shown(raw.experiences);
/** 分组展示顺序：可在编辑器「项目排序」里拖分组标题调整，存 projectTierOrder；缺省 core → personal → minor */
const TIER_FALLBACK: ProjectTier[] = ['core', 'personal', 'minor'];
const savedTierOrder = (Array.isArray(raw.projectTierOrder) ? raw.projectTierOrder : [])
  .filter((t): t is ProjectTier => (TIER_FALLBACK as string[]).includes(t));
export const projectTierOrder: ProjectTier[] = [...new Set([...savedTierOrder, ...TIER_FALLBACK])];

const tierRank = (t: ProjectTier) => {
  const i = projectTierOrder.indexOf(t);
  return i === -1 ? TIER_FALLBACK.length : i;
};

// JSON 里 tier 是宽泛的 string，这里收窄回 ProjectTier 联合类型
// 组间按 projectTierOrder，组内保持 JSON 数组顺序（sort 稳定；编辑器拖拽写回）
export const projects: Project[] = shown(raw.projects as Project[])
  .map(cleanProjectFields)
  .sort((a, b) => tierRank(a.tier) - tierRank(b.tier));
export const minorProjects = (shown(raw.minorProjects) as (typeof raw.minorProjects[number] & {
  stackHidden?: boolean;
  pageBreak?: boolean;
})[]).map(cleanProjectFields);
export const capabilityMigration = shown(raw.capabilityMigration);
export const fullstackDeliveries = shown(raw.fullstackDeliveries);
export const techSummary = shown(raw.techSummary);
