import { RunContext } from './types';

const BLOCKED = new Set(['__proto__', 'prototype', 'constructor']);
const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_.\-\[\]]+)\s*\}\}/g;

/** Safe dotted-path lookup; no eval, no prototype access. */
export function lookup(obj: any, path: string): any {
  let cur = obj;
  for (const part of path.replace(/\[(\d+)\]/g, '.$1').split('.')) {
    if (BLOCKED.has(part) || cur === null || cur === undefined) return undefined;
    cur = Object.prototype.hasOwnProperty.call(cur, part) ? cur[part] : undefined;
  }
  return cur;
}

export interface TemplateScope extends RunContext {
  secrets: Record<string, string>;
}

/**
 * Renders {{trigger.x}}, {{steps.id.output.y}} and {{secrets.NAME}} anywhere in
 * a JSON-like value. A string that is exactly one placeholder keeps the raw
 * type (object, number...) instead of being stringified.
 */
export function render(value: any, scope: TemplateScope): any {
  if (typeof value === 'string') {
    const whole = value.match(/^\{\{\s*([a-zA-Z0-9_.\-\[\]]+)\s*\}\}$/);
    if (whole) return lookup(scope, whole[1]);
    return value.replace(PLACEHOLDER, (_, p) => {
      const v = lookup(scope, p);
      return v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    });
  }
  if (Array.isArray(value)) return value.map((v) => render(v, scope));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, render(v, scope)]));
  return value;
}

/** Replaces secret values with *** so they never land in run logs. */
export function scrub(value: any, secrets: Record<string, string>): any {
  const vals = Object.values(secrets).filter((s) => s && s.length >= 4);
  if (!vals.length) return value;
  const json = JSON.stringify(value ?? null);
  const cleaned = vals.reduce((acc, s) => acc.split(s).join('***'), json);
  return JSON.parse(cleaned);
}

export function loadSecrets(env = process.env): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith('WF_SECRET_')).map(([k, v]) => [k.slice('WF_SECRET_'.length), v ?? '']));
}
