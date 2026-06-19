import { z } from 'zod';

export const hubSpotQuerySchema = z.object({
  search_type: z.string(),
  search_term: z.string(),
  search_by: z.enum(['name', 'email', 'account_id', 'hs_object_id', 'domain']).default('name'),
  objects_needed: z.array(z.string()),
  properties_hint: z.string().default(''),
  engagement_ids: z.array(z.object({
    type: z.string(),
    id: z.string(),
  })).default([]),
});

export const zendeskQuerySchema = z.object({
  search_type: z.string(),
  search_term: z.string(),
  intent: z.string().default(''),
});

export const bigQueryQuerySchema = z.object({
  table: z.string(),
  columns: z.array(z.string()).default([]),
  filters: z.string().default(''),
  intent: z.string(),
  search_term: z.string().default(''),
  search_by: z.string().default(''),
});

export const docsQuerySchema = z.object({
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
  queries: routePlanQueriesSchema.default({}),
  process_hints: z.array(z.string()).default([]),
});

export type RoutePlan = z.infer<typeof routePlanSchema>;
export type HubSpotQuery = z.infer<typeof hubSpotQuerySchema>;
export type ZendeskQuery = z.infer<typeof zendeskQuerySchema>;
export type BigQueryQuery = z.infer<typeof bigQueryQuerySchema>;
export type DocsQuery = z.infer<typeof docsQuerySchema>;
