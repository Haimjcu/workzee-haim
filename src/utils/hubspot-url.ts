export interface ParsedHubSpotEngagement {
  engagementType: string;
  engagementId: string;
}

export interface ParsedHubSpotUrl {
  objectType: string;
  recordId: string;
  engagement?: ParsedHubSpotEngagement;
}

const OBJECT_TYPE_IDS: Record<string, string> = {
  '0-1': 'contacts',
  '0-2': 'companies',
  '0-3': 'deals',
  '0-4': 'leads',
  '0-5': 'tickets',
  '0-27': 'line_items',
  '0-46': 'marketing_events',
  '0-48': 'calls',
  '0-49': 'emails',
  '0-51': 'meetings',
};

const LEGACY_OBJECT_TYPES = new Set([
  'contact', 'contacts',
  'company', 'companies',
  'deal', 'deals',
  'ticket', 'tickets',
]);

const ENGAGEMENT_TYPE_MAP: Record<string, string> = {
  MEETING: 'meetings',
  CALL: 'calls',
  EMAIL: 'emails',
  NOTE: 'notes',
  TASK: 'tasks',
};

function parseEngagementParams(url: URL): ParsedHubSpotEngagement | undefined {
  const engagementId = url.searchParams.get('engagement');
  const type = url.searchParams.get('type');
  if (!engagementId || !type) return undefined;
  const engagementType = ENGAGEMENT_TYPE_MAP[type.toUpperCase()] ?? type.toLowerCase();
  return { engagementType, engagementId };
}

function normalizeObjectType(raw: string): string {
  const singular: Record<string, string> = {
    contact: 'contacts',
    company: 'companies',
    deal: 'deals',
    ticket: 'tickets',
  };
  return singular[raw] ?? raw;
}

export function parseHubSpotUrl(url: string): ParsedHubSpotUrl | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (!parsed.hostname.endsWith('hubspot.com')) return null;

  const segments = parsed.pathname.split('/').filter(Boolean);
  const engagement = parseEngagementParams(parsed);

  // Generic record format: /contacts/{portalId}/record/{objectTypeId}/{recordId}
  const recordIdx = segments.indexOf('record');
  if (recordIdx !== -1 && recordIdx + 2 < segments.length) {
    const typeId = segments[recordIdx + 1];
    const recordId = segments[recordIdx + 2];
    const objectType = OBJECT_TYPE_IDS[typeId];
    if (objectType && /^\d+$/.test(recordId)) {
      return { objectType, recordId, ...(engagement && { engagement }) };
    }
    return null;
  }

  // Legacy format: /contacts/{portalId}/{objectType}/{recordId}
  for (let i = 0; i < segments.length - 1; i++) {
    if (LEGACY_OBJECT_TYPES.has(segments[i]) && /^\d+$/.test(segments[i + 1])) {
      return { objectType: normalizeObjectType(segments[i]), recordId: segments[i + 1], ...(engagement && { engagement }) };
    }
  }

  return null;
}

const HUBSPOT_URL_REGEX = /https?:\/\/[^\s>)]+hubspot\.com[^\s>)]*/g;

export function extractHubSpotUrls(text: string): ParsedHubSpotUrl[] {
  const matches = text.match(HUBSPOT_URL_REGEX);
  if (!matches) return [];

  const results: ParsedHubSpotUrl[] = [];
  for (const match of matches) {
    const parsed = parseHubSpotUrl(match);
    if (parsed) results.push(parsed);
  }
  return results;
}
