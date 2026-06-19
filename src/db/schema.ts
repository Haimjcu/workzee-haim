import { pgTable, uuid, text, varchar, integer, jsonb, timestamp, unique, index } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const qaLogs = pgTable(
  'qa_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    question: text('question').notNull(),
    userId: varchar('user_id', { length: 64 }).notNull(),
    userName: varchar('user_name', { length: 255 }),
    channelId: varchar('channel_id', { length: 64 }),
    threadTs: varchar('thread_ts', { length: 64 }),
    routerPlan: jsonb('router_plan').notNull().default({}),
    sourcesUsed: text('sources_used').array().notNull().default(sql`'{}'`),
    fetchedDataSummary: jsonb('fetched_data_summary').notNull().default({}),
    rawAnswer: text('raw_answer'),
    answerSources: jsonb('answer_sources').default([]),
    finalAnswer: text('final_answer').notNull(),
    confidence: varchar('confidence', { length: 20 }).notNull(),
    verificationNotes: text('verification_notes'),
    modifications: jsonb('modifications').default([]),
    flags: jsonb('flags').default([]),
    durationMs: integer('duration_ms'),
    routerDurationMs: integer('router_duration_ms'),
    fetchDurationMs: integer('fetch_duration_ms'),
    synthesisDurationMs: integer('synthesis_duration_ms'),
    verificationDurationMs: integer('verification_duration_ms'),
  },
  (table) => ({
    createdAtIdx: index('qa_logs_created_at_idx').on(table.createdAt),
    userIdIdx: index('qa_logs_user_id_idx').on(table.userId),
    confidenceIdx: index('qa_logs_confidence_idx').on(table.confidence),
    channelIdIdx: index('qa_logs_channel_id_idx').on(table.channelId),
  }),
);

export const feedback = pgTable(
  'feedback',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    qaLogId: uuid('qa_log_id')
      .notNull()
      .references(() => qaLogs.id, { onDelete: 'cascade' }),
    userId: varchar('user_id', { length: 64 }).notNull(),
    rating: varchar('rating', { length: 20 }).notNull(),
    comment: text('comment'),
  },
  (table) => ({
    qaLogUserUnique: unique('feedback_qa_log_id_user_id_unique').on(table.qaLogId, table.userId),
    qaLogIdIdx: index('feedback_qa_log_id_idx').on(table.qaLogId),
    ratingIdx: index('feedback_rating_idx').on(table.rating),
    createdAtIdx: index('feedback_created_at_idx').on(table.createdAt),
  }),
);
