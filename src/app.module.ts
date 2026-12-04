import { Controller, Get, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ENTITIES } from './workflows/entities';
import { ExecutorService } from './engine/executor.service';
import { LLM, createLlm } from './engine/llm';
import { WorkflowsController } from './workflows/workflows.controller';
import { SchedulerService } from './workflows/scheduler.service';
import { SandboxController } from './sandbox/sandbox.controller';

@Controller('health')
class HealthController {
  @Get() health() { return { status: 'ok', llm: process.env.LLM_PROVIDER ?? 'mock' }; }
}

const db = () =>
  process.env.DB_TYPE === 'postgres'
    ? { type: 'postgres' as const, url: process.env.DATABASE_URL }
    : { type: 'sqljs' as const, ...(process.env.DB_PATH && process.env.DB_PATH !== ':memory:' ? { location: process.env.DB_PATH, autoSave: true } : {}) };

@Module({
  imports: [TypeOrmModule.forRoot({ ...db(), entities: ENTITIES, synchronize: true }), TypeOrmModule.forFeature(ENTITIES)],
  controllers: [WorkflowsController, SandboxController, HealthController],
  providers: [ExecutorService, SchedulerService, { provide: LLM, useFactory: createLlm }],
})
export class AppModule {}
