// AI 翻译/整理：只发送用户技能的英文元数据（不发送系统技能、不发送聊天记录），
// 结果只作为建议返回，必须由用户确认后才写入覆盖层。
import { CATEGORIES } from './store.js';
import { getService, isPlainObject, trimString } from './util.js';

const ITEM_TIMEOUT_MS = 90000;
const MAX_OUTPUT_CHARS = 20000;

export const ORGANIZE_SYSTEM_PROMPT = `你是 DSH（DeepSeek Harness）技能目录的整理助手。用户大多是中文使用者，技能原文件是英文，必须保留原文不动；你只生成显示用的中文覆盖信息与整理建议。
输入是用户技能的英文元数据数组（含 currentHidden=true 表示用户已经主动隐藏了它）。输出严格 JSON 数组（不要 markdown 代码块、不要解释），每个元素：
{"name":"原英文技能名（原样返回）","titleZh":"中文名（≤12字，名词短语，不带“技能”二字）","summaryZh":"中文一句话简介（≤48字，说清做什么+何时用）","category":"从给定分类中选一个","pinned":true/false,"reason":"建议置顶或隐藏的简短理由（≤30字）"}
规则：
- category 只能从：${CATEGORIES.join('、')} 中选择；
- 专有名词（TDD、React、DSH、Ark 等）保留英文；
- 不得编造技能没有的能力；
- 已置顶/已使用的技能优先建议 pinned=true；
- 只有明确长期不用、且输入中 currentHidden 不为 true 的技能，才在该元素里额外加 "hidden":true，并把理由写进 reason；其他情况必须省略 hidden 字段，禁止输出 "hidden":false；
- currentHidden=true 的技能是用户主动隐藏的，保持不动，不要输出 hidden 字段，也不要建议取消隐藏；
- 每个输入 name 必须恰好出现一次，name 必须原样返回，禁止新增或修改技能名；
- 不要输出任何其他字段。`;

function cleanModelText(text) {
  let t = String(text || '').trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  return t;
}

function extractJson(text) {
  const s = cleanModelText(text);
  const starts = [];
  for (let i = 0; i < s.length; i += 1) if (s[i] === '[' || s[i] === '{') starts.push(i);
  for (const start of starts) {
    const open = s[start];
    const close = open === '[' ? ']' : '}';
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < s.length; i += 1) {
      const ch = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === open) depth += 1;
      else if (ch === close) {
        depth -= 1;
        if (depth === 0) {
          const candidate = s.slice(start, i + 1);
          try {
            const value = JSON.parse(candidate);
            if (value && typeof value === 'object') return value;
          } catch { /* try next candidate */ }
          break;
        }
      }
    }
  }
  return null;
}

function parseJsonLoose(text) {
  const cleaned = cleanModelText(text);
  try {
    return JSON.parse(cleaned);
  } catch {
    // fall through
  }
  return extractJson(cleaned);
}

/**
 * 取当前会话正在使用的模型（provider/model/reasoningEffort）。
 * 优先取最近活跃 agent 的 agent.model.current()，其次取应用默认模型。
 */
export function resolveConversationSelection(ctx) {
  let fallback = null;
  try {
    const agents = getService(ctx, 'agents');
    const list = agents && typeof agents.list === 'function' ? agents.list() : [];
    if (Array.isArray(list)) {
      for (const agent of list) {
        try {
          const sel = agent && agent.model && typeof agent.model.current === 'function' ? agent.model.current() : null;
          if (sel && typeof sel.provider === 'string' && typeof sel.model === 'string' && sel.provider && sel.model) {
            fallback = { provider: sel.provider, model: sel.model };
            if (typeof sel.reasoningEffort === 'string' && sel.reasoningEffort) fallback.reasoningEffort = sel.reasoningEffort;
          }
        } catch {
          // ignore single agent failure
        }
      }
    }
  } catch {
    // ignore
  }
  if (fallback) return fallback;
  try {
    const svc = getService(ctx, 'agentDefaultModel');
    if (svc && typeof svc.currentSelection === 'function') {
      const sel = svc.currentSelection();
      if (sel && sel.provider && sel.model) return sel;
    }
  } catch {
    // ignore
  }
  return null;
}

export async function callModel(ctx, settings, system, userText) {
  const llm = getService(ctx, 'llm');
  if (!llm || typeof llm.stream !== 'function') {
    throw { code: 'NO_ADAPTER', message: '当前宿主未提供 LLM 服务' };
  }
  const conversation = resolveConversationSelection(ctx);
  const provider = conversation && conversation.provider ? conversation.provider : trimString(settings && settings.translatorProvider);
  const model = conversation && conversation.model ? conversation.model : trimString(settings && settings.translatorModel);
  if (!provider || !model) {
    throw { code: 'NO_MODEL_SELECTION', message: '未找到当前对话模型，请先在对话中选择一个模型再重试' };
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      controller.abort();
    } catch {
      // ignore
    }
  }, ITEM_TIMEOUT_MS);
  try {
    const request = {
      provider,
      model,
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: userText }] }],
      signal: controller.signal,
      maxTokens: 8000,
    };
    if (conversation && conversation.reasoningEffort) request.reasoningEffort = conversation.reasoningEffort;
    let stream = llm.stream(request);
    if (stream && typeof stream.then === 'function') stream = await stream;
    if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
      throw { code: 'NO_ADAPTER', message: 'LLM 流不可用' };
    }
    let text = '';
    let finish = null;
    for await (const chunk of stream) {
      if (!isPlainObject(chunk)) continue;
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
        text += chunk.text;
        if (text.length > MAX_OUTPUT_CHARS) {
          try {
            controller.abort();
          } catch {
            // ignore
          }
          throw { code: 'ERR_TOO_LONG', message: '模型输出过长' };
        }
      } else if (chunk.type === 'finish') {
        finish = isPlainObject(chunk.reason) ? chunk.reason : null;
      }
    }
    if (!finish) throw { code: 'ERR_NO_FINISH', message: 'LLM 未返回结束原因' };
    if (finish.kind !== 'stop') {
      const failure = isPlainObject(finish.failure) ? finish.failure : {};
      throw { code: failure.code || 'ERR_LLM', message: failure.message || `LLM 结束原因：${String(finish.kind)}` };
    }
    return text;
  } catch (error) {
    if (timedOut) throw { code: 'ERR_TIMEOUT', message: 'AI 请求超时' };
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** 把模型返回的原始建议清洗成可以安全应用的结构，名称必须属于用户技能集合。 */
export function sanitizeSuggestions(raw, allowedNames) {
  let list = [];
  if (Array.isArray(raw)) list = raw;
  else if (isPlainObject(raw)) {
    if (Array.isArray(raw.suggestions)) list = raw.suggestions;
    else if (Array.isArray(raw.skills)) list = raw.skills;
    else if (Array.isArray(raw.items)) list = raw.items;
    else if (Array.isArray(raw.results)) list = raw.results;
    else if (typeof raw.name === 'string') list = [raw];
    else list = Object.values(raw).filter((v) => isPlainObject(v) && typeof v.name === 'string');
  }
  const allowed = allowedNames instanceof Set ? allowedNames : new Set(allowedNames || []);
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!isPlainObject(item)) continue;
    const name = trimString(item.name);
    if (!name || !allowed.has(name) || seen.has(name)) continue;
    seen.add(name);
    const entry = { name };
    const titleZh = trimString(item.titleZh).slice(0, 40);
    if (titleZh) entry.titleZh = titleZh;
    const summaryZh = trimString(item.summaryZh).slice(0, 160);
    if (summaryZh) entry.summaryZh = summaryZh;
    if (CATEGORIES.includes(item.category)) entry.category = item.category;
    if (typeof item.pinned === 'boolean') entry.pinned = item.pinned;
    // 隐藏是用户明确设置的显示偏好：AI 只能建议「隐藏」（true），绝不能建议「取消隐藏」。
    // 模型对每个技能习惯性返回 hidden:false；此前原样透传并在 /apply 应用，导致用户隐藏的技能被重新展示。
    if (item.hidden === true) entry.hidden = true;
    const reason = trimString(item.reason).slice(0, 80);
    if (reason) entry.reason = reason;
    out.push(entry);
  }
  return out;
}

export function buildOrganizeInput(skills, overlays) {
  return skills.map((skill) => {
    const overlay = isPlainObject(overlays[skill.name]) ? overlays[skill.name] : {};
    return {
      name: skill.name,
      description: skill.description,
      whenToUse: skill.whenToUse || '',
      currentCategory: overlay.category || '',
      currentPinned: overlay.pinned === true,
      currentSummaryZh: overlay.summaryZh || '',
      // 让模型知道用户已隐藏的技能，避免再次建议隐藏或误建议取消隐藏。
      currentHidden: overlay.hidden === true,
    };
  });
}

export async function organizeSkills(ctx, settings, skills, overlays) {
  if (!skills.length) return [];
  const input = buildOrganizeInput(skills, overlays);
  const raw = await callModel(
    ctx,
    settings,
    ORGANIZE_SYSTEM_PROMPT,
    `请整理以下 ${input.length} 个用户技能，输出 JSON 数组：\n${JSON.stringify(input)}`,
  );
  let parsed = parseJsonLoose(raw);
  if (!parsed) throw { code: 'ERR_BAD_JSON', message: '模型输出不是合法 JSON：' + String(raw).slice(0, 140).replace(/\s+/g, ' ') };
  return sanitizeSuggestions(parsed, new Set(skills.map((s) => s.name)));
}

export async function translateSkill(ctx, settings, skill) {
  const prompt = `请为下面这个用户技能生成中文显示信息，输出只包含一个元素的 JSON 数组：\n${JSON.stringify(buildOrganizeInput([skill], {}))}`;
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const raw = await callModel(ctx, settings, ORGANIZE_SYSTEM_PROMPT, prompt);
      const parsed = parseJsonLoose(raw);
      if (!parsed) throw { code: 'ERR_BAD_JSON', message: '模型输出不是合法 JSON：' + String(raw).slice(0, 140).replace(/\s+/g, ' ') };
      const cleaned = sanitizeSuggestions(parsed, new Set([skill.name])).map(({ hidden, ...rest }) => rest);
      if (!cleaned.length) throw { code: 'ERR_EMPTY_SUGGESTION', message: '模型未返回可用的翻译结果：' + String(raw).slice(0, 120).replace(/\s+/g, ' ') };
      return cleaned;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || { code: 'ERR_AI', message: 'AI 翻译失败' };
}
