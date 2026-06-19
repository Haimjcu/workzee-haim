# Data Fetchers — HubSpot, Zendesk, BigQuery, FAISS

## Overview

Each fetcher is a standalone async module that takes a query from the Router Agent's plan and returns structured data. Fetchers do NOT use LLM calls — they are deterministic API/query operations. All fetchers share a common return format.

## Common Return Format

Every fetcher returns a `FetchResult` object:

```typescript
// src/fetchers/types.ts

import { z } from 'zod';

export const fetchResultSchema = z.object({
  source: z.string(),
  success: z.boolean(),
  error: z.string().nullable().default(null),
  data: z.record(z.any()).default({}),
  record_count: z.number().default(0),
  query_used: z.string().default(''),
  duration_ms: z.number().default(0),
});

export type FetchResult = z.infer<typeof fetchResultSchema>;
```

## HubSpot Fetcher

**File**: `src/fetchers/hubspot.ts`

**Auth**: HubSpot Private App token via `HUBSPOT_ACCESS_TOKEN`. Sent as `Authorization: Bearer {token}` header.

**Base URL**: `https://api.hubapi.com`

**Flow**:

1. Search for the primary record using HubSpot Search API:
   - `POST /crm/v3/objects/{object_type}/search`
   - Body: `{"filterGroups": [{"filters": [{"propertyName": "name", "operator": "CONTAINS_TOKEN", "value": search_term}]}], "properties": [...], "limit": 5}`
   - For contacts, search by `email` or `firstname`/`lastname`
   - For companies, search by `name` or `domain`

2. Once the primary record is found, fetch associated objects using the Associations API:
   - `GET /crm/v4/objects/{from_object}/{record_id}/associations/{to_object}`
   - Then batch-read those associated records:
   - `POST /crm/v3/objects/{object_type}/batch/read`

3. For each object type in `objects_needed`, fetch the relevant records and their properties.

**Implementation**:

```typescript
// src/fetchers/hubspot.ts

import { getConfig } from '../config.js';
import type { FetchResult } from './types.js';
import type { HubSpotQuery } from '../agents/router-schemas.js';

const BASE_URL = 'https://api.hubapi.com';

async function hubspotFetch(path: string, options: RequestInit = {}): Promise<any> {
  const config = getConfig();
  const response = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: {
      'Authorization': `Bearer ${config.HUBSPOT_ACCESS_TOKEN}`,
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });
  if (!response.ok) {
    throw new Error(`HubSpot API error: ${response.status} ${response.statusText}`);
  }
  return response.json();
}

export async function fetchHubSpot(query: HubSpotQuery): Promise<FetchResult> {
  const start = Date.now();
  try {
    // 1. Search for primary record
    const searchResult = await hubspotFetch(`/crm/v3/objects/${query.search_type}/search`, {
      method: 'POST',
      body: JSON.stringify({
        filterGroups: [{
          filters: [{
            propertyName: query.search_type === 'contact' ? 'email' : 'name',
            operator: 'CONTAINS_TOKEN',
            value: query.search_term,
          }],
        }],
        limit: 5,
      }),
    });

    if (searchResult.total === 0) {
      return {
        source: 'hubspot',
        success: true,
        error: null,
        data: { note: `No ${query.search_type} found matching '${query.search_term}'` },
        record_count: 0,
        query_used: `${query.search_type} search: '${query.search_term}'`,
        duration_ms: Date.now() - start,
      };
    }

    const primaryRecord = searchResult.results[0];

    // 2. Fetch associated objects
    const associatedRecords: Record<string, any[]> = {};
    for (const objectType of query.objects_needed) {
      if (objectType === query.search_type) continue;
      const assocResult = await hubspotFetch(
        `/crm/v4/objects/${query.search_type}/${primaryRecord.id}/associations/${objectType}`
      );
      if (assocResult.results?.length) {
        const ids = assocResult.results.map((r: any) => r.toObjectId);
        const batchResult = await hubspotFetch(`/crm/v3/objects/${objectType}/batch/read`, {
          method: 'POST',
          body: JSON.stringify({ inputs: ids.map((id: string) => ({ id })) }),
        });
        associatedRecords[objectType] = batchResult.results ?? [];
      } else {
        associatedRecords[objectType] = [];
      }
    }

    return {
      source: 'hubspot',
      success: true,
      error: null,
      data: {
        primary_record: {
          object_type: query.search_type,
          id: primaryRecord.id,
          properties: primaryRecord.properties,
        },
        associated_records: associatedRecords,
      },
      record_count: 1 + Object.values(associatedRecords).reduce((sum, arr) => sum + arr.length, 0),
      query_used: `${query.search_type} search: '${query.search_term}'`,
      duration_ms: Date.now() - start,
    };
  } catch (error) {
    return {
      source: 'hubspot',
      success: false,
      error: String(error),
      data: {},
      record_count: 0,
      query_used: `${query.search_type} search: '${query.search_term}'`,
      duration_ms: Date.now() - start,
    };
  }
}
```

**Properties to always fetch per object type**:

- **Company**: `name`, `domain`, `industry`, `numberofemployees`, `annualrevenue`, `lifecyclestage`, `hubspot_owner_id`, `createdate`, `hs_lastmodifieddate`, plus any custom properties related to subscription/plan status
- **Contact**: `email`, `firstname`, `lastname`, `phone`, `jobtitle`, `lifecyclestage`, `hubspot_owner_id`, `associatedcompanyid`
- **Deal**: `dealname`, `dealstage`, `amount`, `closedate`, `pipeline`, `hubspot_owner_id`, `hs_lastmodifieddate`, plus custom properties (the Router's `properties_hint` tells you what to look for)
- **Ticket**: `subject`, `content`, `hs_pipeline`, `hs_pipeline_stage`, `hs_ticket_priority`, `createdate`, `hs_lastmodifieddate`
- **Meetings**: `hs_meeting_title`, `hs_meeting_start_time`, `hs_meeting_end_time`, `hs_meeting_outcome`
- **Calls**: `hs_call_title`, `hs_call_duration`, `hs_call_direction`, `hs_timestamp`

**Custom objects**: For custom objects, first list schemas via `GET /crm/v3/schemas` to discover available custom objects and their properties. Cache the schema list on startup to avoid repeated calls.

**Return data structure**:
```json
{
  "source": "hubspot",
  "success": true,
  "data": {
    "primary_record": {
      "object_type": "company",
      "id": "123456",
      "properties": { "name": "Acme Corp", "domain": "acme.com" }
    },
    "associated_records": {
      "contacts": [ { "id": "789", "properties": {} } ],
      "deals": [ { "id": "456", "properties": {} } ],
      "tickets": []
    }
  },
  "record_count": 4,
  "query_used": "company search: 'Acme Corp'"
}
```

**Error handling**: If the search returns 0 results, set `success: true` but `record_count: 0` and add a note in `data`: `{"note": "No company found matching 'Acme Corp'"}`. Only set `success: false` for actual API errors (auth failures, rate limits, timeouts).

**Rate limits**: HubSpot has a 100 requests/10 seconds limit for private apps. Add a simple semaphore or rate limiter. For this use case (one question at a time), this is unlikely to be hit.

---

## Zendesk Fetcher

**File**: `src/fetchers/zendesk.ts`

**Auth**: Zendesk API token auth. Use `{email}/token` as username and the API token as password. Send as HTTP Basic auth.

**Base URL**: `https://{ZENDESK_SUBDOMAIN}.zendesk.com/api/v2`

**Flow**:

1. Search for records using Zendesk Search API:
   - `GET /api/v2/search.json?query={search_term}+type:{type}`
   - Type can be `ticket`, `user`, or `organization`
   - The search query supports field-specific searches: `subject:billing requester:jane@acme.com`

2. For tickets, also fetch comments (the conversation):
   - `GET /api/v2/tickets/{id}/comments.json`
   - Include the first 10 comments max to keep context manageable

3. For organizations, also fetch users in that org:
   - `GET /api/v2/organizations/{id}/users.json`

**Implementation**:

```typescript
// src/fetchers/zendesk.ts

import { getConfig } from '../config.js';
import type { FetchResult } from './types.js';
import type { ZendeskQuery } from '../agents/router-schemas.js';

function getBaseUrl(): string {
  const config = getConfig();
  return `https://${config.ZENDESK_SUBDOMAIN}.zendesk.com/api/v2`;
}

function getAuthHeader(): string {
  const config = getConfig();
  const credentials = Buffer.from(`${config.ZENDESK_EMAIL}/token:${config.ZENDESK_API_TOKEN}`).toString('base64');
  return `Basic ${credentials}`;
}

async function zendeskFetch(path: string): Promise<any> {
  const response = await fetch(`${getBaseUrl()}${path}`, {
    headers: { 'Authorization': getAuthHeader() },
  });
  if (!response.ok) {
    throw new Error(`Zendesk API error: ${response.status} ${response.statusText}`);
  }
  return response.json();
}

export async function fetchZendesk(query: ZendeskQuery): Promise<FetchResult> {
  const start = Date.now();
  try {
    const searchUrl = `/search.json?query=${encodeURIComponent(query.search_term)}+type:${query.search_type}`;
    const searchResult = await zendeskFetch(searchUrl);

    const records = searchResult.results?.slice(0, 10) ?? [];

    // For tickets, fetch comments
    if (query.search_type === 'ticket') {
      for (const ticket of records.slice(0, 5)) {
        const commentsResult = await zendeskFetch(`/tickets/${ticket.id}/comments.json`);
        ticket.comments = commentsResult.comments?.slice(0, 10) ?? [];
      }
    }

    return {
      source: 'zendesk',
      success: true,
      error: null,
      data: { records },
      record_count: records.length,
      query_used: `type:${query.search_type} ${query.search_term}`,
      duration_ms: Date.now() - start,
    };
  } catch (error) {
    return {
      source: 'zendesk',
      success: false,
      error: String(error),
      data: {},
      record_count: 0,
      query_used: `type:${query.search_type} ${query.search_term}`,
      duration_ms: Date.now() - start,
    };
  }
}
```

**Return data structure**:
```json
{
  "source": "zendesk",
  "success": true,
  "data": {
    "records": [
      {
        "type": "ticket",
        "id": 12345,
        "subject": "Cannot access billing portal",
        "status": "open",
        "priority": "high",
        "created_at": "2026-01-15T...",
        "updated_at": "2026-01-16T...",
        "requester": { "name": "Jane Doe", "email": "jane@acme.com" },
        "assignee": { "name": "Support Agent", "email": "agent@company.com" },
        "comments": [
          { "body": "I can't log into the billing portal...", "author": "Jane Doe", "created_at": "..." },
          { "body": "I've reset your access...", "author": "Support Agent", "created_at": "..." }
        ]
      }
    ]
  },
  "record_count": 1,
  "query_used": "type:ticket requester:jane@acme.com"
}
```

**Limit results**: Return max 10 tickets or 5 organizations/users. If more exist, note it: `"truncated": true, "total_count": 47`.

---

## BigQuery Fetcher

**File**: `src/fetchers/bigquery.ts`

**Auth**: Google Cloud service account JSON credentials. Set `GOOGLE_APPLICATION_CREDENTIALS` env var pointing to the credentials file. The `@google-cloud/bigquery` library auto-detects it.

**Approach**: The Router Agent provides a natural language `intent` and a `search_term`. The BigQuery fetcher has a set of pre-built query templates that cover common questions. It selects the right template based on the intent.

**Do NOT generate arbitrary SQL from the intent.** Use parameterized templates only. This prevents SQL injection and hallucinated table/column names.

**Query templates** (adjust table/column names to match your actual BigQuery schema):

```typescript
// src/fetchers/bigquery.ts

import { BigQuery } from '@google-cloud/bigquery';
import { getConfig } from '../config.js';
import type { FetchResult } from './types.js';
import type { BigQueryQuery } from '../agents/router-schemas.js';

const TEMPLATES: Record<string, string> = {
  subscription_status: `
    SELECT s.subscription_id, s.status, s.plan_name, s.plan_amount,
           s.current_period_start, s.current_period_end, s.cancel_at,
           c.name as customer_name, c.email
    FROM \`@projectId.stripe.subscriptions\` s
    JOIN \`@projectId.stripe.customers\` c ON s.customer_id = c.customer_id
    WHERE LOWER(c.name) LIKE LOWER(@search_term)
       OR LOWER(c.email) LIKE LOWER(@search_term)
    ORDER BY s.current_period_end DESC
    LIMIT 10
  `,

  billing_history: `
    SELECT i.invoice_id, i.amount_due, i.amount_paid, i.status,
           i.period_start, i.period_end, i.created,
           c.name as customer_name
    FROM \`@projectId.stripe.invoices\` i
    JOIN \`@projectId.stripe.customers\` c ON i.customer_id = c.customer_id
    WHERE LOWER(c.name) LIKE LOWER(@search_term)
       OR LOWER(c.email) LIKE LOWER(@search_term)
    ORDER BY i.created DESC
    LIMIT 20
  `,

  product_usage: `
    SELECT u.customer_id, u.product_name, u.usage_quantity,
           u.period_start, u.period_end,
           c.name as customer_name
    FROM \`@projectId.stripe.usage_records\` u
    JOIN \`@projectId.stripe.customers\` c ON u.customer_id = c.customer_id
    WHERE LOWER(c.name) LIKE LOWER(@search_term)
       OR LOWER(c.email) LIKE LOWER(@search_term)
    ORDER BY u.period_end DESC
    LIMIT 20
  `,

  account_status: `
    SELECT c.customer_id, c.name, c.email, c.created, c.delinquent,
           s.plan_name, s.status as subscription_status,
           s.current_period_end as renewal_date
    FROM \`@projectId.stripe.customers\` c
    LEFT JOIN \`@projectId.stripe.subscriptions\` s ON c.customer_id = s.customer_id
    WHERE LOWER(c.name) LIKE LOWER(@search_term)
       OR LOWER(c.email) LIKE LOWER(@search_term)
    LIMIT 10
  `,
};
```

**Template selection logic**: Use keyword matching on the `intent` string:
- "billing", "invoice", "payment", "charge" → `billing_history`
- "subscription", "plan", "renewal", "cancel" → `subscription_status`
- "usage", "consumption", "utilization" → `product_usage`
- Default fallback → `account_status`

If the intent doesn't clearly match a template, run `account_status` as a safe default — it returns the broadest overview.

**Executing queries**:

```typescript
function selectTemplate(intent: string): string {
  const lower = intent.toLowerCase();
  if (/billing|invoice|payment|charge/.test(lower)) return 'billing_history';
  if (/subscription|plan|renewal|cancel/.test(lower)) return 'subscription_status';
  if (/usage|consumption|utilization/.test(lower)) return 'product_usage';
  return 'account_status';
}

export async function fetchBigQuery(query: BigQueryQuery): Promise<FetchResult> {
  const start = Date.now();
  const config = getConfig();
  const bigquery = new BigQuery({ projectId: config.BIGQUERY_PROJECT_ID });

  const templateName = selectTemplate(query.intent);
  const sql = TEMPLATES[templateName].replaceAll('@projectId', config.BIGQUERY_PROJECT_ID);

  try {
    const [rows] = await bigquery.query({
      query: sql,
      params: { search_term: `%${query.search_term}%` },
    });

    return {
      source: 'bigquery',
      success: true,
      error: null,
      data: { template_used: templateName, rows },
      record_count: rows.length,
      query_used: `${templateName} WHERE name LIKE '%${query.search_term}%'`,
      duration_ms: Date.now() - start,
    };
  } catch (error) {
    return {
      source: 'bigquery',
      success: false,
      error: String(error),
      data: {},
      record_count: 0,
      query_used: `${templateName} for '${query.search_term}'`,
      duration_ms: Date.now() - start,
    };
  }
}
```

**Return data structure**:
```json
{
  "source": "bigquery",
  "success": true,
  "data": {
    "template_used": "subscription_status",
    "rows": [
      {
        "subscription_id": "sub_abc123",
        "status": "active",
        "plan_name": "Enterprise Annual",
        "plan_amount": 50400,
        "current_period_start": "2025-03-15",
        "current_period_end": "2026-03-15",
        "customer_name": "Acme Corp",
        "email": "billing@acme.com"
      }
    ]
  },
  "record_count": 1,
  "query_used": "subscription_status WHERE name LIKE '%Acme Corp%'"
}
```

**Important**: The BigQuery table names and column names in the templates above are placeholders. You will need to inspect the actual BigQuery schema (run `SELECT column_name, data_type FROM INFORMATION_SCHEMA.COLUMNS WHERE table_name = '...'`) and adjust the templates to match your actual table structure.

---

## FAISS / Docs RAG Fetcher

**File**: `src/fetchers/docs-rag.ts`

**How it works**: The FAISS index is loaded into memory on app startup. At query time, embed the search query with OpenAI's embedding model, search the FAISS index for nearest neighbors, and return the matching chunks with metadata.

**Dependencies**: `faiss-node`, `openai`

**Flow**:

```typescript
// src/fetchers/docs-rag.ts

import { IndexFlatL2 } from 'faiss-node';
import { readFileSync } from 'fs';
import OpenAI from 'openai';
import type { FetchResult } from './types.js';
import type { DocsQuery } from '../agents/router-schemas.js';

interface ChunkMetadata {
  text: string;
  filename: string;
  platform: string;
  section: string;
}

class DocsRAG {
  private index: IndexFlatL2 | null = null;
  private chunks: ChunkMetadata[] = [];
  private openai = new OpenAI();

  loadIndex(indexPath: string, metadataPath: string): void {
    this.index = IndexFlatL2.read(indexPath);
    this.chunks = JSON.parse(readFileSync(metadataPath, 'utf-8'));
  }

  async search(query: DocsQuery): Promise<FetchResult> {
    if (!this.index) throw new Error('FAISS index not loaded');

    const start = Date.now();

    // 1. Embed the query
    const embeddingResponse = await this.openai.embeddings.create({
      model: 'text-embedding-3-small',
      input: query.search_query,
    });
    const queryVector = embeddingResponse.data[0].embedding;

    // 2. Search FAISS — get top 8 results (we'll filter down to 5)
    const searchResult = this.index.search(queryVector, 8);

    // 3. Gather matching chunks
    const results: Array<ChunkMetadata & { distance: number }> = [];
    for (let i = 0; i < searchResult.labels[0].length; i++) {
      const idx = searchResult.labels[0][i];
      if (idx === -1) continue;

      const chunk = this.chunks[idx];

      // Optional: filter by platform
      if (query.platform_filter && chunk.platform !== query.platform_filter) {
        continue;
      }

      results.push({
        ...chunk,
        distance: searchResult.distances[0][i],
      });

      if (results.length >= 5) break;
    }

    return {
      source: 'docs',
      success: true,
      error: null,
      data: { chunks: results },
      record_count: results.length,
      query_used: query.search_query,
      duration_ms: Date.now() - start,
    };
  }
}

export const docsRag = new DocsRAG();
```

**Return data structure**:
```json
{
  "source": "docs",
  "success": true,
  "data": {
    "chunks": [
      {
        "text": "## Deal Stage Sync\n\nThis Make.com scenario runs every 15 minutes. It watches for deal stage changes in HubSpot and syncs them to...",
        "filename": "hubspot-deal-stage-sync.md",
        "platform": "make",
        "section": "Deal Stage Sync",
        "distance": 0.312
      },
      {
        "text": "## Error Handling\n\nIf the HubSpot API returns a 429 rate limit error, the scenario retries after 60 seconds...",
        "filename": "hubspot-deal-stage-sync.md",
        "platform": "make",
        "section": "Error Handling",
        "distance": 0.478
      }
    ]
  },
  "record_count": 2,
  "query_used": "deal stage sync between HubSpot and n8n"
}
```

---

## Parallel Execution

In the main pipeline, run all planned fetchers concurrently:

```typescript
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`Timeout after ${ms}ms`)), ms),
    ),
  ]);
}

interface Fetchers {
  hubspot: { fetch: (query: any) => Promise<FetchResult> };
  zendesk: { fetch: (query: any) => Promise<FetchResult> };
  bigquery: { fetch: (query: any) => Promise<FetchResult> };
  docs: { search: (query: any) => Promise<FetchResult> };
}

async function fetchAll(
  plan: RoutePlan,
  fetchers: Fetchers,
): Promise<Record<string, FetchResult>> {
  const tasks: Record<string, Promise<FetchResult>> = {};

  if (plan.queries.hubspot) {
    tasks.hubspot = withTimeout(fetchers.hubspot.fetch(plan.queries.hubspot), 15000);
  }
  if (plan.queries.zendesk) {
    tasks.zendesk = withTimeout(fetchers.zendesk.fetch(plan.queries.zendesk), 15000);
  }
  if (plan.queries.bigquery) {
    tasks.bigquery = withTimeout(fetchers.bigquery.fetch(plan.queries.bigquery), 15000);
  }
  if (plan.queries.docs) {
    tasks.docs = withTimeout(fetchers.docs.search(plan.queries.docs), 15000);
  }

  const entries = Object.entries(tasks);
  const settled = await Promise.allSettled(entries.map(([, p]) => p));

  const results: Record<string, FetchResult> = {};
  for (let i = 0; i < entries.length; i++) {
    const [sourceName] = entries[i];
    const outcome = settled[i];

    if (outcome.status === 'fulfilled') {
      results[sourceName] = outcome.value;
    } else {
      results[sourceName] = {
        source: sourceName,
        success: false,
        error: String(outcome.reason),
        data: {},
        record_count: 0,
        query_used: '',
        duration_ms: 0,
      };
    }
  }

  return results;
}
```
