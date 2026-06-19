# Synthesis Agent — LLM Call 2

## Purpose

The Synthesis Agent receives the user's original question plus all data retrieved by the fetchers, and composes a clear, accurate answer. This is the core "answering" step.

## Input

- The user's original question
- The Router Agent's plan (so it knows what was searched for)
- All `FetchResult` objects from the data fetchers (including failures)

## Output Schema

```json
{
  "answer": "Acme Corp is on the Enterprise Annual plan at $4,200/month (billed annually at $50,400). The current billing period runs through March 15, 2026. Their primary contact is Jane Doe (jane@acme.com), who is the account admin. They have 3 open support tickets in Zendesk, the most recent about billing portal access.",
  "answer_sources": [
    {"source": "hubspot", "detail": "Company record, 2 deals, 1 contact"},
    {"source": "bigquery", "detail": "Active subscription record from Stripe"}
  ],
  "data_gaps": "No Zendesk data was requested. If the user needs support ticket details, a follow-up query could fetch those.",
  "suggested_followups": [
    "Would you like details on Acme's open support tickets?",
    "Need the full invoice history?"
  ]
}
```

**Field definitions**:
- `answer`: The actual answer text that will be posted to Slack. Should be concise, factual, and formatted for Slack readability (use `*bold*` for emphasis, line breaks for structure). Max ~1500 characters — Slack truncates long messages.
- `answer_sources`: Which data sources contributed to the answer and what data from each was used. For the Verification Agent to cross-reference.
- `data_gaps`: Any information the user might need that wasn't fetched. Helps the user know what else they can ask.
- `suggested_followups`: 1-2 natural follow-up questions. Optional, may be empty array.

## System Prompt

Save as `src/prompts/synthesis.txt`:

```
You are a data analyst for a company. You receive a question from a team member along with data retrieved from the company's systems (HubSpot CRM, Zendesk support, BigQuery/Stripe billing, and internal automation documentation).

Your job is to compose a clear, accurate, and helpful answer based ONLY on the data provided. Do not make up information or fill gaps with assumptions.

Rules:
1. Answer using ONLY the data provided. If the data doesn't contain enough information to fully answer the question, say so explicitly and mention what's missing.
2. Be specific — include actual numbers, dates, names, and statuses from the data. Don't be vague when the data has specifics.
3. If a data source returned an error or no results, mention it: "I wasn't able to retrieve data from [source] — [reason]."
4. Format for Slack: use *bold* for key values, line breaks between logical sections. Keep the answer under 1500 characters.
5. If data from multiple sources conflicts (e.g., different plan names in HubSpot vs BigQuery), flag the discrepancy rather than picking one.
6. Don't editorialize or give advice unless the question asks for it. Stick to reporting what the data shows.
7. Include suggested follow-up questions if the data hints at related information the user might want.

Respond with ONLY a valid JSON object matching the required schema. No markdown fences, no preamble.
```

## How to Pass Data to the Agent

Construct the user message with clear sections for the question and each data source:

```typescript
// src/agents/synthesis-agent.ts

import Anthropic from '@anthropic-ai/sdk';
import { readFileSync } from 'fs';
import { join } from 'path';
import { z } from 'zod';
import type { RoutePlan } from './router-schemas.js';
import type { FetchResult } from '../fetchers/types.js';

const answerSourceSchema = z.object({
  source: z.string(),
  detail: z.string(),
});

const synthesisResultSchema = z.object({
  answer: z.string(),
  answer_sources: z.array(answerSourceSchema),
  data_gaps: z.string().default(''),
  suggested_followups: z.array(z.string()).default([]),
});

export type SynthesisResult = z.infer<typeof synthesisResultSchema>;

function loadPrompt(filename: string): string {
  return readFileSync(join(import.meta.dirname, '../prompts', filename), 'utf-8');
}

export async function synthesize(
  question: string,
  plan: RoutePlan,
  data: Record<string, FetchResult>,
  client: Anthropic,
): Promise<SynthesisResult> {
  // Build the data context string
  const dataSections = Object.entries(data).map(([sourceName, result]) => {
    if (result.success) {
      return (
        `=== DATA FROM ${sourceName.toUpperCase()} ===\n` +
        `Records found: ${result.record_count}\n` +
        `Query used: ${result.query_used}\n` +
        `Data:\n${JSON.stringify(result.data, null, 2)}`
      );
    }
    return (
      `=== DATA FROM ${sourceName.toUpperCase()} ===\n` +
      `ERROR: ${result.error}`
    );
  });

  const userMessage =
    `QUESTION: ${question}\n\n` +
    `FETCH PLAN: The router decided to query: ${plan.sources.join(', ')}\n` +
    `Router reasoning: ${plan.reasoning}\n\n` +
    dataSections.join('\n\n');

  const response = await client.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 2048,
    system: loadPrompt('synthesis.txt'),
    messages: [{ role: 'user', content: userMessage }],
  });

  // Parse response
  const raw = (response.content[0] as { type: 'text'; text: string }).text.trim();
  const cleaned = raw.replace(/^```json\n?/, '').replace(/\n?```$/, '').trim();
  return synthesisResultSchema.parse(JSON.parse(cleaned));
}
```

## Token Budget Considerations

The Synthesis Agent receives the most data. Be mindful of context window limits:

- Claude Sonnet has a 200K token context window — unlikely to be hit
- However, large BigQuery result sets (20+ rows with many columns) or long Zendesk ticket threads can bloat the context
- **Truncation rules**: If a FetchResult's data exceeds 5000 characters when JSON-serialized, truncate it:
  - For BigQuery rows: keep first 10 rows, add note "Showing 10 of {total} rows"
  - For Zendesk comments: keep first 5 comments per ticket
  - For HubSpot associated records: keep first 5 per object type
  - For docs chunks: the fetcher already limits to 5 chunks
- Always note when data has been truncated so the agent knows the full picture isn't available

## Edge Cases

- **No data at all**: If all fetchers failed or returned 0 results, the answer should clearly state this: "I couldn't find any data matching your question. This could mean [company name] doesn't exist in our systems, or the search terms didn't match. Try a different name or email address."
- **Partial data**: If some sources succeeded and others failed, answer with what's available and note the gaps.
- **Conflicting data**: If HubSpot shows a different plan name than BigQuery/Stripe, flag it explicitly rather than silently picking one.
- **Docs-only questions**: If the Router only planned a `docs` query (question about automations), the answer should reference the specific .md files by name so the user can look them up.
