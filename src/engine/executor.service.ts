import { ConflictException, Inject, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Run, StepLog, Workflow } from '../workflows/entities';
import { LLM, LlmClient } from './llm';
import { loadSecrets, render, scrub } from './template';
import { runCondition, runHttp, runLlm, runTransform } from './steps';
import { PermanentError, StepDef, StepOutcome } from './types';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Durable, step-by-step executor. State lives in the database after every
 * step, so a crash or restart resumes from the current step instead of
 * re-running side effects that already succeeded.
 */
@Injectable()
export class ExecutorService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ExecutorService.name);
  private readonly active = new Set<string>();
  private readonly waiting: string[] = [];
  private readonly concurrency = Number(process.env.RUN_CONCURRENCY ?? 4);
  private idleResolvers: (() => void)[] = [];

  constructor(
    @Inject(LLM) private readonly llm: LlmClient,
    @InjectRepository(Workflow) private readonly workflows: Repository<Workflow>,
    @InjectRepository(Run) private readonly runs: Repository<Run>,
    @InjectRepository(StepLog) private readonly logs: Repository<StepLog>,
  ) {}

  /** Crash recovery: anything left queued or mid-run is picked up again. */
  async onApplicationBootstrap() {
    const stuck = await this.runs.find({ where: { status: In(['queued', 'running']) } });
    for (const r of stuck) this.enqueue(r.id);
    if (stuck.length) this.logger.log(`Recovered ${stuck.length} run(s)`);
  }

  async start(workflow: Workflow, trigger: Record<string, any>, idempotencyKey?: string) {
    if (!workflow.enabled) throw new ConflictException('Workflow is disabled');
    if (idempotencyKey) {
      const existing = await this.runs.findOne({ where: { workflowId: workflow.id, idempotencyKey } });
      if (existing) return { run: existing, deduplicated: true };
    }
    const run = await this.runs.save(this.runs.create({
      workflowId: workflow.id, idempotencyKey: idempotencyKey ?? null,
      currentStepId: workflow.definition.steps[0].id, context: { trigger, steps: {} },
    }));
    this.enqueue(run.id);
    return { run, deduplicated: false };
  }

  enqueue(runId: string) {
    this.waiting.push(runId);
    this.pump();
  }

  /** Resolves when no runs are executing; used by tests, evals and graceful shutdown. */
  idle() {
    if (!this.active.size && !this.waiting.length) return Promise.resolve();
    return new Promise<void>((r) => this.idleResolvers.push(r));
  }

  private pump() {
    while (this.active.size < this.concurrency && this.waiting.length) {
      const id = this.waiting.shift()!;
      if (this.active.has(id)) continue;
      this.active.add(id);
      this.execute(id)
        .catch((e) => this.logger.error(`Run ${id}: ${e.message}`))
        .finally(() => {
          this.active.delete(id);
          this.pump();
          if (!this.active.size && !this.waiting.length) this.idleResolvers.splice(0).forEach((r) => r());
        });
    }
  }

  private async execute(runId: string) {
    const run = await this.runs.findOne({ where: { id: runId } });
    if (!run || !['queued', 'running'].includes(run.status)) return;
    const wf = await this.workflows.findOneOrFail({ where: { id: run.workflowId } });
    const steps = new Map(wf.definition.steps.map((s) => [s.id, s]));
    const secrets = loadSecrets();
    run.status = 'running';
    await this.runs.save(run);

    while (run.currentStepId) {
      if (run.stepsExecuted >= 100) return this.fail(run, 'Step budget exceeded');
      const step = steps.get(run.currentStepId);
      if (!step) return this.fail(run, `Unknown step ${run.currentStepId}`);

      const scope = { ...run.context, secrets };
      const rendered: StepDef = { ...step, config: step.type === 'condition' ? { ...render(step.config, scope), onTrue: step.config.onTrue, onFalse: step.config.onFalse } : render(step.config, scope) };
      let outcome: StepOutcome | null = null;
      const max = step.retry?.maxAttempts ?? (step.type === 'http' || step.type === 'llm' ? 3 : 1);

      for (let attempt = 1; attempt <= max && !outcome; attempt++) {
        const t0 = Date.now();
        try {
          outcome = await this.runStep(rendered);
          await this.log(run.id, step, attempt, outcome.pause ? 'paused' : 'succeeded', scrub(rendered.config, secrets), scrub(outcome.output, secrets), null, Date.now() - t0);
        } catch (e: any) {
          const permanent = e instanceof PermanentError;
          const last = permanent || attempt === max;
          await this.log(run.id, step, attempt, last ? 'failed' : 'retrying', scrub(rendered.config, secrets), null, scrub(e.message, secrets), Date.now() - t0);
          if (last) return this.fail(run, `${step.id}: ${scrub(e.message, secrets)}`);
          const base = (step.retry?.backoffMs ?? 500) * 2 ** (attempt - 1);
          await sleep(base + Math.floor(Math.random() * base * 0.2));
        }
      }

      run.stepsExecuted++;
      run.tokens += outcome!.tokens ?? 0;
      if (outcome!.pause) {
        Object.assign(run, { status: 'waiting_approval' });
        return this.runs.save(run);
      }
      run.context.steps[step.id] = { output: outcome!.output };
      run.currentStepId = outcome!.next !== undefined ? outcome!.next : step.next ?? null;
      await this.runs.save(run); // checkpoint after every step
    }
    run.status = 'succeeded';
    await this.runs.save(run);
  }

  private runStep(step: StepDef): Promise<StepOutcome> | StepOutcome {
    switch (step.type) {
      case 'llm': return runLlm(step, this.llm);
      case 'http': return runHttp(step);
      case 'condition': return runCondition(step);
      case 'transform': return runTransform(step);
      case 'approval': return { output: { message: step.config.message }, pause: true };
      default: throw new PermanentError(`Unknown step type ${(step as any).type}`);
    }
  }

  /** Human decision on a paused approval step. */
  async decide(runId: string, approver: string, approved: boolean, note?: string) {
    const run = await this.runs.findOne({ where: { id: runId } });
    if (!run) throw new NotFoundException();
    if (run.status !== 'waiting_approval') throw new ConflictException(`Run is ${run.status}`);
    const wf = await this.workflows.findOneOrFail({ where: { id: run.workflowId } });
    const step = wf.definition.steps.find((s) => s.id === run.currentStepId)!;
    run.context.steps[step.id] = { output: { approved, approver, note: note ?? null, at: new Date().toISOString() } };
    await this.log(run.id, step, 1, approved ? 'succeeded' : 'failed', null, run.context.steps[step.id].output, approved ? null : 'Rejected by approver', 0);
    if (!approved) {
      Object.assign(run, { status: 'cancelled', error: `Rejected by ${approver}` });
      return this.runs.save(run);
    }
    Object.assign(run, { status: 'queued', currentStepId: step.next ?? null });
    await this.runs.save(run);
    this.enqueue(run.id);
    return run;
  }

  private async fail(run: Run, error: string) {
    Object.assign(run, { status: 'failed', error });
    await this.runs.save(run);
  }

  private log(runId: string, step: StepDef, attempt: number, status: StepLog['status'], input: unknown, output: unknown, error: string | null, latencyMs: number) {
    return this.logs.save(this.logs.create({ runId, stepId: step.id, type: step.type, attempt, status, input, output, error, latencyMs }));
  }
}
