import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { RunContext, WorkflowDef } from '../engine/types';

@Entity('workflows')
export class Workflow {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column() name: string;
  @Column({ type: 'simple-json' }) definition: WorkflowDef;
  @Column({ default: true }) enabled: boolean;
  @Column({ type: 'varchar', nullable: true }) lastScheduledAt: string | null;
  @CreateDateColumn() createdAt: Date;
}

export type RunStatus = 'queued' | 'running' | 'waiting_approval' | 'succeeded' | 'failed' | 'cancelled';

@Entity('runs')
@Index(['workflowId', 'idempotencyKey'], { unique: true })
export class Run {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Index() @Column() workflowId: string;
  @Column({ type: 'varchar', nullable: true }) idempotencyKey: string | null;
  @Index() @Column({ type: 'varchar', default: 'queued' }) status: RunStatus;
  @Column({ type: 'varchar', nullable: true }) currentStepId: string | null;
  @Column({ type: 'simple-json' }) context: RunContext;
  @Column({ type: 'int', default: 0 }) stepsExecuted: number;
  @Column({ type: 'int', default: 0 }) tokens: number;
  @Column({ type: 'text', nullable: true }) error: string | null;
  @CreateDateColumn() createdAt: Date;
  @UpdateDateColumn() updatedAt: Date;
}

@Entity('step_logs')
export class StepLog {
  @PrimaryGeneratedColumn('increment') id: number;
  @Index() @Column() runId: string;
  @Column() stepId: string;
  @Column() type: string;
  @Column({ type: 'int' }) attempt: number;
  @Column() status: 'succeeded' | 'failed' | 'retrying' | 'paused';
  @Column({ type: 'simple-json', nullable: true }) input: unknown;
  @Column({ type: 'simple-json', nullable: true }) output: unknown;
  @Column({ type: 'text', nullable: true }) error: string | null;
  @Column({ type: 'int' }) latencyMs: number;
  @CreateDateColumn() at: Date;
}

export const ENTITIES = [Workflow, Run, StepLog];
