# Fastify Service — Endpoints & Deployment

## Overview

The Fastify service is the core orchestrator. It exposes two endpoints (`/ask` and `/feedback`), runs the 3-agent pipeline, and manages the database connection. Deployed on Railway via Docker.

## Endpoints

### POST /ask

The main endpoint. Receives a question from Make.com, runs the full agent pipeline, saves the Q&A log, and returns the answer.

**Authentication**: Validate `X-API-Key` header against `API_SECRET_KEY` env var. Return 401 if missing or wrong.

**Request body**:
```json
{
  "question": "What billing plan is Acme Corp on and when does it renew?",
  "user_id": "U12345",
  "user_name": "jane.doe",
  "channel_id": "C67890",
  "thread_ts": "1234567890.123456"
}
```

All fields are strings. `thread_ts` is optional (null if question is not in a thread).

**Pipeline execution** (inside the route handler):

```typescript
app.post('/ask', async (request, reply) => {
  const body = askRequestSchema.parse(request.body);

  // 1. Router Agent — decide what to fetch
  const plan = await routerAgent.plan(body.question);
  // plan = { sources: ["hubspot", "bigquery"], queries: {...} }

  // 2. Parallel data fetching — execute only the sources in the plan
  const fetchTasks: Promise<FetchResult>[] = [];
  if (plan.sources.includes('hubspot')) {
    fetchTasks.push(hubspotFetcher.fetch(plan.queries.hubspot!));
  }
  if (plan.sources.includes('zendesk')) {
    fetchTasks.push(zendeskFetcher.fetch(plan.queries.zendesk!));
  }
  if (plan.sources.includes('bigquery')) {
    fetchTasks.push(bigqueryFetcher.fetch(plan.queries.bigquery!));
  }
  if (plan.sources.includes('docs')) {
    fetchTasks.push(docsRag.search(plan.queries.docs!));
  }

  const fetchedData = await Promise.allSettled(fetchTasks);
  // Handle any rejections — log them, include error note in data passed to synthesis

  // 3. Synthesis Agent — compose answer
  const rawAnswer = await synthesisAgent.synthesize({
    question: body.question,
    plan,
    data: fetchedData,
  });

  // 4. Verification Agent — validate (does NOT receive the question)
  const verified = await verificationAgent.verify({
    proposedAnswer: rawAnswer.answer,
    rawData: fetchedData,
  });

  // 5. Save to database
  const qaLog = await saveQaLog({
    question: body.question,
    answer: verified.final_answer,
    rawAnswer: rawAnswer.answer,
    plan: plan,
    fetchedDataSummary: summarizeData(fetchedData),
    sourcesUsed: plan.sources,
    confidence: verified.confidence,
    verificationNotes: verified.notes,
    userId: body.user_id,
    userName: body.user_name,
    channelId: body.channel_id,
    threadTs: body.thread_ts,
  });

  // 6. Return response
  return {
    answer: verified.final_answer,
    confidence: verified.confidence,
    sources_used: plan.sources,
    qa_log_id: qaLog.id,
    verification_notes: verified.notes,
  };
});
```

**Response body**:
```json
{
  "answer": "Acme Corp is on the Enterprise plan, billed annually. Their current billing period renews on March 15, 2026. Monthly usage is $4,200.",
  "confidence": "high",
  "sources_used": ["hubspot", "bigquery"],
  "qa_log_id": "a1b2c3d4-e5f6-...",
  "verification_notes": "All claims verified. Plan name confirmed in HubSpot deal properties. Billing amount and renewal date confirmed in BigQuery Stripe data."
}
```

**Error handling**: If the pipeline fails at any stage, return a structured error. Do NOT let unhandled exceptions reach Make.com as raw 500s — catch and return:
```json
{
  "answer": "I wasn't able to fully answer this question. [specific reason: e.g., HubSpot API returned a timeout, BigQuery query failed].",
  "confidence": "error",
  "sources_used": [],
  "qa_log_id": "uuid-still-saved",
  "verification_notes": "Pipeline failed at data fetching stage."
}
```
Always save the Q&A log even on failure — this is valuable debugging data.

**Timeout**: Set a 55-second total timeout on the pipeline. Make.com HTTP modules typically have a 60-second timeout; we want to return before that. If a single data fetcher exceeds 15 seconds, cancel it and proceed with whatever data was retrieved.

### POST /feedback

Receives user feedback from Slack interactive actions via Make.com.

**Request body**:
```json
{
  "qa_log_id": "a1b2c3d4-e5f6-...",
  "user_id": "U12345",
  "rating": "helpful",
  "comment": "This was exactly what I needed, thanks!"
}
```

- `rating`: enum, one of `"helpful"`, `"not_helpful"`, `"partially_helpful"`
- `comment`: optional string, may be null or empty

**Response**:
```json
{
  "status": "saved",
  "feedback_id": "f1g2h3i4-..."
}
```

### GET /health

Simple health check for Railway. Returns `{"status": "ok", "index_loaded": true}`. Check that FAISS index is loaded in memory and DB connection is alive.

## Application Lifecycle

### Startup (Fastify hooks)

```typescript
import Fastify from 'fastify';
import Anthropic from '@anthropic-ai/sdk';
import { initDb, closeDb } from './db/client.js';
import { docsRag } from './fetchers/docs-rag.js';
import { getConfig } from './config.js';

const app = Fastify({ logger: true });

app.addHook('onReady', async () => {
  // 1. Initialize DB connection pool
  await initDb();

  // 2. Run migrations (drizzle-kit push or migrate on startup)
  await runMigrations();

  // 3. Load FAISS index into memory
  docsRag.loadIndex();

  // 4. Initialize Anthropic client
  app.decorate('anthropic', new Anthropic());
});

app.addHook('onClose', async () => {
  await closeDb();
});

await app.listen({ port: Number(process.env.PORT) || 8000, host: '0.0.0.0' });
```

### Config (Zod validated)

```typescript
import { z } from 'zod';

const configSchema = z.object({
  ANTHROPIC_API_KEY: z.string(),
  OPENAI_API_KEY: z.string(),
  HUBSPOT_ACCESS_TOKEN: z.string(),
  ZENDESK_SUBDOMAIN: z.string(),
  ZENDESK_EMAIL: z.string(),
  ZENDESK_API_TOKEN: z.string(),
  BIGQUERY_PROJECT_ID: z.string(),
  DATABASE_URL: z.string(),
  API_SECRET_KEY: z.string(),
  DOCS_REPO_PATH: z.string().default('/app/docs'),
  FAISS_INDEX_PATH: z.string().default('/app/data/faiss_index.bin'),
  CHUNKS_METADATA_PATH: z.string().default('/app/data/chunks_metadata.json'),
  FETCHER_TIMEOUT_MS: z.coerce.number().default(15000),
  PIPELINE_TIMEOUT_MS: z.coerce.number().default(55000),
});

export type Config = z.infer<typeof configSchema>;

let config: Config;

export function getConfig(): Config {
  if (!config) {
    config = configSchema.parse(process.env);
  }
  return config;
}
```

## Deployment — Railway

### Dockerfile

```dockerfile
FROM node:22-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential git && \
    rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# Build TypeScript
RUN npm run build

# Clone or copy docs repo (or use git submodule)
# RUN git clone https://github.com/yourorg/automation-docs.git /app/docs

# Build FAISS index at build time
RUN node dist/indexer/build-index.js

EXPOSE 8000

CMD ["node", "dist/index.js"]
```

### railway.toml

```toml
[build]
builder = "dockerfile"

[deploy]
healthcheckPath = "/health"
healthcheckTimeout = 30
restartPolicyType = "on_failure"
restartPolicyMaxRetries = 3
```

### package.json (dependencies)

```json
{
  "type": "module",
  "scripts": {
    "build": "tsc",
    "start": "node dist/index.js",
    "dev": "tsx watch src/index.ts",
    "test": "vitest",
    "build-index": "tsx src/indexer/build-index.ts"
  },
  "dependencies": {
    "fastify": "^5.0",
    "@anthropic-ai/sdk": "^0.40",
    "openai": "^4.70",
    "faiss-node": "^0.6",
    "drizzle-orm": "^0.35",
    "pg": "^8.13",
    "@google-cloud/bigquery": "^7.9",
    "zod": "^3.23",
    "dotenv": "^16.4"
  },
  "devDependencies": {
    "typescript": "^5.6",
    "tsx": "^4.19",
    "vitest": "^2.1",
    "@types/pg": "^8.11",
    "drizzle-kit": "^0.30"
  }
}
```

### tsconfig.json

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "outDir": "dist",
    "rootDir": "src",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "declaration": true
  },
  "include": ["src"],
  "exclude": ["node_modules", "dist", "tests"]
}
```

## Logging

Fastify uses pino by default, which outputs structured JSON. Log every stage of the pipeline with timing:

```
{"level":"info","stage":"router","duration_ms":1200,"sources":["hubspot","bigquery"]}
{"level":"info","stage":"fetch_hubspot","duration_ms":450,"records":3}
{"level":"info","stage":"fetch_bigquery","duration_ms":800,"rows":12}
{"level":"info","stage":"synthesis","duration_ms":2100,"answer_length":340}
{"level":"info","stage":"verification","duration_ms":1800,"confidence":"high"}
{"level":"info","stage":"total","duration_ms":6350,"qa_log_id":"uuid"}
```

This makes debugging slow responses easy and helps identify which fetchers are bottlenecks.
