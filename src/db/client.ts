import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { getConfig } from '../config.js';
import * as schema from './schema.js';

type DbInstance = ReturnType<typeof drizzle<typeof schema>>;

let db: DbInstance | null = null;
let pool: pg.Pool | null = null;

export function initDb(): DbInstance {
  const config = getConfig();

  pool = new pg.Pool({
    connectionString: config.DATABASE_URL,
    max: 15,
    idleTimeoutMillis: 30_000,
  });

  db = drizzle(pool, { schema });
  return db;
}

export async function migrateDb(): Promise<void> {
  if (!pool) throw new Error('Database not initialised');

  await pool.query(`
    CREATE TABLE IF NOT EXISTS qa_logs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      question TEXT NOT NULL,
      user_id VARCHAR(64) NOT NULL,
      user_name VARCHAR(255),
      channel_id VARCHAR(64),
      thread_ts VARCHAR(64),
      router_plan JSONB NOT NULL DEFAULT '{}',
      sources_used TEXT[] NOT NULL DEFAULT '{}',
      fetched_data_summary JSONB NOT NULL DEFAULT '{}',
      raw_answer TEXT,
      answer_sources JSONB DEFAULT '[]',
      final_answer TEXT NOT NULL,
      confidence VARCHAR(20) NOT NULL,
      verification_notes TEXT,
      modifications JSONB DEFAULT '[]',
      flags JSONB DEFAULT '[]',
      duration_ms INTEGER,
      router_duration_ms INTEGER,
      fetch_duration_ms INTEGER,
      synthesis_duration_ms INTEGER,
      verification_duration_ms INTEGER
    );

    CREATE INDEX IF NOT EXISTS qa_logs_created_at_idx ON qa_logs (created_at);
    CREATE INDEX IF NOT EXISTS qa_logs_user_id_idx ON qa_logs (user_id);
    CREATE INDEX IF NOT EXISTS qa_logs_confidence_idx ON qa_logs (confidence);
    CREATE INDEX IF NOT EXISTS qa_logs_channel_id_idx ON qa_logs (channel_id);

    CREATE TABLE IF NOT EXISTS feedback (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      qa_log_id UUID NOT NULL REFERENCES qa_logs(id) ON DELETE CASCADE,
      user_id VARCHAR(64) NOT NULL,
      rating VARCHAR(20) NOT NULL,
      comment TEXT,
      CONSTRAINT feedback_qa_log_id_user_id_unique UNIQUE (qa_log_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS feedback_qa_log_id_idx ON feedback (qa_log_id);
    CREATE INDEX IF NOT EXISTS feedback_rating_idx ON feedback (rating);
    CREATE INDEX IF NOT EXISTS feedback_created_at_idx ON feedback (created_at);
  `);
}

export function getDb(): DbInstance {
  if (!db) {
    throw new Error('Database not initialised – call initDb() first');
  }
  return db;
}

export async function closeDb(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
    db = null;
  }
}
