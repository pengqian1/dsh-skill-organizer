// 集成测试：直接驱动 host 路由适配器（模拟 webServer / skills / agents / llm）。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

function makeSkill(dir, name, description) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`, 'utf8');
}

const temp = mkdtempSync(join(tmpdir(), 'dso-int-'));
const dshHome = join(temp, 'dsh');
const home = join(temp, 'home');
const project = join(temp, 'project');
const systemDir = join(temp, 'system');
process.env.DSH_HOME = dshHome;
process.env.HOME = home;
process.env.DSH_BUNDLED_SKILL_DIR = systemDir;

makeSkill(join(dshHome, 'skills', 'meeting-minutes'), 'meeting-minutes', 'Generate structured meeting minutes');
makeSkill(join(home, '.agents', 'skills', 'code-review'), 'code-review', 'Review code changes');
makeSkill(join(systemDir, 'system-only'), 'system-only', 'Built in system skill');

const routes = new Map();
const sessionProviders = [];
let llmCalls = 0;

const registry = [
  { name: 'meeting-minutes', source: 'user-dsh', path: join(dshHome, 'skills', 'meeting-minutes', 'SKILL.md'), description: 'Generate structured meeting minutes', invocation: { modelInvocable: true, userInvocable: true } },
  { name: 'code-review', source: 'user-agents', path: join(home, '.agents', 'skills', 'code-review', 'SKILL.md'), description: 'Review code changes', invocation: { modelInvocable: true, userInvocable: true } },
  { name: 'system-only', source: 'bundled', path: join(systemDir, 'system-only', 'SKILL.md'), description: 'Built in system skill', invocation: { modelInvocable: true, userInvocable: true } },
];

const skillsService = {
  async list() { return registry; },
  async get(name) { return { name, content: '# ' + name }; },
  registerProvider(create) {
    const provider = create({ invalidate() {} });
    sessionProviders.push(provider);
    return () => {};
  },
};

class FakeAgent {
  constructor(id) {
    this.id = id;
    this.ctx = {
      inject(deps, cb) {
        const scoped = { skills: skillsService, effect() {} };
        const dispose = cb(scoped);
        return () => { if (typeof dispose === 'function') dispose(); };
      },
    };
  }
}

const agents = {
  list() { return [new FakeAgent('sess-1')]; },
  get(id) { return id === 'sess-1' ? new FakeAgent('sess-1') : undefined; },
};

const llm = {
  stream(args) {
    llmCalls += 1;
    const text = String(args.messages[0].content[0].text || '');
    const match = text.match(/\[(\{[\s\S]*\})\]/);
    let names = [];
    try {
      names = JSON.parse('[' + (match ? match[1] : '{}') + ']').map((x) => x.name).filter(Boolean);
    } catch {}
    const suggestion = names.map((name) => ({
      name,
      titleZh: '中文-' + name,
      summaryZh: '简介-' + name,
      category: '办公',
      pinned: name === 'meeting-minutes',
      hidden: false,
      reason: '测试建议',
    }));
    return (async function* () {
      yield { type: 'text-delta', text: JSON.stringify(suggestion) };
      yield { type: 'finish', reason: { kind: 'stop' } };
    })();
  },
};

const baseCtx = {
  skills: skillsService,
  webServer: { register(route) { routes.set(route.path, route.handler); return () => routes.delete(route.path); } },
  effect(fn) { const dispose = fn(); return () => { if (typeof dispose === 'function') dispose(); }; },
  on() { return () => {}; },
  get(name) {
    if (name === 'agents') return agents;
    if (name === 'llm') return llm;
    if (name === 'workingDirectory') return project;
    if (name === 'skills') return skillsService;
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'test-provider', model: 'test-model' }) };
    return undefined;
  },
};
// 模拟 Cordis：未在 inject 中声明时，直接读 ctx.agents / ctx.llm / ctx.workingDirectory 会抛错；
// 只有 ctx.get(name) 可以绕过 inject 限制读取服务。
const ctx = new Proxy(baseCtx, {
  get(target, prop, receiver) {
    if (prop === 'agents' || prop === 'llm' || prop === 'workingDirectory') {
      throw new Error(`cannot get property "${String(prop)}" without inject`);
    }
    return Reflect.get(target, prop, receiver);
  },
});

const { applyHostPlugin } = await import('../lib/routes.js');
applyHostPlugin(ctx);

function request(path, method = 'GET', body, extraHeaders) {
  const base = path.split('?')[0];
  const handler = routes.get('/dsh-skill-organizer/api/' + base);
  assert.ok(handler, 'route exists: ' + base);
  return new Promise((resolve, reject) => {
    const chunks = [];
    const req = {
      url: '/dsh-skill-organizer/api/' + path,
      method,
      headers: (() => {
        const h = { host: '127.0.0.1:50448', 'content-type': 'application/json' };
        for (const [k, v] of Object.entries(extraHeaders || {})) {
          if (v === undefined) delete h[k]; else h[k] = v;
        }
        return h;
      })(),
      socket: { remoteAddress: '127.0.0.1' },
      on(event, cb) {
        if (event === 'data') setImmediate(() => { if (body !== undefined) cb(Buffer.from(JSON.stringify(body))); });
        if (event === 'end') setImmediate(cb);
        if (event === 'error') {}
        return req;
      },
      destroy() {},
    };
    const res = {
      headersSent: false,
      writeHead(code, headers) { this.code = code; this.headers = headers; },
      end(payload) { resolve({ code: this.code, body: JSON.parse(payload) }); },
      destroy() {},
    };
    handler(req, res).catch(reject);
  });
}

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log('ok -', name); }
  catch (err) { console.error('not ok -', name, '\n', err); process.exitCode = 1; }
}

await test('GET state: 只返回用户技能，系统技能只读列出', async () => {
  const r = await request('state');
  assert.equal(r.code, 200);
  assert.equal(r.body.ok, true);
  assert.deepEqual(r.body.skills.map((s) => s.name).sort(), ['code-review', 'meeting-minutes']);
  assert.ok(r.body.systemSkills.some((s) => s.name === 'system-only'));
  assert.equal(r.body.scanner.systemSkillsProtected, true);
});

await test('POST update: 用户技能可保存覆盖层；系统技能被拒绝', async () => {
  const ok = await request('update', 'POST', { name: 'meeting-minutes', patch: { titleZh: '会议纪要', summaryZh: '整理会议纪要', category: '办公', pinned: true } });
  assert.equal(ok.code, 200);
  assert.equal(ok.body.ok, true);
  const bad = await request('update', 'POST', { name: 'system-only', patch: { hidden: true } });
  assert.equal(bad.code, 403);
  assert.equal(bad.body.ok, false);
});

await test('软隐藏：只从菜单收起，不进入会话 shadow provider（模型仍可调用）', async () => {
  const soft = await request('update', 'POST', { name: 'meeting-minutes', patch: { hidden: true, disabled: false } });
  assert.equal(soft.code, 200);
  const st = await request('state');
  const meeting = st.body.skills.find((s) => s.name === 'meeting-minutes');
  assert.equal(meeting.hidden, true);
  assert.equal(meeting.disabled, false);
  agents.list();
  const providers = sessionProviders.filter((p) => p.name === 'dsh-skill-organizer-session');
  const listed = providers.length ? await providers[providers.length - 1].list() : [];
  assert.ok(!listed.some((c) => c.name === 'meeting-minutes'), 'soft hidden skill must not be shadowed');
  await request('update', 'POST', { name: 'meeting-minutes', patch: { hidden: false } });
});

await test('停用（屏蔽）：进入会话 shadow provider，系统技能不包括在内', async () => {
  const hide = await request('update', 'POST', { name: 'code-review', patch: { disabled: true, hidden: false } });
  assert.equal(hide.code, 200);
  // 即使覆盖层里手工塞入系统技能，也只会在 resolve 后排除
  const stateFile = join(dshHome, 'skill-organizer', 'state.json');
  const { readFileSync, writeFileSync } = await import('node:fs');
  const saved = JSON.parse(readFileSync(stateFile, 'utf8'));
  saved.skills['system-only'] = { disabled: true, hidden: false };
  writeFileSync(stateFile, JSON.stringify(saved));
  // 触发重新读状态：新实例会从磁盘读取
  const r = await request('resolve', 'POST', {});
  assert.equal(r.code, 200);
  // 会话 provider：list 应当包含 code-review，不包含 system-only
  agents.list();
  const providers = sessionProviders.filter((p) => p.name === 'dsh-skill-organizer-session');
  assert.ok(providers.length >= 1, 'session provider registered');
  const listed = await providers[providers.length - 1].list();
  const names = listed.map((c) => c.name);
  assert.ok(names.includes('code-review'));
  assert.ok(!names.includes('system-only'));
  const candidate = listed.find((c) => c.name === 'code-review');
  assert.deepEqual(candidate.invocation, { modelInvocable: false, userInvocable: false });
  assert.equal(candidate.provider, 'dsh-skill-organizer-session');
});

await test('POST ai + apply: 只允许用户技能，建议先返回后应用', async () => {
  const ai = await request('ai', 'POST', { mode: 'organize', names: [] });
  assert.equal(ai.code, 200);
  assert.equal(ai.body.ok, true);
  assert.ok(llmCalls >= 1);
  assert.ok(ai.body.suggestions.length >= 1);
  assert.ok(ai.body.suggestions.every((s) => s.name !== 'system-only'));
  const apply = await request('apply', 'POST', { suggestions: [{ name: 'meeting-minutes', titleZh: 'AI会议纪要', hidden: false }, { name: 'system-only', titleZh: '不应生效' }] });
  assert.equal(apply.code, 200);
  assert.equal(apply.body.applied, 1);
  const state = await request('state');
  const meeting = state.body.skills.find((s) => s.name === 'meeting-minutes');
  assert.equal(meeting.titleZh, 'AI会议纪要');
  assert.ok(!state.body.systemSkills.some((s) => s.titleZh));
});

await test('AI 应用不得取消用户隐藏：hidden:false 被忽略，hidden:true 才生效', async () => {
  const hide = await request('update', 'POST', { name: 'meeting-minutes', patch: { hidden: true } });
  assert.equal(hide.code, 200);
  const ai = await request('ai', 'POST', { mode: 'organize', names: ['meeting-minutes'] });
  assert.equal(ai.code, 200);
  const suggestion = ai.body.suggestions.find((s) => s.name === 'meeting-minutes');
  assert.ok(suggestion);
  assert.equal('hidden' in suggestion, false, 'hidden:false 不应原样返回或被应用');
  const auto = await request('apply', 'POST', { suggestions: ai.body.suggestions });
  assert.equal(auto.code, 200);
  let st = await request('state');
  let meeting = st.body.skills.find((s) => s.name === 'meeting-minutes');
  assert.equal(meeting.hidden, true, 'AI 整理后用户隐藏的技能必须仍然隐藏');
  // 即使调用方直接传 hidden:false，也不能由 /apply 取消隐藏
  const bypass = await request('apply', 'POST', { suggestions: [{ name: 'meeting-minutes', hidden: false }] });
  assert.equal(bypass.code, 200);
  st = await request('state');
  meeting = st.body.skills.find((s) => s.name === 'meeting-minutes');
  assert.equal(meeting.hidden, true);
  // 用户确认后的 hidden:true 建议仍可生效
  const hideByAi = await request('apply', 'POST', { suggestions: [{ name: 'code-review', hidden: true }] });
  assert.equal(hideByAi.code, 200);
  st = await request('state');
  assert.equal(st.body.skills.find((s) => s.name === 'code-review').hidden, true);
  await request('update', 'POST', { name: 'meeting-minutes', patch: { hidden: false } });
  await request('update', 'POST', { name: 'code-review', patch: { hidden: false } });
});

await test('stats: 通过 skills.get 计数并可查询分类', async () => {
  await skillsService.get('meeting-minutes');
  await skillsService.get('meeting-minutes');
  await skillsService.get('system-only');
  const flush = await request('flush', 'POST', {});
  assert.equal(flush.code, 200);
  const stats = await request('stats?hours=24');
  assert.equal(stats.code, 200);
  const meeting = stats.body.items.find((i) => i.name === 'meeting-minutes');
  assert.equal(meeting.calls, 2);
  assert.equal(meeting.sourceClass, 'user');
  const system = stats.body.items.find((i) => i.name === 'system-only');
  assert.equal(system.sourceClass, 'system');
});

await test('安全：跨站来源与非 JSON 写请求被拒绝', async () => {
  const handler = routes.get('/dsh-skill-organizer/api/update');
  const result = await new Promise((resolve) => {
    const req = { url: '/dsh-skill-organizer/api/update', method: 'POST', headers: { host: '127.0.0.1:50448', origin: 'http://evil.example', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' }, on() { return req; } };
    const res = { headersSent: false, writeHead(c) { this.code = c; }, end(p) { resolve({ code: this.code, body: JSON.parse(p) }); } };
    handler(req, res);
  });
  assert.equal(result.code, 403);
  assert.equal(result.body.ok, false);
});

await test('POST update-batch：批量停用用户技能，系统技能跳过', async () => {
  const r = await request('update-batch', 'POST', { names: ['meeting-minutes', 'system-only'], patch: { disabled: true } });
  assert.equal(r.code, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.applied, 1);
  assert.ok(r.body.skipped.includes('system-only'));
  const st = await request('state');
  const meeting = st.body.skills.find((x) => x.name === 'meeting-minutes');
  assert.equal(meeting.disabled, true);
  const restore = await request('update-batch', 'POST', { names: ['meeting-minutes'], patch: { disabled: false } });
  assert.equal(restore.body.applied, 1);
});

await test('安全：模拟 Desktop 转发（无 Origin、Referer 为 dsh-app://app/）POST 应放行', async () => {
  const r = await request('update', 'POST', { name: 'code-review', patch: { titleZh: '桌面来源测试' } }, { referer: 'dsh-app://app/' });
  assert.equal(r.code, 200);
  assert.equal(r.body.ok, true);
});

await test('安全：dsh-app 来源与 http 跨站来源均被正确区分', async () => {
  const ok = await request('settings', 'POST', { settings: {} }, { origin: 'dsh-app://app', referer: undefined });
  assert.equal(ok.code, 200);
  const bad = await request('settings', 'POST', { settings: {} }, { origin: 'http://evil.example' });
  assert.equal(bad.code, 403);
});

try { rmSync(temp, { recursive: true, force: true }); } catch {}
console.log(`\n${passed} integration tests passed`);
