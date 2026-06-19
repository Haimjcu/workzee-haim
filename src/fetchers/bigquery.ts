import { getConfig } from '../config.js';
import { makeFetchResult, type FetchResult } from './types.js';
import type { BigQueryQuery } from '../agents/router-schemas.js';
import { BigQuery } from '@google-cloud/bigquery';

const config = getConfig();
const bigquery = new BigQuery({ projectId: config.BIGQUERY_PROJECT_ID });

const DATASET = 'analytics';

const VALID_TABLES: Record<string, string> = {
  general_customer_360: 'general_customer_360',
  gtm_attribution_model_unified: 'gtm_attribution_model_unified',
  gtm_leads_journey: 'gtm_leads_journey',
};

const COLUMN_PATTERN = /^[a-z_][a-z0-9_]*$/i;

const SEARCH_COLUMNS: Record<string, Record<string, string[]>> = {
  general_customer_360: {
    name: ['account_name'],
    email: ['account_name'],
    account_id: ['account_id'],
  },
  gtm_attribution_model_unified: {
    name: ['contact_name', 'account_name', 'company_name'],
    email: ['email'],
    account_id: ['account_id'],
  },
  gtm_leads_journey: {
    name: ['account_id'],
    email: ['contact_id'],
    account_id: ['account_id'],
  },
};

function sanitizeColumn(col: string): string | null {
  const trimmed = col.trim();
  if (COLUMN_PATTERN.test(trimmed)) return trimmed;
  return null;
}

function fqTable(table: string): string {
  return `\`${config.BIGQUERY_PROJECT_ID}.${DATASET}.${table}\``;
}

function buildQuery(query: BigQueryQuery): { sql: string; params: Record<string, string> } {
  const shortName = query.table.includes('.') ? query.table.split('.').pop()! : query.table;
  const tableName = VALID_TABLES[shortName];
  if (!tableName) {
    throw new Error(`Unknown table: ${query.table}. Valid: ${Object.keys(VALID_TABLES).join(', ')}`);
  }

  const safeCols = query.columns
    .map(sanitizeColumn)
    .filter((c): c is string => c !== null);

  const selectClause = safeCols.length > 0 ? safeCols.join(', ') : '*';

  const conditions: string[] = [];
  const params: Record<string, string> = {};

  if (query.search_term) {
    const searchBy = query.search_by || 'name';
    const searchCols = SEARCH_COLUMNS[tableName]?.[searchBy] ?? SEARCH_COLUMNS[tableName]?.name ?? [];

    if (searchCols.length > 0) {
      const orClauses = searchCols.map((col) => `LOWER(CAST(${col} AS STRING)) LIKE LOWER(@search_term)`);
      conditions.push(`(${orClauses.join(' OR ')})`);
      params.search_term = `%${query.search_term}%`;
    }
  }

  if (tableName === 'general_customer_360') {
    conditions.push(`month = (SELECT MAX(month) FROM ${fqTable(tableName)})`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const limit = tableName === 'gtm_leads_journey' ? 200 : 100;

  const sql = `SELECT ${selectClause} FROM ${fqTable(tableName)} ${whereClause} LIMIT ${limit}`;

  return { sql, params };
}

export async function fetchBigQuery(query: BigQueryQuery): Promise<FetchResult> {
  const start = Date.now();
  try {
    console.log('[bigquery] input table:', query.table, 'search_term:', query.search_term);
    const { sql, params } = buildQuery(query);
    console.log('[bigquery] sql:', sql, 'params:', JSON.stringify(params));

    const [rows] = await bigquery.query({
      query: sql,
      params,
    });

    return makeFetchResult({
      source: 'bigquery',
      success: true,
      record_count: rows.length,
      data: {
        table: query.table,
        columns_requested: query.columns,
        filters_description: query.filters,
        intent: query.intent,
        rows,
      },
      query_used: sql,
      duration_ms: Date.now() - start,
    });
  } catch (err) {
    return makeFetchResult({
      source: 'bigquery',
      success: false,
      error: err instanceof Error ? err.message : String(err),
      query_used: `BigQuery table=${query.table} intent=${query.intent} term=${query.search_term}`,
      duration_ms: Date.now() - start,
    });
  }
}
