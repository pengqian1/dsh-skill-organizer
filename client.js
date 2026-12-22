/*!
 * dsh-skill-organizer — 浏览器端 bundle（零构建，__ModuleLoader__）
 * A) / 菜单：为用户技能显示中文名/中文简介，保留英文 row.name 不变；支持中文/英文搜索；隐藏技能不出现。
 * B) 管理页：sidebar.panellist + main 页面。三栏玻璃布局：筛选 / 列表 / 详情。
 * C) 统计 / 设置 / AI 整理（预览后确认应用）。
 * 约束：只 require('react')；不 import 任何 @deepseek-ai/*；数据来自宿主 API api/dsh-skill-organizer/*。
 */
(function () {
  'use strict';
  var loader = typeof window !== 'undefined' ? window.__ModuleLoader__ : undefined;
  if (!loader || typeof loader.load !== 'function') {
    try { console.error('[dsh-skill-organizer] window.__ModuleLoader__ 不可用'); } catch (e) {}
    return;
  }
  loader.load({
    id: 'dsh-skill-organizer',
    factory: function (require) {
      try {
        return buildClient(require);
      } catch (err) {
        try { console.error('[dsh-skill-organizer] 客户端初始化失败', err); } catch (e) {}
        return { name: 'dsh-skill-organizer', inject: ['slots', 'inputTriggers'], apply: function () {} };
      }
    },
  });

  function buildClient(require) {
    var React = require('react');
    var h = React.createElement;
    var useState = React.useState;
    var useEffect = React.useEffect;
    var useMemo = React.useMemo;
    var useRef = React.useRef;
    var useCallback = React.useCallback;

    var NS = 'dsh-skill-organizer';
    var PANEL_ID = 'dsh-skill-organizer';
    var API = 'dsh-skill-organizer/api';
    var WRAP_MARK = '__dsh_skill_organizer_mark__';
    var CATEGORIES = ['办公', '开发', '文件', '数据', '浏览器', '设计', '系统', '其他'];

    // ===================== 常量与工具 =====================
    function asString(v) { return typeof v === 'string' ? v : ''; }
    function isObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
    function getService(ctx, name) {
      try { if (ctx && typeof ctx.get === 'function') { var s = ctx.get(name); if (s) return s; } } catch (e) {}
      try { return ctx ? ctx[name] : undefined; } catch (e) { return undefined; }
    }
    function requestJson(url, options) {
      return fetch(url, options).then(function (r) {
        return r.text().then(function (text) {
          var body = null;
          if (text) {
            try { body = JSON.parse(text); } catch (e) {
              throw new Error('接口返回非 JSON（HTTP ' + r.status + '）：' + text.slice(0, 120).replace(/\s+/g, ' '));
            }
          }
          if (!r.ok) {
            var msg = body && (body.message || body.error) ? (body.message || body.error) : 'HTTP ' + r.status;
            throw new Error(String(msg));
          }
          return body;
        });
      });
    }
    function apiGet(path) {
      return requestJson(API + path, { headers: { accept: 'application/json' }, cache: 'no-store' });
    }
    function apiPost(path, body) {
      return requestJson(API + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body || {}),
      });
    }

    // ===================== 状态缓存（/ 菜单与管理页共用） =====================
    var cached = null;
    var cachedAt = 0;
    var inflight = null;
    var menuStatus = { attached: false, error: '' };

    function notify() {
      try { window.dispatchEvent(new CustomEvent('dso-state')); } catch (e) {}
    }
    function loadState(force) {
      var now = Date.now();
      if (!force && cached && now - cachedAt < 60000) return Promise.resolve(cached);
      if (inflight) return inflight;
      inflight = apiGet('/state').then(function (data) {
        if (data && data.ok) { cached = data; cachedAt = Date.now(); notify(); }
        return cached || data;
      }).catch(function (err) {
        return cached || { ok: false, error: 'NETWORK', message: String((err && err.message) || err) };
      }).then(function (res) { inflight = null; return res; });
      return inflight;
    }

    // ===================== / 菜单装饰 =====================
    function findSkillSource(ctx) {
      var service = getService(ctx, 'inputTriggers');
      if (!service) return null;
      var sources = null;
      try { sources = service.live && Array.isArray(service.live.sources) ? service.live.sources : service.sources; } catch (e) {}
      if (!Array.isArray(sources)) return null;
      for (var i = 0; i < sources.length; i++) {
        var c = sources[i];
        if (c && c.trigger === '/' && c.name === 'skill') return c;
      }
      return null;
    }

    function buildMenuIndex(state) {
      var userByName = new Map();
      var hidden = new Set();
      var usage = new Map();
      if (state && state.ok) {
        for (var i = 0; i < (state.skills || []).length; i++) {
          var s = state.skills[i];
          if (!s || !s.name) continue;
          userByName.set(s.name, s);
          if (s.hidden === true || s.disabled === true) hidden.add(s.name);
        }
        var items = state.stats && state.stats.items ? state.stats.items : [];
        for (var j = 0; j < items.length; j++) usage.set(items[j].name, items[j]);
      }
      return { userByName: userByName, hidden: hidden, usage: usage, settings: (state && state.settings) || {} };
    }

    function decorateMenu(rows, index, query, settings) {
      var fmt = settings && settings.showFormat ? settings.showFormat : 'zh-en';
      var list = [];
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (!isObject(row) || !asString(row.name)) continue;
        if (index.hidden.has(row.name)) continue;
        list.push(row);
      }
      var tokens = asString(query).toLowerCase().trim().split(/\s+/).filter(Boolean);
      var out = [];
      for (var j = 0; j < list.length; j++) {
        var row = list[j];
        var name = asString(row.name);
        var user = index.userByName.get(name);
        var titleZh = user ? asString(user.titleZh) : '';
        var summaryZh = user ? asString(user.summaryZh) : '';
        var category = user ? asString(user.category) : '';
        var pinned = !!(user && user.pinned);
        var origDesc = asString(row.description);
        if (tokens.length) {
          var hay = [name, titleZh, summaryZh, origDesc, category, asString(user && user.description)].join(' ').toLowerCase();
          var ok = true;
          for (var t = 0; t < tokens.length; t++) { if (hay.indexOf(tokens[t]) === -1) { ok = false; break; } }
          if (!ok) continue;
        }
        var next = {};
        for (var key in row) { if (Object.prototype.hasOwnProperty.call(row, key)) next[key] = row[key]; }
        if (fmt !== 'en') {
          if (titleZh) next.label = titleZh;
          if (summaryZh) next.description = summaryZh;
        }
        if (fmt === 'en') {
          next.label = asString(row.label) || name;
          next.description = origDesc;
        }
        var usage = index.usage.get(name);
        var calls = usage ? Number(usage.calls) || 0 : 0;
        var lastUsed = (usage && usage.lastUsedAt) ? Date.parse(usage.lastUsedAt) || 0 : 0;
        if (!user) {
          // 未纳入管理的技能（系统/bundled/来源不明）：不翻译、不排序、不隐藏、不参与常用分组，
          // 只原样保留英文描述并在菜单中标注为系统技能（只读）。
          next.section = '系统技能（只读）';
          out.push({ row: next, system: 1, section: '系统技能（只读）', calls: 0, lastUsed: 0, name: name, order: j });
          continue;
        }
        var frequent = pinned || calls > 0;
        var section = frequent ? '常用' : (category || '未分类');
        next.section = section;
        out.push({
          row: next,
          system: 0,
          pinned: pinned ? 0 : 1,
          frequent: frequent ? 0 : 1,
          category: category || '未分类',
          section: section,
          calls: calls,
          lastUsed: lastUsed,
          name: name,
          order: j,
        });
      }
      out.sort(function (a, b) {
        if (a.system !== b.system) return a.system - b.system;
        if (a.system) return a.order - b.order;
        var sectionRankA = a.section === '常用' ? -1 : CATEGORIES.indexOf(a.section);
        var sectionRankB = b.section === '常用' ? -1 : CATEGORIES.indexOf(b.section);
        if (sectionRankA < 0 && a.section !== '常用') sectionRankA = CATEGORIES.length + 1;
        if (sectionRankB < 0 && b.section !== '常用') sectionRankB = CATEGORIES.length + 1;
        return sectionRankA - sectionRankB
          || a.pinned - b.pinned
          || b.calls - a.calls
          || b.lastUsed - a.lastUsed
          || a.name.localeCompare(b.name);
      });
      return out.map(function (x) { return x.row; });
    }

    function wrapSkillSource(source) {
      if (!source || typeof source.candidates !== 'function') return false;
      if (source[WRAP_MARK]) return true;
      var mark = { originalCandidates: source.candidates };
      try {
        Object.defineProperty(source, WRAP_MARK, { value: mark, configurable: true, enumerable: false, writable: true });
      } catch (e) {
        try { source[WRAP_MARK] = mark; } catch (e2) { return false; }
      }
      source.candidates = async function (session, options) {
        var opts = isObject(options) ? options : {};
        try {
          var state = cached;
          if (!state && !inflight) loadState(true);
          else if (state && Date.now() - cachedAt > 10000 && !inflight) loadState(true);
          if (inflight) { try { await inflight; state = cached; } catch (e) {} }
          if (!state) state = cached;
          if (!state || !state.ok) return mark.originalCandidates.apply(source, [session, options]);
          var full = {};
          for (var k in opts) { if (Object.prototype.hasOwnProperty.call(opts, k)) full[k] = opts[k]; }
          full.query = '';
          var rows = await mark.originalCandidates.apply(source, [session, full]);
          if (!Array.isArray(rows)) return rows;
          if (opts.signal && opts.signal.aborted) return [];
          var index = buildMenuIndex(state);
          return decorateMenu(rows, index, opts.query, state.settings);
        } catch (err) {
          try { console.warn('[dsh-skill-organizer] 装饰菜单失败，回退原结果', err); } catch (e) {}
          return mark.originalCandidates.apply(source, [session, options]);
        }
      };
      return true;
    }

    function setupMenu(ctx) {
      var timer = null;
      var wrapped = null;
      function tryWrap() {
        var source = findSkillSource(ctx);
        if (!source) { menuStatus.attached = false; menuStatus.error = '未找到 / 技能菜单数据源'; return false; }
        menuStatus.error = '';
        if (wrapped && wrapped !== source && wrapped[WRAP_MARK]) {
          try { wrapped.candidates = wrapped[WRAP_MARK].originalCandidates; delete wrapped[WRAP_MARK]; } catch (e) {}
          wrapped = null;
        }
        if (!source) return false;
        if (source[WRAP_MARK]) { wrapped = source; menuStatus.attached = true; return true; }
        if (wrapSkillSource(source)) { wrapped = source; menuStatus.attached = true; return true; }
        menuStatus.attached = false; menuStatus.error = '无法包装 / 技能菜单数据源'; return false;
      }
      tryWrap();
      // DSH HMR/插件重组会替换官方 source；持续低频确认，避免菜单悄悄回退英文。
      timer = setInterval(tryWrap, 2000);
      if (timer && typeof timer.unref === 'function') timer.unref();
      try { loadState(true); } catch (e) {}
      return function () {
        if (timer) { clearInterval(timer); timer = null; }
        if (wrapped && wrapped[WRAP_MARK]) {
          try { wrapped.candidates = wrapped[WRAP_MARK].originalCandidates; delete wrapped[WRAP_MARK]; } catch (e) {}
        }
        wrapped = null;
      };
    }

    // ===================== 样式 =====================
    var CSS = [
      '.dso-page{--dso-ink:#1b2238;--dso-muted:#6b748c;--dso-line:rgba(120,135,170,.22);--dso-glass:rgba(255,255,255,.62);--dso-glass2:rgba(255,255,255,.44);--dso-accent:#5b6ff0;--dso-accent2:#9b6cff;min-height:0;height:100vh;max-height:100vh;display:flex;flex-direction:column;overflow:hidden;padding:22px;border-radius:24px;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Segoe UI",system-ui,sans-serif;color:var(--dso-ink);background:radial-gradient(900px 520px at 8% -8%,rgba(139,169,255,.42),transparent 60%),radial-gradient(760px 520px at 96% 0%,rgba(200,160,255,.36),transparent 58%),radial-gradient(760px 500px at 60% 110%,rgba(150,232,220,.30),transparent 60%),linear-gradient(135deg,#eef4ff,#f7f1ff 55%,#eefaf6);box-sizing:border-box}',
      '.dso-page *{box-sizing:border-box}',
      '.dso-glass{background:var(--dso-glass);backdrop-filter:blur(26px) saturate(170%);-webkit-backdrop-filter:blur(26px) saturate(170%);border:1px solid rgba(255,255,255,.85);border-radius:20px;box-shadow:0 12px 34px rgba(31,45,90,.08),inset 0 1px 0 rgba(255,255,255,.65)}',
      '.dso-head{display:flex;align-items:flex-start;gap:14px;flex-wrap:wrap;margin-bottom:16px}',
      '.dso-title{font-size:24px;font-weight:750;letter-spacing:-.01em;margin:0}',
      '.dso-sub{font-size:12.5px;color:var(--dso-muted);margin-top:4px;display:flex;align-items:center;gap:8px}',
      '.dso-dot{width:7px;height:7px;border-radius:50%;background:#3fbf8a;box-shadow:0 0 0 4px rgba(63,191,138,.16);display:inline-block}',
      '.dso-btn{appearance:none;border:1px solid var(--dso-line);background:rgba(255,255,255,.7);color:var(--dso-ink);border-radius:12px;padding:9px 14px;font-size:13px;font-weight:600;cursor:pointer;transition:transform .14s ease,box-shadow .14s ease,background .14s ease;font-family:inherit}',
      '.dso-btn:hover{background:#fff;box-shadow:0 4px 14px rgba(60,80,140,.12)}',
      '.dso-btn:active{transform:scale(.975)}',
      '.dso-btn:focus-visible,.dso-input:focus-visible,.dso-select:focus-visible{outline:2px solid var(--dso-accent);outline-offset:2px}',
      '.dso-btn[disabled]{opacity:.5;cursor:default;box-shadow:none}',
      '.dso-btn-primary{border:none;color:#fff;background:linear-gradient(135deg,#5b7cfa,#9b6cff);box-shadow:0 8px 20px rgba(103,110,240,.35)}',
      '.dso-btn-primary:hover{background:linear-gradient(135deg,#4d6ff5,#8f5cff)}',
      '.dso-btn-ghost{background:transparent}',
      '.dso-btn-danger{color:#b3404a;border-color:rgba(200,80,90,.28);background:rgba(255,245,246,.7)}',
      '.dso-tabs{display:inline-flex;gap:4px;padding:4px;border-radius:14px;background:rgba(255,255,255,.5);border:1px solid rgba(255,255,255,.8)}',
      '.dso-tab{border:none;background:transparent;padding:8px 16px;border-radius:11px;font-size:13px;font-weight:650;color:var(--dso-muted);cursor:pointer;font-family:inherit}',
      '.dso-tab.on{background:#fff;color:var(--dso-ink);box-shadow:0 2px 10px rgba(50,70,130,.12)}',
      '.dso-grid{display:grid;grid-template-columns:196px minmax(0,1fr) 300px;gap:14px;align-items:stretch;height:100%;min-height:0;overflow:hidden}',
      '.dso-pane{padding:14px;min-height:0}',
      '.dso-pane::-webkit-scrollbar{width:8px}.dso-pane::-webkit-scrollbar-thumb{background:rgba(91,111,240,.35);border-radius:8px}',
      '.dso-filter{display:flex;align-items:center;gap:8px;width:100%;border:none;background:transparent;text-align:left;padding:9px 11px;border-radius:12px;font-size:13px;color:var(--dso-ink);cursor:pointer;font-family:inherit;font-weight:550}',
      '.dso-filter:hover{background:rgba(255,255,255,.6)}',
      '.dso-filter.on{background:linear-gradient(135deg,rgba(226,234,255,.95),rgba(238,229,255,.95));color:#3d4fd6;font-weight:700}',
      '.dso-filter .n{margin-left:auto;font-size:11.5px;color:var(--dso-muted)}',
      '.dso-label{font-size:11.5px;font-weight:650;color:var(--dso-muted);letter-spacing:.02em;margin:12px 4px 6px}',
      '.dso-search{flex:1;min-width:140px;padding:10px 13px;border:1px solid var(--dso-line);border-radius:12px;background:rgba(255,255,255,.78);font-size:13px;color:var(--dso-ink);font-family:inherit}',
      '.dso-select{padding:9px 11px;border:1px solid var(--dso-line);border-radius:12px;background:rgba(255,255,255,.78);font-size:12.5px;color:var(--dso-ink);font-family:inherit}',
      '.dso-row{display:flex;align-items:flex-start;gap:12px;width:100%;text-align:left;padding:12px 13px;border-radius:16px;border:1px solid transparent;background:rgba(255,255,255,.5);cursor:pointer;margin-bottom:8px;font-family:inherit;color:inherit}',
      '.dso-row:hover{background:rgba(255,255,255,.85);border-color:rgba(255,255,255,.9)}',
      '.dso-row.on{border-color:rgba(120,140,255,.45);background:linear-gradient(135deg,rgba(240,245,255,.95),rgba(248,242,255,.95));box-shadow:0 6px 18px rgba(90,110,220,.12)}',
      '.dso-row.hidden-skill{opacity:.62}',
      '.dso-star{color:#e8a93a;margin-right:4px}',
      '.dso-name{font-size:14.5px;font-weight:680;line-height:1.35}',
      '.dso-en{font-size:12px;color:var(--dso-muted);font-family:ui-monospace,SFMono-Regular,Menlo,monospace}',
      '.dso-desc{font-size:12.5px;color:var(--dso-muted);margin-top:3px;line-height:1.5;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}',
      '.dso-badge{display:inline-block;font-size:11px;font-weight:650;padding:2px 8px;border-radius:999px;background:rgba(91,111,240,.12);color:#4659d8;white-space:nowrap}',
      '.dso-badge.gold{background:rgba(232,169,58,.16);color:#a06b10}',
      '.dso-badge.muted{background:rgba(120,130,160,.12);color:#5d667e}',
      '.dso-badge.green{background:rgba(63,191,138,.14);color:#17835c}',
      '.dso-badge.red{background:rgba(200,80,90,.12);color:#b3404a}',
      '.dso-badges{display:flex;gap:6px;align-items:center;margin-top:6px;flex-wrap:wrap}',
      '.dso-meta{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:6px;font-size:11.5px;color:var(--dso-muted)}',
      '.dso-detail-title{font-size:18px;font-weight:730;margin:4px 0 2px}',
      '.dso-field{margin-top:12px}',
      '.dso-field label{display:block;font-size:11.5px;font-weight:650;color:var(--dso-muted);margin-bottom:5px}',
      '.dso-input{width:100%;padding:9px 11px;border:1px solid var(--dso-line);border-radius:11px;background:rgba(255,255,255,.82);font-size:13px;color:var(--dso-ink);font-family:inherit}',
      '.dso-orig{padding:11px 12px;border-radius:13px;background:rgba(246,247,252,.85);border:1px dashed rgba(120,135,170,.3);font-size:12px;line-height:1.55;color:#4d5772}',
      '.dso-orig b{color:var(--dso-ink)}',
      '.dso-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}',
      '.dso-main-scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:rgba(91,111,240,.42) transparent}',
      '.dso-main-scroll::-webkit-scrollbar{width:9px}.dso-main-scroll::-webkit-scrollbar-thumb{background:rgba(91,111,240,.35);border-radius:9px}',
      '.dso-main-scroll.no-scroll{overflow-y:auto}',
      '.dso-skills{display:flex;flex-direction:column;gap:10px;min-height:0}',
      '.dso-toolbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px}',
      '.dso-pill{border:1px solid var(--dso-line);background:rgba(255,255,255,.62);border-radius:999px;padding:7px 12px;font-size:12.5px;font-weight:600;color:var(--dso-ink);cursor:pointer;font-family:inherit}',
      '.dso-pill.on{background:linear-gradient(135deg,#5b7cfa,#9b6cff);color:#fff;border-color:transparent;box-shadow:0 6px 16px rgba(103,110,240,.3)}',
      '.dso-batchbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px;padding:8px 12px;border-radius:14px;background:rgba(255,255,255,.58);border:1px solid rgba(255,255,255,.85)}',
      '.dso-batchbar .spacer{flex:1}',
      '.dso-split{display:grid;grid-template-columns:minmax(300px,.9fr) minmax(380px,1.15fr);gap:14px;flex:1;min-height:0;overflow:hidden}',
      '.dso-list-pane{padding:12px;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:rgba(91,111,240,.42) transparent}',
      '.dso-detail-pane{padding:16px;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:rgba(91,111,240,.42) transparent}',
      '.dso-list-pane::-webkit-scrollbar,.dso-detail-pane::-webkit-scrollbar{width:8px}',
      '.dso-list-pane::-webkit-scrollbar-thumb,.dso-detail-pane::-webkit-scrollbar-thumb{background:rgba(91,111,240,.35);border-radius:8px}',
      '.dso-row-check{margin-top:4px;width:16px;height:16px;flex:0 0 auto;accent-color:#5b6ff0;cursor:pointer}',
      '.dso-quick{border:1px solid var(--dso-line);background:rgba(255,255,255,.7);border-radius:9px;padding:4px 8px;font-size:11.5px;font-weight:650;color:var(--dso-ink);cursor:pointer;font-family:inherit;white-space:nowrap}',
      '.dso-quick:hover{background:#fff}',
      '.dso-quick.danger{color:#b3404a;border-color:rgba(200,80,90,.3)}',
      '.dso-menu-status{font-size:11.5px;color:var(--dso-muted);padding:2px 4px}',
      '.dso-ai-scroll{max-height:30%;overflow-y:auto;flex:0 0 auto}',
      '.dso-table{display:flex;flex-direction:column;min-width:0}',
      '.dso-thead,.dso-trow{display:grid;grid-template-columns:30px minmax(220px,1.5fr) 76px 80px 62px minmax(250px,auto);gap:8px;align-items:center;padding:8px 10px}',
      '.dso-thead{font-size:11.5px;color:var(--dso-muted);font-weight:650;border-bottom:1px solid rgba(120,135,170,.16);position:sticky;top:0;z-index:1;background:rgba(248,247,255,.96);border-radius:10px}',
      '.dso-trow{border:1px solid transparent;border-radius:12px;min-height:48px}',
      '.dso-trow:hover{background:rgba(255,255,255,.72)}',
      '.dso-trow.on{background:linear-gradient(135deg,rgba(240,245,255,.95),rgba(248,242,255,.95));border-color:rgba(120,140,255,.4)}',
      '.dso-trow .dso-desc{margin-top:1px;-webkit-line-clamp:1}',
      '.dso-row-acts{display:flex;gap:5px;justify-content:flex-end;flex-wrap:wrap}',
      '.dso-row-acts .dso-quick{padding:5px 8px}',
      '.dso-table-wrap{padding:8px 10px 14px;overflow-x:auto;min-width:0}',
      '.dso-detail-modal{width:min(780px,96vw);max-height:88vh;overflow-y:auto;padding:20px;border-radius:22px;background:rgba(255,255,255,.96);box-shadow:0 24px 70px rgba(28,38,86,.30);border:1px solid rgba(255,255,255,.9)}',
      '.dso-search-row{display:flex;gap:8px;align-items:center;flex:0 0 auto}',
      '.dso-detail-body{display:flex;flex-direction:column;gap:2px}',
      '.dso-drawer-backdrop{position:fixed;inset:0;z-index:20;display:flex;justify-content:flex-end;background:rgba(30,38,70,.16)}',
      '.dso-drawer{width:min(600px,94vw);height:100%;overflow-y:auto;padding:20px;background:rgba(249,249,255,.98);box-shadow:-18px 0 60px rgba(28,38,86,.24);border-left:1px solid rgba(255,255,255,.9);animation:dso-drawer-in .22s cubic-bezier(.2,.8,.2,1);box-sizing:border-box}',
      '@keyframes dso-drawer-in{from{transform:translateX(100%)}to{transform:translateX(0)}}',
      '@media (prefers-reduced-motion: reduce){.dso-drawer{animation:none}}',


      '.dso-sticky-actions{position:sticky;bottom:-14px;padding:12px 0 2px;background:linear-gradient(transparent,rgba(247,245,255,.96) 24%);z-index:2}',
      '.dso-modal-backdrop{position:fixed;inset:0;z-index:20;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(35,42,72,.25);backdrop-filter:blur(8px)}',
      '.dso-modal{width:min(440px,100%);padding:22px;border-radius:20px;background:rgba(255,255,255,.94);box-shadow:0 24px 70px rgba(28,38,86,.28);border:1px solid rgba(255,255,255,.9)}',
      '.dso-cards{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-bottom:14px}',
      '.dso-stat{padding:14px 16px}',
      '.dso-stat .v{font-size:24px;font-weight:760;font-variant-numeric:tabular-nums;letter-spacing:-.02em}',
      '.dso-stat .l{font-size:12px;color:var(--dso-muted);margin-top:2px}',
      '.dso-bar{height:7px;border-radius:6px;background:rgba(120,135,170,.14);overflow:hidden;margin-top:6px}',
      '.dso-bar i{display:block;height:100%;border-radius:6px;background:linear-gradient(90deg,#5b7cfa,#9b6cff)}',
      '.dso-muted{color:var(--dso-muted);font-size:12px;line-height:1.6}',
      '.dso-toast{position:sticky;top:8px;z-index:5;margin-bottom:10px;padding:10px 14px;border-radius:13px;background:rgba(255,255,255,.92);border:1px solid rgba(255,255,255,.95);box-shadow:0 8px 24px rgba(40,60,120,.12);font-size:13px;font-weight:600}',
      '.dso-ai{padding:14px;margin-bottom:14px}',
      '.dso-ai-item{display:flex;gap:10px;padding:10px 11px;border-radius:13px;background:rgba(247,249,255,.8);margin-bottom:8px}',
      '.dso-ai-item input{margin-top:3px}',
      '.dso-spin{display:inline-block;width:13px;height:13px;border-radius:50%;border:2px solid rgba(91,111,240,.25);border-top-color:#5b6ff0;animation:dso-spin .8s linear infinite;vertical-align:-2px;margin-right:6px}',
      '@keyframes dso-spin{to{transform:rotate(360deg)}}',
      '@media (max-width:980px){.dso-grid{grid-template-columns:1fr;height:auto;overflow-y:auto}.dso-pane{max-height:none;overflow:visible}.dso-split{grid-template-columns:1fr;height:auto;overflow:visible;display:flex;flex-direction:column}.dso-list-pane,.dso-detail-pane{overflow:visible;max-height:none}.dso-cards{grid-template-columns:repeat(2,minmax(0,1fr))}.dso-page{height:100vh}}',
    ].join('\n');

    // ===================== 小组件 =====================
    function Badge(props) {
      return h('span', { className: 'dso-badge ' + (props.kind || '') }, props.children);
    }
    function fmtTime(iso) {
      if (!iso) return '从未';
      var t = Date.parse(iso);
      if (!Number.isFinite(t)) return '从未';
      var diff = Date.now() - t;
      if (diff < 60000) return '刚刚';
      if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
      if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
      if (diff < 86400000 * 30) return Math.floor(diff / 86400000) + ' 天前';
      return new Date(t).toLocaleDateString('zh-CN');
    }
    function IconStar() {
      return h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': true },
        h('path', { d: 'M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.4l-5.8 3.1 1.1-6.5L2.6 9.4l6.5-.9L12 2.6z' }));
    }
    function PanelIcon() {
      return h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('rect', { x: 3, y: 3, width: 8, height: 8, rx: 2.5 }),
        h('rect', { x: 13, y: 3, width: 8, height: 8, rx: 2.5 }),
        h('rect', { x: 3, y: 13, width: 8, height: 8, rx: 2.5 }),
        h('path', { d: 'M17 13v8M13 17h8' }));
    }

    // ===================== 技能管理 =====================
    function SkillList(props) {
      var skills = props.skills;
      var selected = props.selected;
      var onOpen = props.onOpen;
      var usageMap = props.usageMap;
      var picked = props.picked || new Set();
      var onTogglePick = props.onTogglePick;
      var onQuickToggle = props.onQuickToggle;
      var onRequestDisable = props.onRequestDisable;
      var onTogglePin = props.onTogglePin;
      if (!skills.length) {
        return h('div', { className: 'dso-muted', style: { padding: '28px 10px', textAlign: 'center' } },
          '没有符合条件的用户技能。系统技能不在此管理。');
      }
      return h('div', { className: 'dso-table' }, skills.map(function (s) {
        var u = usageMap[s.name];
        var calls = u ? Number(u.calls) || 0 : 0;
        var isPicked = picked.has(s.name);
        return h('div', {
          key: s.name,
          role: 'button',
          tabIndex: 0,
          className: 'dso-trow' + (selected === s.name ? ' on' : '') + ((s.hidden || s.disabled) ? ' hidden-skill' : ''),
          onClick: function () { onOpen(s.name); },
          onKeyDown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(s.name); } },
        },
          h('input', {
            type: 'checkbox',
            className: 'dso-row-check',
            checked: isPicked,
            'aria-label': '选择 ' + (s.titleZh || s.name) + ' 以便批量操作',
            onClick: function (e) { e.stopPropagation(); },
            onChange: function () { onTogglePick(s.name); },
          }),
          h('div', { style: { minWidth: 0 } },
            h('div', { className: 'dso-name' }, s.pinned ? h('span', { className: 'dso-star', title: '已置顶' }, '★') : null, s.titleZh || s.name),
            h('div', { className: 'dso-en' }, s.name),
            h('div', { className: 'dso-desc' }, s.summaryZh || s.description || '（暂无描述）')),
          h('div', null, s.category ? h(Badge, null, s.category) : h('span', { className: 'dso-muted' }, '未分类')),
          h('div', null, s.disabled ? h(Badge, { kind: 'red' }, '已停用') : (s.hidden ? h(Badge, { kind: 'muted' }, '已隐藏') : h(Badge, { kind: 'green' }, '启用中'))),
          h('div', { className: 'dso-muted' }, calls > 0 ? calls + ' 次' : '—'),
          h('div', { className: 'dso-row-acts' },
            h('button', { type: 'button', className: 'dso-quick', onClick: function (e) { e.stopPropagation(); onOpen(s.name); } }, '查看'),
            h('button', { type: 'button', className: 'dso-quick', onClick: function (e) { e.stopPropagation(); onTogglePin(s); } }, s.pinned ? '取消置顶' : '置顶'),
            s.disabled
              ? h('button', { type: 'button', className: 'dso-quick', onClick: function (e) { e.stopPropagation(); onQuickToggle(s); } }, '恢复')
              : s.hidden
                ? h('button', { type: 'button', className: 'dso-quick', onClick: function (e) { e.stopPropagation(); onQuickToggle(s); } }, '取消隐藏')
                : h('button', { type: 'button', className: 'dso-quick', onClick: function (e) { e.stopPropagation(); onQuickToggle(s); } }, '隐藏'),
            !s.disabled ? h('button', { type: 'button', className: 'dso-quick danger', onClick: function (e) { e.stopPropagation(); onRequestDisable(s); } }, '停用') : null
          ));
      }));
    }

    function SkillDetail(props) {
      var skill = props.skill;
      var busy = props.busy;
      var onUpdate = props.onUpdate;
      var onTranslate = props.onTranslate;
      var onRequestHide = props.onRequestHide;
      if (!skill) return null;
      if (skill.readonly) {
        return h('div', { className: 'dso-detail-body' },
          h('div', { className: 'dso-meta' }, h('span', null, '当前技能'), h('span', null, '系统技能 · 只读')),
          h('div', { className: 'dso-detail-title' }, skill.name),
          h('div', { className: 'dso-badges', style: { marginTop: 8 } },
            h(Badge, { kind: 'muted' }, '系统技能 · 只读'), h(Badge, { kind: 'green' }, '启用中')),
          h('div', { className: 'dso-orig', style: { marginTop: 12 } },
            h('b', null, '原始英文描述'), h('br'), h('span', { className: 'dso-en' }, skill.name), h('br'),
            skill.description || '（原始描述为空）'),
          h('div', { className: 'dso-muted', style: { marginTop: 10 } },
            '这是 DSH 内置/系统技能，不参与翻译、分类、隐藏或停用，因此这里只读显示。'));
      }
      return h('div', { className: 'dso-detail-body' },
        h('div', { className: 'dso-meta' }, h('span', null, '当前技能'), h('span', null, skill.sourceLabel || '用户目录')),
        h('div', { className: 'dso-detail-title' }, skill.titleZh || skill.name),
        h('div', { className: 'dso-en' }, skill.name),
        h('div', { className: 'dso-badges', style: { marginTop: 8 } },
          skill.disabled ? h(Badge, { kind: 'red' }, '已停用 · 模型与 / 菜单均不可用') : (skill.hidden ? h(Badge, { kind: 'muted' }, '已隐藏 · 模型仍可调用') : h(Badge, { kind: 'green' }, '启用中')),
          skill.pinned ? h(Badge, { kind: 'gold' }, '已置顶') : null,
          skill.category ? h(Badge, null, skill.category) : null),
        h('div', { className: 'dso-actions', style: { marginTop: 10 } },
          h('button', { className: 'dso-btn', disabled: busy, onClick: function () { onUpdate(skill.name, { pinned: !skill.pinned }, true); } }, skill.pinned ? '取消置顶' : '置顶'),
          h('button', { className: 'dso-btn', disabled: busy,
            onClick: function () { onUpdate(skill.name, { hidden: !skill.hidden }, true); } }, skill.hidden ? '取消隐藏' : '隐藏'),
          h('button', { className: 'dso-btn ' + (skill.disabled ? '' : 'dso-btn-danger'), disabled: busy,
            onClick: function () { skill.disabled ? onUpdate(skill.name, { disabled: false }, true) : onRequestHide(skill); } }, skill.disabled ? '恢复启用' : '停用（屏蔽）')),
        h('div', { className: 'dso-field' },
          h('label', null, '中文名称（只影响显示）'),
          h('input', { className: 'dso-input', value: skill.titleZh || '', placeholder: '例如：会议纪要',
            onChange: function (e) { onUpdate(skill.name, { titleZh: e.target.value }, false); } })),
        h('div', { className: 'dso-field' },
          h('label', null, '中文简介'),
          h('textarea', { className: 'dso-input', rows: 2, value: skill.summaryZh || '', placeholder: '一句话说清做什么、何时用',
            onChange: function (e) { onUpdate(skill.name, { summaryZh: e.target.value }, false); } })),
        h('div', { className: 'dso-field' },
          h('label', null, '分类'),
          h('select', { className: 'dso-select', style: { width: '100%' }, value: skill.category || '',
            onChange: function (e) { onUpdate(skill.name, { category: e.target.value }, true); } },
            h('option', { value: '' }, '未分类'),
            CATEGORIES.map(function (c) { return h('option', { key: c, value: c }, c); }))),
        h('div', { className: 'dso-orig' },
          h('b', null, '原始英文（永不修改）'), h('br'),
          h('span', { className: 'dso-en' }, skill.name), h('br'),
          skill.description || '（原始描述为空）'),
        h('div', { className: 'dso-sticky-actions' },
          h('div', { className: 'dso-actions' },
          h('button', { className: 'dso-btn', disabled: busy, onClick: function () { onUpdate(skill.name, { pinned: !skill.pinned }, true); } },
            skill.pinned ? '取消置顶' : '置顶'),
          h('button', { className: 'dso-btn', disabled: busy,
            onClick: function () { onUpdate(skill.name, { hidden: !skill.hidden }, true); } },
            skill.hidden ? '取消隐藏' : '隐藏'),
          h('button', { className: 'dso-btn ' + (skill.disabled ? '' : 'dso-btn-danger'), disabled: busy,
            onClick: function () { skill.disabled ? onUpdate(skill.name, { disabled: false }, true) : onRequestHide(skill); } },
            skill.disabled ? '恢复启用' : '停用（屏蔽）'),
          h('button', { className: 'dso-btn', disabled: busy, onClick: function () { props.onSave(skill.name); } }, '保存修改'),
          h('button', { className: 'dso-btn dso-btn-primary', disabled: busy, onClick: function () { onTranslate([skill.name]); } },
            busy ? h('span', { className: 'dso-spin' }) : null, 'AI 重新翻译')),
          ),
        h('div', { className: 'dso-muted', style: { marginTop: 10 } },
          '隐藏：只从 / 菜单和管理列表收起，模型仍可按需调用，适合“我不想手动用但不想影响模型”的技能。停用（屏蔽）：从 / 菜单和模型技能目录移除，也无法被点名加载；原文件始终保留，均可随时恢复。'));
    }

    // ===================== AI 建议面板 =====================
    function AiPanel(props) {
      var suggestions = props.suggestions;
      var checked = props.checked;
      var busy = props.busy;
      if (!suggestions || !suggestions.length) return null;
      return h('div', { className: 'dso-glass dso-ai' },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 10 } },
          h('b', { style: { fontSize: 14 } }, 'AI 整理建议'),
          h('span', { className: 'dso-muted' }, '只针对用户技能；确认后才会写入覆盖层，不修改任何 SKILL.md'),
          h('button', { className: 'dso-btn', style: { marginLeft: 'auto' }, disabled: busy, onClick: props.onClose }, '关闭')),
        suggestions.map(function (item, i) {
          var on = checked.has(item.name);
          return h('label', { key: item.name, className: 'dso-ai-item', style: { cursor: 'pointer' } },
            h('input', { type: 'checkbox', checked: on, onChange: function () { props.onToggle(item.name); } }),
            h('div', { style: { flex: 1, minWidth: 0 } },
              h('div', { style: { fontSize: 13, fontWeight: 650 } }, (item.titleZh || '（无中文名）') + ' ', h('span', { className: 'dso-en' }, item.name)),
              h('div', { className: 'dso-desc', style: { marginTop: 2 } }, item.summaryZh || '（无中文简介）'),
              h('div', { className: 'dso-badges' },
                item.category ? h(Badge, null, item.category) : null,
                item.pinned === true ? h(Badge, { kind: 'gold' }, '建议置顶') : null,
                item.hidden === true ? h(Badge, { kind: 'muted' }, '建议隐藏') : null,
                item.reason ? h('span', { className: 'dso-muted' }, item.reason) : null)));
        }),
        h('div', { className: 'dso-actions' },
          h('button', { className: 'dso-btn dso-btn-primary', disabled: busy || checked.size === 0, onClick: props.onApply },
            busy ? h('span', { className: 'dso-spin' }) : null, '应用选中建议 (' + checked.size + ')'),
          h('button', { className: 'dso-btn', disabled: busy, onClick: props.onSelectAll }, '全选'),
          h('button', { className: 'dso-btn', disabled: busy, onClick: props.onSelectNone }, '全不选')));
    }

    // ===================== 主页面 =====================
    function OrganizerPage() {
      var dataState = useState(cached);
      var data = dataState[0];
      var setData = dataState[1];
      var loadingState = useState(false);
      var loading = loadingState[0];
      var setLoading = loadingState[1];
      var tabState = useState('skills');
      var tab = tabState[0];
      var setTab = tabState[1];
      var filterState = useState('all');
      var filter = filterState[0];
      var setFilter = filterState[1];
      var queryState = useState('');
      var query = queryState[0];
      var setQuery = queryState[1];
      var queryInputState = useState('');
      var queryInput = queryInputState[0];
      var setQueryInput = queryInputState[1];
      var selectedState = useState(null);
      var selected = selectedState[0];
      var setSelected = selectedState[1];
      var detailOpenState = useState(false);
      var detailOpen = detailOpenState[0];
      var setDetailOpen = detailOpenState[1];
      var scrollRef = useRef(null);
      var confirmState = useState(null);
      var confirm = confirmState[0];
      var setConfirm = confirmState[1];
      var pickedState = useState(new Set());
      var picked = pickedState[0];
      var setPicked = pickedState[1];
      var busyState = useState(false);
      var busy = busyState[0];
      var setBusy = busyState[1];
      var toastState = useState(null);
      var toast = toastState[0];
      var setToast = toastState[1];
      var draftState = useState({});
      var drafts = draftState[0];
      var setDrafts = draftState[1];
      var aiState = useState(null);
      var ai = aiState[0];
      var setAi = aiState[1];
      var checkedState = useState(new Set());
      var aiChecked = checkedState[0];
      var setAiChecked = checkedState[1];
      var statsState = useState(null);
      var stats = statsState[0];
      var setStats = statsState[1];
      var periodState = useState(168);
      var period = periodState[0];
      var setPeriod = periodState[1];

      useEffect(function () {
        var alive = true;
        function onState() { if (alive) setData(cached); }
        window.addEventListener('dso-state', onState);
        setLoading(true);
        loadState(true).then(function (d) { if (alive) { setData(d); setLoading(false); } });
        return function () { alive = false; window.removeEventListener('dso-state', onState); };
      }, []);

      useEffect(function () {
        if (tab !== 'stats') return;
        var alive = true;
        apiGet('/stats?hours=' + period).then(function (s) { if (alive && s && s.ok) setStats(s); }).catch(function () {});
        return function () { alive = false; };
      }, [tab, period, data && data.stats && data.stats.pendingCount]);

      useEffect(function () {
        if (scrollRef.current) scrollRef.current.scrollTop = 0;
      }, [tab]);

      useEffect(function () {
        // 请求进行中（busy）提示一直保留，避免 AI 整理耗时较长时看起来像“没反应”。
        if (!toast || busy) return;
        var t = setTimeout(function () { setToast(null); }, 3200);
        return function () { clearTimeout(t); };
      }, [toast, busy]);

      var skills = (data && data.skills) || [];
      var settings = (data && data.settings) || {};
      var usageMap = useMemo(function () {
        var map = {};
        var items = (stats && stats.items) || (data && data.stats && data.stats.items) || [];
        for (var i = 0; i < items.length; i++) map[items[i].name] = items[i];
        return map;
      }, [data, stats]);

      var filtered = useMemo(function () {
        var tokens = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
        return skills.filter(function (s) {
          if (filter === 'hidden') { if (!s.hidden || s.disabled) return false; }
          else if (filter === 'disabled') { if (!s.disabled) return false; }
          else if (filter === 'recent') { if (s.hidden || s.disabled || !usageMap[s.name] || !usageMap[s.name].lastUsedAt) return false; }
          else if (filter === 'frequent') { if (s.hidden || s.disabled) return false; }
          else if (filter === 'all') { if (s.hidden || s.disabled) return false; }
          else if (filter !== 'all') { if (s.category !== filter || s.hidden || s.disabled) return false; }
          if (filter === 'frequent') {
            var fu = usageMap[s.name];
            var frequentHit = s.pinned === true || (fu && Number(fu.calls) > 0);
            if (!frequentHit) return false;
          }
          if (tokens.length) {
            var hay = [s.name, s.titleZh, s.summaryZh, s.description, s.category].join(' ').toLowerCase();
            for (var i = 0; i < tokens.length; i++) if (hay.indexOf(tokens[i]) === -1) return false;
          }
          return true;
        }).sort(function (a, b) {
          if (filter === 'hidden' || filter === 'disabled') return a.name.localeCompare(b.name);
          var mode = settings.sortMode || 'pinned-frequent-recent-az';
          if (mode !== 'az' && a.pinned !== b.pinned) return a.pinned ? -1 : 1;
          var ua = usageMap[a.name], ub = usageMap[b.name];
          var ca = ua ? Number(ua.calls) || 0 : 0, cb = ub ? Number(ub.calls) || 0 : 0;
          var ta = ua && ua.lastUsedAt ? Date.parse(ua.lastUsedAt) || 0 : 0;
          var tb = ub && ub.lastUsedAt ? Date.parse(ub.lastUsedAt) || 0 : 0;
          if (mode === 'recent') return (tb - ta) || a.name.localeCompare(b.name);
          if (mode === 'frequent') return (cb - ca) || (tb - ta) || a.name.localeCompare(b.name);
          if (mode === 'az') return a.name.localeCompare(b.name);
          if (filter === 'frequent' || filter === 'recent') {
            if (cb !== ca) return cb - ca;
            if (tb !== ta) return tb - ta;
          }
          if (ca !== cb) return cb - ca;
          if (tb !== ta) return tb - ta;
          return a.name.localeCompare(b.name);
        });
      }, [skills, filter, query, usageMap, settings.sortMode]);

      var counts = useMemo(function () {
        var c = { all: 0, frequent: 0, hidden: 0, disabled: 0, recent: 0, categories: {} };
        for (var i = 0; i < skills.length; i++) {
          var s = skills[i];
          if (s.disabled) { c.disabled += 1; continue; }
          if (s.hidden) { c.hidden += 1; continue; }
          c.all += 1;
          if (usageMap[s.name] && usageMap[s.name].lastUsedAt) c.recent += 1;
          if ((usageMap[s.name] && Number(usageMap[s.name].calls) > 0) || s.pinned) c.frequent += 1;
          if (s.category) c.categories[s.category] = (c.categories[s.category] || 0) + 1;
        }
        return c;
      }, [skills, usageMap]);

      var selectedSkill = useMemo(function () {
        var base = null;
        for (var i = 0; i < skills.length; i++) if (skills[i].name === selected) base = skills[i];
        if (!base) {
          var sys = (data && data.systemSkills) || [];
          for (var j = 0; j < sys.length; j++) {
            if (sys[j].name === selected) {
              base = {
                name: sys[j].name, description: sys[j].description || '', titleZh: '', summaryZh: '',
                category: '', pinned: false, hidden: false, disabled: false, translated: false, stale: false,
                readonly: true, sourceLabel: '系统技能 · 只读', invocation: sys[j].invocation || null,
              };
              break;
            }
          }
        }
        if (!base) return null;
        var draft = drafts[selected];
        return draft ? Object.assign({}, base, draft) : base;
      }, [skills, selected, drafts, data]);

      function updateLocal(name, patch, persist) {
        if (!persist) {
          setDrafts(function (prev) {
            var next = Object.assign({}, prev);
            next[name] = Object.assign({}, next[name] || {}, patch);
            return next;
          });
          return;
        }
        savePatch(name, patch);
      }
      function savePatch(name, patch, successMsg) {
        setBusy(true);
        apiPost('/update', { name: name, patch: patch }).then(function (res) {
          setBusy(false);
          if (!res || !res.ok) { setToast('保存失败：' + ((res && (res.message || res.error)) || '未知错误')); return; }
          setDrafts(function (prev) { var next = Object.assign({}, prev); delete next[name]; return next; });
          return loadState(true).then(function () { setToast(successMsg || '已保存'); });
        }).catch(function (err) {
          setBusy(false);
          setToast('保存失败：' + String((err && err.message) || err));
        });
      }
      function requestHide(skill) {
        setConfirm({ action: 'disable', names: [skill.name], label: skill.titleZh || skill.name });
      }
      function togglePick(name) {
        setPicked(function (prev) { var next = new Set(prev); if (next.has(name)) next.delete(name); else next.add(name); return next; });
      }
      function batchUpdate(names, patch, okMsg) {
        if (!names.length) return;
        setBusy(true);
        apiPost('/update-batch', { names: names, patch: patch }).then(function (res) {
          setBusy(false);
          if (!res || !res.ok) { setToast('操作失败：' + ((res && (res.message || res.error)) || '未知错误')); return; }
          var skipped = res.skipped && res.skipped.length ? '（跳过 ' + res.skipped.length + ' 个系统或未知技能）' : '';
          setPicked(new Set());
          return loadState(true).then(function () { setToast((okMsg || ('已更新 ' + res.applied + ' 个技能')) + skipped); });
        }).catch(function (err) { setBusy(false); setToast('操作失败：' + String((err && err.message) || err)); });
      }
      function requestBatch(action) {
        var names = Array.from(picked);
        if (!names.length) return;
        if (action === 'hide') {
          batchUpdate(names, { hidden: true }, '已隐藏 ' + names.length + ' 个技能（模型仍可调用，可在“已隐藏”中查看）');
          return;
        }
        if (action === 'unhide') {
          batchUpdate(names, { hidden: false }, '已取消隐藏 ' + names.length + ' 个技能');
          return;
        }
        setConfirm({ action: action, names: names });
      }
      function confirmAction() {
        if (!confirm) return;
        var c = confirm;
        setConfirm(null);
        if (c.action === 'disable') {
          batchUpdate(c.names, { disabled: true, hidden: false }, c.names.length === 1 && c.label ? ('已停用「' + c.label + '」，可在“已停用”中恢复') : ('已停用 ' + c.names.length + ' 个技能，可在“已停用”中恢复'));
        } else if (c.action === 'restore') {
          batchUpdate(c.names, { disabled: false }, '已恢复启用 ' + c.names.length + ' 个技能');
        } else if (c.action === 'pin') {
          batchUpdate(c.names, { pinned: true }, '已置顶 ' + c.names.length + ' 个技能');
        } else if (c.action === 'unpin') {
          batchUpdate(c.names, { pinned: false }, '已取消置顶 ' + c.names.length + ' 个技能');
        }
      }
      function saveDraft(name) {
        var skill = null;
        for (var i = 0; i < skills.length; i++) if (skills[i].name === name) skill = skills[i];
        var draft = drafts[name];
        if (!skill || !draft) { setToast('没有需要保存的修改'); return; }
        savePatch(name, { titleZh: draft.titleZh !== undefined ? draft.titleZh : skill.titleZh, summaryZh: draft.summaryZh !== undefined ? draft.summaryZh : skill.summaryZh });
      }
      function runAi(mode, names) {
        if (busy) return;
        setBusy(true);
        setToast(mode === 'translate' ? 'AI 正在翻译，约需 10–30 秒，请稍候…' : 'AI 正在整理 ' + ((data && data.skills) ? data.skills.length : '') + ' 个用户技能，约需 1–2 分钟，请稍候…');
        apiPost('/ai', { mode: mode, names: names || [] }).then(function (res) {
          if (!res || !res.ok) { setBusy(false); setToast('AI 请求失败：' + ((res && (res.message || res.error)) || '未知错误')); return; }
          var list = res.suggestions || [];
          if (!list.length) { setBusy(false); setToast('AI 没有返回可应用的整理建议，请稍后重试'); return; }
          // 翻译、分类、置顶属于安全且可撤销的整理，直接应用；隐藏属于停用操作，必须由用户确认。
          var safe = list.filter(function (s) { return s.hidden !== true; }).map(function (s) {
            // 兜底：即使旧版后端返回 hidden:false，也绝不把「取消隐藏」当安全建议自动应用。
            var copy = {};
            for (var k in s) if (k !== 'hidden' && Object.prototype.hasOwnProperty.call(s, k)) copy[k] = s[k];
            return copy;
          });
          var risky = list.filter(function (s) { return s.hidden === true; });
          var counts = { trans: 0, cat: 0, pin: 0 };
          for (var i = 0; i < safe.length; i++) {
            var s = safe[i];
            if (s.titleZh || s.summaryZh) counts.trans += 1;
            if (s.category) counts.cat += 1;
            if (s.pinned === true) counts.pin += 1;
          }
          if (!safe.length) {
            setBusy(false);
            setAi(risky);
            setAiChecked(new Set(risky.map(function (s) { return s.name; })));
            setToast('AI 建议隐藏 ' + risky.length + ' 个技能，请确认后点「应用选中建议」');
            return;
          }
          apiPost('/apply', { suggestions: safe }).then(function (ar) {
            if (!ar || !ar.ok) { setBusy(false); setToast('应用失败：' + ((ar && (ar.message || ar.error)) || '未知错误')); return; }
            return loadState(true).then(function () {
              setBusy(false);
              if (risky.length) {
                setAi(risky);
                setAiChecked(new Set(risky.map(function (s) { return s.name; })));
                setToast('已整理 ' + (ar.applied || 0) + ' 个技能（翻译 ' + counts.trans + '、分类 ' + counts.cat + '、置顶 ' + counts.pin + '）；另有 ' + risky.length + ' 个隐藏建议需确认');
              } else {
                setAi(null); setAiChecked(new Set());
                setToast('已整理 ' + (ar.applied || 0) + ' 个技能：翻译/简介 ' + counts.trans + '、分类 ' + counts.cat + '、置顶 ' + counts.pin);
              }
            });
          }).catch(function (err) {
            setBusy(false);
            setToast('应用失败：' + String((err && err.message) || err));
          });
        }).catch(function (err) {
          setBusy(false);
          setToast('AI 请求失败：' + String((err && err.message) || err));
        });
      }
      function applyAi() {
        if (!ai || !ai.length || aiChecked.size === 0) return;
        setBusy(true);
        var picked = ai.filter(function (s) { return aiChecked.has(s.name); });
        apiPost('/apply', { suggestions: picked }).then(function (res) {
          setBusy(false);
          if (!res || !res.ok) { setToast('应用失败：' + ((res && (res.message || res.error)) || '未知错误')); return; }
          setAi(null); setAiChecked(new Set());
          return loadState(true).then(function () { setToast('已应用 ' + res.applied + ' 条建议'); });
        }).catch(function (err) {
          setBusy(false);
          setToast('应用失败：' + String((err && err.message) || err));
        });
      }
      function saveSettings(patch) {
        setBusy(true);
        apiPost('/settings', { settings: patch }).then(function (res) {
          setBusy(false);
          if (!res || !res.ok) { setToast('设置保存失败'); return; }
          return loadState(true).then(function () { setToast('设置已保存'); });
        }).catch(function () { setBusy(false); setToast('设置保存失败'); });
      }

      var header = h('div', { className: 'dso-head' },
        h('div', null,
          h('h1', { className: 'dso-title' }, '技能整理器'),
          h('div', { className: 'dso-sub' }, h('span', { className: 'dso-dot' }), '仅管理用户技能 · 系统技能受保护 · / 菜单：' + (menuStatus.attached ? '已接管（显示中文与分类）' : '未接管' + (menuStatus.error ? '（' + menuStatus.error + '）' : '，等待中…')))),
        h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
          h('button', { className: 'dso-btn dso-btn-primary', disabled: busy, onClick: function () { runAi('organize', []); } },
            busy ? h('span', { className: 'dso-spin' }) : null, 'AI 智能整理'),
          h('button', { className: 'dso-btn', disabled: busy || loading, onClick: function () {
            setLoading(true); loadState(true).then(function () { setLoading(false); setToast('已刷新'); });
          } }, loading ? '刷新中…' : '刷新')));

      var tabs = h('div', { style: { marginBottom: 14 } },
        h('div', { className: 'dso-tabs', role: 'tablist' },
          h('button', { className: 'dso-tab' + (tab === 'skills' ? ' on' : ''), role: 'tab', onClick: function () { setTab('skills'); } }, '技能管理'),
          h('button', { className: 'dso-tab' + (tab === 'stats' ? ' on' : ''), role: 'tab', onClick: function () { setTab('stats'); } }, '使用统计')));

      var body;
      if (!data) {
        body = h('div', { className: 'dso-glass dso-pane' }, h('div', { className: 'dso-muted' }, '正在读取用户技能…'));
      } else if (!data.ok) {
        body = h('div', { className: 'dso-glass dso-pane' },
          h('div', { className: 'dso-muted' }, '无法读取状态：' + (data.message || data.error || '未知错误')),
          h('div', { className: 'dso-actions' }, h('button', { className: 'dso-btn', onClick: function () { loadState(true).then(function (d) { setData(d); }); } }, '重试')));
      } else if (tab === 'skills') {
        body = h('div', { className: 'dso-skills' },
          data.registryError ? h('div', { className: 'dso-toast', style: { position: 'static' } }, '注册表读取失败：' + data.registryError) : null,
          ai && ai.length ? h('div', { className: 'dso-ai-scroll' }, h(AiPanel, {
            suggestions: ai, checked: aiChecked, busy: busy,
            onClose: function () { setAi(null); },
            onToggle: function (name) {
              setAiChecked(function (prev) { var next = new Set(prev); if (next.has(name)) next.delete(name); else next.add(name); return next; });
            },
            onSelectAll: function () { setAiChecked(new Set((ai || []).map(function (s) { return s.name; }))); },
            onSelectNone: function () { setAiChecked(new Set()); },
            onApply: applyAi,
          })) : null,
          h('div', { className: 'dso-toolbar' },
            h('div', { className: 'dso-search-row' },
              h('input', { className: 'dso-search', style: { width: 280 }, value: queryInput, placeholder: '搜索中文名、英文名或描述…',
                onChange: function (e) { setQueryInput(e.target.value); },
                onKeyDown: function (e) { if (e.key === 'Enter') { e.preventDefault(); setQuery(queryInput.trim()); } } }),
              h('button', { className: 'dso-btn', type: 'button', onClick: function () { setQuery(queryInput.trim()); } }, '搜索'),
              query ? h('button', { className: 'dso-btn', type: 'button', onClick: function () { setQueryInput(''); setQuery(''); } }, '清除') : null),
            [['all', '全部 ' + counts.all], ['frequent', '常用 ' + counts.frequent], ['recent', '最近使用 ' + counts.recent], ['hidden', '已隐藏 ' + counts.hidden], ['disabled', '已停用 ' + counts.disabled]].map(function (p) {
              return h('button', { key: p[0], className: 'dso-pill' + (filter === p[0] ? ' on' : ''), onClick: function () { setFilter(p[0]); } }, p[1]);
            }),
            h('select', { className: 'dso-select', value: CATEGORIES.includes(filter) ? filter : '', onChange: function (e) { setFilter(e.target.value || 'all'); }, 'aria-label': '按分类筛选' },
              h('option', { value: '' }, '全部分类'),
              CATEGORIES.map(function (c) { return h('option', { key: c, value: c }, c + ' (' + (counts.categories[c] || 0) + ')'); })),
            h('span', { className: 'dso-muted', style: { marginLeft: 'auto' } }, '系统技能 ' + ((data.systemSkills || []).length) + ' 个已保护')),
          h('div', { className: 'dso-batchbar' },
            h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
              h('span', { className: 'dso-muted' }, '已选 ' + picked.size + ' 个'),
              h('button', { className: 'dso-btn', disabled: busy || filtered.length === 0, onClick: function () {
                var visible = filtered.map(function (s) { return s.name; });
                var allOn = visible.length > 0 && visible.every(function (n) { return picked.has(n); });
                setPicked(function (prev) { var next = new Set(prev); visible.forEach(function (n) { if (allOn) next.delete(n); else next.add(n); }); return next; });
              } }, (filtered.length > 0 && filtered.every(function (s) { return picked.has(s.name); })) ? '取消全选' : '全选当前列表 (' + filtered.length + ')')),
            h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginLeft: 'auto' } },
              filter === 'disabled'
                ? h('button', { className: 'dso-btn', disabled: busy || picked.size === 0, onClick: function () { requestBatch('restore'); } }, '恢复启用所选')
                : filter === 'hidden'
                  ? h('button', { className: 'dso-btn', disabled: busy || picked.size === 0, onClick: function () { requestBatch('unhide'); } }, '取消隐藏所选')
                  : h('button', { className: 'dso-btn', disabled: busy || picked.size === 0, onClick: function () { requestBatch('hide'); } }, '隐藏所选'),
              filter !== 'hidden' && filter !== 'disabled'
                ? h('button', { className: 'dso-btn dso-btn-danger', disabled: busy || picked.size === 0, onClick: function () { requestBatch('disable'); } }, '停用所选（屏蔽）')
                : null,
              filter !== 'hidden' && filter !== 'disabled'
                ? h('button', { className: 'dso-btn', disabled: busy || picked.size === 0, onClick: function () { requestBatch('pin'); } }, '置顶所选')
                : null,
              filter !== 'hidden' && filter !== 'disabled'
                ? h('button', { className: 'dso-btn', disabled: busy || picked.size === 0, onClick: function () { requestBatch('unpin'); } }, '取消置顶')
                : null,
              h('button', { className: 'dso-btn', disabled: picked.size === 0, onClick: function () { setPicked(new Set()); } }, '清空选择'))),
          h('div', { className: 'dso-table-wrap dso-glass' },
            h('div', { className: 'dso-thead' },
              h('span', null, ''),
              h('span', null, '技能'),
              h('span', null, '分类'),
              h('span', null, '状态'),
              h('span', null, '调用'),
              h('span', { style: { textAlign: 'right' } }, '操作')),
            h(SkillList, {
              skills: filtered, selected: selected, usageMap: usageMap,
              picked: picked, onTogglePick: togglePick,
              onOpen: function (name) { if (detailOpen && selected === name) { setDetailOpen(false); } else { setSelected(name); setDetailOpen(true); } },
              onQuickToggle: function (s) {
                var label = s.titleZh || s.name;
                if (s.disabled) batchUpdate([s.name], { disabled: false }, '已恢复启用「' + label + '」');
                else if (s.hidden) batchUpdate([s.name], { hidden: false }, '已取消隐藏「' + label + '」');
                else batchUpdate([s.name], { hidden: true }, '已隐藏「' + label + '」（模型仍可调用）');
              },
              onRequestDisable: requestHide,
              onTogglePin: function (s) { batchUpdate([s.name], { pinned: !s.pinned }, s.pinned ? '已取消置顶「' + (s.titleZh || s.name) + '」' : '已置顶「' + (s.titleZh || s.name) + '」'); },
            })));
      } else if (tab === 'stats') {
        var s = stats || data.stats || { total: 0, active: 0, items: [] };
        var maxCalls = 1;
        for (var i = 0; i < (s.items || []).length; i++) maxCalls = Math.max(maxCalls, Number(s.items[i].calls) || 0);
        body = h('div', null,
          h('div', { className: 'dso-cards' },
            h('div', { className: 'dso-glass dso-stat' }, h('div', { className: 'v' }, String(s.total || 0)), h('div', { className: 'l' }, '统计周期内调用次数')),
            h('div', { className: 'dso-glass dso-stat' }, h('div', { className: 'v' }, String(s.active || 0)), h('div', { className: 'l' }, '有调用的技能数')),
            h('div', { className: 'dso-glass dso-stat' }, h('div', { className: 'v' }, ((s.items && s.items[0] && s.items[0].name) || '—').slice(0, 14)), h('div', { className: 'l' }, '最常用技能')),
            h('div', { className: 'dso-glass dso-stat' }, h('div', { className: 'v' }, ((Number(s.total) || 0) / Math.max(1, period)).toFixed(2)), h('div', { className: 'l' }, '平均每小时调用'))),
          h('div', { className: 'dso-glass dso-pane' },
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 } },
              h('span', { className: 'dso-label', style: { margin: 0 } }, '时间范围'),
              [['24 小时', 24], ['7 天', 168], ['30 天', 720]].map(function (p) {
                return h('button', { key: p[1], className: 'dso-filter' + (period === p[1] ? ' on' : ''), style: { width: 'auto', display: 'inline-flex' }, onClick: function () { setPeriod(p[1]); } }, p[0]);
              }),
              h('span', { className: 'dso-label', style: { margin: '0 0 0 8px' } }, '统计聚合周期'),
              h('select', { className: 'dso-select', value: String(settings.statsIntervalHours || 3), onChange: function (e) { saveSettings({ statsIntervalHours: Number(e.target.value) }); } },
                [1, 2, 3, 6, 12, 24].map(function (hh) { return h('option', { key: hh, value: String(hh) }, '每 ' + hh + ' 小时'); })),
              h('button', { className: 'dso-btn', disabled: busy, style: { marginLeft: 'auto' }, onClick: function () {
                setBusy(true);
                apiPost('/flush', {}).then(function () {
                  return apiGet('/stats?hours=' + period);
                }).then(function (r) { setBusy(false); if (r && r.ok) setStats(r); setToast('统计已刷新'); }).catch(function () { setBusy(false); });
              } }, '立即刷新统计')),
            h('div', { className: 'dso-muted', style: { marginBottom: 10 } },
              '调用次数来自技能加载（skills.get）的只读计数，包含斜杠菜单调用与模型调用。系统技能只做只读统计，永远不会被修改；当前周期每 ' + (settings.statsIntervalHours || 3) + ' 小时聚合写盘一次。'),
            (s.items || []).length === 0
              ? h('div', { className: 'dso-muted', style: { padding: '24px 8px', textAlign: 'center' } }, '这个时间范围内还没有调用记录。使用某个技能后点击“立即刷新统计”查看。')
              : h('div', null, (s.items || []).map(function (item, idx) {
                  var user = null;
                  for (var k = 0; k < skills.length; k++) if (skills[k].name === item.name) user = skills[k];
                  var label = item.sourceClass === 'user' ? '用户' : item.sourceClass === 'system' ? '系统 · 只读' : '未知';
                  return h('div', { key: item.name, className: 'dso-ai-item', role: 'button', tabIndex: 0,
                    style: { alignItems: 'center', cursor: 'pointer' },
                    title: '点击查看技能详情',
                    onClick: function () { setSelected(item.name); setDetailOpen(true); },
                    onKeyDown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(item.name); setDetailOpen(true); } } },
                    h('div', { style: { width: 22, textAlign: 'center', fontWeight: 700, color: idx < 3 ? '#e8a93a' : '#8a93a8' } }, String(idx + 1)),
                    h('div', { style: { flex: 1, minWidth: 0 } },
                      h('div', { style: { fontSize: 13.5, fontWeight: 650 } }, (user && user.titleZh) || item.name, ' ', h('span', { className: 'dso-en' }, item.name)),
                      h('div', { className: 'dso-bar' }, h('i', { style: { width: Math.max(4, Math.round((Number(item.calls) || 0) / maxCalls * 100)) + '%' } })),
                      h('div', { className: 'dso-badges' },
                        h(Badge, { kind: item.sourceClass === 'user' ? null : item.sourceClass === 'system' ? 'muted' : 'red' }, label),
                        h('span', { className: 'dso-muted' }, '最近：' + fmtTime(item.lastUsedAt)))),
                    h('div', { style: { textAlign: 'right', minWidth: 64 } },
                      h('div', { style: { fontSize: 17, fontWeight: 750, fontVariantNumeric: 'tabular-nums' } }, String(item.calls)),
                      h('div', { className: 'dso-muted' }, '次')));
                }))));
      }

      return h('div', { className: 'dso-page' },
        h('style', null, CSS),
        toast ? h('div', { className: 'dso-toast', role: 'status' }, toast) : null,
        header, tabs,
        h('div', { className: 'dso-main-scroll', ref: scrollRef }, body),
        detailOpen && selectedSkill ? h('div', { className: 'dso-drawer-backdrop', onClick: function (e) { if (e.target === e.currentTarget) setDetailOpen(false); } },
          h('aside', { className: 'dso-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': '技能详情', onClick: function (e) { e.stopPropagation(); } },
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 6 } },
              h('div', { className: 'dso-detail-title', style: { margin: 0 } }, '技能详情'),
              h('button', { className: 'dso-btn', onClick: function () { setDetailOpen(false); } }, '关闭')),
            h(SkillDetail, {
              skill: selectedSkill, busy: busy,
              onUpdate: updateLocal, onSave: saveDraft,
              onRequestHide: requestHide,
              onTranslate: function (names) { runAi('translate', names); },
            }))) : null,
        confirm ? h('div', { className: 'dso-modal-backdrop', role: 'dialog', 'aria-modal': 'true', onClick: function (e) { if (e.target === e.currentTarget) setConfirm(null); } },
          h('div', { className: 'dso-modal' },
            h('div', { className: 'dso-detail-title' },
              confirm.action === 'disable' ? (confirm.names.length === 1 && confirm.label ? '停用（屏蔽）「' + confirm.label + '」？' : '停用（屏蔽）所选 ' + confirm.names.length + ' 个技能？')
                : confirm.action === 'restore' ? '恢复所选 ' + confirm.names.length + ' 个技能？'
                  : confirm.action === 'pin' ? '置顶所选 ' + confirm.names.length + ' 个技能？'
                    : '取消置顶所选 ' + confirm.names.length + ' 个技能？'),
            h('div', { className: 'dso-muted', style: { marginTop: 8 } },
              confirm.action === 'disable'
                ? '停用（屏蔽）后这些技能将从 / 菜单和模型技能目录中移除，也不能被点名加载。原始英文文件不会删除，之后可以在“已停用”里恢复。如果只是不想看到它们、又希望模型仍可使用，请改用“隐藏”。'
                : confirm.action === 'restore' ? '恢复后这些技能会重新出现在 / 菜单中，并可被模型调用。' : '只修改显示顺序和置顶标记，不会修改原始 SKILL.md。'),
            h('div', { className: 'dso-actions', style: { justifyContent: 'flex-end' } },
              h('button', { className: 'dso-btn', onClick: function () { setConfirm(null); } }, '取消'),
              h('button', { className: 'dso-btn ' + (confirm.action === 'disable' ? 'dso-btn-danger' : 'dso-btn-primary'), onClick: confirmAction }, '确认')))) : null);
    }

    // ===================== apply =====================
    function apply(ctx) {
      var disposers = [];
      try {
        var menuCleanup = setupMenu(ctx);
        if (typeof menuCleanup === 'function') disposers.push(menuCleanup);
      } catch (err) {
        try { console.warn('[dsh-skill-organizer] setupMenu failed', err); } catch (e) {}
      }
      try {
        var slots = getService(ctx, 'slots');
        if (slots && typeof slots.inject === 'function' && typeof slots.register === 'function') {
          disposers.push(slots.inject('sidebar.panellist', function () {
            try {
              return slots.register({
                name: 'sidebar.panellist',
                id: PANEL_ID,
                order: 62,
                label: function () { return '技能整理器'; },
              }, PanelIcon);
            } catch (err) { return undefined; }
          }));
          disposers.push(slots.inject('main', function () {
            try {
              return slots.register({ name: 'main', key: PANEL_ID }, OrganizerPage);
            } catch (err) { return undefined; }
          }));
        }
      } catch (err) {
        try { console.warn('[dsh-skill-organizer] slots registration failed', err); } catch (e) {}
      }
      return function () {
        for (var i = disposers.length - 1; i >= 0; i--) {
          try { if (typeof disposers[i] === 'function') disposers[i](); } catch (e) {}
        }
        disposers.length = 0;
      };
    }

    var exported = { name: 'dsh-skill-organizer', inject: ['slots', 'inputTriggers', 'layout'], apply: apply };
    if (typeof window !== 'undefined' && window.__DSO_TEST__ === true) {
      exported.__test = { decorateMenu: decorateMenu, buildMenuIndex: buildMenuIndex };
    }
    return exported;
  }
})();
