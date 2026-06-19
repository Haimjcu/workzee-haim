import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import type { RoutePlan } from './router-schemas.js';
import type { FetchResult } from '../fetchers/types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const PROMPTS_DIR = join(__dirname, '../prompts');

function loadPrompt(filename: string): string {
  return readFileSync(join(PROMPTS_DIR, filename), 'utf-8');
}

function loadPromptIfExists(filename: string): string | null {
  const filepath = join(PROMPTS_DIR, filename);
  if (!existsSync(filepath)) return null;
  return readFileSync(filepath, 'utf-8');
}

const SOURCE_RULES_MAP: Record<string, string> = {
  hubspot: 'synthesis/hubspot-rules.md',
  zendesk: 'synthesis/zendesk-rules.md',
  bigquery: 'synthesis/bigquery-rules.md',
  docs: 'synthesis/vector-docs-rules.md',
};

function buildSynthesisPrompt(
  sources: string[],
  processHints: string[],
): string {
  const base = loadPrompt('synthesis/base.md');

  const sourceRules = sources
    .map((s) => {
      const file = SOURCE_RULES_MAP[s];
      if (!file) return null;
      const content = loadPromptIfExists(file);
      if (!content) return null;
      return `<${s}_rules>\n${content}\n</${s}_rules>`;
    })
    .filter(Boolean)
    .join('\n\n');

  const processRules = processHints
    .map((hint) => {
      const sanitized = hint.replace(/[^a-z0-9_-]/gi, '');
      if (!sanitized) return null;
      const content = loadPromptIfExists(`processes/process_${sanitized}.md`);
      if (!content) return null;
      return `<process_${sanitized}>\n${content}\n</process_${sanitized}>`;
    })
    .filter(Boolean)
    .join('\n\n');

  let prompt = `<synthesis_rules>\n${base}\n</synthesis_rules>`;

  if (sourceRules) {
    prompt += `\n\n<source_context>\n${sourceRules}\n</source_context>`;
  }

  if (processRules) {
    prompt += `\n\n<process_context>\n${processRules}\n</process_context>`;
  }

  return prompt;
}

const answerSourceSchema = z.object({
  source: z.string(),
  detail: z.string(),
});

const synthesisResultSchema = z.object({
  answer: z.string(),
  answer_sources: z.array(answerSourceSchema).default([]),
  data_gaps: z.string().default(''),
  suggested_followups: z.array(z.string()).default([]),
});

export type SynthesisResult = z.infer<typeof synthesisResultSchema>;

const MAX_SOURCE_DATA_LENGTH = 5000;

export async function synthesize(
  question: string,
  plan: RoutePlan,
  data: Record<string, FetchResult>,
  client: Anthropic,
): Promise<SynthesisResult> {
  const dataSections: string[] = [];

  for (const [source, result] of Object.entries(data)) {
    if (!result.success) {
      dataSections.push(
        `=== DATA FROM ${source.toUpperCase()} ===\nERROR: ${result.error}`,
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
      `=== DATA FROM ${source.toUpperCase()} ===\n` +
        `Records: ${result.record_count}\n` +
        `Query: ${result.query_used}\n` +
        `Data: ${dataJson}`,
    );
  }

  const userMessage =
    `QUESTION:\n${question}\n\n` +
    `FETCH PLAN:\n${JSON.stringify(plan, null, 2)}\n\n` +
    dataSections.join('\n\n');

  const systemPrompt = buildSynthesisPrompt(
    plan.sources,
    plan.process_hints ?? [],
  );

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
  const validated = synthesisResultSchema.parse(parsed);

  return validated;
}
