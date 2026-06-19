# Database Schema — PostgreSQL

## Overview

Two tables: `qa_logs` (one row per question/answer) and `feedback` (one row per feedback action). Railway provides managed PostgreSQL as an add-on. Use Drizzle ORM with pg (node-postgres).

## Table: qa_logs

Stores the full pipeline state for every question processed.

```sql
CREATE TABLE qa_logs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

    -- The question
    question        TEXT NOT NULL,
    user_id         VARCHAR(64) NOT NULL,       -- Slack user ID (e.g. U12345)
    user_name       VARCHAR(255),                -- Slack display name
    channel_id      VARCHAR(64),                 -- Slack channel ID
    thread_ts       VARCHAR(64),                 -- Slack thread timestamp

    -- Router Agent output
    router_plan     JSONB NOT NULL DEFAULT '{}', -- Full RoutePlan as JSON
    sources_used    TEXT[] NOT NULL DEFAULT '{}', -- e.g. {"hubspot", "bigquery"}

    -- Fetched data summary (NOT full raw data — that could be huge)
    fetched_data_summary JSONB NOT NULL DEFAULT '{}',
    -- Structure: { "hubspot": { "record_count": 4, "query_used": "...", "success": true },
    --              "bigquery": { "record_count": 1, "query_used": "...", "success": true } }

    -- Synthesis Agent output
    raw_answer      TEXT,                        -- Answer before verification
    answer_sources  JSONB DEFAULT '[]',          -- [{"source": "hubspot", "detail": "..."}]

    -- Verification Agent output
    final_answer    TEXT NOT NULL,               -- The answer sent to the user
    confidence      VARCHAR(20) NOT NULL,        -- "high", "medium", "low", "error", "unverified"
    verification_notes TEXT,                      -- What the verifier found
    modifications   JSONB DEFAULT '[]',          -- Changes made during verification
    flags           JSONB DEFAULT '[]',          -- Data discrepancies noted

    -- Performance
    duration_ms     INTEGER,                     -- Total pipeline duration
    router_duration_ms   INTEGER,
    fetch_duration_ms    INTEGER,
    synthesis_duration_ms INTEGER,
    verification_duration_ms INTEGER
);

-- Indexes for common queries
CREATE INDEX idx_qa_logs_created_at ON qa_logs (created_at DESC);
CREATE INDEX idx_qa_logs_user_id ON qa_logs (user_id);
CREATE INDEX idx_qa_logs_confidence ON qa_logs (confidence);
CREATE INDEX idx_qa_logs_channel_id ON qa_logs (channel_id);
```

## Table: feedback

Stores user feedback on answers. Links to qa_logs via foreign key.

```sql
CREATE TABLE feedback (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

    qa_log_id       UUID NOT NULL REFERENCES qa_logs(id) ON DELETE CASCADE,
    user_id         VARCHAR(64) NOT NULL,        -- Slack user ID of the person giving feedback
    rating          VARCHAR(20) NOT NULL,         -- "helpful", "partially_helpful", "not_helpful"
    comment         TEXT,                          -- Optional free-text explanation

    -- Upsert constraint: one feedback per user per qa_log
    CONSTRAINT unique_feedback_per_user UNIQUE (qa_log_id, user_id)
);

CREATE INDEX idx_feedback_qa_log_id ON feedback (qa_log_id);
CREATE INDEX idx_feedback_rating ON feedback (rating);
CREATE INDEX idx_feedback_created_at ON feedback (created_at DESC);
```

## Drizzle Schema

```typescript
// src/db/schema.ts

import {
  pgTable, uuid, text, varchar, integer, jsonb,
  timestamp, unique, index,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const qaLogs = pgTable('qa_logs', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),

  // Question
  question: text('question').notNull(),
  userId: varchar('user_id', { length: 64 }).notNull(),
  userName: varchar('user_name', { length: 255 }),
  channelId: varchar('channel_id', { length: 64 }),
  threadTs: varchar('thread_ts', { length: 64 }),

  // Router
  routerPlan: jsonb('router_plan').notNull().default({}),
  sourcesUsed: text('sources_used').array().notNull().default(sql`'{}'`),

  // Fetch summary
  fetchedDataSummary: jsonb('fetched_data_summary').notNull().default({}),

  // Synthesis
  rawAnswer: text('raw_answer'),
  answerSources: jsonb('answer_sources').default([]),

  // Verification
  finalAnswer: text('final_answer').notNull(),
  confidence: varchar('confidence', { length: 20 }).notNull(),
  verificationNotes: text('verification_notes'),
  modifications: jsonb('modifications').default([]),
  flags: jsonb('flags').default([]),

  // Performance
  durationMs: integer('duration_ms'),
  routerDurationMs: integer('router_duration_ms'),
  fetchDurationMs: integer('fetch_duration_ms'),
  synthesisDurationMs: integer('synthesis_duration_ms'),
  verificationDurationMs: integer('verification_duration_ms'),
}, (table) => ({
  createdAtIdx: index('idx_qa_logs_created_at').on(table.createdAt),
  userIdIdx: index('idx_qa_logs_user_id').on(table.userId),
  confidenceIdx: index('idx_qa_logs_confidence').on(table.confidence),
  channelIdIdx: index('idx_qa_logs_channel_id').on(table.channelId),
}));

export const feedback = pgTable('feedback', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),

  qaLogId: uuid('qa_log_id').notNull().references(() => qaLogs.id, { onDelete: 'cascade' }),
  userId: varchar('user_id', { length: 64 }).notNull(),
  rating: varchar('rating', { length: 20 }).notNull(),
  comment: text('comment'),
}, (table) => ({
  uniqueFeedbackPerUser: unique('unique_feedback_per_user').on(table.qaLogId, table.userId),
  qaLogIdIdx: index('idx_feedback_qa_log_id').on(table.qaLogId),
  ratingIdx: index('idx_feedback_rating').on(table.rating),
  createdAtIdx: index('idx_feedback_created_at').on(table.createdAt),
}));
```

## DB Client Setup

```typescript
// src/db/client.ts

import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { getConfig } from '../config.js';
import * as schema from './schema.js';

let pool: pg.Pool | null = null;
let _db: ReturnType<typeof drizzle> | null = null;

export function initDb(): void {
  const config = getConfig();
  pool = new pg.Pool({
    connectionString: config.DATABASE_URL,
    max: 15,
    idleTimeoutMillis: 30_000,
  });
  _db = drizzle(pool, { schema });
}

export function getDb() {
  if (!_db) throw new Error('Database not initialized. Call initDb() first.');
  return _db;
}

export async function closeDb(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
    _db = null;
  }
}
```

## Query Helpers

```typescript
// src/db/queries.ts

import { eq, sql } from 'drizzle-orm';
import { getDb } from './client.js';
import { qaLogs, feedback } from './schema.js';

type NewQALog = typeof qaLogs.$inferInsert;
type QALog = typeof qaLogs.$inferSelect;
type Feedback = typeof feedback.$inferSelect;

export async function saveQaLog(data: NewQALog): Promise<QALog> {
  const db = getDb();
  const [log] = await db.insert(qaLogs).values(data).returning();
  return log;
}

export async function saveFeedback(
  qaLogId: string,
  userId: string,
  rating: string,
  comment?: string | null,
): Promise<Feedback> {
  const db = getDb();
  const [fb] = await db
    .insert(feedback)
    .values({ qaLogId, userId, rating, comment })
    .onConflictDoUpdate({
      target: [feedback.qaLogId, feedback.userId],
      set: {
        rating,
        comment: comment ?? null,
        updatedAt: sql`now()`,
      },
    })
    .returning();
  return fb;
}

export async function updateFeedbackComment(
  feedbackId: string,
  comment: string,
): Promise<Feedback> {
  const db = getDb();
  const [fb] = await db
    .update(feedback)
    .set({ comment, updatedAt: sql`now()` })
    .where(eq(feedback.id, feedbackId))
    .returning();
  return fb;
}

export async function getQaLog(qaLogId: string): Promise<QALog | undefined> {
  const db = getDb();
  return db.query.qaLogs.findFirst({
    where: eq(qaLogs.id, qaLogId),
  });
}
```

## Useful Analytics Queries

These are for future dashboarding. Not needed for v1, but the schema supports them:

```sql
-- Accuracy rate over last 30 days
SELECT
    COUNT(*) FILTER (WHERE f.rating = 'helpful') * 100.0 / COUNT(*) as accuracy_pct,
    COUNT(*) as total_questions
FROM qa_logs q
LEFT JOIN feedback f ON f.qa_log_id = q.id
WHERE q.created_at > now() - interval '30 days';

-- Average response time by confidence level
SELECT confidence, AVG(duration_ms) as avg_ms, COUNT(*) as count
FROM qa_logs
GROUP BY confidence;

-- Most common failure sources
SELECT unnest(sources_used) as source, COUNT(*) as fail_count
FROM qa_logs q
JOIN feedback f ON f.qa_log_id = q.id
WHERE f.rating = 'not_helpful'
GROUP BY source
ORDER BY fail_count DESC;

-- Questions with negative feedback and comments (for prompt tuning)
SELECT q.question, q.final_answer, q.confidence, f.rating, f.comment
FROM qa_logs q
JOIN feedback f ON f.qa_log_id = q.id
WHERE f.rating = 'not_helpful' AND f.comment IS NOT NULL
ORDER BY q.created_at DESC
LIMIT 20;
```

## Migration Strategy

For v1, use `npx drizzle-kit push` on startup (Drizzle Kit pushes the schema directly to the database without generating migration files). This is fine for a new project.

When you need schema changes later, switch to managed migrations with drizzle-kit:
```bash
npx drizzle-kit generate
npx drizzle-kit migrate
```

Configure `drizzle.config.ts` at the project root to point at your schema file and database URL. Then generate migrations with `npx drizzle-kit generate` and apply them with `npx drizzle-kit migrate`.
