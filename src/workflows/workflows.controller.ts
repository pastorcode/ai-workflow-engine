import { BadRequestException, Body, Controller, Get, Headers, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { Repository } from 'typeorm';
import { OperatorGuard } from '../common/auth';
import { ExecutorService } from '../engine/executor.service';
import { validateWorkflow } from '../engine/validate';
import { WorkflowDef } from '../engine/types';
import { Run, StepLog, Workflow } from './entities';

class DecisionDto {
  @IsBoolean() approved: boolean;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

@Controller()
@UseGuards(OperatorGuard)
export class WorkflowsController {
  constructor(
    private readonly executor: ExecutorService,
    @InjectRepository(Workflow) private readonly workflows: Repository<Workflow>,
    @InjectRepository(Run) private readonly runs: Repository<Run>,
    @InjectRepository(StepLog) private readonly logs: Repository<StepLog>,
  ) {}

  @Post('workflows')
  async create(@Body() def: WorkflowDef) {
    const errors = validateWorkflow(def);
    if (errors.length) throw new BadRequestException(errors);
    return this.workflows.save(this.workflows.create({ name: def.name, definition: def }));
  }

  @Get('workflows')
  list() {
    return this.workflows.find({ order: { createdAt: 'DESC' } });
  }

  /** Webhook trigger. Send Idempotency-Key to make retries safe. */
  @Post('workflows/:id/trigger')
  @HttpCode(202)
  async trigger(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, any>, @Headers('idempotency-key') key?: string) {
    const wf = await this.workflows.findOne({ where: { id } });
    if (!wf) throw new NotFoundException();
    const { run, deduplicated } = await this.executor.start(wf, { body, receivedAt: new Date().toISOString() }, key?.slice(0, 200));
    return { runId: run.id, status: run.status, deduplicated };
  }

  @Get('runs/:id')
  async run(@Param('id', ParseUUIDPipe) id: string) {
    const run = await this.runs.findOne({ where: { id } });
    if (!run) throw new NotFoundException();
    return { run, logs: await this.logs.find({ where: { runId: id }, order: { id: 'ASC' } }) };
  }

  @Get('runs')
  recent() {
    return this.runs.find({ order: { createdAt: 'DESC' }, take: 50 });
  }

  @Post('runs/:id/decision')
  decide(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DecisionDto, @Req() req: any) {
    return this.executor.decide(id, req.operator, dto.approved, dto.note);
  }

  @Get('metrics')
  async metrics() {
    const runs = await this.runs.find();
    const logs = await this.logs.find();
    const by = (s: string) => runs.filter((r) => r.status === s).length;
    const done = by('succeeded') + by('failed');
    return {
      runs: runs.length,
      byStatus: Object.fromEntries(['queued', 'running', 'waiting_approval', 'succeeded', 'failed', 'cancelled'].map((s) => [s, by(s)])),
      successRate: done ? Number((by('succeeded') / done).toFixed(2)) : null,
      retries: logs.filter((l) => l.status === 'retrying').length,
      avgStepLatencyMs: logs.length ? Math.round(logs.reduce((a, l) => a + l.latencyMs, 0) / logs.length) : 0,
      llmTokens: runs.reduce((a, r) => a + r.tokens, 0),
    };
  }
}
