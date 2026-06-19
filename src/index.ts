import Fastify from 'fastify';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { getConfig } from './config.js';
import { initDb, migrateDb, closeDb } from './db/client.js';
import { saveQaLog, saveFeedback, updateFeedbackComment } from './db/queries.js';
import { docsRag } from './fetchers/docs-rag.js';
import { fetchHubSpot } from './fetchers/hubspot.js';
import { fetchZendesk } from './fetchers/zendesk.js';
import { fetchBigQuery } from './fetchers/bigquery.js';
import { plan as routerPlan } from './agents/router-agent.js';
import { synthesize } from './agents/synthesis-agent.js';
import { verify } from './agents/verification-agent.js';
import type { FetchResult } from './fetchers/types.js';
import { extractHubSpotUrls } from './utils/hubspot-url.js';

const askRequestSchema = z.object({
  question: z.string().min(1),
  user_id: z.string(),
  user_name: z.string().optional(),
  channel_id: z.string().optional(),
  thread_ts: z.string().nullable().optional(),
});

const feedbackRequestSchema = z.object({
  qa_log_id: z.string().uuid(),
  user_id: z.string(),
  rating: z.enum(['helpful', 'not_helpful', 'partially_helpful']),
  comment: z.string().nullable().optional(),
});

const feedbackCommentSchema = z.object({
  comment: z.string(),
});

const config = getConfig();
let anthropic: Anthropic;

const app = Fastify({ logger: true });

app.addHook('onRequest', async (request, reply) => {
  if (request.url === '/health') return;

  const apiKey = request.headers['x-api-key'];
  if (apiKey !== config.API_SECRET_KEY) {
    reply.code(401).send({ error: 'Unauthorized' });
  }
});

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${ms}ms`)),
      ms,
    );
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

function cleanSlackFormatting(text: string): string {
  return text
    .replace(/<mailto:[^|]+\|([^>]+)>/g, '$1')
    .replace(/<(https?:\/\/[^|]+)\|([^>]+)>/g, '$2 ($1)')
    .replace(/<(https?:\/\/[^>]+)>/g, '$1');
}

app.post('/ask', async (request, reply) => {
  const pipelineStart = Date.now();
  const body = askRequestSchema.parse(request.body);
  const question = cleanSlackFormatting(body.question);

  try {
    // 0. Parse any HubSpot URLs in the question
    const hubspotUrls = extractHubSpotUrls(question);
    let routerQuestion = question;
    if (hubspotUrls.length > 0) {
      const parsed = hubspotUrls[0];
      let tag = `[PARSED_HUBSPOT_URL: objectType=${parsed.objectType}, recordId=${parsed.recordId}]`;
      if (parsed.engagement) {
        tag += `\n[PARSED_HUBSPOT_ENGAGEMENT: type=${parsed.engagement.engagementType}, id=${parsed.engagement.engagementId}]`;
      }
      routerQuestion = `${question}\n\n${tag}`;
    }

    // 1. Router Agent
    const routerStart = Date.now();
    const plan = await routerPlan(routerQuestion, anthropic);
    const routerDurationMs = Date.now() - routerStart;
    request.log.info({ stage: 'router', duration_ms: routerDurationMs, sources: plan.sources });

    // 1b. Inject parsed engagement IDs into the HubSpot query
    if (hubspotUrls.length > 0 && hubspotUrls[0].engagement && plan.queries.hubspot) {
      const eng = hubspotUrls[0].engagement;
      const existing = plan.queries.hubspot.engagement_ids ?? [];
      const alreadyIncluded = existing.some((e) => e.id === eng.engagementId);
      if (!alreadyIncluded) {
        plan.queries.hubspot.engagement_ids = [
          ...existing,
          { type: eng.engagementType, id: eng.engagementId },
        ];
      }
    }

    // 2. Parallel data fetching with per-fetcher timeout
    const fetchStart = Date.now();
    const fetchMap: Record<string, Promise<FetchResult>> = {};

    if (plan.sources.includes('hubspot') && plan.queries.hubspot) {
      fetchMap.hubspot = withTimeout(fetchHubSpot(plan.queries.hubspot), config.FETCHER_TIMEOUT_MS, 'hubspot');
    }
    if (plan.sources.includes('zendesk') && plan.queries.zendesk) {
      fetchMap.zendesk = withTimeout(fetchZendesk(plan.queries.zendesk), config.FETCHER_TIMEOUT_MS, 'zendesk');
    }
    if (plan.sources.includes('bigquery') && plan.queries.bigquery) {
      fetchMap.bigquery = withTimeout(fetchBigQuery(plan.queries.bigquery), config.FETCHER_TIMEOUT_MS, 'bigquery');
    }
    if (plan.sources.includes('docs') && plan.queries.docs) {
      fetchMap.docs = withTimeout(docsRag.search(plan.queries.docs), config.FETCHER_TIMEOUT_MS, 'docs');
    }

    const sources = Object.keys(fetchMap);
    const results = await Promise.allSettled(Object.values(fetchMap));

    const data: Record<string, FetchResult> = {};
    for (let i = 0; i < sources.length; i++) {
      const result = results[i];
      const source = sources[i];
      if (result.status === 'fulfilled') {
        data[source] = result.value;
        request.log.info({ stage: `fetch_${source}`, duration_ms: result.value.duration_ms, records: result.value.record_count, success: result.value.success, ...(result.value.success ? {} : { error: result.value.error }) });
      } else {
        data[source] = {
          source,
          success: false,
          error: result.reason?.message ?? String(result.reason),
          data: {},
          record_count: 0,
          query_used: '',
          duration_ms: config.FETCHER_TIMEOUT_MS,
        };
        request.log.warn({ stage: `fetch_${source}`, error: result.reason?.message });
      }
    }
    const fetchDurationMs = Date.now() - fetchStart;

    // 2b. Split engagement records out of HubSpot data into their own section
    if (data.hubspot?.success && data.hubspot.data.associated_records) {
      const assoc = data.hubspot.data.associated_records as Record<string, unknown[]>;
      const engagementData: Record<string, unknown[]> = {};
      for (const key of Object.keys(assoc)) {
        if (key.endsWith('_engagement')) {
          engagementData[key] = assoc[key];
          delete assoc[key];
        }
      }
      if (Object.keys(engagementData).length > 0) {
        const engRecordCount = Object.values(engagementData).reduce((sum, arr) => sum + arr.length, 0);
        data.hubspot_engagements = {
          source: 'hubspot_engagements',
          success: true,
          error: null,
          data: engagementData,
          record_count: engRecordCount,
          query_used: 'Direct engagement fetch by ID',
          duration_ms: 0,
        };
      }
    }

    // 3. Synthesis Agent
    const synthesisStart = Date.now();
    const synthesisResult = await synthesize(question, plan, data, anthropic);
    const synthesisDurationMs = Date.now() - synthesisStart;
    request.log.info({ stage: 'synthesis', duration_ms: synthesisDurationMs, answer_length: synthesisResult.answer.length });

    // 4. Verification Agent — deliberately omits the question to prevent confirmation bias
    const verifyStart = Date.now();
    let verificationResult;
    try {
      verificationResult = await verify(
        synthesisResult.answer,
        data,
        synthesisResult.answer_sources,
        anthropic,
      );
    } catch (err) {
      verificationResult = {
        final_answer: synthesisResult.answer,
        confidence: 'medium' as const,
        notes: `Verification failed: ${err instanceof Error ? err.message : String(err)}. Returning unverified answer.`,
        modifications: [] as string[],
        flags: ['verification_failed'],
      };
    }
    const verificationDurationMs = Date.now() - verifyStart;
    request.log.info({ stage: 'verification', duration_ms: verificationDurationMs, confidence: verificationResult.confidence });

    const totalDurationMs = Date.now() - pipelineStart;

    const fetchedDataSummary: Record<string, { records: number; success: boolean }> = {};
    for (const [src, result] of Object.entries(data)) {
      fetchedDataSummary[src] = { records: result.record_count, success: result.success };
    }

    // 5. Save to database
    const qaLog = await saveQaLog({
      question,
      userId: body.user_id,
      userName: body.user_name ?? null,
      channelId: body.channel_id ?? null,
      threadTs: body.thread_ts ?? null,
      routerPlan: plan,
      sourcesUsed: plan.sources,
      fetchedDataSummary,
      rawAnswer: synthesisResult.answer,
      answerSources: synthesisResult.answer_sources,
      finalAnswer: verificationResult.final_answer,
      confidence: verificationResult.confidence,
      verificationNotes: verificationResult.notes,
      modifications: verificationResult.modifications,
      flags: verificationResult.flags,
      durationMs: totalDurationMs,
      routerDurationMs,
      fetchDurationMs,
      synthesisDurationMs,
      verificationDurationMs,
    });

    request.log.info({ stage: 'total', duration_ms: totalDurationMs, qa_log_id: qaLog.id });

    return {
      answer: verificationResult.final_answer,
      confidence: verificationResult.confidence,
      sources_used: plan.sources,
      qa_log_id: qaLog.id,
      verification_notes: verificationResult.notes,
    };
  } catch (err) {
    const totalDurationMs = Date.now() - pipelineStart;
    request.log.error({ stage: 'pipeline_error', error: err instanceof Error ? err.message : String(err) });

    try {
      const qaLog = await saveQaLog({
        question,
        userId: body.user_id,
        userName: body.user_name ?? null,
        channelId: body.channel_id ?? null,
        threadTs: body.thread_ts ?? null,
        routerPlan: {},
        sourcesUsed: [],
        fetchedDataSummary: {},
        finalAnswer: `I wasn't able to fully answer this question. ${err instanceof Error ? err.message : String(err)}`,
        confidence: 'error',
        durationMs: totalDurationMs,
      });

      return reply.code(500).send({
        answer: `I wasn't able to fully answer this question. ${err instanceof Error ? err.message : String(err)}`,
        confidence: 'error',
        sources_used: [],
        qa_log_id: qaLog.id,
        verification_notes: 'Pipeline failed.',
      });
    } catch {
      return reply.code(500).send({
        answer: 'An internal error occurred while processing your question.',
        confidence: 'error',
        sources_used: [],
        qa_log_id: null,
        verification_notes: 'Pipeline failed and error logging failed.',
      });
    }
  }
});

app.post('/feedback', async (request) => {
  const body = feedbackRequestSchema.parse(request.body);
  const row = await saveFeedback(
    body.qa_log_id,
    body.user_id,
    body.rating,
    body.comment ?? undefined,
  );
  return { status: 'saved', feedback_id: row.id };
});

app.patch<{ Params: { id: string } }>('/feedback/:id', async (request) => {
  const body = feedbackCommentSchema.parse(request.body);
  const row = await updateFeedbackComment(request.params.id, body.comment);
  if (!row) {
    return { error: 'Feedback not found' };
  }
  return { status: 'updated', feedback_id: row.id };
});

app.get('/health', async () => {
  return { status: 'ok', index_loaded: docsRag.isLoaded() };
});

app.addHook('onReady', async () => {
  initDb();
  await migrateDb();
  app.log.info('Database tables ready');
  try {
    docsRag.loadIndex(config.FAISS_INDEX_PATH, config.CHUNKS_METADATA_PATH);
    app.log.info('FAISS index loaded');
  } catch (err) {
    app.log.warn({ err }, 'FAISS index not available — docs search will be disabled');
  }
  anthropic = new Anthropic();
  app.log.info('Application ready');
});

app.addHook('onClose', async () => {
  await closeDb();
});

const start = async () => {
  try {
    await app.listen({ port: config.PORT, host: '0.0.0.0' });
  } catch (err) {
    app.log.fatal(err);
    process.exit(1);
  }
};

start();
