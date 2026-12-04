export type StepType = 'llm' | 'http' | 'condition' | 'transform' | 'approval';

export interface RetryPolicy {
  maxAttempts: number; // including the first try
  backoffMs: number; // doubled on each retry, with jitter
}

export interface StepDef {
  id: string;
  type: StepType;
  config: Record<string, any>;
  next?: string | null;
  retry?: RetryPolicy;
  timeoutMs?: number;
}

export interface WorkflowDef {
  name: string;
  description?: string;
  trigger: { type: 'webhook' } | { type: 'schedule'; everySeconds: number };
  steps: StepDef[];
}

export interface RunContext {
  trigger: Record<string, any>;
  steps: Record<string, { output: any }>;
}

/** Result of executing one step: output plus where to go next. */
export interface StepOutcome {
  output: any;
  next?: string | null; // overrides StepDef.next (condition branches)
  pause?: boolean; // approval steps
  tokens?: number;
}

/** Errors that should not be retried (bad config, 4xx, validation). */
export class PermanentError extends Error {}
