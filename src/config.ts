import 'dotenv/config';
import { z } from 'zod';
import { writeFileSync, mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

const configSchema = z.object({
  ANTHROPIC_API_KEY: z.string(),
  HUBSPOT_ACCESS_TOKEN: z.string(),
  ZENDESK_SUBDOMAIN: z.string(),
  ZENDESK_EMAIL: z.string(),
  ZENDESK_API_TOKEN: z.string(),
  BIGQUERY_PROJECT_ID: z.string(),
  GOOGLE_APPLICATION_CREDENTIALS_JSON: z.string().default(''),
  VERTEX_AI_CREDENTIALS_JSON: z.string(),
  VERTEX_AI_PROJECT_ID: z.string(),
  GCP_LOCATION: z.string().default('us-central1'),
  DATABASE_URL: z.string(),
  API_SECRET_KEY: z.string(),
  DOCS_REPO_PATH: z.string().default('./md_files'),
  FAISS_INDEX_PATH: z.string().default('./data/faiss_index.bin'),
  CHUNKS_METADATA_PATH: z.string().default('./data/chunks_metadata.json'),
  FETCHER_TIMEOUT_MS: z.coerce.number().default(15_000),
  PIPELINE_TIMEOUT_MS: z.coerce.number().default(55_000),
  PORT: z.coerce.number().default(8000),
});

export type Config = z.infer<typeof configSchema>;

let config: Config | null = null;

export function getConfig(): Config {
  if (!config) {
    config = configSchema.parse(process.env);

    if (config.GOOGLE_APPLICATION_CREDENTIALS_JSON && !process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      const tmpDir = mkdtempSync(join(tmpdir(), 'gcp-'));
      const credPath = join(tmpDir, 'credentials.json');
      writeFileSync(credPath, Buffer.from(config.GOOGLE_APPLICATION_CREDENTIALS_JSON, 'base64').toString('utf-8'));
      process.env.GOOGLE_APPLICATION_CREDENTIALS = credPath;
    }
  }
  return config;
}
