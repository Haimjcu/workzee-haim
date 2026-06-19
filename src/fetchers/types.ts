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

export function makeFetchResult(partial: Partial<FetchResult> & { source: string }): FetchResult {
  return {
    source: partial.source,
    success: partial.success ?? false,
    error: partial.error ?? null,
    data: partial.data ?? {},
    record_count: partial.record_count ?? 0,
    query_used: partial.query_used ?? '',
    duration_ms: partial.duration_ms ?? 0,
  };
}
