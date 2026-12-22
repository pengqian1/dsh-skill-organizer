// 真机自测：只在存在触发器文件时执行一次，用运行中宿主的真实服务逐一验证所有接口。
// 结果写入 ~/.dsh/skill-organizer/selftest.json；临时修改的用户技能信息会被恢复。
import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite, stateDir, updateSkillOverlay, saveState, saveUsage } from './store.js';
import { nowIso } from './util.js';

function makeReq(url, method, body, extraHeaders) {
  const chunks = [];
  let dataCb = null;
  let endCb = null;
  const req = {
    url,
    method,
    headers: (() => {
      const h = {
        host: '127.0.0.1:50448',
        origin: 'http://127.0.0.1:50448',
        'content-type': 'application/json',
        accept: 'application/json',
      };
      for (const [k, v] of Object.entries(extraHeaders || {})) {
        if (v === undefined) delete h[k]; else h[k] = v;
      }
      return h;
    })(),
    socket: { remoteAddress: '127.0.0.1' },
    on(event, cb) {
      if (event === 'data') dataCb = cb;
      if (event === 'end') endCb = cb;
      return req;
    },
    destroy() {},
  };
  if (body !== undefined) setTimeout(() => { if (dataCb) dataCb(Buffer.from(JSON.stringify(body))); }, 5);
  setTimeout(() => { if (endCb) endCb(); }, body === undefined ? 0 : 12);
  return req;
}

function callRoute(route, urlPath, method, body, extraHeaders) {
  return new Promise((resolve) => {
    const req = makeReq(urlPath, method, body, extraHeaders);
    let captured = null;
    const res = {
      headersSent: false,
      writeHead(code) { this.code = code; },
      end(payload) {
        let json = null;
        try { json = payload ? JSON.parse(payload) : null; } catch { json = null; }
        resolve({ code: this.code, json, text: typeof payload === 'string' ? payload.slice(0, 200) : '' });
      },
      destroy() {},
      on() {},
    };
    Promise.resolve(route.handler(req, res)).catch((err) => resolve({ code: 0, json: null, text: String(err) }));
  });
}

export async function runSelfTest(ctx, host, API_BASE) {
  const result = { startedAt: nowIso(), apiBase: API_BASE, steps: [], passed: 0, failed: 0 };
  const step = (name, ok, detail) => {
    result.steps.push({ name, ok: !!ok, detail: detail === undefined ? '' : detail });
    if (ok) result.passed += 1; else result.failed += 1;
  };
  const write = () => {
    result.finishedAt = nowIso();
    try { atomicWrite(join(stateDir(), 'selftest.json'), result); } catch {}
  };
  const routeOf = (endpoint) => host.routes.find((r) => r.path === API_BASE + endpoint.split('?')[0]);
  const get = (endpoint) => callRoute(routeOf(endpoint), API_BASE + endpoint, 'GET');
  const post = (endpoint, body) => callRoute(routeOf(endpoint), API_BASE + endpoint, 'POST', body || {});
  try {
    // 1) 路由表命中：模拟 webserver.match 对路径的精确查找
    try {
      const matched = typeof ctx.webServer.match === 'function' ? ctx.webServer.match(API_BASE + 'state') : null;
      step('route-table', !!matched && matched.path === API_BASE + 'state', matched ? { path: matched.path, same: matched === routeOf('state') } : 'no match');
    } catch (err) {
      step('route-table', false, String(err && err.message || err));
    }

    // 2) 状态接口
    const state0 = await get('state');
    const s0 = state0.json || {};
    const skills = Array.isArray(s0.skills) ? s0.skills : [];
    step('state', state0.code === 200 && s0.ok === true && Array.isArray(s0.skills), {
      code: state0.code, skillCount: skills.length,
      systemCount: (s0.systemSkills || []).length, canTranslate: s0.scanner && s0.scanner.canTranslate,
      provider: s0.settings && s0.settings.translatorProvider, model: s0.settings && s0.settings.translatorModel,
      text: state0.json ? undefined : state0.text,
    });
    step('ai-available', !!(s0.scanner && s0.scanner.canTranslate === true), { canTranslate: s0.scanner && s0.scanner.canTranslate });

    // 2b) 模拟 Electron Desktop 转发后的真实 POST 头（无 Origin、Referer 为 dsh-app://app/）
    const desk = await callRoute(routeOf('settings'), API_BASE + 'settings', 'POST', { settings: {} }, { origin: undefined, referer: 'dsh-app://app/' });
    step('desktop-post-headers', desk.code === 200 && desk.json && desk.json.ok === true, { code: desk.code, error: desk.json && desk.json.error });

    // 3) 统计
    const flush = await post('flush', {});
    const stats = await get('stats?hours=24');
    step('stats', flush.code === 200 && stats.code === 200 && stats.json && stats.json.ok === true && Array.isArray(stats.json.items), { flush: flush.code, stats: stats.code, items: stats.json && stats.json.items ? stats.json.items.length : null });

    if (!skills.length) {
      step('live-mutations', false, '没有可测试的用户技能');
      write();
      return result;
    }
    // 选一个测试技能，记录原始覆盖层，结束后恢复
    const testSkill = skills.find((s) => s.name === 'tdd') || skills[0];
    const testName = testSkill.name;
    const original = {
      titleZh: testSkill.titleZh || '', summaryZh: testSkill.summaryZh || '', category: testSkill.category || '',
      pinned: testSkill.pinned === true, hidden: testSkill.hidden === true, disabled: testSkill.disabled === true,
    };

    // 4) 更新：中文名 / 中文简介 / 分类 / 置顶
    const up = await post('update', { name: testName, patch: { titleZh: '自测·' + testName, summaryZh: '这是自动自测写入的中文简介', category: '其他', pinned: true } });
    const st1 = await get('state');
    const got1 = (st1.json && st1.json.skills || []).find((s) => s.name === testName);
    step('update', up.code === 200 && !!got1 && got1.titleZh === '自测·' + testName && got1.pinned === true && got1.category === '其他', { code: up.code, got: got1 ? { titleZh: got1.titleZh, summaryZh: got1.summaryZh, category: got1.category, pinned: got1.pinned } : null });

    // 5) 系统技能更新必须被拒绝
    const protectedName = (s0.systemSkills || [])[0] ? s0.systemSkills[0].name : 'definitely-not-exist';
    const bad = await post('update', { name: protectedName, patch: { titleZh: '不允许' } });
    step('protect-system', bad.code === 403 && bad.json && bad.json.ok === false, { code: bad.code, name: protectedName, error: bad.json && bad.json.error });

    // 6) 隐藏（软）：只从 / 菜单收起，不进入 shadow provider（模型仍可调用）
    const softHide = await post('update', { name: testName, patch: { hidden: true, disabled: false } });
    const softNames = Array.from(host.debug.hider ? host.debug.hider.hiddenNames : []);
    const stSoft = await get('state');
    const gotSoft = (stSoft.json && stSoft.json.skills || []).find((s) => s.name === testName);
    step('hide-soft', softHide.code === 200 && !!gotSoft && gotSoft.hidden === true && gotSoft.disabled === false && !softNames.includes(testName),
      { code: softHide.code, hidden: gotSoft && gotSoft.hidden, disabled: gotSoft && gotSoft.disabled, inShadow: softNames.includes(testName) });

    // 6b) AI 应用绝不能取消用户隐藏：旧实现会把模型对每个技能习惯输出的 hidden:false 自动应用
    const protectHidden = await post('apply', { suggestions: [{ name: testName, hidden: false }] });
    const stProtect = await get('state');
    const gotProtect = (stProtect.json && stProtect.json.skills || []).find((s) => s.name === testName);
    step('apply-keeps-hidden', protectHidden.code === 200 && !!gotProtect && gotProtect.hidden === true,
      { code: protectHidden.code, hidden: gotProtect && gotProtect.hidden });

    // 7) 停用（屏蔽）：进入会话 shadow provider（双 false），且可恢复
    const hide = await post('update', { name: testName, patch: { disabled: true, hidden: false } });
    let disabledNames = [];
    try { disabledNames = Array.from(host.debug.hider ? host.debug.hider.hiddenNames : []); } catch {}
    let shadowOk = false;
    try {
      const providers = host.debug.hider && host.debug.hider.debugSessionProviders ? host.debug.hider.debugSessionProviders : [];
      const lists = [];
      for (const p of providers) lists.push(...(await p.list()));
      const cand = lists.find((c) => c && c.name === testName);
      shadowOk = !!cand && cand.invocation && cand.invocation.modelInvocable === false && cand.invocation.userInvocable === false;
    } catch (err) { shadowOk = false; }
    const unhide = await post('update', { name: testName, patch: { disabled: original.disabled, hidden: original.hidden } });
    const stAfter = await get('state');
    const gotAfter = (stAfter.json && stAfter.json.skills || []).find((s) => s.name === testName);
    step('disable-shadow', hide.code === 200 && disabledNames.includes(testName) && shadowOk,
      { code: hide.code, inShadowNames: disabledNames.includes(testName), shadowOk, restore: unhide.code });
    step('unhide-restore', unhide.code === 200 && gotAfter && gotAfter.disabled === original.disabled && gotAfter.hidden === original.hidden, gotAfter ? { hidden: gotAfter.hidden, disabled: gotAfter.disabled } : null);

    // 7) AI 翻译（使用当前对话模型）
    const aiT = await post('ai', { mode: 'translate', names: [testName] });
    const sugT = aiT.json && aiT.json.suggestions ? aiT.json.suggestions : [];
    step('ai-translate', aiT.code === 200 && aiT.json && aiT.json.ok === true && sugT.length === 1 && !!sugT[0].titleZh,
      { code: aiT.code, ok: aiT.json && aiT.json.ok, error: aiT.json && (aiT.json.error || aiT.json.message), suggestion: sugT[0] || null });

    // 8) AI 整理（真实模型）
    const two = skills.slice(0, 2).map((s) => s.name);
    const aiO = await post('ai', { mode: 'organize', names: two });
    const sugO = aiO.json && aiO.json.suggestions ? aiO.json.suggestions : [];
    step('ai-organize', aiO.code === 200 && aiO.json && aiO.json.ok === true && sugO.length >= 1,
      { code: aiO.code, ok: aiO.json && aiO.json.ok, error: aiO.json && (aiO.json.error || aiO.json.message), count: sugO.length, names: sugO.map((x) => x.name) });

    // 9) 应用 AI 建议（用自测生成的安全建议），再恢复
    const applyRes = await post('apply', { suggestions: [{ name: testName, titleZh: '自测应用·' + testName, summaryZh: '来自 apply 的简介', category: '其他' }] });
    const st2 = await get('state');
    const got2 = (st2.json && st2.json.skills || []).find((s) => s.name === testName);
    step('apply', applyRes.code === 200 && applyRes.json && applyRes.json.ok === true && applyRes.json.applied === 1 && got2 && got2.titleZh === '自测应用·' + testName,
      { code: applyRes.code, applied: applyRes.json && applyRes.json.applied, got: got2 && got2.titleZh });

    // 10) 恢复测试技能的原始覆盖层
    try {
      updateSkillOverlay(host.debug.state, testName, original);
      saveState(host.debug.state);
    } catch {}
    const rest = await get('state');
    const gotR = (rest.json && rest.json.skills || []).find((s) => s.name === testName);
    step('cleanup', !!gotR && (gotR.titleZh || '') === original.titleZh && (gotR.summaryZh || '') === original.summaryZh && (gotR.category || '') === original.category && gotR.pinned === original.pinned && gotR.hidden === original.hidden && gotR.disabled === original.disabled,
      gotR ? { titleZh: gotR.titleZh, summaryZh: gotR.summaryZh, category: gotR.category, pinned: gotR.pinned, hidden: gotR.hidden, disabled: gotR.disabled } : null);

    // 11) 统计计数：真实 skills.get（走统计包装）→ flush → 查询，验证用户/系统分类，最后还原统计快照
    try {
      const snapshot = JSON.parse(JSON.stringify(host.debug.tracker.usage));
      await ctx.skills.get(testName);
      const pendingAfterGet = host.debug.tracker.pending.size;
      let sysGet = false;
      try { await ctx.skills.get(protectedName); sysGet = true; } catch { /* ignore */ }
      await post('flush', {});
      const s2 = await get('stats?hours=24');
      const items2 = (s2.json && s2.json.items) || [];
      const u = items2.find((i) => i.name === testName);
      const sys = items2.find((i) => i.name === protectedName);
      step('stats-live-count', !!u && u.calls >= 1 && u.sourceClass === 'user' && !!sys && sys.sourceClass === 'system', { user: u || null, system: sys || null, sysGet, pendingAfterGet, usageKeys: Object.keys(host.debug.tracker.usage.skills), stats: s2.code, items2: items2.length, patched: !!host.debug.tracker.patchedService, hasOriginal: !!host.debug.tracker.originalGet });
      host.debug.tracker.usage = snapshot;
      saveUsage(snapshot);
    } catch (err) {
      step('stats-live-count', false, String((err && err.message) || err));
    }
  } catch (err) {
    step('unexpected', false, String(err && err.stack || err));
  }
  write();
  return result;
}

export async function runOrgTest(ctx, host, API_BASE) {
  const started = Date.now();
  const result = { startedAt: nowIso(), ok: false };
  try {
    const route = host.routes.find((r) => r.path === API_BASE + 'ai');
    const res = await callRoute(route, API_BASE + 'ai', 'POST', { mode: 'organize', names: [] });
    result.code = res.code;
    result.ok = !!(res.json && res.json.ok);
    result.error = res.json && (res.json.error || res.json.message);
    const suggestions = (res.json && res.json.suggestions) || [];
    result.count = suggestions.length;
    const cats = {};
    for (const sg of suggestions) cats[sg.category || '(empty)'] = (cats[sg.category || '(empty)'] || 0) + 1;
    result.categories = cats;
    result.sample = suggestions.slice(0, 3);
    result.names = suggestions.map((x) => x.name);
  } catch (err) {
    result.error = String((err && err.stack) || err);
  }
  result.durationMs = Date.now() - started;
  result.finishedAt = nowIso();
  try { atomicWrite(join(stateDir(), 'orgtest.json'), result); } catch {}
  return result;
}

export async function runOrgApply(ctx, host, API_BASE) {
  const started = Date.now();
  const result = { startedAt: nowIso(), ok: false };
  try {
    const aiRes = await callRoute(host.routes.find((r) => r.path === API_BASE + 'ai'), API_BASE + 'ai', 'POST', { mode: 'organize', names: [] });
    if (!aiRes.json || aiRes.json.ok !== true) {
      result.error = aiRes.json && (aiRes.json.error || aiRes.json.message);
      result.raw = aiRes.text;
    } else {
      const list = aiRes.json.suggestions || [];
      const safe = list.filter((s) => s.hidden !== true);
      const risky = list.filter((s) => s.hidden === true);
      const stateRes = await callRoute(host.routes.find((r) => r.path === API_BASE + 'state'), API_BASE + 'state', 'GET');
      const managedNames = (stateRes.json && stateRes.json.skills || []).map((s) => s.name);
      result.managed = managedNames.length;
      result.suggested = list.length;
      result.suggestedNames = list.map((s) => s.name);
      result.missing = managedNames.filter((n) => !list.some((s) => s.name === n));
      result.safeCount = safe.length;
      result.riskyCount = risky.length;
      result.riskyNames = risky.map((s) => s.name).slice(0, 20);
      if (safe.length) {
        const ap = await callRoute(host.routes.find((r) => r.path === API_BASE + 'apply'), API_BASE + 'apply', 'POST', { suggestions: safe });
        result.apply = ap.json;
        result.ok = !!(ap.json && ap.json.ok);
      } else {
        result.ok = true;
      }
      const after = await callRoute(host.routes.find((r) => r.path === API_BASE + 'state'), API_BASE + 'state', 'GET');
      const skills = (after.json && after.json.skills) || [];
      const cats = {};
      let translated = 0;
      let pinned = 0;
      for (const sk of skills) {
        if (sk.titleZh) translated += 1;
        if (sk.pinned) pinned += 1;
        if (sk.category) cats[sk.category] = (cats[sk.category] || 0) + 1;
      }
      result.translated = translated;
      result.pinned = pinned;
      result.categories = cats;
    }
  } catch (err) {
    result.error = String((err && err.stack) || err);
  }
  result.durationMs = Date.now() - started;
  result.finishedAt = nowIso();
  try { atomicWrite(join(stateDir(), 'orgapply.json'), result); } catch {}
  return result;
}
