import { getConfig } from '../config.js';
import { makeFetchResult, type FetchResult } from './types.js';
import type { HubSpotQuery } from '../agents/router-schemas.js';
import { resolveOwnerProperties } from '../utils/hubspot-owners.js';

const BASE_URL = 'https://api.hubapi.com';

async function hubspotFetch(path: string, options: RequestInit = {}): Promise<Response> {
  const config = getConfig();
  return fetch(`${BASE_URL}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${config.HUBSPOT_ACCESS_TOKEN}`,
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });
}

async function getAllProperties(objectType: string): Promise<string[]> {
  const res = await hubspotFetch(`/crm/v3/properties/${objectType}`);
  if (!res.ok) return [];
  const data = await res.json();
  return (data.results ?? []).map((p: { name: string }) => p.name);
}

async function getRecordWithHistory(
  objectType: string,
  recordId: string,
  properties: string[],
): Promise<Record<string, unknown> | null> {
  const historyProps = properties.slice(0, 50).join('&propertiesWithHistory=');
  const propsParam = properties.join('&properties=');
  const url = `/crm/v3/objects/${objectType}/${recordId}?properties=${propsParam}&propertiesWithHistory=${historyProps}`;

  const res = await hubspotFetch(url);
  if (!res.ok) return null;
  return res.json();
}

function resolveRecordOwners(record: Record<string, unknown>): Record<string, unknown> {
  const resolved = { ...record };
  if (resolved.properties && typeof resolved.properties === 'object') {
    resolved.properties = resolveOwnerProperties(resolved.properties as Record<string, unknown>);
  }
  if (resolved.propertiesWithHistory && typeof resolved.propertiesWithHistory === 'object') {
    const hist = resolved.propertiesWithHistory as Record<string, unknown>;
    const resolvedHist: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(hist)) {
      if (key.includes('owner') && Array.isArray(val)) {
        resolvedHist[key] = val.map((entry: Record<string, unknown>) => {
          if (typeof entry.value === 'string') {
            return { ...entry, value: resolveOwnerProperties({ [key]: entry.value })[key] };
          }
          return entry;
        });
      } else {
        resolvedHist[key] = val;
      }
    }
    resolved.propertiesWithHistory = resolvedHist;
  }
  return resolved;
}

export async function fetchHubSpot(query: HubSpotQuery): Promise<FetchResult> {
  const start = Date.now();
  try {
    const allProps = await getAllProperties(query.search_type);

    const searchBy = query.search_by ?? 'name';
    const term = query.search_term.trim();

    const SEARCH_BY_CONFIG: Record<string, { propertyName: string; operator: string }> = {
      hs_object_id: { propertyName: 'hs_object_id', operator: 'EQ' },
      account_id: { propertyName: 'account_id', operator: 'EQ' },
      email: { propertyName: 'email', operator: 'CONTAINS_TOKEN' },
      name: { propertyName: query.search_type === 'contacts' ? 'email' : 'name', operator: 'CONTAINS_TOKEN' },
      domain: { propertyName: 'domain', operator: 'EQ' },
    };

    const config = SEARCH_BY_CONFIG[searchBy] ?? SEARCH_BY_CONFIG['name'];

    const searchBody: Record<string, unknown> = {
      filterGroups: [
        {
          filters: [
            {
              propertyName: config.propertyName,
              operator: config.operator,
              value: term,
            },
          ],
        },
      ],
      limit: 10,
      ...(allProps.length > 0 ? { properties: allProps } : {}),
    };

    const searchRes = await hubspotFetch(`/crm/v3/objects/${query.search_type}/search`, {
      method: 'POST',
      body: JSON.stringify(searchBody),
    });

    if (!searchRes.ok) {
      const errText = await searchRes.text();
      return makeFetchResult({
        source: 'hubspot',
        success: false,
        error: `HubSpot search failed (${searchRes.status}): ${errText}`,
        query_used: `POST /crm/v3/objects/${query.search_type}/search term=${query.search_term}`,
        duration_ms: Date.now() - start,
      });
    }

    const searchData = await searchRes.json();
    const results = searchData.results ?? [];

    if (results.length === 0) {
      return makeFetchResult({
        source: 'hubspot',
        success: true,
        record_count: 0,
        data: { note: `No ${query.search_type} found for "${query.search_term}"` },
        query_used: `POST /crm/v3/objects/${query.search_type}/search term=${query.search_term}`,
        duration_ms: Date.now() - start,
      });
    }

    const primaryRecord = results[0];
    const primaryId = primaryRecord.id;

    const recordWithHistory = await getRecordWithHistory(
      query.search_type,
      primaryId,
      allProps,
    );

    const associatedRecords: Record<string, unknown[]> = {};

    for (const objectType of query.objects_needed) {
      const assocRes = await hubspotFetch(
        `/crm/v4/objects/${query.search_type}/${primaryId}/associations/${objectType}`,
      );

      if (!assocRes.ok) continue;

      const assocData = await assocRes.json();
      const associatedIds = (assocData.results ?? []).map((r: { toObjectId: string }) => r.toObjectId);

      if (associatedIds.length === 0) {
        associatedRecords[objectType] = [];
        continue;
      }

      const assocProps = await getAllProperties(objectType);

      const batchRes = await hubspotFetch(`/crm/v3/objects/${objectType}/batch/read`, {
        method: 'POST',
        body: JSON.stringify({
          inputs: associatedIds.map((id: string) => ({ id })),
          ...(assocProps.length > 0 ? { properties: assocProps } : {}),
        }),
      });

      if (batchRes.ok) {
        const batchData = await batchRes.json();
        associatedRecords[objectType] = batchData.results ?? [];
      } else {
        associatedRecords[objectType] = [];
      }
    }

    // Fetch specific engagements by ID if requested
    if (query.engagement_ids && query.engagement_ids.length > 0) {
      for (const eng of query.engagement_ids) {
        const engProps = await getAllProperties(eng.type);
        const engRecord = await getRecordWithHistory(eng.type, eng.id, engProps);
        if (engRecord) {
          const key = `${eng.type}_engagement`;
          associatedRecords[key] = [engRecord];
        }
      }
    }

    const resolvedPrimary = resolveRecordOwners(
      (recordWithHistory ?? primaryRecord) as Record<string, unknown>,
    );
    const resolvedAssociations: Record<string, unknown[]> = {};
    for (const [objType, records] of Object.entries(associatedRecords)) {
      resolvedAssociations[objType] = records.map(
        (r) => resolveRecordOwners(r as Record<string, unknown>),
      );
    }

    return makeFetchResult({
      source: 'hubspot',
      success: true,
      record_count: 1 + Object.values(associatedRecords).reduce((sum, arr) => sum + arr.length, 0),
      data: {
        primary_record: resolvedPrimary,
        associated_records: resolvedAssociations,
      },
      query_used: `POST /crm/v3/objects/${query.search_type}/search term=${query.search_term} (all properties with history)`,
      duration_ms: Date.now() - start,
    });
  } catch (err) {
    return makeFetchResult({
      source: 'hubspot',
      success: false,
      error: err instanceof Error ? err.message : String(err),
      query_used: `POST /crm/v3/objects/${query.search_type}/search term=${query.search_term}`,
      duration_ms: Date.now() - start,
    });
  }
}
