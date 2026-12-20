// 真隐藏 = 停用：在会话作用域注册 shadow SkillProvider，使被隐藏的用户技能
// 从 / 菜单、模型技能目录、点名加载全部消失。系统技能/来源不明的技能永不进入此集合。
import { SKILL_NAME_RE, getService } from './util.js';

const PROVIDER_NAME = 'dsh-skill-organizer-session';
const SHADOW_RANK = 50;
const DISABLED_DESC = '[已隐藏] 该技能已被「技能整理器」停用；不要使用它，如任务确实需要请告知用户。';

function shadowCandidate(name, provider) {
  return {
    name,
    description: DISABLED_DESC,
    invocation: { modelInvocable: false, userInvocable: false },
    source: 'custom',
    provider,
    rank: SHADOW_RANK,
    locator: { name },
  };
}

function shadowDefinition(candidate) {
  return {
    name: candidate.name,
    description: DISABLED_DESC,
    invocation: { modelInvocable: false, userInvocable: false },
    source: 'custom',
    provider: candidate.provider || PROVIDER_NAME,
    content: `# ${candidate.name}\n\n${DISABLED_DESC}`,
  };
}

export class Hider {
  constructor(ctx, { scan, getHiddenNames, getManagedNames }) {
    this.ctx = ctx;
    this.scan = scan;
    this.getHiddenNames = getHiddenNames;
    this.getManagedNames = getManagedNames;
    this.hiddenNames = new Set();
    this.sessionProviders = new Map(); // sid -> dispose
    this.disposeInjectors = new Map(); // sid -> inject dispose
    this.debugSessionProviders = []; // 仅用于自测：已注册的会话 provider 实例
    this.invalidateCatalog = null;
    this.originalGet = null;
    this.originalList = null;
    this.wrappedAgents = null;
    this.disposed = false;
  }

  start() {
    this.registerInvalidationProvider();
    this.wrapAgents();
  }

  registerInvalidationProvider() {
    const skills = getService(this.ctx, 'skills');
    if (!skills || typeof skills.registerProvider !== 'function') return;
    try {
      const dispose = skills.registerProvider((control) => {
        this.invalidateCatalog = () => {
          try {
            control.invalidate();
          } catch {
            // ignore
          }
        };
        return {
          name: 'dsh-skill-organizer-shadow',
          list: async () => [],
          get: async () => undefined,
        };
      });
      if (typeof dispose === 'function') this.disposeGlobalProvider = dispose;
    } catch {
      // ignore
    }
  }

  /** 仅把「位于用户白名单目录内、且注册表可见的用户技能」解析为可隐藏集合。 */
  async resolve() {
    if (this.disposed) return;
    let scan;
    try {
      let cwd = '';
      try { cwd = this.ctx.workingDirectory; } catch { /* ignore */ }
      if (typeof cwd !== 'string') {
        const cwdValue = getService(this.ctx, 'workingDirectory');
        cwd = typeof cwdValue === 'string' ? cwdValue : '';
      }
      scan = await this.scan(this.ctx, { cwd });
    } catch {
      this.hiddenNames = new Set();
      return;
    }
    const managed = new Set((scan.skills || []).map((s) => s.name));
    const hidden = this.getHiddenNames ? this.getHiddenNames() : [];
    const names = new Set();
    for (const name of hidden) {
      if (!SKILL_NAME_RE.test(name)) continue;
      if (!managed.has(name)) continue;
      names.add(name);
    }
    if (this.getManagedNames) {
      for (const n of names) if (!this.getManagedNames().has(n)) names.delete(n);
    }
    this.hiddenNames = names;
    if (this.invalidateCatalog) this.invalidateCatalog();
  }

  wrapAgents() {
    const agents = getService(this.ctx, 'agents');
    if (agents && typeof agents.get === 'function' && typeof agents.list === 'function' && agents.__dshSkillOrganizerWrapped !== true) {
      try {
        agents.__dshSkillOrganizerWrapped = true;
        this.wrappedAgents = agents;
        this.originalGet = agents.get.bind(agents);
        this.originalList = agents.list.bind(agents);
        agents.get = (id) => {
          const agent = this.originalGet(id);
          if (agent) this.ensureSessionProvider(agent);
          return agent;
        };
        agents.list = () => {
          const all = this.originalList();
          if (Array.isArray(all)) for (const agent of all) this.ensureSessionProvider(agent);
          return all;
        };
      } catch (error) {
        console.error('[dsh-skill-organizer] 包装 agents 失败', error);
      }
    }
    try {
      const off = this.ctx.on('agent/created', (payload) => {
        const agent = payload && payload.agent ? payload.agent : payload;
        if (agent) this.ensureSessionProvider(agent);
      });
      if (typeof off === 'function') this.offAgentCreated = off;
    } catch {
      // ignore
    }
    try {
      agents?.list?.();
    } catch {
      // ignore
    }
  }

  ensureSessionProvider(agent) {
    if (this.disposed || !agent) return;
    const sid = String(agent.id ?? agent.sessionId ?? '');
    if (!sid || this.sessionProviders.has(sid)) return;
    const agentCtx = agent.ctx;
    if (!agentCtx || typeof agentCtx.inject !== 'function') return;
    try {
      const disposeInject = agentCtx.inject(['skills'], (scoped) => {
        const disposeProvider = scoped.skills.registerProvider(() => {
          const provider = {
            name: PROVIDER_NAME,
            list: async () => {
              if (this.disposed) return [];
              return Array.from(this.hiddenNames).map((name) => shadowCandidate(name, PROVIDER_NAME));
            },
            get: async (candidate) => shadowDefinition(candidate),
          };
          this.debugSessionProviders.push(provider);
          return provider;
        });
        this.sessionProviders.set(sid, disposeProvider);
        return () => {
          try {
            disposeProvider();
          } catch {
            // ignore
          }
          this.sessionProviders.delete(sid);
        };
      });
      if (typeof disposeInject === 'function') this.disposeInjectors.set(sid, disposeInject);
    } catch (error) {
      console.error('[dsh-skill-organizer] 注册会话 shadow provider 失败', error);
    }
  }

  dispose() {
    this.disposed = true;
    for (const dispose of this.sessionProviders.values()) {
      try {
        dispose();
      } catch {
        // ignore
      }
    }
    this.sessionProviders.clear();
    if (this.disposeInjectors) {
      for (const dispose of this.disposeInjectors.values()) {
        try {
          dispose();
        } catch {
          // ignore
        }
      }
      this.disposeInjectors.clear();
    }
    if (this.wrappedAgents && this.originalGet && this.originalList) {
      try {
        this.wrappedAgents.get = this.originalGet;
        this.wrappedAgents.list = this.originalList;
        delete this.wrappedAgents.__dshSkillOrganizerWrapped;
      } catch {
        // ignore
      }
    }
    if (typeof this.offAgentCreated === 'function') {
      try {
        this.offAgentCreated();
      } catch {
        // ignore
      }
    }
    if (typeof this.disposeGlobalProvider === 'function') {
      try {
        this.disposeGlobalProvider();
      } catch {
        // ignore
      }
    }
  }
}
