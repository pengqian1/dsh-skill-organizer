// 用户技能扫描：白名单目录 + 真实路径校验；系统目录与来源不明的一律排除。
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { agentsHome, dshHome, isPlainObject, sha256, SKILL_NAME_RE, trimString } from './util.js';

const SOURCE_LABELS = {
  'user-dsh': '用户目录 · ~/.dsh/skills',
  'user-agents': '用户目录 · ~/.agents/skills',
  'project-dsh': '工作区 · .dsh/skills',
  'project-agents': '工作区 · .agents/skills',
};

/** 系统目录黑名单：命中永不进入管理范围。 */
export function systemRoots() {
  const out = [];
  const push = (p) => {
    if (typeof p !== 'string' || p.trim() === '') return;
    try {
      out.push(realpathSync(p.trim()));
    } catch {
      out.push(p.trim());
    }
  };
  push(process.env.DSH_BUNDLED_SKILL_DIR || '');
  push(process.env.DSH_INSTALL_DIR || '');
  push(process.env.DSH_BUNDLE_DIR || '');
  try {
    if (process.resourcesPath) push(process.resourcesPath);
  } catch {
    // ignore
  }
  return out;
}

function isInside(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
}

export function isExcludedPath(realPath, excluded = systemRoots()) {
  if (typeof realPath !== 'string' || !realPath) return true;
  if (realPath.includes('app.asar')) return true;
  return excluded.some((root) => isInside(root, realPath));
}

/** 白名单根目录：只包含用户与工作区技能目录。 */
export function listUserRoots({ cwd } = {}) {
  const roots = [];
  const seen = new Set();
  const add = (dir, kind) => {
    if (typeof dir !== 'string' || dir.trim() === '') return;
    if (seen.has(dir)) return;
    seen.add(dir);
    roots.push({ dir, kind, label: SOURCE_LABELS[kind] || kind });
  };
  add(join(dshHome(), 'skills'), 'user-dsh');
  add(join(agentsHome(), 'skills'), 'user-agents');
  if (typeof cwd === 'string' && isAbsolute(cwd)) {
    add(join(cwd, '.dsh', 'skills'), 'project-dsh');
    add(join(cwd, '.agents', 'skills'), 'project-agents');
  }
  return roots;
}

function parseFrontmatter(content) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!match) return { data: {}, body: content };
  const lines = match[1].split(/\r?\n/);
  const data = {};
  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i];
    const line = rawLine.trim();
    i += 1;
    if (!line || line.startsWith('#')) continue;
    // 只读取顶层字段，嵌套对象（metadata 等）跳过。
    if (/^\s/.test(rawLine)) continue;
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    // YAML 块标量：>、>-、|、|- 及其后续缩进行。
    if (/^[>|][+-]?$/.test(value)) {
      const folded = value.startsWith('>');
      const strip = value.endsWith('-');
      const block = [];
      while (i < lines.length) {
        const next = lines[i];
        if (next.trim() === '') {
          block.push('');
          i += 1;
          continue;
        }
        if (!/^\s/.test(next)) break;
        block.push(next.trim());
        i += 1;
      }
      while (block.length && block[block.length - 1] === '') block.pop();
      value = folded ? block.filter((b, n) => b !== '' || (n > 0 && block[n - 1] !== '')).join(' ') : block.join('\n');
      if (strip) value = value.replace(/\s+$/, '');
    } else if ((value.startsWith('"') && !value.endsWith('"')) || (value.startsWith("'") && !value.endsWith("'"))) {
      const quote = value[0];
      const parts = [value.slice(1)];
      while (i < lines.length) {
        const next = lines[i].trim();
        i += 1;
        const closed = next.endsWith(quote);
        parts.push(closed ? next.slice(0, -1) : next);
        if (closed) break;
      }
      value = parts.join(' ');
    } else if (value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    } else if (value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1);
    }
    if (key) data[key] = value;
  }
  return { data, body: content.slice(match[0].length) };
}

function readSkillFile(filePath, rootReal, kind) {
  let real;
  try {
    real = realpathSync(filePath);
  } catch {
    return null;
  }
  if (!isInside(rootReal, real)) return null;
  if (isExcludedPath(real)) return null;
  let content;
  try {
    content = readFileSync(real, 'utf8');
  } catch {
    return null;
  }
  const parsed = parseFrontmatter(content);
  const data = parsed.data;
  const dirName = basename(dirname(real));
  const name = trimString(data.name) || (basename(real).toLowerCase() === 'skill.md' ? dirName : basename(real, '.md'));
  if (!SKILL_NAME_RE.test(name)) return null;
  return {
    name,
    description: trimString(data.description),
    whenToUse: trimString(data.whenToUse || data['when-to-use']),
    invocation: {
      modelInvocable: !(String(data['disable-model-invocation']).toLowerCase() === 'true'),
      userInvocable: !(String(data['user-invocable']).toLowerCase() === 'false'),
    },
    sourceKind: kind,
    sourceLabel: SOURCE_LABELS[kind] || kind,
    filePath: real,
    dirName,
    hash: sha256(content),
    contentLength: content.length,
  };
}

/** 扫描一个根目录下的技能：支持 <name>/SKILL.md 与根目录 *.md。 */
function scanRoot(root) {
  const out = [];
  let rootReal;
  try {
    rootReal = realpathSync(root.dir);
  } catch {
    return out;
  }
  if (isExcludedPath(rootReal)) return out;
  let entries;
  try {
    entries = readdirSync(rootReal, { withFileTypes: true });
  } catch {
    return out;
  }
  const seen = new Set();
  const visit = (filePath) => {
    const skill = readSkillFile(filePath, rootReal, root.kind);
    if (!skill || seen.has(skill.name)) return;
    seen.add(skill.name);
    out.push(skill);
  };
  for (const entry of entries) {
    const full = join(rootReal, entry.name);
    let st;
    try {
      st = lstatSync(full);
    } catch {
      continue;
    }
    let isDir = entry.isDirectory();
    let isFile = entry.isFile();
    if (st.isSymbolicLink()) {
      try {
        const target = statSync(full);
        isDir = target.isDirectory();
        isFile = target.isFile();
      } catch {
        continue;
      }
    }
    if (isDir) {
      for (const candidate of ['SKILL.md', 'skill.md', `${basename(full)}.md`]) {
        const f = join(full, candidate);
        try {
          if (statSync(f).isFile()) {
            visit(f);
            break;
          }
        } catch {
          // try next
        }
      }
    } else if (isFile && entry.name.toLowerCase().endsWith('.md') && entry.name.toLowerCase() !== 'readme.md') {
      visit(full);
    }
  }
  return out;
}

/**
 * 扫描所有用户技能，并和宿主注册表交叉校验来源：
 * 注册表中同名获胜项来自系统来源或不同路径时，该名字不进入管理范围。
 */
export async function scanUserSkills(ctx, { cwd } = {}) {
  const roots = listUserRoots({ cwd });
  const byName = new Map();
  for (const root of roots) {
    for (const skill of scanRoot(root)) {
      if (!byName.has(skill.name)) byName.set(skill.name, skill);
    }
  }
  let registry = [];
  try {
    if (ctx && ctx.skills && typeof ctx.skills.list === 'function') {
      registry = await ctx.skills.list(cwd ? { cwd } : {});
    }
  } catch (error) {
    // 注册表读取失败时不猜测来源：一律按不确定处理，管理范围为空。
    return { skills: [], protected: [], registryError: String(error && error.message ? error.message : error), registrySources: {} };
  }
  const registryByName = new Map();
  const registrySources = {};
  for (const item of Array.isArray(registry) ? registry : []) {
    if (isPlainObject(item) && typeof item.name === 'string') {
      registryByName.set(item.name, item);
      registrySources[item.name] = String(item.source || '');
    }
  }
  const skills = [];
  const protectedSkills = [];
  for (const skill of byName.values()) {
    const entry = registryByName.get(skill.name);
    let safe = true;
    if (entry) {
      const src = String(entry.source || '');
      const sourceIsUser = src === 'user-dsh' || src === 'user-agents' || src === 'project-dsh' || src === 'project-agents';
      if (!sourceIsUser) safe = false;
      if (typeof entry.path === 'string' && entry.path) {
        try {
          const registryReal = realpathSync(entry.path);
          if (registryReal !== skill.filePath) safe = false;
        } catch {
          safe = false;
        }
      }
    }
    if (safe) skills.push(skill);
    else protectedSkills.push({ name: skill.name, reason: '同名技能由系统来源提供或路径不一致，按系统技能处理' });
  }
  return { skills, protected: protectedSkills, registryError: null, registrySources };
}
