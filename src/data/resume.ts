/**
 * 站点数据源 v0.7 —— 对齐 2026-12-03 版投递简历
 *
 * 数据来源：/Users/herc/IdeaProjects/qiaozuji-flms/何荣璨-高级Java后端-简历.md
 *   头部定调：8 年 Java 后端与微服务｜专注平台研发 / 流程编排 / 系统集成
 *   期望岗位：高级 Java 后端工程师 · 深圳｜统招本科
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

export interface ProjectLink {
  label: string;
  href: string;
}

/** core = 核心项目（工作）｜personal = 个人项目 / 开源｜minor = 其他项目（一行式） */
export type ProjectTier = 'core' | 'personal' | 'minor';

export interface Project {
  slug: string;
  title: string;
  tagline: string;
  role: string;
  period: string;
  stack: string[];
  summary: string;
  highlights: { title: string; body: string }[];
  value: string[];
  links?: ProjectLink[];
  featured: boolean;
  tier: ProjectTier;
}

export interface SkillGroup {
  group: string;
  items: string[];
  weight: number;
  proof: string;
}

export const meta = raw.meta;
export const profile = raw.profile;
export const education = raw.education;
export const links = raw.links;
export const advantages = raw.advantages;
export const skills: SkillGroup[] = raw.skills;
export const experiences = raw.experiences;
// JSON 里 tier 是宽泛的 string，这里收窄回 ProjectTier 联合类型
export const projects: Project[] = raw.projects as Project[];
export const minorProjects = raw.minorProjects;
export const capabilityMigration = raw.capabilityMigration;
export const fullstackDeliveries = raw.fullstackDeliveries;
export const techSummary = raw.techSummary;
