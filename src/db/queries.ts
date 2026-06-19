import { eq, sql } from 'drizzle-orm';
import { getDb } from './client.js';
import { qaLogs, feedback } from './schema.js';

export type NewQALog = typeof qaLogs.$inferInsert;
export type QALog = typeof qaLogs.$inferSelect;
export type NewFeedback = typeof feedback.$inferInsert;
export type Feedback = typeof feedback.$inferSelect;

export async function saveQaLog(data: NewQALog) {
  const db = getDb();
  const [row] = await db.insert(qaLogs).values(data).returning();
  return row;
}

export async function saveFeedback(
  qaLogId: string,
  userId: string,
  rating: string,
  comment?: string,
) {
  const db = getDb();
  const [row] = await db
    .insert(feedback)
    .values({ qaLogId, userId, rating, comment })
    .onConflictDoUpdate({
      target: [feedback.qaLogId, feedback.userId],
      set: {
        rating,
        comment,
        updatedAt: sql`now()`,
      },
    })
    .returning();
  return row;
}

export async function updateFeedbackComment(feedbackId: string, comment: string) {
  const db = getDb();
  const [row] = await db
    .update(feedback)
    .set({ comment, updatedAt: sql`now()` })
    .where(eq(feedback.id, feedbackId))
    .returning();
  return row;
}

export async function getQaLog(qaLogId: string) {
  const db = getDb();
  return db.query.qaLogs.findFirst({
    where: eq(qaLogs.id, qaLogId),
  });
}
