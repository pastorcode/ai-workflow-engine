import { LlmClient } from './llm';
import { lookup } from './template';
import { PermanentError, StepDef, StepOutcome } from './types';

const OPS: Record<string, (a: any, b: any) => boolean> = {
  eq: (a, b) => a === b,
  neq: (a, b) => a !== b,
  gt: (a, b) => Number(a) > Number(b),
  gte: (a, b) => Number(a) >= Number(b),
  lt: (a, b) => Number(a) < Number(b),
  lte: (a, b) => Number(a) <= Number(b),
  contains: (a, b) => (Array.isArray(a) ? a.includes(b) : String(a ?? '').toLowerCase().includes(String(b).toLowerCase())),
  in: (a, b) => Array.isArray(b) && b.includes(a),
  exists: (a) => a !== undefined && a !== null && a !== '',
};

/** Condition: declarative comparison, no code evaluation. Config is already rendered. */
export function runCondition(step: StepDef): StepOutcome {
  const { left, op, right, onTrue, onFalse } = step.config;
  const fn = OPS[op];
  if (!fn) throw new PermanentError(`Unknown operator ${op}`);
  const result = fn(left, right);
  return { output: { result }, next: result ? onTrue ?? null : onFalse ?? null };
}

export function runTransform(step: StepDef): StepOutcome {
  return { output: step.config.output ?? {} };
}

export async function runLlm(step: StepDef, llm: LlmClient): Promise<StepOutcome> {
  const { prompt, system, schema } = step.config;
  if (typeof prompt !== 'string' || !schema?.properties) throw new PermanentError('llm step needs prompt and schema.properties');
  const { output, tokens } = await llm.complete({ system, prompt, properties: schema.properties, required: schema.required });
  // Validate enums so a model cannot route the workflow down an undefined branch.
  for (const [k, s] of Object.entries<any>(schema.properties))
    if (s.enum && !s.enum.includes(output[k])) throw new Error(`LLM returned invalid ${k}: ${output[k]}`);
  return { output, tokens };
}

export function allowedHost(url: string, allowlist = (process.env.HTTP_ALLOWLIST ?? 'localhost').split(',').map((s) => s.trim()).filter(Boolean)) {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (!['http:', 'https:'].includes(u.protocol)) return false;
  return allowlist.some((h) => u.hostname === h || (h.startsWith('*.') && u.hostname.endsWith(h.slice(1))));
}

/** HTTP with SSRF allowlist, timeout, size cap; 5xx/429/network errors are retryable, 4xx are not. */
export async function runHttp(step: StepDef): Promise<StepOutcome> {
  const { method = 'POST', url, headers = {}, body } = step.config;
  if (!allowedHost(url)) throw new PermanentError(`Host not in HTTP_ALLOWLIST: ${url}`);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), step.timeoutMs ?? 10_000);
  try {
    const res = await fetch(url, {
      method, signal: ctrl.signal, redirect: 'manual',
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined || method === 'GET' ? undefined : JSON.stringify(body),
    });
    const text = (await res.text()).slice(0, 100_000);
    let data: any = text;
    try { data = JSON.parse(text); } catch { /* keep text */ }
    if (res.status >= 500 || res.status === 429) throw new Error(`HTTP ${res.status}`);
    if (res.status >= 400) throw new PermanentError(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    return { output: { status: res.status, body: data } };
  } catch (e: any) {
    if (e.name === 'AbortError') throw new Error(`Timed out after ${step.timeoutMs ?? 10_000} ms`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export { lookup };
