# AI Workflow Engine

A small, production-minded engine for **event-driven automations that mix LLM steps with real integrations**. Workflows are JSON graphs of steps: `llm`, `http`, `condition`, `transform` and human `approval`. They're triggered by webhooks or schedules, and executed durably with retries, idempotency and full run logs.

Think of a self-hosted core of n8n or Zapier, built for teams that need AI in the loop *and* the controls a regulated business expects.

Built with NestJS and TypeScript, using Claude structured outputs. It runs fully offline with a deterministic mock LLM, so the tests and evals run in CI without an API key.

## What it shows

- **Structured LLM steps.** Each step declares a JSON schema, and the model must answer through a forced tool call. Enum outputs are validated before they can steer a branch.
- **Durable execution.** State is checkpointed after every step. On restart, queued or running runs resume from the current step, so finished side effects aren't repeated.
- **Retries done right.** Per-step `maxAttempts` with exponential backoff and jitter. 5xx, 429, timeouts and network errors are retried; 4xx and config errors fail fast.
- **Idempotency.** An `Idempotency-Key` header on triggers, and schedule slots used as keys, so webhook retries or two instances never double-run.
- **Human-in-the-loop.** `approval` steps pause the run until a named operator approves (it continues) or rejects (it's cancelled).
- **Security.** An HTTP allowlist blocks SSRF (e.g. cloud metadata at `169.254.169.254`), templating can't reach object prototypes, and `{{secrets.X}}` values are masked as `***` in every log.
- **Static validation.** Unknown step types, dangling edges and cycles are rejected when the workflow is saved, so every run terminates.
- **Observability.** Per-step logs (input, output, attempt, latency, error), run status, success rate, retry count and LLM tokens.

## Architecture

```mermaid
flowchart LR
  WH[Webhook trigger<br/>Idempotency-Key] --> EX
  SC[Scheduler<br/>slot = idempotency key] --> EX
  EX[Executor<br/>queue + concurrency] --> ST{Step}
  ST -->|llm| L[Claude<br/>forced JSON schema]
  ST -->|http| H[Allowlisted HTTP<br/>timeout · retry · backoff]
  ST -->|condition| C[Declarative compare<br/>no eval]
  ST -->|approval| AP[Pause → operator decision]
  EX -->|checkpoint each step| DB[(Runs + step logs)]
```

## Example: support triage

[`examples/support-triage.json`](examples/support-triage.json) classifies an inbound message with an LLM (`fraud | billing | technical | account | other`, plus urgency and a summary). Fraud pages the fraud desk; everything else becomes a ticket in the right queue.

```json
{ "id": "is_fraud", "type": "condition",
  "config": { "left": "{{steps.classify.output.category}}", "op": "eq", "right": "fraud",
              "onTrue": "page_fraud_desk", "onFalse": "create_ticket" } }
```

[`examples/refund-with-approval.json`](examples/refund-with-approval.json) sends refunds above NGN 50,000 to a human approver, then calls a deliberately flaky payout API that fails twice before succeeding, to show retries.

Both examples call a built-in `/sandbox` that stands in for external systems, so they run with no accounts.

## Evals

`npm run eval` scores the triage `classify` step on 12 labelled messages:

- category accuracy
- **fraud recall**, the costly miss
- urgency accuracy
- schema validity

Results: [`evals/results.md`](evals/results.md). The default mock is a keyword baseline. `LLM_PROVIDER=anthropic npm run eval` measures Claude on the same prompt and cases. CI fails if fraud recall or schema validity drops.

## Run it

```bash
npm install
cp .env.example .env
npm run start:dev           # http://localhost:3000
./scripts/demo.sh           # registers both examples, triggers runs, approves a refund
npm test && npm run eval
```

With Postgres: `docker compose up --build`.

## API

All endpoints except `/sandbox` and `/health` require `x-api-key`. The approver's identity comes from `x-operator-id`.

| Method | Path | Purpose |
|---|---|---|
| POST | `/workflows` | Validate and save a workflow definition |
| POST | `/workflows/:id/trigger` | Start a run (send `Idempotency-Key` for safe retries) |
| GET | `/runs`, `/runs/:id` | Run state, context and per-step logs |
| POST | `/runs/:id/decision` | `{ approved, note }` for a paused approval step |
| GET | `/metrics` | Status counts, success rate, retries, latency, tokens |

## Step reference

| Type | Config | Notes |
|---|---|---|
| `llm` | `prompt`, `schema.properties`, optional `system` | Output validated against enums |
| `http` | `method`, `url`, `headers`, `body` | Allowlisted hosts, 10 s default timeout, 3 attempts by default |
| `condition` | `left`, `op` (`eq neq gt gte lt lte contains in exists`), `right`, `onTrue`, `onFalse` | |
| `transform` | `output` (templated object) | Reshape data between steps |
| `approval` | `message` | Pauses until `/runs/:id/decision` |

## Production gaps (deliberate, for scope)

- The in-process queue is replaceable by BullMQ or SQS for multi-instance deploys. Runs are already durable in the database.
- Shared-key auth stands in for SSO with roles; approvals should check a permission.
- There are no parallel branches or loops yet. Cycles are rejected on purpose.
- `synchronize: true` stands in for migrations.

## License

MIT
