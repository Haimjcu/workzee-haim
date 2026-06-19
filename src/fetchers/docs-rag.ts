import faiss from 'faiss-node';
import { GoogleAuth } from 'google-auth-library';
import { readFileSync } from 'fs';
import { getConfig } from '../config.js';
import { makeFetchResult, type FetchResult } from './types.js';
import type { DocsQuery } from '../agents/router-schemas.js';

interface ChunkMetadata {
  text: string;
  filename: string;
  platform: string;
  category: string;
  objectType: string;
  status: string;
  section: string;
  docTitle: string;
}

interface VertexEmbeddingResponse {
  predictions: Array<{
    embeddings: { values: number[] };
  }>;
}

class DocsRAG {
  private index: faiss.IndexFlatL2 | null = null;
  private chunks: ChunkMetadata[] = [];
  private auth: GoogleAuth;
  private projectId: string;
  private location: string;

  constructor() {
    const config = getConfig();
    const credentials = JSON.parse(
      Buffer.from(config.VERTEX_AI_CREDENTIALS_JSON, 'base64').toString('utf-8'),
    );
    this.auth = new GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/cloud-platform'],
    });
    this.projectId = config.VERTEX_AI_PROJECT_ID;
    this.location = config.GCP_LOCATION;
  }

  loadIndex(indexPath: string, metadataPath: string): void {
    this.index = faiss.IndexFlatL2.read(indexPath);
    const raw = readFileSync(metadataPath, 'utf-8');
    this.chunks = JSON.parse(raw) as ChunkMetadata[];
  }

  isLoaded(): boolean {
    return this.index !== null;
  }

  private async embed(text: string): Promise<number[]> {
    const token = await this.auth.getAccessToken();
    const url = `https://${this.location}-aiplatform.googleapis.com/v1/projects/${this.projectId}/locations/${this.location}/publishers/google/models/text-embedding-004:predict`;

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        instances: [{ content: text }],
      }),
    });

    if (!res.ok) {
      throw new Error(`Vertex AI embedding failed (${res.status}): ${await res.text()}`);
    }

    const data = (await res.json()) as VertexEmbeddingResponse;
    return data.predictions[0].embeddings.values;
  }

  async search(query: DocsQuery): Promise<FetchResult> {
    const start = Date.now();
    try {
      if (!this.index) {
        return makeFetchResult({
          source: 'docs',
          success: false,
          error: 'FAISS index not loaded. Call loadIndex() first.',
          duration_ms: Date.now() - start,
        });
      }

      const queryVector = await this.embed(query.search_query);

      const searchResult = this.index.search(queryVector, 8);
      const { labels, distances } = searchResult;

      let candidates: Array<ChunkMetadata & { distance: number }> = [];
      for (let i = 0; i < labels.length; i++) {
        const idx = labels[i];
        if (idx >= 0 && idx < this.chunks.length) {
          candidates.push({
            ...this.chunks[idx],
            distance: distances[i],
          });
        }
      }

      if (query.platform_filter) {
        const filter = query.platform_filter.toLowerCase();
        candidates = candidates.filter(
          (c) => c.platform.toLowerCase() === filter,
        );
      }

      const topResults = candidates.slice(0, 5);

      return makeFetchResult({
        source: 'docs',
        success: true,
        record_count: topResults.length,
        data: { chunks: topResults },
        query_used: `docs search="${query.search_query}" platform_filter=${query.platform_filter ?? 'none'}`,
        duration_ms: Date.now() - start,
      });
    } catch (err) {
      return makeFetchResult({
        source: 'docs',
        success: false,
        error: err instanceof Error ? err.message : String(err),
        query_used: `docs search="${query.search_query}"`,
        duration_ms: Date.now() - start,
      });
    }
  }
}

export const docsRag = new DocsRAG();
