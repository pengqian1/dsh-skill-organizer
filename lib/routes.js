// 宿主：HTTP API + 生命周期。只读写插件自己的覆盖层与统计文件，绝不写技能原文。
import { scanUserSkills } from './scan.js';
import {
  loadState,
  saveState,
  updateSkillOverlay,
  updateSettings,
  normalizeSettings,
  summarizeUsage,
  CATEGORIES,
  saveUsage,
} from './store.js';
import { UsageTracker, classifyUsageSkill } from './stats.js';
import { Hider } from './hide.js';
import { organizeSkills, translateSkill, sanitizeSuggestions } from './ai.js';
import { getService, isPlainObject, trimString, nowIso } from './util.js';
import { atomicWrite, stateDir } from './store.js';
import { runSelfTest, runOrgTest, runOrgApply } from './selftest.js';
import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

// 故意不使用 /api 前缀：DSH 的 client-connection 把整个 /api 前缀注册成
// RPC 共享通道（未知端点返回纯文本 "not found"），插件自己的 HTTP 路由放在独立前缀下更稳。
export const API_BASE = '/dsh-skill-organizer/api/';
const MAX_BODY = 2 * 1024 * 1024;
const MOUNT_SYMBOL = Symbol.for('dsh-skill-organizer.mounted');

function isLoopback(req) {
  const addr = req && req.socket && req.socket.remoteAddress;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

/**
 * 浏览器来源校验。
 * Desktop 的协议转发（dsh-app://app → host）会删掉 Origin、保留 `Referer: dsh-app://app/`，
 * 因此非 http(s) 的桌面内部来源必须放行；http(s) 来源仍要求与 Host 同 authority。
 */
function isTrustedUiOrigin(value, host) {
  try {
    const u = new URL(value);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.host === host;
    // Electron Desktop 的自定义协议（dsh-app://app/...）
    if (u.protocol === 'dsh-app:' && u.host === 'app') return true;
    return false;
  } catch {
    return false;
  }
}

function isSameOrigin(req) {
  const host = req.headers.host;
  if (!host) return false;
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin && origin !== 'null') return isTrustedUiOrigin(origin, host);
  const referer = req.headers.referer;
  if (typeof referer === 'string' && referer) return isTrustedUiOrigin(referer, host);
  return true;
}

function sendJson(res, code, body) {
  if (res.headersSent) return;
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('BODY_TOO_LARGE'));
        try {
          req.destroy();
        } catch {
          // ignore
        }
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('BAD_JSON'));
      }
    });
    req.on('error', (e) => reject(e));
  });
}

export function makeRoutes(ctx) {
  const routes = [];
  const state = loadState();
  let scanCache = null;
  const tracker = new UsageTracker(ctx, {
    getSettings: () => state.settings,
    getIntervalHours: () => state.settings.statsIntervalHours,
  });
  // 一次性运维触发：清掉旧版本误计入的 genui 自动加载统计。
  try {
    const clearTrigger = join(stateDir(), '.clear-genui-usage');
    if (existsSync(clearTrigger)) {
      unlinkSync(clearTrigger);
      delete tracker.usage.skills.genui;
      saveUsage(tracker.usage);
    }
  } catch { /* ignore */ }
  const hider = new Hider(ctx, {
    scan: scanUserSkills,
    getHiddenNames: () => Object.entries(state.skills).filter(([, v]) => v && v.disabled === true).map(([k]) => k),
    getManagedNames: () => new Set((scanCache && scanCache.managedNames) || []),
  });
  let lastScanAt = 0;

  const getCwd = (req) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const q = url.searchParams.get('cwd');
      if (q && q.startsWith('/')) return q;
    } catch {
      // ignore
    }
    let cwd = '';
    try { cwd = ctx.workingDirectory; } catch { /* not injected as a plain property */ }
    if (typeof cwd !== 'string') {
      const viaService = getService(ctx, 'workingDirectory');
      cwd = typeof viaService === 'string' ? viaService : '';
    }
    return cwd || undefined;
  };

  const refreshScan = async (cwd, force = false) => {
    if (!force && scanCache && Date.now() - lastScanAt < 5000) return scanCache;
    const result = await scanUserSkills(ctx, { cwd });
    const managedNames = new Set((result.skills || []).map((s) => s.name));
    scanCache = { ...result, managedNames, at: Date.now() };
    lastScanAt = Date.now();
    try {
      await hider.resolve();
    } catch {
      // ignore
    }
    return scanCache;
  };

  const publicSkill = (skill) => {
    const overlay = isPlainObject(state.skills[skill.name]) ? state.skills[skill.name] : {};
    return {
      name: skill.name,
      description: skill.description,
      whenToUse: skill.whenToUse || '',
      titleZh: overlay.titleZh || '',
      summaryZh: overlay.summaryZh || '',
      category: overlay.category || '',
      pinned: overlay.pinned === true,
      hidden: overlay.hidden === true,
      disabled: overlay.disabled === true,
      translated: !!(overlay.titleZh || overlay.summaryZh),
      stale: !!(overlay.sourceHash && overlay.sourceHash !== skill.hash && (overlay.titleZh || overlay.summaryZh)),
      sourceKind: skill.sourceKind,
      sourceLabel: skill.sourceLabel,
      updatedAt: overlay.updatedAt || null,
      invocation: skill.invocation,
    };
  };

  const buildStats = (hours = 24 * 7) => {
    const now = Date.now();
    const sinceMs = now - Math.max(1, Number(hours) || 168) * 3600000;
    const summary = summarizeUsage(tracker.usage, { sinceMs, nowMs: now, retentionDays: state.settings.statsRetentionDays });
    const registryByName = new Map(Object.entries((scanCache && scanCache.registrySources) || {}));
    const managed = (scanCache && scanCache.managedNames) || new Set();
    const items = summary.skills.map((item) => ({
      ...item,
      sourceClass: classifyUsageSkill(item.name, { userSkillNames: managed, registryByName }),
    }));
    return {
      total: summary.total,
      active: summary.active,
      items,
      lastFlushAt: tracker.usage.lastFlushAt,
      pendingCount: Array.from(tracker.pending.values()).reduce((a, b) => a + b.count, 0),
      intervalHours: state.settings.statsIntervalHours,
      retentionDays: state.settings.statsRetentionDays,
    };
  };

  const register = (path, method, handler) => {
    routes.push({
      kind: 'exact',
      path: `${API_BASE}${path}`,
      handler: async (req, res) => {
        try {
          if (!isLoopback(req)) return sendJson(res, 403, { ok: false, error: 'FORBIDDEN' });
          if (req.method !== method) return sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
          if (method !== 'GET') {
            if (!isSameOrigin(req)) return sendJson(res, 403, { ok: false, error: 'CROSS_ORIGIN_FORBIDDEN' });
            const ct = String(req.headers['content-type'] || '').toLowerCase();
            if (!ct.includes('application/json')) return sendJson(res, 415, { ok: false, error: 'JSON_REQUIRED' });
          }
          await handler(req, res);
        } catch (error) {
          console.error('[dsh-skill-organizer] route failed', path, error);
          sendJson(res, 500, { ok: false, error: 'INTERNAL', message: String(error && error.message ? error.message : error) });
        }
      },
    });
  };

  register('state', 'GET', async (req, res) => {
    const cwd = getCwd(req);
    const scan = await refreshScan(cwd, false);
    const system = [];
    try {
      const list = await ctx.skills.list(cwd ? { cwd } : {});
      for (const item of Array.isArray(list) ? list : []) {
        if (!item || typeof item.name !== 'string') continue;
        if (scan.managedNames.has(item.name)) continue;
        system.push({ name: item.name, description: item.description || '', source: item.source || '', invocation: item.invocation || null });
      }
    } catch {
      // ignore registry read failure for display
    }
    sendJson(res, 200, {
      ok: true,
      skills: (scan.skills || []).map(publicSkill),
      protectedSkills: scan.protected || [],
      registryError: scan.registryError || null,
      systemSkills: system,
      settings: state.settings,
      categories: CATEGORIES,
      stats: buildStats(24 * 7),
      scanner: {
        mode: 'whitelist-user-directories',
        systemSkillsProtected: true,
        canTranslate: !!(getService(ctx, 'llm') && typeof getService(ctx, 'llm').stream === 'function'),
      },
    });
  });

  register('update', 'POST', async (req, res) => {
    const body = await readBody(req);
    const name = trimString(body.name);
    const cwd = getCwd(req);
    const scan = await refreshScan(cwd, false);
    if (!name || !scan.managedNames.has(name)) {
      return sendJson(res, 403, { ok: false, error: 'PROTECTED_OR_UNKNOWN_SKILL', message: '只能修改当前用户技能目录中的技能' });
    }
    const patch = isPlainObject(body.patch) ? body.patch : {};
    updateSkillOverlay(state, name, patch);
    saveState(state);
    await refreshScan(cwd, true);
    sendJson(res, 200, { ok: true });
  });

  register('update-batch', 'POST', async (req, res) => {
    const body = await readBody(req);
    const cwd = getCwd(req);
    const scan = await refreshScan(cwd, false);
    const names = Array.isArray(body.names) ? body.names.map(trimString).filter(Boolean) : [];
    const patch = isPlainObject(body.patch) ? body.patch : {};
    const applied = [];
    const skipped = [];
    for (const name of names) {
      if (!scan.managedNames.has(name)) {
        skipped.push(name);
        continue;
      }
      updateSkillOverlay(state, name, patch);
      applied.push(name);
    }
    if (applied.length > 0) {
      saveState(state);
      await refreshScan(cwd, true);
    }
    sendJson(res, 200, { ok: true, applied: applied.length, skipped });
  });

  register('settings', 'POST', async (req, res) => {
    const body = await readBody(req);
    updateSettings(state, isPlainObject(body.settings) ? body.settings : {});
    saveState(state);
    try {
      if (tracker.timer) {
        clearInterval(tracker.timer);
        tracker.timer = null;
      }
      tracker.scheduleFlush();
    } catch {
      // ignore
    }
    sendJson(res, 200, { ok: true, settings: state.settings });
  });

  register('stats', 'GET', async (req, res) => {
    let hours = 24 * 7;
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const q = Number(url.searchParams.get('hours'));
      if (Number.isFinite(q) && q > 0 && q <= 24 * 365) hours = q;
    } catch {
      // ignore
    }
    const cwd = getCwd(req);
    await refreshScan(cwd, false);
    sendJson(res, 200, { ok: true, ...buildStats(hours) });
  });

  register('flush', 'POST', async (req, res) => {
    tracker.flush();
    sendJson(res, 200, { ok: true, lastFlushAt: tracker.usage.lastFlushAt });
  });

  register('ai', 'POST', async (req, res) => {
    const body = await readBody(req);
    const cwd = getCwd(req);
    const scan = await refreshScan(cwd, true);
    const managed = scan.managedNames || new Set();
    const mode = body.mode === 'translate' ? 'translate' : 'organize';
    const wanted = Array.isArray(body.names) ? body.names.map(trimString).filter(Boolean) : [];
    const targets = (scan.skills || []).filter((s) => managed.has(s.name) && (wanted.length === 0 || wanted.includes(s.name)));
    if (!targets.length) return sendJson(res, 400, { ok: false, error: 'NO_TARGETS' });
    try {
      let suggestions = [];
      if (mode === 'translate') {
        const limited = targets.slice(0, 20);
        for (const skill of limited) {
          const result = await translateSkill(ctx, state.settings, skill);
          suggestions.push(...result);
        }
      } else {
        const BATCH = 8;
        const limited = targets.slice(0, 80);
        const seen = new Set();
        const collect = (items) => {
          for (const item of items) {
            if (!item || !item.name || seen.has(item.name)) continue;
            seen.add(item.name);
            suggestions.push(item);
          }
        };
        for (let i = 0; i < limited.length; i += BATCH) {
          collect(await organizeSkills(ctx, state.settings, limited.slice(i, i + BATCH), state.skills));
        }
        // 模型偶尔会漏掉批次里的个别技能：对缺失项再补跑两轮。
        for (let pass = 0; pass < 2; pass += 1) {
          const missing = limited.filter((s) => !seen.has(s.name));
          if (!missing.length) break;
          for (let i = 0; i < missing.length; i += BATCH) {
            collect(await organizeSkills(ctx, state.settings, missing.slice(i, i + BATCH), state.skills));
          }
        }
      }
      sendJson(res, 200, { ok: true, mode, suggestions });
    } catch (error) {
      sendJson(res, 200, { ok: false, error: error && error.code ? error.code : 'AI_FAILED', message: String(error && error.message ? error.message : error) });
    }
  });

  register('apply', 'POST', async (req, res) => {
    const body = await readBody(req);
    const scan = await refreshScan(getCwd(req), false);
    const suggestions = sanitizeSuggestions(body.suggestions, scan.managedNames || new Set());
    if (!suggestions.length) return sendJson(res, 400, { ok: false, error: 'NO_VALID_SUGGESTIONS' });
    let applied = 0;
    for (const item of suggestions) {
      const { name, reason, ...patch } = item;
      updateSkillOverlay(state, name, patch);
      applied += 1;
    }
    saveState(state);
    await refreshScan(getCwd(req), true);
    sendJson(res, 200, { ok: true, applied });
  });

  register('resolve', 'POST', async (req, res) => {
    await refreshScan(getCwd(req), true);
    sendJson(res, 200, { ok: true });
  });

  return {
    routes,
    debug: { state, tracker, hider, getScanCache: () => scanCache },
    start() {
      tracker.start();
      hider.start();
      try {
        hider.resolve();
      } catch {
        // ignore
      }
    },
    dispose() {
      try {
        tracker.dispose();
      } catch {
        // ignore
      }
      try {
        hider.dispose();
      } catch {
        // ignore
      }
    },
  };
}

export function applyHostPlugin(ctx) {
  try {
    if (!ctx || typeof ctx.effect !== 'function') {
      console.error('[dsh-skill-organizer] ctx.effect 不可用');
      return;
    }
    if (!ctx.webServer || typeof ctx.webServer.register !== 'function') {
      console.error('[dsh-skill-organizer] webServer 不可用');
      return;
    }
    ctx.effect(() => {
      const previous = globalThis[MOUNT_SYMBOL];
      const diag = { startedAt: nowIso(), pid: process.pid, version: '0.1.0', stage: 'starting' };
      const writeDiag = () => {
        try {
          atomicWrite(join(stateDir(), 'runtime.json'), diag);
        } catch {
          // 诊断文件写失败不影响插件运行
        }
      };
      writeDiag();
      if (previous && typeof previous.dispose === 'function') {
        try {
          previous.dispose();
        } catch (error) {
          console.error('[dsh-skill-organizer] 释放旧挂载失败', error);
        }
      }
      let host;
      try {
        host = makeRoutes(ctx);
        host.start();
      } catch (error) {
        diag.stage = 'makeRoutes-failed';
        diag.error = String((error && error.stack) || error);
        writeDiag();
        console.error('[dsh-skill-organizer] makeRoutes 失败', error);
        return () => {};
      }
      const failedRoutes = [];
      const disposers = host.routes.map((route) => {
        try {
          const release = ctx.webServer.register(route);
          if (typeof release !== 'function') failedRoutes.push(route.path + ': no-disposer');
          return typeof release === 'function' ? release : () => {};
        } catch (error) {
          failedRoutes.push(route.path + ': ' + String((error && error.message) || error));
          console.error('[dsh-skill-organizer] 路由注册失败', route.path, error);
          return () => {};
        }
      });
      diag.stage = 'registered';
      diag.routeCount = host.routes.length;
      diag.failedRoutes = failedRoutes;
      // 真机自测触发器：只有存在 .run-selftest 文件时才执行一次（防止常态调用 LLM）。
      try {
        const trigger = join(stateDir(), '.run-selftest');
        if (existsSync(trigger)) {
          try { unlinkSync(trigger); } catch { /* ignore */ }
          const timer = setTimeout(() => {
            runSelfTest(ctx, host, API_BASE).catch((error) => {
              try {
                atomicWrite(join(stateDir(), 'selftest.json'), { error: String((error && error.stack) || error), at: nowIso() });
              } catch { /* ignore */ }
            });
          }, 2500);
          if (timer && typeof timer.unref === 'function') timer.unref();
        }
        const orgTrigger = join(stateDir(), '.run-orgtest');
        if (existsSync(orgTrigger)) {
          try { unlinkSync(orgTrigger); } catch { /* ignore */ }
          const timer2 = setTimeout(() => {
            runOrgTest(ctx, host, API_BASE).catch(() => {});
          }, 2500);
          if (timer2 && typeof timer2.unref === 'function') timer2.unref();
        }
        const applyTrigger = join(stateDir(), '.run-orgapply');
        if (existsSync(applyTrigger)) {
          try { unlinkSync(applyTrigger); } catch { /* ignore */ }
          const timer3 = setTimeout(() => {
            runOrgApply(ctx, host, API_BASE).catch(() => {});
          }, 2500);
          if (timer3 && typeof timer3.unref === 'function') timer3.unref();
        }
      } catch { /* ignore */ }
      writeDiag();
      const token = Symbol('dsh-skill-organizer.mount');
      const dispose = () => {
        if (globalThis[MOUNT_SYMBOL]?.token !== token) return;
        try {
          delete globalThis[MOUNT_SYMBOL];
        } catch {
          // ignore
        }
        for (const release of disposers) {
          try {
            release();
          } catch {
            // ignore
          }
        }
        host.dispose();
      };
      globalThis[MOUNT_SYMBOL] = { token, dispose };
      return dispose;
    }, 'dsh-skill-organizer: routes');
  } catch (error) {
    console.error('[dsh-skill-organizer] 插件初始化失败', error);
  }
}
