// 覆盖层持久化：中文名/摘要/分类/置顶/隐藏/设置；以及调用统计聚合。
// 只保存管理信息，绝不复制或改写 SKILL.md 原文。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dshHome, isPlainObject, nowIso, trimString } from './util.js';

export const CATEGORIES = ['办公', '开发', '文件', '数据', '浏览器', '设计', '系统', '其他'];

export function defaultSettings() {
  return {
    showFormat: 'zh-en',
    sortMode: 'pinned-frequent-recent-az',
    statsIntervalHours: 3,
    statsRetentionDays: 30,
    includeSystemStats: true,
    // 默认使用当前对话模型（由插件运行时动态解析）；这里不写死任何 provider/model。
    translatorProvider: '',
    translatorModel: '',
  };
}

export function stateDir() {
  return join(dshHome(), 'skill-organizer');
}

export function stateFile() {
  return join(stateDir(), 'state.json');
}

export function usageFile() {
  return join(stateDir(), 'usage.json');
}

function readJson(file, fallback) {
  try {
    if (!existsSync(file)) return fallback;
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function atomicWrite(file, value) {
  const dir = join(file, '..');
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    // ignore
  }
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  renameSync(tmp, file);
}

export function normalizeSettings(input) {
  const base = defaultSettings();
  if (!isPlainObject(input)) return base;
  const next = { ...base };
  if (['zh-en', 'zh', 'en'].includes(input.showFormat)) next.showFormat = input.showFormat;
  if (typeof input.sortMode === 'string' && input.sortMode) next.sortMode = input.sortMode;
  const interval = Number(input.statsIntervalHours);
  if (Number.isFinite(interval) && interval >= 1 && interval <= 168) next.statsIntervalHours = interval;
  const retention = Number(input.statsRetentionDays);
  if (Number.isFinite(retention) && retention >= 1 && retention <= 3650) next.statsRetentionDays = retention;
  if (typeof input.includeSystemStats === 'boolean') next.includeSystemStats = input.includeSystemStats;
  const provider = trimString(input.translatorProvider);
  if (provider) next.translatorProvider = provider;
  const model = trimString(input.translatorModel);
  if (model) next.translatorModel = model;
  return next;
}

export function normalizeOverlay(input) {
  if (!isPlainObject(input)) return {};
  const out = {};
  if (typeof input.titleZh === 'string') out.titleZh = input.titleZh.trim().slice(0, 40);
  if (typeof input.summaryZh === 'string') out.summaryZh = input.summaryZh.trim().slice(0, 160);
  if (typeof input.category === 'string') {
    if (input.category === '') out.category = '';
    else if (CATEGORIES.includes(input.category)) out.category = input.category;
  }
  if (typeof input.pinned === 'boolean') out.pinned = input.pinned;
  // hidden：软隐藏（从 / 菜单与管理列表收起，但仍允许模型调用/点名加载）
  // disabled：真正停用（从 / 菜单、模型技能目录和点名加载中全部移除）
  if (typeof input.hidden === 'boolean') out.hidden = input.hidden;
  if (typeof input.disabled === 'boolean') out.disabled = input.disabled;
  return out;
}

export function loadState() {
  const raw = readJson(stateFile(), null);
  const state = {
    version: 1,
    skills: {},
    settings: normalizeSettings(isPlainObject(raw) ? raw.settings : null),
  };
  if (isPlainObject(raw) && isPlainObject(raw.skills)) {
    for (const [name, value] of Object.entries(raw.skills)) {
      if (!isPlainObject(value)) continue;
      const clean = normalizeOverlay(value);
      // 旧版本只有 hidden 字段；现在 hidden 表示软隐藏（不影响模型调用）。旧数据里的 hidden=true 按软隐藏保留，避免误屏蔽内置/常用技能。
      if (!('disabled' in value) && typeof value.hidden === 'boolean') {
        clean.disabled = false;
        clean.hidden = value.hidden === true;
      }
      if (trimString(value.updatedAt)) clean.updatedAt = value.updatedAt;
      if (trimString(value.sourceHash)) clean.sourceHash = value.sourceHash;
      if (trimString(value.origin)) clean.origin = value.origin;
      if (Object.keys(clean).length) state.skills[name] = clean;
    }
  }
  return state;
}

export function saveState(state) {
  atomicWrite(stateFile(), {
    version: 1,
    skills: state.skills || {},
    settings: normalizeSettings(state.settings),
  });
}

export function updateSkillOverlay(state, name, patch) {
  const clean = normalizeOverlay(patch);
  const existing = isPlainObject(state.skills[name]) ? { ...state.skills[name] } : {};
  const merged = { ...existing, ...clean, updatedAt: nowIso() };
  state.skills[name] = merged;
  return merged;
}

export function updateSettings(state, patch) {
  state.settings = normalizeSettings({ ...state.settings, ...(isPlainObject(patch) ? patch : {}) });
  return state.settings;
}

function emptyUsage() {
  return { version: 1, skills: {}, lastFlushAt: null };
}

export function loadUsage() {
  const raw = readJson(usageFile(), null);
  if (!isPlainObject(raw) || !isPlainObject(raw.skills)) return emptyUsage();
  const skills = {};
  for (const [name, value] of Object.entries(raw.skills)) {
    if (!isPlainObject(value)) continue;
    const buckets = {};
    if (isPlainObject(value.buckets)) {
      for (const [key, count] of Object.entries(value.buckets)) {
        const n = Number(count);
        if (Number.isFinite(n) && n > 0) buckets[key] = Math.floor(n);
      }
    }
    skills[name] = {
      total: Math.max(0, Math.floor(Number(value.total) || 0)),
      failed: Math.max(0, Math.floor(Number(value.failed) || 0)),
      lastUsedAt: typeof value.lastUsedAt === 'string' ? value.lastUsedAt : null,
      buckets,
    };
  }
  return { version: 1, skills, lastFlushAt: typeof raw.lastFlushAt === 'string' ? raw.lastFlushAt : null };
}

export function saveUsage(usage) {
  atomicWrite(usageFile(), { version: 1, skills: usage.skills || {}, lastFlushAt: usage.lastFlushAt || nowIso() });
}

/** 按时间范围裁剪聚合桶并汇总。 */
export function summarizeUsage(usage, { sinceMs, nowMs = Date.now(), retentionDays = 30 } = {}) {
  const cutoff = Number.isFinite(sinceMs) ? sinceMs : nowMs - Math.max(1, retentionDays) * 86400000;
  const skills = [];
  let total = 0;
  let active = 0;
  for (const [name, entry] of Object.entries(usage.skills || {})) {
    let calls = 0;
    let lastBucketStart = null;
    for (const [key, count] of Object.entries(entry.buckets || {})) {
      const start = Date.parse(key);
      if (!Number.isFinite(start)) continue;
      // 桶起点 <= now，且桶的结束时间（起点 + 默认 1 小时）晚于 cutoff。
      if (start > nowMs) continue;
      if (start + 3600000 < cutoff) continue;
      calls += count;
      if (lastBucketStart === null || start > lastBucketStart) lastBucketStart = start;
    }
    if (calls <= 0) continue;
    total += calls;
    active += 1;
    skills.push({
      name,
      calls,
      failed: 0,
      lastUsedAt: entry.lastUsedAt || null,
      lastBucketStart,
    });
  }
  skills.sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));
  return { total, active, skills };
}
