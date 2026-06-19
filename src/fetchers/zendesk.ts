import { getConfig } from '../config.js';
import { makeFetchResult, type FetchResult } from './types.js';
import type { ZendeskQuery } from '../agents/router-schemas.js';

function zendeskFetch(path: string): Promise<Response> {
  const config = getConfig();
  const credentials = Buffer.from(
    `${config.ZENDESK_EMAIL}/token:${config.ZENDESK_API_TOKEN}`,
  ).toString('base64');

  return fetch(`https://${config.ZENDESK_SUBDOMAIN}.zendesk.com${path}`, {
    headers: {
      Authorization: `Basic ${credentials}`,
      'Content-Type': 'application/json',
    },
  });
}

export async function fetchZendesk(query: ZendeskQuery): Promise<FetchResult> {
  const start = Date.now();
  try {
    const searchTerm = encodeURIComponent(`${query.search_term} type:${query.search_type}`);
    const searchRes = await zendeskFetch(`/api/v2/search.json?query=${searchTerm}`);

    if (!searchRes.ok) {
      const errText = await searchRes.text();
      return makeFetchResult({
        source: 'zendesk',
        success: false,
        error: `Zendesk search failed (${searchRes.status}): ${errText}`,
        query_used: `GET /api/v2/search.json?query=${query.search_term}+type:${query.search_type}`,
        duration_ms: Date.now() - start,
      });
    }

    const searchData = await searchRes.json();
    const records = (searchData.results ?? []).slice(0, 10);

    // For tickets: fetch comments for first 5
    if (query.search_type === 'ticket') {
      const ticketsWithComments = await Promise.all(
        records.slice(0, 5).map(async (ticket: { id: number }) => {
          try {
            const commentsRes = await zendeskFetch(
              `/api/v2/tickets/${ticket.id}/comments.json`,
            );
            if (commentsRes.ok) {
              const commentsData = await commentsRes.json();
              return {
                ...ticket,
                comments: (commentsData.comments ?? []).slice(0, 10),
              };
            }
          } catch {
            // ignore comment fetch errors
          }
          return ticket;
        }),
      );

      // Replace first 5 with enriched versions, keep the rest
      const enrichedRecords = [
        ...ticketsWithComments,
        ...records.slice(5),
      ];

      return makeFetchResult({
        source: 'zendesk',
        success: true,
        record_count: enrichedRecords.length,
        data: { records: enrichedRecords },
        query_used: `GET /api/v2/search.json?query=${query.search_term}+type:${query.search_type}`,
        duration_ms: Date.now() - start,
      });
    }

    return makeFetchResult({
      source: 'zendesk',
      success: true,
      record_count: records.length,
      data: { records },
      query_used: `GET /api/v2/search.json?query=${query.search_term}+type:${query.search_type}`,
      duration_ms: Date.now() - start,
    });
  } catch (err) {
    return makeFetchResult({
      source: 'zendesk',
      success: false,
      error: err instanceof Error ? err.message : String(err),
      query_used: `GET /api/v2/search.json?query=${query.search_term}+type:${query.search_type}`,
      duration_ms: Date.now() - start,
    });
  }
}
