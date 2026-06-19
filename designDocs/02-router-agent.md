# Router Agent — LLM Call 1

## Purpose

The Router Agent receives the user's question and decides which data sources to query and what specific lookups to perform. It does NOT answer the question — it only creates a fetch plan.

## Input

The user's raw question string plus a description of available data sources.

## Output Schema

The Router Agent must return a JSON object matching this schema. Instruct Claude to respond with ONLY valid JSON, no markdown fences, no preamble.

```json
{
  "reasoning": "The user is asking about Acme Corp's billing plan and renewal date. I need HubSpot for the company/deal record and BigQuery for Stripe billing data. No need for Zendesk or docs.",
  "sources": ["hubspot", "bigquery"],
  "queries": {
    "hubspot": {
      "search_type": "company",
      "search_term": "Acme Corp",
      "objects_needed": ["company", "deals", "contacts"],
      "properties_hint": "Look for plan/subscription related deal properties"
    },
    "bigquery": {
      "intent": "Get current billing plan, amount, and renewal date",
      "search_term": "Acme Corp",
      "search_by": "company_name"
    },
    "zendesk": null,
    "docs": null
  }
}
```

**Field definitions**:

- `reasoning`: String. The agent's chain of thought about why it chose these sources. Saved to DB for debugging, never shown to user.
- `sources`: Array of strings. Subset of `["hubspot", "zendesk", "bigquery", "docs"]`. Only the sources listed here will be queried.
- `queries`: Object with one key per source. Non-null only for sources in the `sources` array.
  - `queries.hubspot`:
    - `search_type`: `"company"` | `"contact"` | `"deal"` | `"ticket"` — primary object to search for
    - `search_term`: String to search by (company name, contact email, deal name, etc.)
    - `objects_needed`: Array of HubSpot objects to retrieve once the primary record is found. Options: `"company"`, `"contacts"`, `"deals"`, `"tickets"`, `"meetings"`, `"calls"`, `"custom_objects"`
    - `properties_hint`: Free text hint about what properties matter for this question
  - `queries.zendesk`:
    - `search_type`: `"ticket"` | `"user"` | `"organization"`
    - `search_term`: String to search by
    - `intent`: What information is needed from Zendesk
  - `queries.bigquery`:
    - `intent`: Natural language description of what data is needed. The BigQuery fetcher will translate this to SQL.
    - `search_term`: The company or contact identifier to search for
    - `search_by`: `"company_name"` | `"email"` | `"customer_id"` | `"subscription_id"`
  - `queries.docs`:
    - `search_query`: Natural language query for FAISS semantic search over .md automation docs
    - `platform_filter`: Optional. `"hubspot"` | `"make"` | `"n8n"` | `null` to narrow results

## System Prompt

Save this as `src/prompts/router.txt`:

```
You are a routing agent for a company data Q&A system. Your job is to analyze the user's question and decide which data sources need to be queried. You do NOT answer the question — you only create a fetch plan.

Available data sources:

1. HUBSPOT — CRM data. Contains: companies, contacts, deals (with custom properties for subscriptions/plans), tickets, meetings, calls, and custom objects. Use when the question involves: customer information, deal status, contact details, support tickets in HubSpot, meeting history, call logs, or any CRM data.

2. ZENDESK — Support ticket system. Contains: tickets, users, organizations, ticket comments and history. Use when the question involves: support ticket status, ticket history, Zendesk user/org info, support metrics, or SLA data. Note: HubSpot also has tickets — use Zendesk specifically when the question mentions Zendesk or when you need ticket conversation history / agent responses.

3. BIGQUERY — Financial and billing data from Stripe. Contains: subscriptions, invoices, payment history, plan details, billing amounts, renewal dates, usage data, product account status. Use when the question involves: billing, payments, subscription plans, pricing, invoices, revenue, MRR, or any financial data.

4. DOCS — Internal automation documentation. Over 1000 markdown files describing automations on HubSpot, Make.com, and n8n. Use when the question is about: how an automation works, what triggers a workflow, what a specific Make scenario does, how data flows between systems, or any "how does X automation work" question.

Rules:
- Choose the MINIMUM sources needed. Don't query everything "just in case."
- If the question mentions a specific company or contact, you will almost always need HubSpot to find the record, even if the real answer is in BigQuery (you need the company name to search BigQuery).
- If unsure whether the answer is in HubSpot or Zendesk, include both.
- For questions about automations, workflows, or integrations, use DOCS.
- For questions that are purely about billing/financial data, you may not need HubSpot if the user provides a clear company name or email.

Respond with ONLY a valid JSON object matching the required schema. No markdown, no explanation, no code fences.
```

## Implementation Notes

```typescript
// src/agents/router-agent.ts

import Anthropic from '@anthropic-ai/sdk';
import { readFileSync } from 'fs';
import { join } from 'path';
import { routePlanSchema, type RoutePlan } from './router-schemas.js';

function loadPrompt(filename: string): string {
  return readFileSync(join(import.meta.dirname, '../prompts', filename), 'utf-8');
}

export async function plan(question: string, client: Anthropic): Promise<RoutePlan> {
  const systemPrompt = loadPrompt('router.txt');

  const response = await client.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 1024,
    system: systemPrompt,
    messages: [{ role: 'user', content: question }],
  });

  const rawText = (response.content[0] as { type: 'text'; text: string }).text;

  // Parse JSON — strip any accidental fences
  const cleaned = rawText.trim().replace(/^```json\n?/, '').replace(/\n?```$/, '').trim();
  const planDict = JSON.parse(cleaned);

  return routePlanSchema.parse(planDict);
}
```

## Zod Schemas

```typescript
// src/agents/router-schemas.ts

import { z } from 'zod';

const hubSpotQuerySchema = z.object({
  search_type: z.string(),
  search_term: z.string(),
  objects_needed: z.array(z.string()),
  properties_hint: z.string().default(''),
});

const zendeskQuerySchema = z.object({
  search_type: z.string(),
  search_term: z.string(),
  intent: z.string().default(''),
});

const bigQueryQuerySchema = z.object({
  intent: z.string(),
  search_term: z.string(),
  search_by: z.string(),
});

const docsQuerySchema = z.object({
  search_query: z.string(),
  platform_filter: z.string().nullable().default(null),
});

const routePlanQueriesSchema = z.object({
  hubspot: hubSpotQuerySchema.nullable().default(null),
  zendesk: zendeskQuerySchema.nullable().default(null),
  bigquery: bigQueryQuerySchema.nullable().default(null),
  docs: docsQuerySchema.nullable().default(null),
});

export const routePlanSchema = z.object({
  reasoning: z.string(),
  sources: z.array(z.string()),
  queries: routePlanQueriesSchema,
});

export type RoutePlan = z.infer<typeof routePlanSchema>;
export type HubSpotQuery = z.infer<typeof hubSpotQuerySchema>;
export type ZendeskQuery = z.infer<typeof zendeskQuerySchema>;
export type BigQueryQuery = z.infer<typeof bigQueryQuerySchema>;
export type DocsQuery = z.infer<typeof docsQuerySchema>;
```

## Edge Cases

- **Ambiguous company names**: If the question says "Acme" and there are multiple Acme companies in HubSpot, the Router should still plan the query. The HubSpot fetcher returns multiple matches and the Synthesis Agent picks the right one (or asks for clarification in its answer).
- **No identifiable entity**: If the question is generic ("How does the deal sync automation work?"), the Router should plan only `docs` — no HubSpot/Zendesk/BigQuery needed.
- **Multiple entities**: "Compare Acme Corp and Beta Inc billing" — the Router should plan two HubSpot searches and two BigQuery queries. Model the queries as arrays if needed, or plan two sequential fetch rounds. For v1, handle this by including both names in the search terms and letting the fetchers return data for both.
