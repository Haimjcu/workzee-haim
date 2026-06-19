# ARCHITECTURE.md — Workzee Data Q&A Agent

> **Load this file at the start of every Claude Code session.** It describes the full system so changes can be made quickly, correctly, and without breaking things.

---

## 1. Project Purpose

Workzee is a **Slack-based Q&A system** for Workiz employees. Team members ask natural-language questions about customers, revenue, support tickets, and internal automations in a Slack channel. The system orchestrates a pipeline of three AI agents to route the question to the right data sources, synthesize an answer from retrieved data, and verify the answer against the raw data before responding — all within ~10 seconds.

The audience is **non-technical internal users** (CSMs, PMs, execs) who need fast access to cross-system data without writing SQL or navigating CRM UIs. Make.com bridges Slack ↔ the service; all intelligence runs in TypeScript on Railway.

---

## 2. Functionality

### 2.1 High-Level Overview

- **Question answering** — three-agent LLM pipeline (Route → Fetch → Synthesize → Verify) answers data questions in Slack
- **Multi-source data fetching** — parallel retrieval from HubSpot CRM, Zendesk support, BigQuery analytics, and internal docs
- **Documentation RAG** — FAISS-based vector search over 1,273+ internal automation docs (HubSpot workflows, Make scenarios, n8n flows)
- **Answer verification** — a separate AI agent fact-checks every answer against raw data before it's sent to the user
- **Feedback collection** — users rate answers as helpful / partially helpful / not helpful; feedback is stored alongside Q&A logs
- **Audit logging** — every question, plan, fetched data summary, answer, confidence level, and timing is persisted in PostgreSQL

```
┌──────────┐     ┌──────────┐     ┌───────────────────────────────────────────────────┐
│  Slack   │────▶│ Make.com │────▶│  Railway Service (Fastify)                        │
│  User    │     │ Scenario │     │                                                   │
└──────────┘     └──────────┘     │  POST /ask                                        │
                      ▲           │   ┌──────────┐                                    │
                      │           │   │  Router   │─── Claude Opus 4.6 ──▶ RoutePlan  │
                      │           │   │  Agent    │                                    │
                      │           │   └────┬─────┘                                    │
                      │           │        │  Parallel fetch                           │
                      │           │   ┌────┴────────────────────────────┐              │
                      │           │   │ HubSpot │ Zendesk │ BQ │ FAISS │              │
                      │           │   └────┬────────────────────────────┘              │
                      │           │        │                                           │
                      │           │   ┌────▼──────┐                                   │
                      │           │   │ Synthesis  │─── Claude Opus 4.6 ──▶ Answer    │
                      │           │   │ Agent      │                                   │
                      │           │   └────┬──────┘                                   │
                      │           │        │                                           │
                      │           │   ┌────▼──────────┐                               │
                      │           │   │ Verification   │─── Claude Opus 4.6           │
                      │           │   │ Agent          │──▶ Verified Answer            │
                      │           │   └────┬──────────┘                               │
                      │           │        │                                           │
                      │           │   ┌────▼────┐                                     │
                      │           │   │ Save to  │──▶ PostgreSQL (qa_logs)             │
                      │           │   │ DB       │                                     │
                      │           │   └─────────┘                                     │
                      │           │                                                   │
                      └───────────│◀── JSON response ◀────────────────────────────────│
                   (Slack reply)  └───────────────────────────────────────────────────┘
```

### 2.2 Feature Deep-Dives

#### 2.2.1 Question Answering Pipeline (`POST /ask`)

**Purpose**: Accept a natural-language question and return a verified, source-cited answer.

**How it works**:
1. **Request arrives** — Make.com sends `POST /ask` with `question`, `user_id`, and optional Slack metadata. Validated by Zod (`askRequestSchema` in `src/index.ts:16-22`). Slack formatting (mailto links, URLs) is cleaned via `cleanSlackFormatting()` (`src/index.ts:62-67`).
2. **HubSpot URL pre-parsing** — Before routing, `extractHubSpotUrls()` (`src/utils/hubspot-url.ts`) scans the question for HubSpot URLs (e.g., `app.hubspot.com/contacts/.../record/0-1/551`). If found, the object type and record ID are parsed deterministically and appended as a `[PARSED_HUBSPOT_URL]` tag so the router can use them directly. Supports both legacy (`/{objectType}/{recordId}`) and generic record (`/record/{objectTypeId}/{recordId}`) URL formats. Also extracts engagement query params (`?engagement=ID&type=MEETING`) and appends a `[PARSED_HUBSPOT_ENGAGEMENT]` tag. Parsed engagement IDs are injected into the HubSpot query's `engagement_ids` field after routing, ensuring the fetcher retrieves them directly by ID.
3. **Router Agent** — `src/agents/router-agent.ts:plan()` sends the question (with any parsed URL context) to Claude Opus 4.6 with the compact decision-table prompt from `src/prompts/router-rules.md` (~1.5K tokens). The LLM returns a `RoutePlan` (validated by `routePlanSchema` in `src/agents/router-schemas.ts`) specifying which sources to query, the exact queries to run, and `process_hints` (topic keys like `"mql"` that trigger loading of process-specific context in synthesis). Docs source is always included.
4. **Parallel data fetching** — `src/index.ts:82-120` dispatches fetchers in parallel via `Promise.allSettled()`, each wrapped in `withTimeout()` (default 15s per fetcher). Failed fetchers produce error `FetchResult` objects instead of crashing the pipeline.
5. **Synthesis Agent** — `src/agents/synthesis-agent.ts:synthesize()` receives the question, route plan, and all fetched data. The system prompt is dynamically composed by `buildSynthesisPrompt()`: it always loads `synthesis/base.md`, then appends source-specific rules (e.g., `synthesis/hubspot-rules.md`) wrapped in XML tags based on which sources the router selected, plus any process files (e.g., `processes/process_mql.md`) triggered by `process_hints`. Sends to Claude Opus 4.6. Returns a structured answer with source citations. Source data is truncated at 5,000 chars per source.
6. **Verification Agent** — `src/agents/verification-agent.ts:verify()` receives the proposed answer + raw data **but NOT the original question** (intentional — prevents confirmation bias). Uses `src/prompts/verification-rules.md` which includes cross-system consistency checks (identity mismatches, status conflicts, stale data) and numerical precision rules. Returns `final_answer`, `confidence` (high/medium/low), `modifications`, and `flags`. If verification itself fails, the unverified answer is returned with `verification_failed` flag.
7. **Persist & respond** — Full pipeline state is saved to `qa_logs` table via `saveQaLog()` (`src/db/queries.ts:10-13`). Response includes answer, confidence, sources, qa_log_id, and verification notes.
8. **Error path** — If any pipeline step throws, an error answer is saved to `qa_logs` with `confidence: 'error'` and a 500 response is returned (`src/index.ts:191-226`).

**Files involved**: `src/index.ts` (orchestration), `src/agents/*.ts` (LLM calls), `src/fetchers/*.ts` (data retrieval), `src/utils/*.ts` (HubSpot URL parsing, owner ID resolution), `src/prompts/` (modular system prompts — see directory structure in 3.1), `src/db/queries.ts` (persistence).

**How it fits**: This is the core feature. Depends on all fetchers, all agents, and the database layer.

**External integrations**: Claude API (Anthropic), HubSpot CRM API, Zendesk API, Google BigQuery, Google Vertex AI (for docs embedding at query time).

#### 2.2.2 Multi-Source Data Fetching

**Purpose**: Retrieve relevant data from 4 heterogeneous sources based on the Router Agent's plan.

**HubSpot Fetcher** (`src/fetchers/hubspot.ts`):
- Searches CRM objects (contacts, companies, deals, tickets, leads) by name/email/ID
- Fetches ALL properties with property history for the primary record
- Fetches associated records (e.g., a company's deals, tickets, meetings) via HubSpot Associations v4 API
- Batch-reads associated record properties
- Fetches specific engagements (meetings, calls, etc.) directly by ID when `engagement_ids` is provided in the query — returns full properties with history
- Resolves HubSpot owner IDs to human-readable names via a static lookup table (`src/utils/hubspot-owners.ts`) — applies to all owner-type properties on primary and associated records
- API: `https://api.hubapi.com/crm/v3/...` and `/crm/v4/...`

**Zendesk Fetcher** (`src/fetchers/zendesk.ts`):
- Searches tickets, users, or organizations via Zendesk Search API
- For ticket searches: enriches first 5 results with full comment threads
- Auth: Basic auth with email/token
- API: `https://{subdomain}.zendesk.com/api/v2/...`

**BigQuery Fetcher** (`src/fetchers/bigquery.ts`):
- Queries 3 analytics tables in the `genial-runway-125805.analytics` dataset
- Builds parameterized SQL from the Router's query spec
- Table validation whitelist prevents arbitrary table access
- Column validation via regex (`/^[a-z_][a-z0-9_]*$/i`)
- Search-column mapping per table determines which columns to LIKE-search
- Auto-applies `month = MAX(month)` filter for `general_customer_360`
- Row limits: 200 for `gtm_leads_journey`, 100 for others

**Docs RAG Fetcher** (`src/fetchers/docs-rag.ts`):
- FAISS-based vector similarity search over chunked markdown documentation
- Embeds query via Google Vertex AI `text-embedding-004` model
- Returns top 5 matching chunks (from 8 candidates, optionally filtered by platform)
- Index loaded into memory at startup from `data/faiss_index.bin` + `data/chunks_metadata.json`

**How it fits**: Fetchers are called by the main pipeline in `src/index.ts`. They implement a common `FetchResult` interface (`src/fetchers/types.ts`).

#### 2.2.3 Documentation RAG (FAISS Indexing)

**Purpose**: Enable semantic search over 1,273+ internal automation docs describing HubSpot workflows, Make scenarios, and n8n flows.

**How it works**:
1. **Build-time** (`src/indexer/build-index.ts`): Walk `md_files/` directory, chunk each `.md` file via `src/indexer/chunker.ts`, batch-embed chunks using Vertex AI `text-embedding-004`, build a FAISS `IndexFlatL2` index, save to `data/faiss_index.bin` + `data/chunks_metadata.json`.
2. **Chunking strategy** (`src/indexer/chunker.ts`): Files < 4K chars → single chunk. Medium files (4K-10K) → 4 semantic groups (identity, data-flow, logic, dependencies). Large files → sub-split groups at 4K char boundaries. Chunks < 200 chars are merged with neighbors. Each chunk carries metadata: platform, category, objectType, status, section, docTitle.
3. **Runtime** (`src/fetchers/docs-rag.ts`): Loaded at startup. Query is embedded via Vertex AI, FAISS returns 8 nearest neighbors, optionally filtered by platform, top 5 returned.

**Files involved**: `src/indexer/build-index.ts`, `src/indexer/chunker.ts`, `src/fetchers/docs-rag.ts`.

**External integrations**: Google Vertex AI Embeddings API (`text-embedding-004`).

**Document corpus**:
| Directory | Platform | File Count |
|---|---|---|
| `md_files/hubspot/` | HubSpot workflows | ~1,081 |
| `md_files/make/` | Make.com scenarios | ~171 |
| `md_files/railway-n8n6/` | n8n flows | ~21 |
| `md_files/MQL_Process_Diagnostic_Guide.md` | Cross-platform | 1 |

#### 2.2.4 Feedback Collection

**Purpose**: Let users rate answer quality; stored alongside Q&A logs for analytics and model improvement.

**How it works**:
1. `POST /feedback` — Creates or updates a feedback record. Upserts on `(qa_log_id, user_id)` unique constraint (`src/db/queries.ts:16-36`). Input validated by `feedbackRequestSchema` (`src/index.ts:24-29`).
2. `PATCH /feedback/:id` — Updates the comment on an existing feedback record (`src/db/queries.ts:38-46`). Input validated by `feedbackCommentSchema` (`src/index.ts:31-33`).
3. **Slack integration**: Make.com scenario 2 watches for button clicks on feedback buttons embedded in bot replies, maps `action_id` to rating, and calls `POST /feedback`.

**How it fits**: Depends on `qa_logs` table (foreign key). Independent of the Q&A pipeline.

#### 2.2.5 Health Check

**Purpose**: Deployment readiness probe for Railway.

**How it works**: `GET /health` returns `{ status: 'ok', index_loaded: true/false }` (`src/index.ts:249-251`). Bypasses API key auth (`src/index.ts:41`).

**How it fits**: Used by Railway's health check (`railway.toml:healthcheckPath`).

---

## 3. Code Architecture

### 3.1 Directory Structure

```
workzee/
├── src/                              # All application source code
│   ├── index.ts                      # Fastify app — routes, middleware, pipeline orchestration
│   ├── config.ts                     # Environment variable loading + validation (Zod)
│   │
│   ├── agents/                       # LLM agent wrappers (each makes one Claude API call)
│   │   ├── router-agent.ts           # Agent 1: Decide which data sources to query
│   │   ├── router-schemas.ts         # Zod schemas for RoutePlan and per-source query types
│   │   ├── synthesis-agent.ts        # Agent 2: Compose answer from fetched data
│   │   └── verification-agent.ts     # Agent 3: Fact-check answer against raw data
│   │
│   ├── fetchers/                     # Data source clients (each returns FetchResult)
│   │   ├── types.ts                  # FetchResult schema + factory function
│   │   ├── hubspot.ts                # HubSpot CRM API client
│   │   ├── zendesk.ts                # Zendesk Support API client
│   │   ├── bigquery.ts               # BigQuery SQL builder + executor
│   │   └── docs-rag.ts               # FAISS vector search over markdown docs
│   │
│   ├── indexer/                       # Offline index-building tools (run at Docker build time)
│   │   ├── build-index.ts            # CLI: read .md files → chunk → embed → save FAISS index
│   │   └── chunker.ts                # Markdown chunking logic with metadata extraction
│   │
│   ├── db/                            # Database layer (Drizzle ORM + node-postgres)
│   │   ├── schema.ts                 # Drizzle table definitions (qa_logs, feedback)
│   │   ├── client.ts                 # Connection pool init, raw SQL migration, getDb()
│   │   └── queries.ts                # Query functions: saveQaLog, saveFeedback, etc.
│   │
│   ├── utils/                         # Shared utility modules
│   │   ├── hubspot-url.ts            # Parse HubSpot URLs → { objectType, recordId }
│   │   └── hubspot-owners.ts         # Static owner ID → name lookup table + resolver
│   │
│   └── prompts/                       # System prompts for each LLM agent (modular markdown)
│       ├── router-rules.md           # Router Agent — compact decision table (~1.5K tokens)
│       ├── verification-rules.md     # Verification Agent — fact-checking + cross-system consistency
│       ├── synthesis/                # Synthesis Agent — dynamically composed per query
│       │   ├── base.md              # Always loaded: general rules, cross-system keys, output format
│       │   ├── hubspot-rules.md     # Loaded when HubSpot selected: CRM objects, associations, custom props
│       │   ├── zendesk-rules.md     # Loaded when Zendesk selected: tickets, comments, search behavior
│       │   ├── bigquery-rules.md    # Loaded when BigQuery selected: 3 tables, columns, business defs
│       │   └── vector-docs-rules.md # Loaded when docs selected: automation doc interpretation
│       ├── processes/                # Process-specific context (loaded via process_hints from router)
│       │   └── process_mql.md       # MQL qualification process (loaded when hint = "mql")
│       ├── router.txt               # [DEPRECATED] Old router prompt — kept as reference
│       ├── synthesis.txt            # [DEPRECATED] Old synthesis prompt — kept as reference
│       └── verification.txt         # [DEPRECATED] Old verification prompt — kept as reference
│
├── instructions/                      # Business knowledge files (not loaded at runtime by app)
│   ├── skill-workiz-analytics.md     # BigQuery analytics skill definition for Claude Code sessions
│   ├── business_definitions.md       # ICP, account tiers, MQL/SQL definitions
│   ├── glossary.md                   # Business term glossary
│   ├── general_customer_360.md       # Customer 360 table documentation
│   ├── gtm_attriibution_model_unified.md  # GTM attribution table documentation
│   ├── gtm_leads_journey.md          # Leads journey table documentation
│   ├── joining_tables.md             # How to safely join the 3 BQ tables
│   └── questions_recipes.md          # Example questions and correct SQL patterns
│
├── md_files/                          # Automation documentation corpus (indexed into FAISS)
│   ├── hubspot/                      # ~1,081 HubSpot workflow docs
│   ├── make/                         # ~171 Make.com scenario docs
│   ├── railway-n8n6/                 # ~21 n8n flow docs
│   └── MQL_Process_Diagnostic_Guide.md
│
├── designDocs/                        # Architecture and design documents (10 files)
│   ├── 00-architecture-overview.md
│   ├── 01-fastapi-service.md
│   ├── 02-router-agent.md
│   ├── 03-data-fetchers.md
│   ├── 04-faiss-indexing.md
│   ├── 05-synthesis-agent.md
│   ├── 06-verification-agent.md
│   ├── 07-make-scenario.md
│   ├── 08-feedback-system.md
│   └── 09-database-schema.md
│
├── data/                              # Generated artifacts (gitignored)
│   ├── faiss_index.bin               # FAISS index binary (built at Docker build time)
│   └── chunks_metadata.json          # Chunk text + metadata JSON
│
├── tests/                             # Test directory (currently empty)
│
├── Dockerfile                         # Multi-stage build: compile TS → build FAISS index → slim runtime
├── railway.toml                       # Railway deployment config (Dockerfile builder, health check)
├── drizzle.config.ts                  # Drizzle Kit config (points at src/db/schema.ts)
├── package.json                       # Node.js project config (name: data-qa-agent)
├── tsconfig.json                      # TypeScript config (ES2022, NodeNext modules, strict)
├── .env.example                       # Template for environment variables
├── .gitignore                         # Ignores node_modules, dist, data/*.bin, data/*.json, .env
├── DEPLOYMENT.md                      # Step-by-step Railway deployment guide
└── ARCHITECTURE.md                    # ← This file
```

### 3.2 Shared / Core Components

| Component | File | Purpose | Imported By |
|---|---|---|---|
| `getConfig()` | `src/config.ts` | Validates + caches env vars via Zod. Writes GCP creds to temp file if needed. | `src/index.ts`, `src/fetchers/hubspot.ts`, `src/fetchers/zendesk.ts`, `src/fetchers/bigquery.ts`, `src/fetchers/docs-rag.ts` |
| `FetchResult` type + `makeFetchResult()` | `src/fetchers/types.ts` | Common return type for all fetchers. Factory fills defaults. | All 4 fetchers, `src/index.ts`, `src/agents/synthesis-agent.ts`, `src/agents/verification-agent.ts` |
| `RoutePlan` + query schemas | `src/agents/router-schemas.ts` | Zod schemas defining the Router Agent's output structure. Types used by fetchers. | `src/agents/router-agent.ts`, `src/agents/synthesis-agent.ts`, `src/fetchers/hubspot.ts`, `src/fetchers/zendesk.ts`, `src/fetchers/bigquery.ts`, `src/fetchers/docs-rag.ts` |
| `loadPrompt()` | Defined locally in each agent file | Reads prompt files from `src/prompts/`. | `router-agent.ts`, `synthesis-agent.ts`, `verification-agent.ts` |
| `loadPromptIfExists()` | `src/agents/synthesis-agent.ts:17` | Returns file content or `null` if missing. Used for optional source/process rules. | `synthesis-agent.ts` |
| `buildSynthesisPrompt()` | `src/agents/synthesis-agent.ts:30` | Composes XML-tagged system prompt from base + source rules + process files based on router's selections. | `synthesis-agent.ts` |
| `SOURCE_RULES_MAP` | `src/agents/synthesis-agent.ts:23` | Maps source names (`hubspot`, `zendesk`, `bigquery`, `docs`) to their rule files. | `synthesis-agent.ts` |
| `initDb()` / `getDb()` / `migrateDb()` / `closeDb()` | `src/db/client.ts` | Manages pg connection pool + Drizzle ORM instance. `migrateDb()` runs raw CREATE TABLE IF NOT EXISTS. | `src/index.ts`, `src/db/queries.ts` |
| `saveQaLog()` / `saveFeedback()` / `updateFeedbackComment()` / `getQaLog()` | `src/db/queries.ts` | Drizzle-based insert/update/select helpers. | `src/index.ts` |
| `qaLogs` / `feedback` table definitions | `src/db/schema.ts` | Drizzle table schemas. Source of truth for DB types. | `src/db/client.ts`, `src/db/queries.ts` |
| `withTimeout()` | `src/index.ts:49-60` | Wraps a Promise with a timeout. Used for per-fetcher timeouts. | `src/index.ts` (inline) |
| `cleanSlackFormatting()` | `src/index.ts:62-67` | Strips Slack's `<mailto:...|...>` and `<url|label>` markup from questions. | `src/index.ts` (inline) |
| `docsRag` singleton | `src/fetchers/docs-rag.ts:135` | FAISS index + Vertex AI embedding client. Instantiated once, loaded at startup. | `src/index.ts` |
| `chunkFile()` / `prepareForEmbedding()` | `src/indexer/chunker.ts` | Markdown chunking with semantic grouping and metadata extraction. | `src/indexer/build-index.ts` |
| `parseHubSpotUrl()` / `extractHubSpotUrls()` | `src/utils/hubspot-url.ts` | Parses HubSpot URLs (legacy and generic record formats) into `{ objectType, recordId }`. Supports object type IDs `0-1` through `0-51`. | `src/index.ts` |
| `resolveOwnerId()` / `resolveOwnerProperties()` | `src/utils/hubspot-owners.ts` | Static lookup table (400+ entries) mapping HubSpot owner IDs to names. Resolves owner-type properties to `"Name (id)"` format. | `src/fetchers/hubspot.ts` |

### 3.3 Data Layer

**ORM**: Drizzle ORM with `node-postgres` driver.

**Database**: PostgreSQL (Railway managed). Connection via `DATABASE_URL` env var. Pool: max 15 connections, 30s idle timeout.

**Migration strategy**: Raw SQL `CREATE TABLE IF NOT EXISTS` in `src/db/client.ts:migrateDb()`. Runs on every app startup (idempotent). Drizzle Kit is configured (`drizzle.config.ts`) but the app uses the manual migration in `client.ts` as the primary mechanism.

⚠️ **Note**: Drizzle Kit's `push`/`generate`/`migrate` commands are configured in `package.json` scripts but the app doesn't use Drizzle's migration runner — it runs raw SQL on startup. The Drizzle schema in `schema.ts` and the raw SQL in `client.ts` must be kept in sync manually.

**Data sources**:

| Source | Type | Connection | Env Vars |
|---|---|---|---|
| PostgreSQL | Relational DB | `node-postgres` pool via `DATABASE_URL` | `DATABASE_URL` |
| HubSpot CRM | REST API | `fetch()` with Bearer token | `HUBSPOT_ACCESS_TOKEN` |
| Zendesk | REST API | `fetch()` with Basic auth | `ZENDESK_SUBDOMAIN`, `ZENDESK_EMAIL`, `ZENDESK_API_TOKEN` |
| BigQuery | SQL API | `@google-cloud/bigquery` SDK | `BIGQUERY_PROJECT_ID`, `GOOGLE_APPLICATION_CREDENTIALS_JSON` |
| Vertex AI | REST API | `fetch()` with OAuth2 token | `VERTEX_AI_CREDENTIALS_JSON`, `VERTEX_AI_PROJECT_ID`, `GCP_LOCATION` |
| Claude API | REST API | `@anthropic-ai/sdk` | `ANTHROPIC_API_KEY` |
| FAISS index | Local file | `faiss-node` | `FAISS_INDEX_PATH`, `CHUNKS_METADATA_PATH` |

**Schema overview**:

```
┌─────────────────────────────────────┐
│ qa_logs                             │
├─────────────────────────────────────┤
│ id           UUID PK (auto)         │
│ created_at   TIMESTAMPTZ (auto)     │
│ question     TEXT NOT NULL           │
│ user_id      VARCHAR(64) NOT NULL   │
│ user_name    VARCHAR(255)           │
│ channel_id   VARCHAR(64)            │
│ thread_ts    VARCHAR(64)            │
│ router_plan  JSONB NOT NULL         │
│ sources_used TEXT[] NOT NULL         │
│ fetched_data_summary JSONB NOT NULL │
│ raw_answer   TEXT                    │
│ answer_sources JSONB                │
│ final_answer TEXT NOT NULL           │
│ confidence   VARCHAR(20) NOT NULL   │
│ verification_notes TEXT             │
│ modifications JSONB                 │
│ flags        JSONB                  │
│ duration_ms  INTEGER                │
│ router_duration_ms INTEGER          │
│ fetch_duration_ms INTEGER           │
│ synthesis_duration_ms INTEGER       │
│ verification_duration_ms INTEGER    │
├─────────────────────────────────────┤
│ Indexes: created_at, user_id,       │
│          confidence, channel_id     │
└───────────────┬─────────────────────┘
                │ ON DELETE CASCADE
                │
┌───────────────▼─────────────────────┐
│ feedback                            │
├─────────────────────────────────────┤
│ id           UUID PK (auto)         │
│ created_at   TIMESTAMPTZ (auto)     │
│ updated_at   TIMESTAMPTZ (auto)     │
│ qa_log_id    UUID FK NOT NULL       │
│ user_id      VARCHAR(64) NOT NULL   │
│ rating       VARCHAR(20) NOT NULL   │
│ comment      TEXT                    │
├─────────────────────────────────────┤
│ Unique: (qa_log_id, user_id)        │
│ Indexes: qa_log_id, rating,         │
│          created_at                  │
└─────────────────────────────────────┘
```

### 3.4 UI Structure

Not applicable — this is a headless API service. The user interface is **Slack**, mediated by **Make.com** scenarios. See section 2.2.1 for the Slack interaction flow and `designDocs/07-make-scenario.md` for Make.com configuration details.

---

## 4. Field / Variable / Column Registry

### 4.1 API Request Fields — `/ask` Endpoint

| Field | Type | Required | Defined In | Used In | Purpose | Notes |
|---|---|---|---|---|---|---|
| `question` | `string` (min 1 char) | Yes | `src/index.ts:17` (Zod) | `src/index.ts:72` → `router-agent.ts`, `synthesis-agent.ts` | The user's natural-language question | Slack formatting stripped via `cleanSlackFormatting()` before use |
| `user_id` | `string` | Yes | `src/index.ts:18` (Zod) | `src/index.ts:161,198` → `qa_logs.user_id` | Slack user ID (e.g., `U12345`) | Used for audit trail only; not passed to agents |
| `user_name` | `string` | No | `src/index.ts:19` (Zod `.optional()`) | `src/index.ts:162,199` → `qa_logs.user_name` | Slack display name | Defaults to `null` if missing. Audit-only, no downstream logic |
| `channel_id` | `string` | No | `src/index.ts:20` (Zod `.optional()`) | `src/index.ts:163,200` → `qa_logs.channel_id` | Slack channel ID | Defaults to `null` if missing. Audit-only |
| `thread_ts` | `string \| null` | No | `src/index.ts:21` (Zod `.nullable().optional()`) | `src/index.ts:164,201` → `qa_logs.thread_ts` | Slack thread timestamp | Defaults to `null` if missing. Audit-only |

### 4.2 API Response Fields — `/ask` Endpoint

| Field | Type | Defined In | Purpose |
|---|---|---|---|
| `answer` | `string` | `src/index.ts:185` | The verified final answer text (Slack-formatted) |
| `confidence` | `string` | `src/index.ts:186` | `"high"` / `"medium"` / `"low"` / `"error"` |
| `sources_used` | `string[]` | `src/index.ts:187` | Data sources that were queried (e.g., `["hubspot", "bigquery", "docs"]`) |
| `qa_log_id` | `string \| null` | `src/index.ts:188` | UUID of the persisted qa_log record; `null` only if DB save also failed |
| `verification_notes` | `string` | `src/index.ts:189` | Summary of what the verification agent found |

### 4.3 API Request Fields — `/feedback` Endpoint

| Field | Type | Required | Defined In | Used In | Purpose |
|---|---|---|---|---|---|
| `qa_log_id` | `string` (UUID) | Yes | `src/index.ts:25` | `src/db/queries.ts:23` → `feedback.qa_log_id` | Links feedback to the Q&A log |
| `user_id` | `string` | Yes | `src/index.ts:26` | `src/db/queries.ts:23` → `feedback.user_id` | Which user gave feedback |
| `rating` | `enum` | Yes | `src/index.ts:27` | `src/db/queries.ts:23` → `feedback.rating` | One of: `"helpful"`, `"not_helpful"`, `"partially_helpful"` |
| `comment` | `string \| null` | No | `src/index.ts:28` | `src/db/queries.ts:23` → `feedback.comment` | Free-text feedback detail |

### 4.4 API Request Fields — `PATCH /feedback/:id`

| Field | Type | Required | Defined In | Used In | Purpose |
|---|---|---|---|---|---|
| `id` (URL param) | `string` (UUID) | Yes | `src/index.ts:240` | `src/db/queries.ts:42` → `feedback.id` | Feedback record to update |
| `comment` | `string` | Yes | `src/index.ts:32` | `src/db/queries.ts:41` → `feedback.comment` | Updated comment text |

### 4.5 Router Agent Output (RoutePlan)

| Field | Type | Defined In | Purpose |
|---|---|---|---|
| `reasoning` | `string` | `src/agents/router-schemas.ts:38` | Explanation of source selection (logged, not sent to user) |
| `sources` | `string[]` | `src/agents/router-schemas.ts:39` | Which sources to fetch (`"hubspot"`, `"zendesk"`, `"bigquery"`, `"docs"`) |
| `process_hints` | `string[]` | `src/agents/router-schemas.ts:41` | Topic keys (e.g., `["mql"]`) that trigger loading process-specific context files in synthesis. Defaults to `[]`. |
| `queries.hubspot` | `HubSpotQuery \| null` | `src/agents/router-schemas.ts:31` | HubSpot search spec |
| `queries.zendesk` | `ZendeskQuery \| null` | `src/agents/router-schemas.ts:32` | Zendesk search spec |
| `queries.bigquery` | `BigQueryQuery \| null` | `src/agents/router-schemas.ts:33` | BigQuery query spec |
| `queries.docs` | `DocsQuery \| null` | `src/agents/router-schemas.ts:34` | Docs search spec |

#### HubSpotQuery

| Field | Type | Purpose | Defined In |
|---|---|---|---|
| `search_type` | `string` | CRM object type (contacts, companies, deals, tickets, leads) | `router-schemas.ts:4` |
| `search_term` | `string` | Name, email, or ID to search for | `router-schemas.ts:5` |
| `objects_needed` | `string[]` | Associated object types to fetch (e.g., `["deals", "tickets", "meetings"]`) | `router-schemas.ts:6` |
| `properties_hint` | `string` | Always `"all properties with history"` per routing rules | `router-schemas.ts:7` |
| `engagement_ids` | `{ type: string, id: string }[]` | Specific engagements to fetch directly by ID (e.g., `[{ type: "meetings", id: "12345" }]`). Defaults to `[]`. Populated from parsed HubSpot URL engagement params. | `router-schemas.ts:8` |

#### ZendeskQuery

| Field | Type | Purpose | Defined In |
|---|---|---|---|
| `search_type` | `string` | Resource type (ticket, user, organization) | `router-schemas.ts:11` |
| `search_term` | `string` | Search query string | `router-schemas.ts:12` |
| `intent` | `string` | What we're looking for (informational) | `router-schemas.ts:13` |

#### BigQueryQuery

| Field | Type | Purpose | Defined In |
|---|---|---|---|
| `table` | `string` | Fully qualified table name (e.g., `genial-runway-125805.analytics.general_customer_360`) | `router-schemas.ts:17` |
| `columns` | `string[]` | Specific columns to SELECT (empty = `*`) | `router-schemas.ts:18` |
| `filters` | `string` | Plain-English filter description (for logging/context; not parsed into SQL) | `router-schemas.ts:19` |
| `intent` | `string` | What we need from this table | `router-schemas.ts:20` |
| `search_term` | `string` | Value to search for | `router-schemas.ts:21` |
| `search_by` | `string` | Search dimension: `"name"`, `"email"`, or `"account_id"` | `router-schemas.ts:22` |

#### DocsQuery

| Field | Type | Purpose | Defined In |
|---|---|---|---|
| `search_query` | `string` | Semantic search text | `router-schemas.ts:26` |
| `platform_filter` | `string \| null` | Filter results to platform: `"HubSpot"`, `"Make"`, `"n8n"`, or `null` (all) | `router-schemas.ts:27` |

### 4.6 FetchResult (Common Fetcher Return Type)

| Field | Type | Defined In | Purpose |
|---|---|---|---|
| `source` | `string` | `src/fetchers/types.ts:4` | Source name (hubspot, zendesk, bigquery, docs) |
| `success` | `boolean` | `src/fetchers/types.ts:5` | Whether the fetch succeeded |
| `error` | `string \| null` | `src/fetchers/types.ts:6` | Error message if failed |
| `data` | `Record<string, any>` | `src/fetchers/types.ts:7` | The fetched data (structure varies by source) |
| `record_count` | `number` | `src/fetchers/types.ts:8` | Number of records retrieved |
| `query_used` | `string` | `src/fetchers/types.ts:9` | Human-readable description of the query executed |
| `duration_ms` | `number` | `src/fetchers/types.ts:10` | How long the fetch took |

### 4.7 Synthesis Agent Output

| Field | Type | Defined In | Purpose |
|---|---|---|---|
| `answer` | `string` | `src/agents/synthesis-agent.ts:21` | The composed answer (Slack-formatted, max ~1500 chars) |
| `answer_sources` | `{ source: string, detail: string }[]` | `src/agents/synthesis-agent.ts:22` | Which data sources each claim comes from |
| `data_gaps` | `string` | `src/agents/synthesis-agent.ts:23` | What data was missing or incomplete |
| `suggested_followups` | `string[]` | `src/agents/synthesis-agent.ts:24` | Suggested follow-up questions |

### 4.8 Verification Agent Output

| Field | Type | Defined In | Purpose |
|---|---|---|---|
| `final_answer` | `string` | `src/agents/verification-agent.ts:15` | Corrected answer (or unchanged if verified) |
| `confidence` | `string` | `src/agents/verification-agent.ts:16` | `"high"` / `"medium"` / `"low"` |
| `notes` | `string` | `src/agents/verification-agent.ts:17` | Verification summary |
| `modifications` | `string[]` | `src/agents/verification-agent.ts:18` | List of changes made to the answer |
| `flags` | `string[]` | `src/agents/verification-agent.ts:19` | Warning flags (e.g., `"verification_failed"`) |

### 4.9 Database Columns — `qa_logs`

| Column | DB Type | Nullable | Default | Drizzle Field | Purpose |
|---|---|---|---|---|---|
| `id` | `UUID` | No | `gen_random_uuid()` | `id` | Primary key |
| `created_at` | `TIMESTAMPTZ` | No | `now()` | `createdAt` | When the question was asked |
| `question` | `TEXT` | No | — | `question` | The cleaned question text |
| `user_id` | `VARCHAR(64)` | No | — | `userId` | Slack user ID |
| `user_name` | `VARCHAR(255)` | Yes | — | `userName` | Slack display name |
| `channel_id` | `VARCHAR(64)` | Yes | — | `channelId` | Slack channel ID |
| `thread_ts` | `VARCHAR(64)` | Yes | — | `threadTs` | Slack thread timestamp |
| `router_plan` | `JSONB` | No | `'{}'` | `routerPlan` | Full RoutePlan JSON from Router Agent |
| `sources_used` | `TEXT[]` | No | `'{}'` | `sourcesUsed` | Array of source names queried |
| `fetched_data_summary` | `JSONB` | No | `'{}'` | `fetchedDataSummary` | `{ source: { records, success } }` per source |
| `raw_answer` | `TEXT` | Yes | — | `rawAnswer` | Synthesis Agent's answer (before verification) |
| `answer_sources` | `JSONB` | Yes | `'[]'` | `answerSources` | Source citations from Synthesis Agent |
| `final_answer` | `TEXT` | No | — | `finalAnswer` | Verified answer sent to user |
| `confidence` | `VARCHAR(20)` | No | — | `confidence` | Verification confidence level |
| `verification_notes` | `TEXT` | Yes | — | `verificationNotes` | Verification findings summary |
| `modifications` | `JSONB` | Yes | `'[]'` | `modifications` | Changes made during verification |
| `flags` | `JSONB` | Yes | `'[]'` | `flags` | Warning flags |
| `duration_ms` | `INTEGER` | Yes | — | `durationMs` | Total pipeline time |
| `router_duration_ms` | `INTEGER` | Yes | — | `routerDurationMs` | Router Agent time |
| `fetch_duration_ms` | `INTEGER` | Yes | — | `fetchDurationMs` | Total fetch time |
| `synthesis_duration_ms` | `INTEGER` | Yes | — | `synthesisDurationMs` | Synthesis Agent time |
| `verification_duration_ms` | `INTEGER` | Yes | — | `verificationDurationMs` | Verification Agent time |

**Column name mapping**: DB uses `snake_case`, Drizzle/TypeScript uses `camelCase`. The mapping is defined in `src/db/schema.ts` via Drizzle's `varchar('db_name')` pattern.

### 4.10 Database Columns — `feedback`

| Column | DB Type | Nullable | Default | Drizzle Field | Purpose |
|---|---|---|---|---|---|
| `id` | `UUID` | No | `gen_random_uuid()` | `id` | Primary key |
| `created_at` | `TIMESTAMPTZ` | No | `now()` | `createdAt` | When feedback was created |
| `updated_at` | `TIMESTAMPTZ` | No | `now()` | `updatedAt` | When feedback was last modified |
| `qa_log_id` | `UUID` | No | — | `qaLogId` | FK → `qa_logs.id` (CASCADE delete) |
| `user_id` | `VARCHAR(64)` | No | — | `userId` | Who gave feedback |
| `rating` | `VARCHAR(20)` | No | — | `rating` | `"helpful"` / `"not_helpful"` / `"partially_helpful"` |
| `comment` | `TEXT` | Yes | — | `comment` | Free-text feedback detail |

### 4.11 Environment Variables

| Variable | Required | Default | Used In | Purpose |
|---|---|---|---|---|
| `ANTHROPIC_API_KEY` | Yes | — | `src/index.ts:263` (Anthropic SDK auto-reads) | Claude API authentication |
| `HUBSPOT_ACCESS_TOKEN` | Yes | — | `src/fetchers/hubspot.ts:9` | HubSpot private app token |
| `ZENDESK_SUBDOMAIN` | Yes | — | `src/fetchers/zendesk.ts:7` | Zendesk tenant subdomain |
| `ZENDESK_EMAIL` | Yes | — | `src/fetchers/zendesk.ts:7` | Zendesk API user email |
| `ZENDESK_API_TOKEN` | Yes | — | `src/fetchers/zendesk.ts:7` | Zendesk API token |
| `BIGQUERY_PROJECT_ID` | Yes | — | `src/fetchers/bigquery.ts:7` | GCP project for BigQuery |
| `GOOGLE_APPLICATION_CREDENTIALS_JSON` | Yes* | `""` | `src/config.ts:36-41` | Base64-encoded GCP service account JSON for BigQuery. Decoded to temp file at startup and set as `GOOGLE_APPLICATION_CREDENTIALS`. |
| `VERTEX_AI_CREDENTIALS_JSON` | Yes | — | `src/fetchers/docs-rag.ts:34`, `src/indexer/build-index.ts:8` | Base64-encoded GCP service account JSON for Vertex AI embeddings |
| `VERTEX_AI_PROJECT_ID` | Yes | — | `src/fetchers/docs-rag.ts:30`, `src/indexer/build-index.ts:9` | GCP project for Vertex AI |
| `GCP_LOCATION` | No | `us-central1` | `src/fetchers/docs-rag.ts:31`, `src/indexer/build-index.ts:17` | GCP region for Vertex AI |
| `DATABASE_URL` | Yes | — | `src/db/client.ts:15` | PostgreSQL connection string |
| `API_SECRET_KEY` | Yes | — | `src/index.ts:44` | Shared secret for API auth (X-API-Key header) |
| `DOCS_REPO_PATH` | No | `./md_files` | `src/indexer/build-index.ts:18` | Path to markdown documentation corpus |
| `FAISS_INDEX_PATH` | No | `./data/faiss_index.bin` | `src/index.ts:258`, `src/indexer/build-index.ts:19` | Path to FAISS binary index |
| `CHUNKS_METADATA_PATH` | No | `./data/chunks_metadata.json` | `src/index.ts:258`, `src/indexer/build-index.ts:20` | Path to chunk metadata JSON |
| `FETCHER_TIMEOUT_MS` | No | `15000` | `src/index.ts:86-96` | Per-fetcher timeout in ms |
| `PIPELINE_TIMEOUT_MS` | No | `55000` | `src/config.ts:24` | ⚠️ Defined in config but not referenced anywhere in code |
| `PORT` | No | `8000` | `src/index.ts:273` | HTTP listen port |

\* `GOOGLE_APPLICATION_CREDENTIALS_JSON` defaults to `""` in the schema but BigQuery will fail without valid credentials.

⚠️ `PIPELINE_TIMEOUT_MS` is defined in the config schema (`src/config.ts:24`) but is never used in `src/index.ts` or anywhere else. There is no overall pipeline timeout enforced — only per-fetcher timeouts via `FETCHER_TIMEOUT_MS`.

### 4.12 BigQuery Constants

| Constant | Value | File | Purpose |
|---|---|---|---|
| `DATASET` | `"analytics"` | `src/fetchers/bigquery.ts:9` | BigQuery dataset name |
| `VALID_TABLES` | `{ general_customer_360, gtm_attribution_model_unified, gtm_leads_journey }` | `src/fetchers/bigquery.ts:11-15` | Whitelist of allowed table names |
| `COLUMN_PATTERN` | `/^[a-z_][a-z0-9_]*$/i` | `src/fetchers/bigquery.ts:17` | Regex for safe column names |
| `SEARCH_COLUMNS` | Per-table mapping of search_by → column names | `src/fetchers/bigquery.ts:19-35` | Determines which columns to LIKE-search |
| `MAX_SOURCE_DATA_LENGTH` | `5000` | `synthesis-agent.ts:29`, `verification-agent.ts:29` | Truncation limit for source data passed to LLM |

### 4.13 Chunk Metadata (FAISS Index)

| Field | Type | Defined In | Purpose |
|---|---|---|---|
| `text` | `string` | `src/indexer/chunker.ts:12` | The chunk's raw text content |
| `filename` | `string` | `src/indexer/chunker.ts:13` | Source filename (e.g., `BDR Gift Card Notification.md`) |
| `filepath` | `string` | `src/indexer/chunker.ts:14` | Relative path from `md_files/` |
| `platform` | `string` | `src/indexer/chunker.ts:15` | `"HubSpot"`, `"Make"`, `"n8n"`, or `""` (detected from path) |
| `category` | `string` | `src/indexer/chunker.ts:16` | Extracted from doc metadata table |
| `objectType` | `string` | `src/indexer/chunker.ts:17` | CRM object type from doc metadata table |
| `status` | `string` | `src/indexer/chunker.ts:18` | Workflow status from doc metadata table |
| `section` | `string` | `src/indexer/chunker.ts:19` | Semantic group: `"full"`, `"identity"`, `"data-flow"`, `"logic"`, `"dependencies"` |
| `docTitle` | `string` | `src/indexer/chunker.ts:20` | Document title (extracted from `# heading`) |
| `charCount` | `number` | `src/indexer/chunker.ts:21` | Character count of the chunk text |

---

## 5. Local Development

### 5.1 Prerequisites

- **Node.js 22+** (required for native `fetch`)
- **npm** (comes with Node.js)
- **PostgreSQL** (local instance or use a Railway dev database)
- **API keys**: Anthropic, HubSpot, Zendesk, GCP (BigQuery + Vertex AI)

### 5.2 Setup

```bash
# Clone the repo
git clone <repo-url> && cd workzee

# Install dependencies
npm install

# Create .env from template
cp .env.example .env
# Fill in all required values — see section 4.11 for the full list

# Start in dev mode (tsx watch — auto-restarts on changes)
npm run dev
```

The app will:
1. Validate all environment variables (crashes immediately if any are missing)
2. Initialize the PostgreSQL connection pool
3. Run `CREATE TABLE IF NOT EXISTS` migrations (safe to run repeatedly)
4. Attempt to load the FAISS index (warns if not found — docs search will be disabled)
5. Initialize the Anthropic SDK
6. Listen on `http://0.0.0.0:8000` (or `PORT`)

### 5.3 Building the FAISS Index Locally

```bash
# Requires VERTEX_AI_CREDENTIALS_JSON and VERTEX_AI_PROJECT_ID in .env
npm run build-index
```

This reads all `.md` files in `md_files/`, chunks them, embeds via Vertex AI, and writes `data/faiss_index.bin` + `data/chunks_metadata.json`. Takes 2-5 minutes depending on corpus size.

### 5.4 Testing

```bash
npm test          # Runs vitest
```

⚠️ The `tests/` directory is currently empty. No tests exist yet.

### 5.5 TypeScript Build

```bash
npm run build     # Compiles to dist/
npm start         # Runs compiled output
```

### 5.6 Drizzle Kit Commands

```bash
npm run db:push       # Push schema changes to DB
npm run db:generate   # Generate migration SQL files
npm run db:migrate    # Run Drizzle migrations
```

⚠️ These are available but the app uses raw SQL in `client.ts:migrateDb()` instead. If you add columns, you must update both `src/db/schema.ts` (Drizzle) AND the raw SQL in `src/db/client.ts:27-72`.

### 5.7 Manual API Testing

```bash
# Health check
curl http://localhost:8000/health

# Ask a question
curl -X POST http://localhost:8000/ask \
  -H "Content-Type: application/json" \
  -H "X-API-Key: YOUR_API_SECRET_KEY" \
  -d '{"question": "What plan is Acme Corp on?", "user_id": "test-user"}'

# Submit feedback
curl -X POST http://localhost:8000/feedback \
  -H "Content-Type: application/json" \
  -H "X-API-Key: YOUR_API_SECRET_KEY" \
  -d '{"qa_log_id": "uuid-from-ask-response", "user_id": "test-user", "rating": "helpful"}'
```

### 5.8 Common Gotchas

- **GCP credentials**: `GOOGLE_APPLICATION_CREDENTIALS_JSON` and `VERTEX_AI_CREDENTIALS_JSON` must be base64-encoded JSON strings, not file paths.
- **FAISS on macOS**: `faiss-node` requires `libgomp` on Linux (installed in Dockerfile). On macOS it uses system libraries — if install fails, ensure Xcode Command Line Tools are installed.
- **No FAISS index**: If the index isn't built, the app still starts but logs a warning. Docs search returns errors. Build it with `npm run build-index`.
- **HubSpot rate limits**: The fetcher makes multiple sequential API calls (search → get with history → associations → batch read). Heavy usage can hit HubSpot's rate limits.
- **BigQuery table validation**: Only the 3 tables in `VALID_TABLES` are allowed. Adding a new table requires updating `src/fetchers/bigquery.ts:11-15` and the `SEARCH_COLUMNS` mapping.

---

## 6. Deployment

### 6.1 Hosting

- **Platform**: Railway (railway.app)
- **Build**: Docker (multi-stage, defined in `Dockerfile`)
- **Database**: Railway-managed PostgreSQL (DATABASE_URL auto-injected)
- **Configuration**: `railway.toml`

### 6.2 Branch → Environment Mapping

- `main` → Production (auto-deploys on push)

### 6.3 Deployment Flow

1. Push to `main` branch
2. Railway detects the push and starts a Docker build:
   - Stage 1 (`build`): Install deps → compile TypeScript → build FAISS index from `md_files/` using Vertex AI embeddings (requires build-time args)
   - Stage 2 (`runtime`): Copy compiled JS + FAISS index + prompts into slim Node.js 22 image
3. Railway deploys the new image
4. Health check at `GET /health` must pass within 30s
5. Railway's proxy request timeout is set to 180s (`requestTimeout = 180` in `railway.toml`) to accommodate the multi-step LLM pipeline
6. On failure: restarts up to 3 times (`restartPolicyMaxRetries = 3`)

### 6.4 Build-Time Variables

Set in Railway → service Settings → Build section:

| Variable | Purpose |
|---|---|
| `VERTEX_AI_CREDENTIALS_JSON` | Used during Docker build to embed docs into FAISS index |
| `VERTEX_AI_PROJECT_ID` | GCP project for Vertex AI embeddings |
| `GCP_LOCATION` | GCP region (default: `us-central1`) |

### 6.5 Runtime Environment Variables

Set in Railway → service Variables. See section 4.11 for the complete list. `DATABASE_URL` is auto-provided by Railway's PostgreSQL add-on.

### 6.6 Re-indexing Documentation

When `md_files/` docs change:
1. Commit the updated docs
2. Push to `main` (or trigger redeploy in Railway)
3. The Docker build re-runs `build-index.ts`, creating a fresh FAISS index
4. The new index ships with the deploy

### 6.7 Database Migrations

- Handled automatically at startup via `migrateDb()` in `src/db/client.ts`
- Uses `CREATE TABLE IF NOT EXISTS` — safe for repeated runs
- For schema changes: update both `src/db/schema.ts` and the raw SQL in `src/db/client.ts:27-72`, then deploy

⚠️ There is no rollback mechanism for schema changes. The raw SQL migration is append-only (CREATE IF NOT EXISTS). Destructive schema changes (ALTER/DROP) would need to be added manually to `migrateDb()` or run directly against the Railway Postgres instance.

### 6.8 Rollback Procedure

1. In Railway dashboard → Deployments → click on the previous successful deployment → **Rollback**
2. This restores the previous Docker image (including its FAISS index)
3. If a schema migration was deployed that's incompatible with the old code, you'll need to manually fix the DB

### 6.9 Post-Deploy Verification

1. Check Railway deployment logs for successful startup
2. Verify health endpoint: `GET https://<service>.up.railway.app/health` returns `{"status":"ok","index_loaded":true}`
3. Test a question in the Slack `#data-questions` channel
4. Check structured logs in Railway for timing data:
   ```
   {"stage":"router","duration_ms":...,"sources":[...]}
   {"stage":"total","duration_ms":...,"qa_log_id":"..."}
   ```
