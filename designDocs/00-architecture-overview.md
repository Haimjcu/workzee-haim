# Architecture Overview — Data Systems Q&A Agent

## Purpose

A Slack-based Q&A system that answers questions about the company's data systems by orchestrating multiple data sources through a pipeline of specialized AI agents. Users ask questions in a Slack channel and receive accurate, verified answers with the ability to provide feedback.

## Tech Stack

- **Runtime**: Node.js 22, TypeScript 5.x, Fastify
- **LLM**: Claude API (claude-sonnet-4-20250514) via `@anthropic-ai/sdk`
- **Vector search**: faiss-node + OpenAI embeddings (text-embedding-3-small)
- **Database**: PostgreSQL (Railway managed add-on) via `pg` (node-postgres) + Drizzle ORM
- **HTTP client**: Native `fetch` (built into Node.js 22)
- **Hosting**: Railway (Dockerfile-based deploy)
- **Trigger**: Make.com scenario (Slack → HTTP → Slack)

## Project Structure

```
data-qa-agent/
├── Dockerfile
├── railway.toml
├── package.json
├── tsconfig.json
├── .env.example
├── README.md
│
├── src/
│   ├── index.ts                  # Fastify app, /ask and /feedback endpoints
│   ├── config.ts                 # Settings from env vars (Zod validated)
│   │
│   ├── agents/
│   │   ├── router-agent.ts       # LLM call 1 — plan what data to fetch
│   │   ├── synthesis-agent.ts    # LLM call 2 — compose answer from data
│   │   └── verification-agent.ts # LLM call 3 — validate answer against data
│   │
│   ├── fetchers/
│   │   ├── hubspot.ts            # HubSpot API client
│   │   ├── zendesk.ts            # Zendesk API client
│   │   ├── bigquery.ts           # BigQuery client (Stripe/billing data)
│   │   └── docs-rag.ts           # FAISS search over .md documentation
│   │
│   ├── indexer/
│   │   ├── build-index.ts        # CLI script: read .md files, chunk, embed, save FAISS index
│   │   └── chunker.ts            # Split .md files by ## headers, attach metadata
│   │
│   ├── db/
│   │   ├── schema.ts             # Drizzle schema (qa_logs, feedback)
│   │   ├── client.ts             # DB connection pool
│   │   └── queries.ts            # Insert/read helpers
│   │
│   └── prompts/
│       ├── router.txt            # System prompt for Router Agent
│       ├── synthesis.txt         # System prompt for Synthesis Agent
│       └── verification.txt      # System prompt for Verification Agent
│
├── docs/                         # Git submodule or cloned repo of .md automation docs
│   └── *.md
│
├── data/
│   ├── faiss_index.bin           # FAISS index (generated, gitignored)
│   └── chunks_metadata.json      # Chunk text + metadata (generated, gitignored)
│
└── tests/
    ├── router-agent.test.ts
    ├── fetchers.test.ts
    └── pipeline.test.ts
```

## Request Flow

```
1. User posts question in Slack channel
2. Make.com receives Slack trigger
3. Make.com sends HTTP POST to Railway service:
   POST /ask
   {
     "question": "What billing plan is Acme Corp on?",
     "user_id": "U12345",        // Slack user ID
     "user_name": "jane.doe",    // Slack display name
     "channel_id": "C67890",     // Slack channel ID
     "thread_ts": "1234567890.123456"  // Slack thread timestamp (optional)
   }

4. Railway service executes the 3-agent pipeline:
   a. Router Agent → decides which data sources to query and what to look up
   b. Parallel data fetching → calls HubSpot, Zendesk, BigQuery, FAISS as needed
   c. Synthesis Agent → composes answer from all retrieved data
   d. Verification Agent → validates answer against raw data, flags issues

5. Railway service saves Q&A to database and returns:
   {
     "answer": "Acme Corp is on the Enterprise plan, billed annually at...",
     "confidence": "high",
     "sources_used": ["hubspot", "bigquery"],
     "qa_log_id": "uuid-here",
     "verification_notes": "All claims verified against source data."
   }

6. Make.com posts answer to Slack thread with feedback buttons
7. User clicks feedback button → Slack sends interactive payload to Make.com
8. Make.com sends HTTP POST to Railway:
   POST /feedback
   {
     "qa_log_id": "uuid-here",
     "user_id": "U12345",
     "rating": "helpful" | "not_helpful",
     "comment": "optional free text"
   }
```

## Environment Variables

```
# Claude API
ANTHROPIC_API_KEY=sk-ant-...

# OpenAI (embeddings only)
OPENAI_API_KEY=sk-...

# HubSpot
HUBSPOT_ACCESS_TOKEN=pat-...

# Zendesk
ZENDESK_SUBDOMAIN=yourcompany
ZENDESK_EMAIL=api-user@company.com
ZENDESK_API_TOKEN=...

# BigQuery
GOOGLE_APPLICATION_CREDENTIALS=/app/gcp-credentials.json
BIGQUERY_PROJECT_ID=your-project-id

# PostgreSQL (Railway provides DATABASE_URL automatically)
DATABASE_URL=postgresql://...

# Security
API_SECRET_KEY=shared-secret-for-make-com

# Docs
DOCS_REPO_PATH=/app/docs
FAISS_INDEX_PATH=/app/data/faiss_index.bin
CHUNKS_METADATA_PATH=/app/data/chunks_metadata.json
```

## Key Design Decisions

1. **Make.com handles only Slack I/O.** All intelligence and orchestration runs in the Railway service as TypeScript code. This makes the agent logic testable, version-controlled, and easy to iterate on.

2. **3 LLM calls, not 6+.** Data fetching is deterministic API calls, not LLM calls. Only routing, synthesis, and verification use Claude.

3. **FAISS in-memory, on disk.** At ~10K chunks the index is tiny. No external vector DB needed. Rebuilt on deploy via faiss-node.

4. **PostgreSQL for Q&A logs + feedback.** Railway provides managed Postgres. Enables analytics on question patterns, answer quality, and feedback trends.

5. **Verification Agent sees raw data + proposed answer, but NOT the original question.** This prevents confirmation bias — it can only check whether the answer is supported by the data, not whether it "sounds right" for the question.

6. **Async everywhere.** Fastify is natively async. Data fetches run in parallel with `Promise.all()`.
