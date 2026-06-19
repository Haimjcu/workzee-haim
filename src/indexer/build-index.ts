import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join, relative, basename, dirname } from 'path';
import faiss from 'faiss-node';
import { GoogleAuth } from 'google-auth-library';
import { chunkFile, prepareForEmbedding, type Chunk } from './chunker.js';
import 'dotenv/config';

const VERTEX_AI_CREDENTIALS_JSON = process.env.VERTEX_AI_CREDENTIALS_JSON;
const VERTEX_AI_PROJECT_ID = process.env.VERTEX_AI_PROJECT_ID;

if (!VERTEX_AI_CREDENTIALS_JSON || !VERTEX_AI_PROJECT_ID) {
  console.error('ERROR: VERTEX_AI_CREDENTIALS_JSON and VERTEX_AI_PROJECT_ID must be set.');
  console.error('  VERTEX_AI_CREDENTIALS_JSON:', VERTEX_AI_CREDENTIALS_JSON ? 'set' : 'MISSING');
  console.error('  VERTEX_AI_PROJECT_ID:', VERTEX_AI_PROJECT_ID ?? 'MISSING');
  process.exit(1);
}
const GCP_LOCATION = process.env.GCP_LOCATION ?? 'us-central1';
const DOCS_REPO_PATH = process.env.DOCS_REPO_PATH ?? './md_files';
const FAISS_INDEX_PATH = process.env.FAISS_INDEX_PATH ?? './data/faiss_index.bin';
const CHUNKS_METADATA_PATH = process.env.CHUNKS_METADATA_PATH ?? './data/chunks_metadata.json';

const EMBEDDING_MODEL = 'text-embedding-004';
const MAX_BATCH_CHARS = 15_000;

const credentials = JSON.parse(
  Buffer.from(VERTEX_AI_CREDENTIALS_JSON, 'base64').toString('utf-8'),
);
const auth = new GoogleAuth({
  credentials,
  scopes: ['https://www.googleapis.com/auth/cloud-platform'],
});

function walkDir(dir: string): string[] {
  const results: string[] = [];
  const entries = readdirSync(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkDir(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      results.push(fullPath);
    }
  }

  return results;
}

interface VertexEmbeddingResponse {
  predictions: Array<{
    embeddings: { values: number[] };
  }>;
}

async function embedBatch(texts: string[]): Promise<number[][]> {
  const token = await auth.getAccessToken();
  const url = `https://${GCP_LOCATION}-aiplatform.googleapis.com/v1/projects/${VERTEX_AI_PROJECT_ID}/locations/${GCP_LOCATION}/publishers/google/models/${EMBEDDING_MODEL}:predict`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      instances: texts.map((content) => ({ content })),
    }),
  });

  if (!res.ok) {
    throw new Error(`Vertex AI embedding failed (${res.status}): ${await res.text()}`);
  }

  const data = (await res.json()) as VertexEmbeddingResponse;
  return data.predictions.map((p) => p.embeddings.values);
}

async function build(): Promise<void> {
  console.log('=== Workzee FAISS Index Builder ===');
  console.log(`Embedding model: ${EMBEDDING_MODEL} (Google Vertex AI)`);
  console.log(`Docs path:       ${DOCS_REPO_PATH}`);
  console.log(`Index output:    ${FAISS_INDEX_PATH}`);
  console.log(`Metadata output: ${CHUNKS_METADATA_PATH}`);
  console.log();

  // 1. Find all .md files
  console.log('Scanning for .md files...');
  const mdFiles = walkDir(DOCS_REPO_PATH);
  console.log(`Found ${mdFiles.length} .md files`);

  if (mdFiles.length === 0) {
    console.error('No .md files found. Check DOCS_REPO_PATH.');
    process.exit(1);
  }

  // 2. Chunk each file
  console.log('Chunking files...');
  const allChunks: Chunk[] = [];

  for (const filePath of mdFiles) {
    const content = readFileSync(filePath, 'utf-8');
    const filename = basename(filePath);
    const relPath = relative(DOCS_REPO_PATH, filePath);
    const chunks = chunkFile(content, filename, relPath);
    allChunks.push(...chunks);
  }

  console.log(`Generated ${allChunks.length} chunks from ${mdFiles.length} files`);
  console.log(
    `Average chunk size: ${Math.round(allChunks.reduce((sum, c) => sum + c.charCount, 0) / allChunks.length)} chars`,
  );

  // 3. Embed in token-aware batches (Vertex AI has a 20K token limit per request)
  console.log(`\nEmbedding ${allChunks.length} chunks (max ~${MAX_BATCH_CHARS} chars per batch)...`);
  const allEmbeddings: number[][] = [];
  const allTexts = allChunks.map(prepareForEmbedding);

  let batchNum = 0;
  let i = 0;
  while (i < allTexts.length) {
    const batchTexts: string[] = [];
    let batchChars = 0;

    while (i < allTexts.length) {
      const textLen = allTexts[i].length;
      if (batchTexts.length > 0 && batchChars + textLen > MAX_BATCH_CHARS) break;
      batchTexts.push(allTexts[i]);
      batchChars += textLen;
      i++;
    }

    batchNum++;
    console.log(`  Batch ${batchNum} (${batchTexts.length} chunks, ${batchChars} chars)...`);

    const embeddings = await embedBatch(batchTexts);
    allEmbeddings.push(...embeddings);
  }

  console.log(`Embedded ${allEmbeddings.length} chunks in ${batchNum} batches`);

  // 4. Build FAISS index
  const dimension = allEmbeddings[0].length;
  console.log(`\nBuilding FAISS IndexFlatL2 (dimension=${dimension})...`);

  const index = new faiss.IndexFlatL2(dimension);

  for (const embedding of allEmbeddings) {
    index.add(embedding);
  }

  console.log(`Index contains ${index.ntotal()} vectors`);

  // 5. Save index
  const indexDir = dirname(FAISS_INDEX_PATH);
  mkdirSync(indexDir, { recursive: true });
  index.write(FAISS_INDEX_PATH);
  console.log(`Index saved to ${FAISS_INDEX_PATH}`);

  // 6. Save chunks metadata
  const metadataDir = dirname(CHUNKS_METADATA_PATH);
  mkdirSync(metadataDir, { recursive: true });

  const metadata = allChunks.map((chunk) => ({
    text: chunk.text,
    filename: chunk.filename,
    filepath: chunk.filepath,
    platform: chunk.platform,
    category: chunk.category,
    objectType: chunk.objectType,
    status: chunk.status,
    section: chunk.section,
    docTitle: chunk.docTitle,
  }));

  writeFileSync(CHUNKS_METADATA_PATH, JSON.stringify(metadata, null, 2));
  console.log(`Metadata saved to ${CHUNKS_METADATA_PATH} (${metadata.length} entries)`);

  // Stats
  console.log('\n=== Build Complete ===');
  console.log(`Files processed: ${mdFiles.length}`);
  console.log(`Total chunks:    ${allChunks.length}`);
  console.log(`Index vectors:   ${index.ntotal()}`);
  console.log(`Dimension:       ${dimension}`);

  const platformCounts = new Map<string, number>();
  for (const chunk of allChunks) {
    const p = chunk.platform || '(unknown)';
    platformCounts.set(p, (platformCounts.get(p) ?? 0) + 1);
  }
  console.log('\nChunks by platform:');
  for (const [platform, count] of [...platformCounts.entries()].sort(
    (a, b) => b[1] - a[1],
  )) {
    console.log(`  ${platform}: ${count}`);
  }

  const sectionCounts = new Map<string, number>();
  for (const chunk of allChunks) {
    sectionCounts.set(chunk.section, (sectionCounts.get(chunk.section) ?? 0) + 1);
  }
  console.log('\nChunks by section:');
  for (const [section, count] of [...sectionCounts.entries()].sort(
    (a, b) => b[1] - a[1],
  )) {
    console.log(`  ${section}: ${count}`);
  }
}

build().catch(async (err) => {
  console.log('=== INDEX BUILD FAILED ===');
  console.log('Error:', err instanceof Error ? err.message : String(err));
  if (err instanceof Error && err.stack) {
    console.log('Stack:', err.stack);
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
  process.exit(1);
});
