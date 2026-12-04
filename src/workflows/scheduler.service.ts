import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ExecutorService } from '../engine/executor.service';
import { Workflow } from './entities';

/**
 * Interval scheduler. The idempotency key is the schedule slot, so two
 * instances (or a restart) cannot start the same slot twice.
 */
@Injectable()
export class SchedulerService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private readonly logger = new Logger(SchedulerService.name);
  constructor(private readonly executor: ExecutorService, @InjectRepository(Workflow) private readonly workflows: Repository<Workflow>) {}

  onModuleInit() {
    if (process.env.SCHEDULER !== 'off') this.timer = setInterval(() => this.tick().catch((e) => this.logger.error(e.message)), 5000);
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async tick(now = Date.now()) {
    for (const wf of await this.workflows.find({ where: { enabled: true } })) {
      const t = wf.definition.trigger;
      if (t.type !== 'schedule') continue;
      const slot = Math.floor(now / (t.everySeconds * 1000));
      const key = `schedule:${slot}`;
      if (wf.lastScheduledAt === key) continue;
      await this.executor.start(wf, { scheduledAt: new Date(slot * t.everySeconds * 1000).toISOString() }, key);
      wf.lastScheduledAt = key;
      await this.workflows.save(wf);
    }
  }
}
