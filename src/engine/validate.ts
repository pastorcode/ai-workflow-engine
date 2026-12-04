import { WorkflowDef } from './types';

const TYPES = ['llm', 'http', 'condition', 'transform', 'approval'];

/** Static checks before a workflow is saved: unknown types, dangling edges, cycles. */
export function validateWorkflow(def: WorkflowDef): string[] {
  const errors: string[] = [];
  if (!def?.name) errors.push('name is required');
  if (!def?.trigger || !['webhook', 'schedule'].includes(def.trigger.type)) errors.push('trigger.type must be webhook or schedule');
  if (def?.trigger?.type === 'schedule' && !((def.trigger as any).everySeconds >= 10)) errors.push('schedule.everySeconds must be >= 10');
  if (!Array.isArray(def?.steps) || !def.steps.length) return [...errors, 'at least one step is required'];
  if (def.steps.length > 50) errors.push('max 50 steps');

  const ids = new Set<string>();
  for (const s of def.steps) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/.test(s.id ?? '')) errors.push(`invalid step id "${s.id}"`);
    if (ids.has(s.id)) errors.push(`duplicate step id "${s.id}"`);
    ids.add(s.id);
    if (!TYPES.includes(s.type)) errors.push(`step ${s.id}: unknown type ${s.type}`);
    if (s.retry && (s.retry.maxAttempts < 1 || s.retry.maxAttempts > 10)) errors.push(`step ${s.id}: retry.maxAttempts must be 1-10`);
  }
  const edges = (s: WorkflowDef['steps'][number]) => (s.type === 'condition' ? [s.config?.onTrue, s.config?.onFalse] : [s.next]).filter((x) => x !== undefined && x !== null);
  for (const s of def.steps) for (const e of edges(s)) if (!ids.has(e)) errors.push(`step ${s.id}: references unknown step "${e}"`);

  // Cycle check (DFS): loops are disallowed so every run terminates.
  const byId = new Map(def.steps.map((s) => [s.id, s]));
  const state = new Map<string, 1 | 2>();
  const dfs = (id: string): boolean => {
    if (state.get(id) === 1) return true;
    if (state.get(id) === 2) return false;
    state.set(id, 1);
    const s = byId.get(id);
    const cyc = !!s && edges(s).some((e) => dfs(e));
    state.set(id, 2);
    return cyc;
  };
  if (!errors.length && dfs(def.steps[0].id)) errors.push('workflow contains a cycle');
  return errors;
}
