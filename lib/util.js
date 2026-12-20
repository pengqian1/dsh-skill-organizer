import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function dshHome() {
  const env = process.env.DSH_HOME;
  return typeof env === 'string' && env.trim() !== '' ? env.trim() : join(homedir(), '.dsh');
}

export function agentsHome() {
  const env = process.env.DSH_AGENTS_HOME;
  return typeof env === 'string' && env.trim() !== '' ? env.trim() : join(homedir(), '.agents');
}

export function nowIso() {
  return new Date().toISOString();
}

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function trimString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function getService(ctx, name) {
  try {
    if (ctx && typeof ctx.get === 'function') {
      const s = ctx.get(name);
      if (s) return s;
    }
  } catch {
    // ignore
  }
  try {
    return ctx ? ctx[name] : undefined;
  } catch {
    return undefined;
  }
}

export function sha256(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

export const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
