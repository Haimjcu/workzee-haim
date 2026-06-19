import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import type { FetchResult } from '../fetchers/types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

function loadPrompt(filename: string): string {
  return readFileSync(join(__dirname, '../prompts', filename), 'utf-8');
}

const verificationResultSchema = z.object({
  final_answer: z.string(),
  confidence: z.string().default('medium'),
  notes: z.string().default(''),
  modifications: z.array(z.string()).default([]),
  flags: z.array(z.string()).default([]),
});

export type VerificationResult = z.infer<typeof verificationResultSchema>;

interface AnswerSource {
  source: string;
  detail: string;
}

const MAX_SOURCE_DATA_LENGTH = 5000;

export async function verify(
  proposedAnswer: string,
  rawData: Record<string, FetchResult>,
  answerSources: AnswerSource[],
  client: Anthropic,
): Promise<VerificationResult> {
  const dataSections: string[] = [];

  for (const [source, result] of Object.entries(rawData)) {
    if (!result.success) {
      dataSections.push(
        `=== RAW DATA FROM ${source.toUpperCase()} ===\nERROR: ${result.error}`,
      );
      continue;
    }

    let dataJson = JSON.stringify(result.data, null, 2);
    if (dataJson.length > MAX_SOURCE_DATA_LENGTH) {
      dataJson =
        dataJson.slice(0, MAX_SOURCE_DATA_LENGTH) +
        `\n... [TRUNCATED — original length: ${dataJson.length} chars]`;
    }

    dataSections.push(
      `=== RAW DATA FROM ${source.toUpperCase()} ===\n` +
        `Records: ${result.record_count}\n` +
        `Query: ${result.query_used}\n` +
        `Data: ${dataJson}`,
    );
  }

  const sourcesNote = answerSources
    .map((s) => `- ${s.source}: ${s.detail}`)
    .join('\n');

  const userMessage =
    `PROPOSED ANSWER:\n${proposedAnswer}\n\n` +
    `SOURCES CITED:\n${sourcesNote}\n\n` +
    dataSections.join('\n\n');

  const systemPrompt = loadPrompt('verification-rules.md');

  const response = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 2048,
    system: systemPrompt,
    messages: [{ role: 'user', content: userMessage }],
  });

  const text = (response.content[0] as { type: 'text'; text: string }).text;
  const cleaned = text
    .replace(/^\s*```(?:json)?\s*\n?/, '')
    .replace(/\n?\s*```\s*$/, '')
    .trim();

  const parsed = JSON.parse(cleaned);
  const validated = verificationResultSchema.parse(parsed);

  return validated;
}
