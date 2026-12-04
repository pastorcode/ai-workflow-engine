import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { readFileSync } from 'fs';
import { join } from 'path';

process.env.DB_TYPE = 'sqlite';
process.env.DB_PATH = ':memory:';
process.env.LLM_PROVIDER = 'mock';
process.env.OPERATOR_API_KEY = 'test-key';
process.env.SCHEDULER = 'off';
process.env.HTTP_ALLOWLIST = '127.0.0.1';
process.env.WF_SECRET_CHAT_TOKEN = 'super-secret-token';

describe('Workflow engine (e2e)', () => {
  let app: INestApplication;
  let base: string;
  let executor: any;
  const api = (m: 'get' | 'post', p: string) => request(app.getHttpServer())[m](p).set('x-api-key', 'test-key').set('x-operator-id', 'ops.lead');
  const example = (f: string) => JSON.parse(readFileSync(join(__dirname, '..', 'examples', f), 'utf8').replace(/http:\/\/localhost:3000/g, base));
  const settle = async (runId: string) => { await executor.idle(); return (await api('get', `/runs/${runId}`).expect(200)).body; };

  beforeAll(async () => {
    const { AppModule } = await import('../src/app.module');
    const { ExecutorService } = await import('../src/engine/executor.service');
    app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
    executor = app.get(ExecutorService);
  });
  afterAll(() => app.close());

  it('rejects invalid workflows (dangling edge, cycle)', async () => {
    const res = await api('post', '/workflows').send({ name: 'bad', trigger: { type: 'webhook' }, steps: [{ id: 'a', type: 'transform', config: {}, next: 'b' }, { id: 'b', type: 'transform', config: {}, next: 'a' }] }).expect(400);
    expect(JSON.stringify(res.body)).toMatch(/cycle/);
    await api('post', '/workflows').send({ name: 'bad', trigger: { type: 'webhook' }, steps: [{ id: 'a', type: 'transform', config: {}, next: 'zzz' }] }).expect(400);
  });

  it('routes fraud to the fraud desk and masks secrets in logs', async () => {
    const wf = (await api('post', '/workflows').send(example('support-triage.json')).expect(201)).body;
    const { runId } = (await api('post', `/workflows/${wf.id}/trigger`).send({ from: 'ada@example.com', subject: 'Help', text: 'My account was hacked and someone made unauthorized transfers' }).expect(202)).body;
    const { run, logs } = await settle(runId);
    expect(run.status).toBe('succeeded');
    expect(run.context.steps.classify.output.category).toBe('fraud');
    expect(logs.map((l: any) => l.stepId)).toEqual(['classify', 'is_fraud', 'page_fraud_desk']);
    expect(JSON.stringify(logs)).not.toContain('super-secret-token');
    const inbox = (await request(app.getHttpServer()).get('/sandbox/inbox/fraud-desk').expect(200)).body;
    expect(inbox.at(-1).text).toMatch(/Possible fraud from ada@example.com/);
  });

  it('routes billing to a ticket and dedupes by Idempotency-Key', async () => {
    const wf = (await api('post', '/workflows').send(example('support-triage.json')).expect(201)).body;
    const send = () => api('post', `/workflows/${wf.id}/trigger`).set('idempotency-key', 'msg-42').send({ from: 'b@example.com', subject: 'Charged twice', text: 'I was charged twice for my invoice, please refund' }).expect(202);
    const first = (await send()).body;
    const second = (await send()).body;
    expect(second).toMatchObject({ runId: first.runId, deduplicated: true });
    const { run } = await settle(first.runId);
    expect(run.context.steps.create_ticket.output.body.ok).toBe(true);
    const tickets = (await request(app.getHttpServer()).get('/sandbox/inbox/tickets')).body;
    expect(tickets.filter((t: any) => t.from === 'b@example.com')).toHaveLength(1);
    expect(tickets.at(-1).queue).toBe('billing');
  });

  it('pauses for approval, then retries a flaky API until it succeeds', async () => {
    const wf = (await api('post', '/workflows').send(example('refund-with-approval.json')).expect(201)).body;
    const { runId } = (await api('post', `/workflows/${wf.id}/trigger`).send({ reference: 'RF-1', amount: 75000, customer: 'Tunde' }).expect(202)).body;
    let { run } = await settle(runId);
    expect(run.status).toBe('waiting_approval');
    await api('post', `/runs/${runId}/decision`).send({ approved: true, note: 'Verified with customer' }).expect(201);
    const done = await settle(runId);
    expect(done.run.status).toBe('succeeded');
    expect(done.run.context.steps.approve.output).toMatchObject({ approved: true, approver: 'ops.lead' });
    const payout = done.logs.filter((l: any) => l.stepId === 'payout');
    expect(payout.map((l: any) => l.status)).toEqual(['retrying', 'retrying', 'succeeded']);
  });

  it('skips approval below the threshold and cancels on rejection', async () => {
    const wf = (await api('post', '/workflows').send(example('refund-with-approval.json')).expect(201)).body;
    const small = (await api('post', `/workflows/${wf.id}/trigger`).send({ reference: 'RF-2', amount: 1000, customer: 'Ada' })).body;
    expect((await settle(small.runId)).run.status).toBe('succeeded');
    const big = (await api('post', `/workflows/${wf.id}/trigger`).send({ reference: 'RF-3', amount: 90000, customer: 'Ada' })).body;
    await settle(big.runId);
    await api('post', `/runs/${big.runId}/decision`).send({ approved: false }).expect(201);
    const r = await settle(big.runId);
    expect(r.run.status).toBe('cancelled');
    expect(r.logs.some((l: any) => l.stepId === 'payout')).toBe(false);
  });

  it('blocks HTTP calls to hosts outside the allowlist (SSRF)', async () => {
    const wf = (await api('post', '/workflows').send({ name: 'ssrf', trigger: { type: 'webhook' }, steps: [{ id: 'grab', type: 'http', config: { method: 'GET', url: 'http://169.254.169.254/latest/meta-data/' } }] }).expect(201)).body;
    const { runId } = (await api('post', `/workflows/${wf.id}/trigger`).send({})).body;
    const { run, logs } = await settle(runId);
    expect(run.status).toBe('failed');
    expect(logs).toHaveLength(1); // permanent error: no retries
    expect(run.error).toMatch(/allowlist/i);
  });

  it('fails after exhausting retries', async () => {
    const wf = (await api('post', '/workflows').send({ name: 'down', trigger: { type: 'webhook' }, steps: [{ id: 'call', type: 'http', config: { url: `${base}/sandbox/flaky/always-down/99`, body: {} }, retry: { maxAttempts: 3, backoffMs: 10 } }] }).expect(201)).body;
    const { runId } = (await api('post', `/workflows/${wf.id}/trigger`).send({})).body;
    const { run, logs } = await settle(runId);
    expect(run.status).toBe('failed');
    expect(logs.map((l: any) => l.status)).toEqual(['retrying', 'retrying', 'failed']);
  });

  it('reports metrics', async () => {
    const m = (await api('get', '/metrics').expect(200)).body;
    expect(m.retries).toBeGreaterThan(0);
    expect(m.byStatus.succeeded).toBeGreaterThan(0);
  });
});
