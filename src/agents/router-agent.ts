import Anthropic from '@anthropic-ai/sdk';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { routePlanSchema, type RoutePlan } from './router-schemas.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

function loadPrompt(filename: string): string {
  return readFileSync(join(__dirname, '../prompts', filename), 'utf-8');
}

export async function plan(
  question: string,
  client: Anthropic,
): Promise<RoutePlan> {
  const systemPrompt = loadPrompt('router-rules.md');

  const response = await client.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 1024,
    system: systemPrompt,
    messages: [{ role: 'user', content: question }],
  });

  const text = (response.content[0] as { type: 'text'; text: string }).text;
  const cleaned = text
    .replace(/^\s*```(?:json)?\s*\n?/, '')
    .replace(/\n?\s*```\s*$/, '')
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(`Router returned invalid JSON: ${cleaned.slice(0, 500)}`);
  }

  return routePlanSchema.parse(parsed);
}
