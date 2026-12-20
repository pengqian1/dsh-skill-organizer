// 调用统计：只读观察技能加载（skills.get），按用户设定的小时数聚合写盘。
// 不修改任何技能文件；系统技能与用户技能均可计入，但管理操作永远只针对用户技能。
import { loadUsage, saveUsage } from './store.js';
import { getService, isPlainObject, nowIso, trimString } from './util.js';

export class UsageTracker {
  constructor(ctx, { getSettings, getIntervalHours }) {
    this.ctx = ctx;
    this.getSettings = getSettings || (() => ({}));
    this.getIntervalHours = getIntervalHours || (() => 3);
    this.usage = loadUsage();
    this.pending = new Map(); // name -> {bucketKey, count}
    this.timer = null;
    this.originalGet = null;
    this.patchedService = null;
    this.disposed = false;
  }

  start() {
    this.patchSkillsGet();
    if (!this.patchedService) {
      // 插件 apply 时 skills 服务可能尚未 active；每秒重试直到补上包装。
      this.patchTimer = setInterval(() => {
        if (this.disposed) return;
        this.patchSkillsGet();
        if (this.patchedService && this.patchTimer) {
          clearInterval(this.patchTimer);
          this.patchTimer = null;
        }
      }, 1000);
      if (typeof this.patchTimer.unref === 'function') this.patchTimer.unref();
    }
    this.scheduleFlush();
  }

  bucketKey(ms = Date.now()) {
    const hours = Math.max(1, Number(this.getIntervalHours()) || 3);
    const size = hours * 3600000;
    return new Date(Math.floor(ms / size) * size).toISOString();
  }

  patchSkillsGet() {
    let skills = null;
    // Cordis 的 traceable 代理上给方法赋值不会落到真实服务（setOk=false），
    // 因此优先从 ctx.reflect._getImpl 拿到未包装的原始服务对象再包装。
    try {
      const impl = this.ctx && this.ctx.reflect && typeof this.ctx.reflect._getImpl === 'function'
        ? this.ctx.reflect._getImpl('skills') : null;
      if (impl && impl.value) skills = impl.value;
    } catch { /* ignore */ }
    if (!skills) { try { skills = this.ctx.skills; } catch { /* not injected */ } }
    if (!skills || typeof skills.get !== 'function') skills = getService(this.ctx, 'skills');
    if (!skills || typeof skills.get !== 'function') return;
    // 旧版本留下的标记可能为 true 但并未真正包装成功；这里总是基于当前 get 重新包装，
    // 卸载时恢复为 original，重复 apply 也能正确串联。
    try { delete skills.__dshSkillOrganizerStatsPatched; } catch { /* ignore */ }
    const original = skills.get.bind(skills);
    this.originalGet = original;
    this.patchedService = skills;
    try { skills.__dshSkillOrganizerStatsPatched = true; } catch { /* ignore */ }
    skills.get = (name, ...rest) => {
      // 排除 GenUI 插件在每次 system-prompt/assemble 时自动读取自身 skill 的内部调用，
      // 它不是用户/模型的“使用”，否则会把 genui 统计成几百次。
      let internalLoad = false;
      try {
        const stack = new Error().stack || '';
        internalLoad = stack.includes('dsh-genui');
      } catch { /* ignore */ }
      const result = original(name, ...rest);
      if (internalLoad) return result;
      if (result && typeof result.then === 'function') {
        return result.then(
          (value) => {
            try {
              this.record(name, value !== undefined && value !== null);
            } catch {
              // 统计失败绝不影响技能调用
            }
            return value;
          },
          (error) => {
            try {
              this.record(name, false);
            } catch {
              // ignore
            }
            throw error;
          },
        );
      }
      return result;
    };
    this.flush = this.flush.bind(this);
  }

  record(name, ok = true) {
    const skillName = trimString(name);
    if (!skillName) return;
    const key = this.bucketKey();
    const pendingKey = `${skillName}\u0000${key}`;
    const entry = this.pending.get(pendingKey) || { name: skillName, key, count: 0, failed: 0 };
    entry.count += 1;
    if (!ok) entry.failed += 1;
    this.pending.set(pendingKey, entry);
    if (!this.timer) this.flush();
  }

  scheduleFlush() {
    if (this.disposed) return;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const hours = Math.max(1, Number(this.getIntervalHours()) || 3);
    this.timer = setInterval(() => {
      try {
        this.flush();
      } catch (error) {
        console.error('[dsh-skill-organizer] 统计写盘失败', error);
      }
    }, hours * 3600000);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  flush() {
    if (this.pending.size === 0) return;
    for (const entry of this.pending.values()) {
      const target = this.usage.skills[entry.name] || { total: 0, failed: 0, lastUsedAt: null, buckets: {} };
      target.total += entry.count;
      target.failed += entry.failed || 0;
      target.lastUsedAt = nowIso();
      target.buckets[entry.key] = (target.buckets[entry.key] || 0) + entry.count;
      this.usage.skills[entry.name] = target;
    }
    this.pending.clear();
    this.prune();
    this.usage.lastFlushAt = nowIso();
    saveUsage(this.usage);
  }

  prune() {
    const retentionDays = Math.max(1, Number(this.getSettings().statsRetentionDays) || 30);
    const cutoff = Date.now() - retentionDays * 86400000;
    for (const [name, entry] of Object.entries(this.usage.skills)) {
      for (const key of Object.keys(entry.buckets || {})) {
        const start = Date.parse(key);
        if (!Number.isFinite(start) || start + 3600000 < cutoff) delete entry.buckets[key];
      }
      if (!Object.keys(entry.buckets || {}).length && entry.total === 0) delete this.usage.skills[name];
    }
  }

  dispose() {
    this.disposed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.patchTimer) {
      clearInterval(this.patchTimer);
      this.patchTimer = null;
    }
    try {
      this.flush();
    } catch {
      // ignore
    }
    if (this.patchedService && this.originalGet) {
      try {
        this.patchedService.get = this.originalGet;
        delete this.patchedService.__dshSkillOrganizerStatsPatched;
      } catch {
        // ignore
      }
    }
    this.patchedService = null;
    this.originalGet = null;
  }
}

export function registrySnapshotForClassification(registry) {
  const map = new Map();
  for (const item of Array.isArray(registry) ? registry : []) {
    if (!item || !isPlainObject(item) || typeof item.name !== 'string') continue;
    map.set(item.name, String(item.source || ''));
  }
  return map;
}

export function classifyUsageSkill(name, { userSkillNames, registryByName }) {
  if (userSkillNames && userSkillNames.has(name)) return 'user';
  const source = registryByName ? registryByName.get(name) : undefined;
  if (!source) return 'unknown';
  if (['user-dsh', 'user-agents', 'project-dsh', 'project-agents'].includes(String(source))) return 'user';
  return 'system';
}
