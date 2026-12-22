// 单元测试：node test/run.mjs
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

let passed = 0;
function test(name, fn) {
  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      return result.then(
        () => { passed += 1; console.log('ok -', name); },
        (err) => { console.error('not ok -', name, '\n', err); process.exitCode = 1; },
      );
    }
    passed += 1;
    console.log('ok -', name);
  } catch (err) {
    console.error('not ok -', name, '\n', err);
    process.exitCode = 1;
  }
}

function makeSkill(dir, name, description) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`, 'utf8');
}

const temp = mkdtempSync(join(tmpdir(), 'dso-test-'));
const dshHome = join(temp, 'dsh');
const home = join(temp, 'home');
const project = join(temp, 'project');
const systemDir = join(temp, 'system');
process.env.DSH_HOME = dshHome;
process.env.HOME = home;
process.env.DSH_BUNDLED_SKILL_DIR = systemDir;

// ---- 准备技能目录 ----
makeSkill(join(dshHome, 'skills', 'meeting-minutes'), 'meeting-minutes', 'Generate structured meeting minutes');
makeSkill(join(home, '.agents', 'skills', 'code-review'), 'code-review', 'Review code changes');
makeSkill(join(project, '.dsh', 'skills', 'project-helper'), 'project-helper', 'Help in project');
makeSkill(join(systemDir, 'system-only'), 'system-only', 'Built in system skill');
makeSkill(join(dshHome, 'skills', 'collision-skill'), 'collision-skill', 'User version collides with system');
makeSkill(join(systemDir, 'collision-skill'), 'collision-skill', 'System version wins');

// YAML 多行 frontmatter（真实技能里很常见）
mkdirSync(join(dshHome, 'skills', 'multiline-skill'), { recursive: true });
writeFileSync(join(dshHome, 'skills', 'multiline-skill', 'SKILL.md'), `---
name: multiline-skill
description: >-
  第一行说明，
  第二行说明。
metadata:
  bins: ["demo"]
---
# body
`, 'utf8');

// 符号链接逃逸到系统目录：必须被排除
try {
  symlinkSync(join(systemDir, 'system-only'), join(dshHome, 'skills', 'escaped-link'));
} catch {
  // ignore symlink failure
}

const { scanUserSkills } = await import('../lib/scan.js');
const { loadState, updateSkillOverlay, updateSettings, defaultSettings, summarizeUsage } = await import('../lib/store.js');
const { UsageTracker, classifyUsageSkill } = await import('../lib/stats.js');
const { sanitizeSuggestions, buildOrganizeInput } = await import('../lib/ai.js');

const fakeCtx = {
  skills: {
    async list() {
      return [
        { name: 'meeting-minutes', source: 'user-dsh', path: join(dshHome, 'skills', 'meeting-minutes', 'SKILL.md') },
        { name: 'multiline-skill', source: 'user-dsh', path: join(dshHome, 'skills', 'multiline-skill', 'SKILL.md') },
        { name: 'code-review', source: 'user-agents', path: join(home, '.agents', 'skills', 'code-review', 'SKILL.md') },
        { name: 'project-helper', source: 'project-dsh', path: join(project, '.dsh', 'skills', 'project-helper', 'SKILL.md') },
        { name: 'system-only', source: 'bundled', path: join(systemDir, 'system-only', 'SKILL.md') },
        { name: 'collision-skill', source: 'bundled', path: join(systemDir, 'collision-skill', 'SKILL.md') },
      ];
    },
  },
};

await test('scan: 只返回用户白名单技能', async () => {
  const result = await scanUserSkills(fakeCtx, { cwd: project });
  const names = result.skills.map((s) => s.name).sort();
  assert.deepEqual(names, ['code-review', 'meeting-minutes', 'multiline-skill', 'project-helper']);
  assert.equal(result.registryError, null);
  const multi = result.skills.find((s) => s.name === 'multiline-skill');
  assert.equal(multi.description, '第一行说明， 第二行说明。');
});

await test('scan: 符号链接逃逸到系统目录被排除', async () => {
  const result = await scanUserSkills(fakeCtx, { cwd: project });
  assert.ok(!result.skills.some((s) => s.name === 'system-only'));
});

await test('scan: 同名系统来源优先时用户技能不进入管理', async () => {
  const result = await scanUserSkills(fakeCtx, { cwd: project });
  assert.ok(!result.skills.some((s) => s.name === 'collision-skill'));
});

await test('scan: 运行中新增的技能无需重启即可扫描到', async () => {
  const before = await scanUserSkills(fakeCtx, { cwd: project });
  assert.ok(!before.skills.some((s) => s.name === 'late-added-skill'));
  makeSkill(join(dshHome, 'skills', 'late-added-skill'), 'late-added-skill', 'Added while running');
  const after = await scanUserSkills(fakeCtx, { cwd: project });
  assert.ok(after.skills.some((s) => s.name === 'late-added-skill' && s.description === 'Added while running'));
});

await test('scan: 注册表读取失败时管理范围为空', async () => {
  const badCtx = { skills: { async list() { throw new Error('boom'); } } };
  const result = await scanUserSkills(badCtx, { cwd: project });
  assert.deepEqual(result.skills, []);
  assert.match(result.registryError, /boom/);
});

await test('scan: 保留原始英文描述与来源', async () => {
  const result = await scanUserSkills(fakeCtx, { cwd: project });
  const meeting = result.skills.find((s) => s.name === 'meeting-minutes');
  assert.equal(meeting.description, 'Generate structured meeting minutes');
  assert.equal(meeting.sourceKind, 'user-dsh');
});

await test('store: 覆盖层只保存管理字段，更新设置', () => {
  const state = loadState();
  updateSkillOverlay(state, 'meeting-minutes', { titleZh: '会议纪要', summaryZh: '整理会议纪要', category: '办公', pinned: true });
  assert.equal(state.skills['meeting-minutes'].titleZh, '会议纪要');
  assert.equal('description' in state.skills['meeting-minutes'], false);
  updateSettings(state, { statsIntervalHours: 6, showFormat: 'zh' });
  assert.equal(state.settings.statsIntervalHours, 6);
  assert.equal(state.settings.showFormat, 'zh');
  assert.equal(defaultSettings().statsIntervalHours, 3);
});

await test('store: 旧 hidden=true 迁移为 disabled，软隐藏字段独立', () => {
  const sf = join(dshHome, 'skill-organizer', 'state.json');
  mkdirSync(join(dshHome, 'skill-organizer'), { recursive: true });
  writeFileSync(sf, JSON.stringify({ version: 1, skills: { legacy: { hidden: true }, soft: { hidden: true, disabled: false } }, settings: {} }));
  const loaded = loadState();
  assert.equal(loaded.skills.legacy.disabled, false);
  assert.equal(loaded.skills.legacy.hidden, true);
  assert.equal(loaded.skills.soft.disabled, false);
  assert.equal(loaded.skills.soft.hidden, true);
});

await test('stats: 包装 skills.get 计数并按周期汇总', async () => {
  let calls = 0;
  const svc = { skills: { get: async (name) => { calls += 1; return { name }; } } };
  const tracker = new UsageTracker(svc, { getSettings: () => ({ statsRetentionDays: 30 }), getIntervalHours: () => 3 });
  tracker.start();
  await svc.skills.get('meeting-minutes');
  await svc.skills.get('meeting-minutes');
  assert.equal(calls, 2);
  tracker.flush();
  const summary = summarizeUsage(tracker.usage, { sinceMs: Date.now() - 86400000 });
  assert.equal(summary.total, 2);
  assert.equal(summary.skills[0].name, 'meeting-minutes');
  tracker.dispose();
});

await test('stats: 分类用户/系统/未知', () => {
  const userSet = new Set(['meeting-minutes']);
  const reg = new Map([['system-only', 'bundled'], ['meeting-minutes', 'user-dsh']]);
  assert.equal(classifyUsageSkill('meeting-minutes', { userSkillNames: userSet, registryByName: reg }), 'user');
  assert.equal(classifyUsageSkill('system-only', { userSkillNames: userSet, registryByName: reg }), 'system');
  assert.equal(classifyUsageSkill('ghost', { userSkillNames: userSet, registryByName: reg }), 'unknown');
});

await test('ai: 建议只保留允许的技能名', () => {
  const out = sanitizeSuggestions([
    { name: 'meeting-minutes', titleZh: '会议纪要', summaryZh: '整理会议纪要', category: '办公', pinned: true },
    { name: 'system-only', titleZh: '系统' },
    { name: 'meeting-minutes', titleZh: '重复' },
    { name: 'code-review', category: '不存在的分类' },
  ], new Set(['meeting-minutes', 'code-review']));
  assert.equal(out.length, 2);
  assert.equal(out[0].titleZh, '会议纪要');
  assert.equal(out[1].category, undefined);
});

await test('ai: hidden 建议只能是 true，hidden:false 不能取消用户隐藏', () => {
  const out = sanitizeSuggestions([
    { name: 'meeting-minutes', titleZh: '会议纪要', hidden: false },
    { name: 'code-review', hidden: true, reason: '长期不用' },
  ], new Set(['meeting-minutes', 'code-review']));
  assert.equal('hidden' in out[0], false);
  assert.equal(out[1].hidden, true);
  const input = buildOrganizeInput([{ name: 'code-review', description: 'Review code changes' }], { 'code-review': { hidden: true } });
  assert.equal(input[0].currentHidden, true);
});

// ---- client 装饰逻辑（VM 中加载 client.js，伪造 window / loader / React） ----
const clientState = {
  ok: true,
  settings: { showFormat: 'zh-en' },
  skills: [
    { name: 'meeting-minutes', titleZh: '会议纪要', summaryZh: '整理会议纪要', category: '办公', pinned: true, description: 'Generate structured meeting minutes' },
    { name: 'code-review', titleZh: '代码审查', summaryZh: '检查代码', category: '开发', pinned: false, description: 'Review code changes' },
    { name: 'hidden-skill', titleZh: '隐藏技能', hidden: true, description: 'should not appear' },
  ],
  stats: { items: [{ name: 'meeting-minutes', calls: 5, lastUsedAt: new Date().toISOString() }] },
};
const originalRows = [
  { name: 'meeting-minutes', label: 'meeting-minutes', description: 'Generate structured meeting minutes' },
  { name: 'code-review', label: 'code-review', description: 'Review code changes' },
  { name: 'hidden-skill', label: 'hidden-skill', description: 'should not appear' },
  { name: 'plain-en', label: 'plain-en', description: 'Untranslated' },
];

await test('client: / 菜单显示中文、保留英文 name、隐藏用户技能、置顶排前', () => {
  const source = readFileSync(join(root, 'client.js'), 'utf8');
  let loaded = null;
  const fakeWindow = { __DSO_TEST__: true, __ModuleLoader__: { load: (mod) => { loaded = mod; } }, dispatchEvent() {}, addEventListener() {}, removeEventListener() {} };
  const sandbox = {
    window: fakeWindow,
    CustomEvent: function () {},
    console,
    fetch: () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(clientState)) }),
    setTimeout, clearTimeout, setInterval, clearInterval,
    URL, Date, Promise, Set, Map, Array, Object, Number, String, JSON, Math, RegExp, Error, parseFloat, parseInt, isFinite, isNaN,
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  assert.ok(loaded && typeof loaded.factory === 'function');
  const fakeRequire = (id) => {
    if (id === 'react') {
      return {
        createElement: () => null,
        useState: (v) => [v, () => {}],
        useEffect: () => {}, useMemo: (f) => f(), useRef: (v) => ({ current: v }),
        useCallback: (f) => f,
      };
    }
    throw new Error('unexpected require ' + id);
  };
  const mod = loaded.factory(fakeRequire);
  assert.ok(mod.__test);
  const index = mod.__test.buildMenuIndex(clientState);
  const out = mod.__test.decorateMenu(originalRows, index, '', clientState.settings);
  assert.equal(out.length, 3);
  assert.equal(out[0].name, 'meeting-minutes');
  assert.equal(out[0].label, '会议纪要');
  assert.equal(out[0].description, '整理会议纪要');
  assert.equal(out[0].section, '常用');
  assert.equal(out[1].section, '开发');
  assert.equal(out[2].section, '系统技能（只读）');
  assert.ok(out.some((r) => r.name === 'plain-en' && r.label === 'plain-en'));
  assert.ok(!out.some((r) => r.name === 'hidden-skill'));
  const searched = mod.__test.decorateMenu(originalRows, index, '会议', clientState.settings);
  assert.equal(searched.length, 1);
  assert.equal(searched[0].name, 'meeting-minutes');
  const searchedEn = mod.__test.decorateMenu(originalRows, index, 'code', clientState.settings);
  assert.equal(searchedEn.length, 1);
  assert.equal(searchedEn[0].name, 'code-review');
  const css = source;
  assert.ok(css.includes('overflow-y:auto'), 'management panes must scroll');
  assert.ok(css.includes('height:100%'), 'management page must constrain height');
  assert.ok(css.includes('停用（屏蔽）'), 'selected skill must expose disable action');
  assert.ok(css.includes("next.section = section"), 'slash candidates must publish category sections');

  // 验证 apply 端到端包裹了内置 / skill source，并注册了页面入口
  const registered = [];
  const sourceObj = { trigger: '/', name: 'skill', candidates: async () => originalRows };
  const slots = {
    inject: (key, cb) => cb(),
    register: (opts) => { registered.push(opts); return () => {}; },
  };
  const services = { slots, inputTriggers: { live: { sources: [sourceObj] } }, layout: {} };
  const fakeCtx = { get: (n) => services[n] };
  const cleanup = mod.apply(fakeCtx);
  assert.ok(registered.some((r) => r.name === 'sidebar.panellist' && r.id === 'dsh-skill-organizer'));
  assert.ok(registered.some((r) => r.name === 'main' && r.key === 'dsh-skill-organizer'));
  return sourceObj.candidates({}, { query: '' }).then((rows) => {
    assert.equal(rows.length, 3);
    assert.equal(rows[0].label, '会议纪要');
    assert.equal(rows[0].name, 'meeting-minutes');
    const filtered = sourceObj.candidates({}, { query: '审查' });
    return filtered.then((zhRows) => {
      assert.equal(zhRows.length, 1);
      assert.equal(zhRows[0].name, 'code-review');
      if (typeof cleanup === 'function') cleanup();
    });
  });
});

// 清理
try { rmSync(temp, { recursive: true, force: true }); } catch {}
console.log(`\n${passed} tests passed`);
