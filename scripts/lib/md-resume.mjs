/**
 * 简历 Markdown 解析 + 差异比对
 *
 * 输入：投递用简历 md（结构约定见文件头：## 板块；### 公司/项目；加粗行 = 时间；- = 要点）
 * 输出：{ parsed, entries, warnings } 与当前 JSON 的字段级差异
 *
 * 设计原则：**只报差异，不替人做决定**。
 *   - 站点文案是 md 的「改写版」，不是搬运版 → 冲突项默认不采纳
 *   - 站点独有字段（slug / tagline / weight / proof …）md 里没有 → 永远不删
 *   - md 有、当前没有 → 标为新增，默认勾选
 */

const SECTION = {
  advantages: /个人优势/,
  skills: /专业技能/,
  experiences: /工作经历/,
  projects: /核心项目/,
  sideProjects: /个人项目|开源贡献/,
  minorProjects: /其他项目/,
  education: /教育经历/,
};

/** 列表板块的匹配键与展示名 */
const LIST_SPECS = {
  advantages: { key: 'title', label: '个人优势' },
  skills: { key: 'group', label: '专业技能' },
  experiences: { key: 'companyLegal', label: '工作经历' },
  projects: { key: 'title', label: '项目' },
  minorProjects: { key: 'title', label: '其他项目' },
};

const stripComment = (s) => s.replace(/<!--[\s\S]*?-->/g, '');
const uniq = (arr) => [...new Set(arr)];

/** `2021.10 – 至今` → `2021.10-至今` */
function normPeriod(s) {
  return s
    .replace(/[–—−~～]/g, '-')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, '')
    .trim();
}

/** 技能标签：括号内只有顿号才展开（`Spring Cloud（Nacos、OpenFeign）` → 拆；`Jenkins（CI/CD）` → 保留） */
function splitSkillItems(text) {
  const out = [];
  const guards = [];
  const masked = text.replace(/（[^）]*）|\([^)]*\)/g, (m) => {
    guards.push(m);
    return `\u0000${guards.length - 1}\u0000`;
  });

  for (const chunk of masked.split(/[、，,；;]/)) {
    const seg = chunk.trim();
    if (!seg) continue;
    const onlyParen = seg.match(/^\u0000(\d+)\u0000$/);
    if (onlyParen) {
      out.push(guards[Number(onlyParen[1])]);
      continue;
    }
    const withParen = seg.match(/^(.*)\u0000(\d+)\u0000(.*)$/);
    if (withParen) {
      const [, before, idx] = withParen;
      const inner = guards[Number(idx)].slice(1, -1);
      const base = before.trim();
      if (/、/.test(inner)) {
        if (base) out.push(base);
        out.push(...inner.split(/[、，,]/).map((s) => s.trim()).filter(Boolean));
      } else {
        out.push(`${base}${guards[Number(idx)]}`);
      }
      continue;
    }
    out.push(seg);
  }
  return uniq(out.filter(Boolean));
}

/** 技术栈：拆开括号，括号内再按 / 拆（`Spring Cloud（Nacos/OpenFeign）` → 3 项） */
function splitStack(text) {
  const out = [];
  for (const chunk of text.split(/[、，,；;]/)) {
    const seg = chunk.trim();
    if (!seg) continue;
    const m = seg.match(/^(.+?)（(.+)）$/);
    if (m) {
      out.push(m[1].trim());
      out.push(...m[2].split('/').map((s) => s.trim()));
    } else {
      out.push(...seg.split('/').map((s) => s.trim()));
    }
  }
  return uniq(out.filter(Boolean));
}

/** 项目价值：一整段 → 按 ；。 拆句 */
function splitSentences(text) {
  return text
    .replace(/；/g, '。')
    .split('。')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (/[。！？]$/.test(s) ? s : `${s}。`));
}

/** `**标题**：正文` */
function boldPair(line) {
  const m = line.match(/^\*\*(.+?)\*\*\s*[：:]\s*(.+)$/);
  return m ? { key: m[1].trim(), value: m[2].trim() } : null;
}

/** 整行加粗 */
function wholeBold(line) {
  const m = line.match(/^\*\*(.+?)\*\*\s*$/);
  return m ? m[1].trim() : null;
}

function splitBar(line) {
  return line.split(/[｜|]/).map((s) => s.trim()).filter(Boolean);
}

export function parseResumeMd(rawMarkdown) {
  const md = stripComment(rawMarkdown);
  const lines = md.split(/\r?\n/);
  const warnings = [];

  const parsed = {
    profile: {},
    advantages: [],
    skills: [],
    experiences: [],
    projects: [],
    minorProjects: [],
    education: {},
  };

  let section = null;
  let entry = null;

  const pushEntry = (target, obj) => {
    target.push(obj);
    return obj;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // ── 一级标题：姓名
    if (/^#\s+/.test(line)) {
      parsed.profile.name = line.replace(/^#\s+/, '').trim();
      continue;
    }

    // ── 板块
    if (/^##\s+/.test(line)) {
      const title = line.replace(/^##\s+/, '').trim();
      section = Object.keys(SECTION).find((k) => SECTION[k].test(title)) ?? null;
      entry = null;
      if (!section) warnings.push(`跳过未知板块：## ${title}`);
      continue;
    }

    // ── 条目
    if (/^###\s+/.test(line)) {
      const title = line.replace(/^###\s+/, '').trim();

      if (section === 'experiences') {
        const [companyLegal, role] = splitBar(title);
        entry = pushEntry(parsed.experiences, {
          company: companyLegal ?? '',
          companyLegal: companyLegal ?? '',
          role: role ?? '',
          period: '',
          points: [],
        });
      } else if (section === 'projects' || section === 'sideProjects') {
        entry = pushEntry(parsed.projects, {
          title,
          _kind: section === 'sideProjects' ? 'side' : 'core',
          role: '',
          period: '',
          stack: [],
          summary: '',
          highlights: [],
          value: [],
          links: [],
        });
      } else if (section === 'education') {
        const [school, rest] = splitBar(title);
        parsed.education.school = school ?? '';
        const bits = (rest ?? '').split(/[·・]/).map((s) => s.trim()).filter(Boolean);
        parsed.education.degree = bits[0] ?? '';
        parsed.education.extra = bits.slice(1).join(' · ');
        entry = parsed.education;
      }
      continue;
    }

    // ── 列表项
    if (/^[-*]\s+/.test(line)) {
      const body = line.replace(/^[-*]\s+/, '').trim();
      const pair = boldPair(body);

      if (section === 'advantages' && pair) {
        parsed.advantages.push({ title: pair.key, body: pair.value });
      } else if (section === 'skills' && pair) {
        parsed.skills.push({ group: pair.key, items: splitSkillItems(pair.value) });
      } else if (section === 'experiences' && entry) {
        entry.points.push(body);
      } else if (section === 'projects' && entry) {
        if (pair) entry.highlights.push({ title: pair.key, body: pair.value });
        else entry.points = [...(entry.points ?? []), body];
      } else if (section === 'minorProjects') {
        // `**标题**　2020.05 – 2021.09　描述`
        const m = body.match(/^\*\*(.+?)\*\*\s*(.*)$/);
        if (m) {
          const title = m[1].trim();
          let rest = m[2].trim();
          let period = '';
          const pm = rest.match(/^(\d{4}\.\d{2})\s*[–—−~-]\s*(\d{4}\.\d{2}|至今)\s*([\s\S]*)$/);
          if (pm) {
            period = normPeriod(`${pm[1]}-${pm[2]}`);
            rest = pm[3].trim();
          }
          parsed.minorProjects.push({ title, period, summary: rest });
        }
      }
      continue;
    }

    // ── 加粗整行：时间 / 项目元信息 / 顶部定调
    const bold = wholeBold(line);
    if (bold) {
      if (!section) {
        parsed.profile.headline ??= bold;
        continue;
      }
      if (section === 'experiences' && entry && /\d{4}|至今/.test(bold)) {
        entry.period = normPeriod(bold);
      } else if ((section === 'projects' || section === 'sideProjects') && entry) {
        if (/\d{4}|至今/.test(bold)) entry.period = normPeriod(bold);
      } else if (section === 'education' && /\d{4}/.test(bold)) {
        parsed.education.period = normPeriod(bold);
      }
      continue;
    }

    // ── `**个人项目 · 2026** ｜ Spring Boot 3 / SQLite / ...`
    const metaLine = line.match(/^\*\*(.+?)\*\*\s*[｜|]\s*(.+)$/);
    if (metaLine && entry && (section === 'projects' || section === 'sideProjects')) {
      entry.stack = splitStack(metaLine[2]);
      const meta = metaLine[1].trim();
      entry._meta = meta;
      const ym = meta.match(/\d{4}/);
      if (ym && !entry.period) entry.period = ym[0];
      entry.role = meta.replace(/\s*[·・]\s*\d{4}\s*$/, '').trim();
      continue;
    }

    // ── 项目内的 `**角色**：` / `**技术栈**：` / `**项目描述**：` / `**项目价值**：`
    const pair = boldPair(line);
    if (pair && entry) {
      const { key, value } = pair;
      if (/角色/.test(key)) entry.role = value;
      else if (/技术栈/.test(key)) entry.stack = splitStack(value);
      else if (/项目描述|简介/.test(key)) entry.summary = value;
      else if (/项目价值|价值/.test(key)) entry.value = splitSentences(value);
      continue;
    }

    // ── 项目外链：`源码地址 · herongcan/cls-news　在线演示 · news.herongcan.icu`（兼容旧英文标签）
    if (/^(GitHub|Demo|Store|Upstream|源码地址|在线演示)\s*·/i.test(line) && entry) {
      for (const seg of line.split(/[\u3000]{1,}|\s{2,}/)) {
        const m = seg.match(/^(GitHub|Demo|Store|Upstream|源码地址|在线演示)\s*·\s*(\S+)/i);
        if (m) {
          const raw = m[2];
          const href = /^https?:\/\//.test(raw)
            ? raw
            : /^(github|源码地址)$/i.test(m[1])
              ? `https://github.com/${raw}`
              : `https://${raw}`;
          entry.links.push({ label: m[1], href });
        }
      }
      continue;
    }

    // ── 顶部个人信息（第一个 ## 之前）
    if (!section && !entry) {
      const bars = splitBar(line);
      if (bars.length >= 3 && bars.some((b) => /@|1\d{10}/.test(b))) {
        for (const b of bars) {
          if (/^1\d{10}$/.test(b)) parsed.profile.phone = b;
          else if (/@/.test(b)) parsed.profile.email = b;
          else if (/github/i.test(b)) parsed.profile.github = b.replace(/^https?:\/\//i, '');
          else if (/^(男|女)$/.test(b)) parsed.profile.gender = b;
          else parsed.profile.location = b;
        }
      } else if (bars.some((b) => /期望岗位/.test(b))) {
        for (const b of bars) {
          const m = b.match(/期望岗位[：:]\s*(.+)/);
          if (m) parsed.profile.expectRole = m[1].trim();
          const c = b.match(/期望城市[：:]\s*(.+)/);
          if (c) parsed.profile.expectCity = c[1].trim();
          if (/本科|硕士|博士|大专/.test(b) && !/期望/.test(b)) parsed.profile.degree = b.trim();
        }
      } else if (bold) {
        parsed.profile.headline = bold;
      }
    }
  }

  // slug 是站点主键，md 里没有；匹配到的条目沿用现有 slug，新增条目由人工补
  if (!parsed.experiences.length) warnings.push('未解析到「工作经历」，检查 ### 公司 ｜ 职位 格式');
  if (!parsed.projects.length) warnings.push('未解析到「核心项目」，检查 ### 项目名 格式');
  if (!parsed.skills.length) warnings.push('未解析到「专业技能」');

  return { parsed, warnings };
}

/* ────────────────────────── 差异比对 ────────────────────────── */

const isLeaf = (v) => v === null || typeof v !== 'object';

/** 宽松相等：忽略空白、URL 尾斜杠、括号与内部字段（_ 前缀） */
function looseEqual(a, b) {
  if (typeof a === 'string' && typeof b === 'string') {
    const norm = (s) => s.replace(/\s+/g, '').replace(/\/+$/, '');
    return norm(a) === norm(b);
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => looseEqual(x, b[i]));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a).filter((k) => !k.startsWith('_')).sort();
    const kb = Object.keys(b).filter((k) => !k.startsWith('_')).sort();
    if (ka.join('\u0000') !== kb.join('\u0000')) return false;
    return ka.every((k) => looseEqual(a[k], b[k]));
  }
  return a === b;
}

/** 条目匹配：去掉空格与括号后比，再退化为包含关系 */
const looseKey = (s) => String(s ?? '').replace(/\s+/g, '').replace(/[（）()]/g, '');

function findCounterpart(item, key, list) {
  const v = item[key];
  if (!v) return null;
  const lv = looseKey(v);
  return (
    list.find((c) => c[key] === v) ??
    list.find((c) => looseKey(c[key]) === lv) ??
    list.find((c) => c[key] && (looseKey(c[key]).includes(lv) || lv.includes(looseKey(c[key])))) ??
    null
  );
}

function diffObject(parsed, current, path, out, origin, opts = {}) {
  const { allowNewKeys = true } = opts;
  for (const [k, v] of Object.entries(parsed)) {
    if (k.startsWith('_') || k === 'slug') continue;
    if (v === '' || v === undefined) continue;
    if (Array.isArray(v) && v.length === 0) continue;

    const p = path ? `${path}.${k}` : k;

    // company 是站点展示简称（俏租机），md 只给全称；companyLegal 已对上就不算差异
    if (k === 'company' && current?.companyLegal && looseKey(current.companyLegal) === looseKey(v)) continue;

    const exists = current != null && Object.prototype.hasOwnProperty.call(current, k);

    if (isLeaf(v) || Array.isArray(v)) {
      const cur = current?.[k];
      if (!exists) {
        if (allowNewKeys) out.push({ kind: 'new', path: p, md: v, cur: undefined, origin });
      } else if (cur === '' || cur === null || (Array.isArray(cur) && cur.length === 0)) {
        out.push({ kind: 'new', path: p, md: v, cur, origin });
      } else if (!looseEqual(cur, v)) {
        out.push({ kind: 'conflict', path: p, md: v, cur, origin });
      }
      continue;
    }

    diffObject(v, current?.[k] ?? {}, p, out, origin, opts);
  }
}

export function diffResume(parsed, current) {
  const items = [];

  // md 里出现过的所有条目标题（跨列表）。minorProjects 里「已升级为完整项目」的条目靠它去重
  const allMdTitles = [
    ...(parsed.projects ?? []).map((p) => p.title),
    ...(parsed.minorProjects ?? []).map((p) => p.title),
    ...(parsed.experiences ?? []).map((e) => e.companyLegal),
    ...(parsed.skills ?? []).map((s) => s.group),
    ...(parsed.advantages ?? []).map((a) => a.title),
  ]
    .filter(Boolean)
    .map(looseKey);

  const appearsInMd = (title) => {
    const t = looseKey(title);
    return allMdTitles.some((m) => m && (t.includes(m) || m.includes(t)));
  };

  // profile / education：按字段比，只比对已有键（site schema 固定）
  diffObject(parsed.profile, current.profile, 'profile', items, '个人信息', { allowNewKeys: false });
  diffObject(parsed.education, current.education, 'education', items, '教育经历', { allowNewKeys: false });

  // 列表板块：按条目匹配
  for (const [listName, spec] of Object.entries(LIST_SPECS)) {
    const mdList = parsed[listName] ?? [];
    const curList = current[listName] ?? [];

    for (const item of mdList) {
      if (!item[spec.key]) continue;
      // 其他项目里的条目若站点已有独立详情页，说明已升级，不再当新增
      if (listName === 'minorProjects' && (current.projects ?? []).some((p) => appearsInMd(p.title) && looseKey(p.title).includes(looseKey(item.title)))) {
        continue;
      }
      const counterpart = findCounterpart(item, spec.key, curList);

      if (!counterpart) {
        items.push({
          kind: 'entry',
          path: `${listName}[]`,
          md: item,
          cur: undefined,
          origin: spec.label,
          label: item[spec.key],
          listName,
        });
        continue;
      }

      const keyValue = counterpart.slug ?? counterpart[spec.key];
      diffObject(item, counterpart, `${listName}[${keyValue}]`, items, spec.label);
    }

    // 站点独有、md 没有的条目：只提示，不动
    for (const c of curList) {
      const k = c[spec.key];
      if (!k) continue;
      if (appearsInMd(k)) continue;
      items.push({
        kind: 'onlyCurrent',
        path: `${listName}[${c.slug ?? k}]`,
        md: undefined,
        cur: c,
        origin: spec.label,
        label: k,
      });
    }
  }

  const count = (kind) => items.filter((i) => i.kind === kind).length;
  return {
    items,
    stats: {
      new: count('new'),
      entry: count('entry'),
      conflict: count('conflict'),
      onlyCurrent: count('onlyCurrent'),
      same: 0,
    },
  };
}

/** path → 在 state.data 上定位可赋值的位置 */
export function resolveTarget(root, path) {
  const tokens = path.replace(/\[([^\]]*)\]/g, '.$1').split('.').filter(Boolean);
  const last = tokens.pop();
  let node = root;
  for (const t of tokens) {
    if (node == null) return null;
    if (Array.isArray(node)) {
      node = node.find((x) => x && (x.slug === t || x.title === t || x.group === t || x.companyLegal === t || x.company === t || x.name === t));
    } else {
      node = node[t];
    }
  }
  if (node == null) return null;
  return { node, key: last };
}
