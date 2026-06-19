# FAISS Indexing Pipeline

## Overview

A CLI script that reads all .md files from the `md_files/` directory (1,274 workflow documentation files across 3 platform folders), splits them into chunks, generates embeddings, and saves a FAISS index + metadata file. Runs at build time (in Dockerfile) and can be run manually for re-indexing.

## Files

- `src/indexer/chunker.ts` — parses workflow docs, extracts metadata, splits into semantic chunks
- `src/indexer/build-index.ts` — CLI entry point, orchestrates the pipeline

## Source Document Structure

The docs live in `md_files/` with 3 platform folders:

```
md_files/
├── hubspot/           # 1,067 files — HubSpot workflow docs
├── make/              # 170 files — Make.com scenario docs
├── railway-n8n6/      # 21 files — n8n workflow docs (on Railway)
└── MQL_Process_Diagnostic_Guide.md  # 1 root-level process guide
```

Nearly all files follow a consistent template with a **metadata table** at the top and **11 standard sections**:

```markdown
# Workflow Name

| Field | Value |
|---|---|
| **Platform** | HubSpot |
| **Category** | Ops |
| **Object type** | Contact |
| **Status** | Active |
| **Last modified** | 2025-12-29 |

## Overview
...
## Trigger
...
## Inputs
...
## Enrollment / Entry criteria
...
## Execution steps
...
## Branches and filters
...
## Outputs
...
## Linked workflows
...
## External services
...
## Error handling and edge cases
...
## Notes
...
```

**File size stats**: min 1,125 chars, median 2,820 chars, avg 7,523 chars, max 52K chars. Most files are small — the median file fits comfortably in a single chunk.

## Chunking Strategy

**File**: `src/indexer/chunker.ts`

The strategy is tailored to the known document structure. Every file has a metadata table and standardized h2 sections, so we parse the metadata explicitly and chunk by semantic groups rather than blindly splitting on `## `.

### Step 1: Parse the metadata table

Every file starts with an h1 title and a `| Field | Value |` table. Parse this into structured fields:

```typescript
export interface WorkflowMetadata {
  title: string;       // The # (h1) title, e.g. "OPS | Users workiz site location"
  platform: string;    // From metadata table: "HubSpot" | "Make" | "n8n"
  category: string;    // From metadata table: "Ops", "Marketing", "CS", "Sales", etc.
  objectType: string;  // From metadata table: "Contact", "Company", "Deal", "Ticket", etc.
  status: string;      // From metadata table: "Active", "Archived", etc.
  lastModified: string; // From metadata table
}

function parseMetadata(content: string): WorkflowMetadata {
  const titleMatch = content.match(/^# (.+)$/m);
  const title = titleMatch?.[1]?.trim() ?? '';

  // Parse | Field | Value | rows
  const tableRows = content.match(/\|\s*\*?\*?(\w[\w\s]*)\*?\*?\s*\|\s*(.+?)\s*\|/g) ?? [];
  const fields: Record<string, string> = {};
  for (const row of tableRows) {
    const match = row.match(/\|\s*\*?\*?([\w\s]+?)\*?\*?\s*\|\s*(.+?)\s*\|/);
    if (match) {
      fields[match[1].trim().toLowerCase()] = match[2].trim();
    }
  }

  return {
    title,
    platform: fields['platform'] ?? detectPlatformFromPath(filepath),
    category: fields['category'] ?? '',
    objectType: fields['object type'] ?? '',
    status: fields['status'] ?? '',
    lastModified: fields['last modified'] ?? '',
  };
}
```

**Platform detection fallback**: If the metadata table is missing (rare), derive the platform from the folder path: `hubspot/` → "HubSpot", `make/` → "Make", `railway-n8n6/` → "n8n".

### Step 2: Group sections into semantic chunks

Rather than making each h2 section its own chunk (which creates tiny, low-context fragments for small files), group related sections:

**Group A — Identity & purpose** (~what is this workflow):
- Metadata table + Overview + Trigger

**Group B — Data flow** (~what data goes in and out):
- Inputs + Enrollment / Entry criteria + Outputs

**Group C — Logic** (~how it works):
- Execution steps + Branches and filters

**Group D — Dependencies & edge cases** (~what connects to what):
- Linked workflows + External services + Error handling + Notes

### Step 3: Apply size-based splitting rules

After grouping, apply these rules:

1. **Small files (< 4,000 chars total)**: Emit the entire file as a single chunk. ~60% of files are this small. Splitting them into 4 groups destroys context for negligible benefit.

2. **Medium files (4,000–10,000 chars)**: Use the 4 semantic groups above. Each group will be 1,000–2,500 chars — right in the sweet spot for embedding quality.

3. **Large files (> 10,000 chars)**: Use the 4 semantic groups, but sub-split any group that exceeds 4,000 chars:
   - **Execution steps** over 4,000 chars: split on numbered step boundaries (the steps are consistently numbered `1.`, `2.`, `3.`, etc.). Keep at least 2-3 steps per sub-chunk.
   - **Inputs** tables over 4,000 chars: split on the `|---|` row boundaries, keeping the table header with each sub-chunk.
   - Other sections: split on `### ` sub-headers, then on double newlines, then on sentence boundaries.

4. **Minimum chunk size**: 200 characters. If a group is shorter, merge it with the adjacent group.

5. **Maximum chunk size**: 4,000 characters per chunk. This is intentionally larger than the original 2,000-char limit because these are structured workflow docs — a section that describes trigger + enrollment criteria is more useful as one chunk than split across two.

### Chunk data structure

```typescript
export interface Chunk {
  text: string;            // The chunk text content
  filename: string;        // e.g. "OPS | Users workiz site location .md"
  filepath: string;        // Relative path from md_files root, e.g. "hubspot/OPS | Users..."
  platform: string;        // "HubSpot" | "Make" | "n8n" — from metadata table
  category: string;        // "Ops" | "Marketing" | "CS" | "Sales" | etc.
  objectType: string;      // "Contact" | "Company" | "Deal" | "Ticket" | etc.
  status: string;          // "Active" | "Archived"
  section: string;         // Semantic group: "identity" | "data-flow" | "logic" | "dependencies"
  docTitle: string;        // The workflow name (h1 title)
  charCount: number;
}
```

### Embedding prefix

The metadata prefix for embedding is richer than before, using the parsed structured fields:

```typescript
export function prepareForEmbedding(chunk: Chunk): string {
  const parts = [
    `Workflow: ${chunk.docTitle}`,
    `Platform: ${chunk.platform}`,
    chunk.category ? `Category: ${chunk.category}` : '',
    chunk.objectType ? `Object: ${chunk.objectType}` : '',
    `Status: ${chunk.status}`,
    `Section: ${chunk.section}`,
  ].filter(Boolean);

  return parts.join('. ') + '.\n\n' + chunk.text;
}
```

This prefix is added for embedding purposes only. The raw `chunk.text` (without prefix) is what gets passed to the Synthesis Agent. The structured metadata fields are passed separately for filtering.

### Estimated chunk counts

| Scenario | Files | Avg chunks/file | Total chunks |
|---|---|---|---|
| Small files (< 4K) | ~760 | 1 | ~760 |
| Medium files (4K–10K) | ~380 | 4 | ~1,520 |
| Large files (> 10K) | ~134 | 6 | ~804 |
| **Total** | **1,274** | **~2.4** | **~3,084** |

## Build Script

**File**: `src/indexer/build-index.ts`

**Usage**: `npx tsx src/indexer/build-index.ts`

**Flow**:

```typescript
// src/indexer/build-index.ts

import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join, relative, basename, dirname } from 'path';
import { IndexFlatL2 } from 'faiss-node';
import OpenAI from 'openai';
import { chunkFile, prepareForEmbedding, type Chunk } from './chunker.js';
import { getConfig } from '../config.js';

function walkDir(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkDir(fullPath));
    } else if (entry.name.endsWith('.md')) {
      files.push(fullPath);
    }
  }
  return files;
}

async function build() {
  const config = getConfig();
  const openai = new OpenAI({ apiKey: config.OPENAI_API_KEY });

  // 1. Read all .md files from the 3 platform folders
  const docsPath = config.DOCS_REPO_PATH;
  const mdFiles = walkDir(docsPath);
  console.log(`Found ${mdFiles.length} .md files`);

  // 2. Chunk all files using semantic grouping strategy
  const allChunks: Chunk[] = [];
  const stats = { small: 0, medium: 0, large: 0 };
  for (const filepath of mdFiles) {
    const content = readFileSync(filepath, 'utf-8');
    const relativePath = relative(docsPath, filepath);
    const chunks = chunkFile(content, basename(filepath), relativePath);
    allChunks.push(...chunks);

    if (content.length < 4000) stats.small++;
    else if (content.length < 10000) stats.medium++;
    else stats.large++;
  }
  console.log(`Created ${allChunks.length} chunks (${stats.small} small, ${stats.medium} medium, ${stats.large} large files)`);

  // 3. Generate embeddings in batches
  const textsForEmbedding = allChunks.map(prepareForEmbedding);
  const allEmbeddings: number[][] = [];

  const batchSize = 500;
  for (let i = 0; i < textsForEmbedding.length; i += batchSize) {
    const batch = textsForEmbedding.slice(i, i + batchSize);
    const response = await openai.embeddings.create({
      model: 'text-embedding-3-small',
      input: batch,
    });
    const batchEmbeddings = response.data.map((item) => item.embedding);
    allEmbeddings.push(...batchEmbeddings);
    console.log(`  Embedded ${Math.min(i + batchSize, textsForEmbedding.length)}/${textsForEmbedding.length}`);
  }

  // 4. Build FAISS index
  const dimension = allEmbeddings[0].length; // 1536 for text-embedding-3-small
  const index = new IndexFlatL2(dimension);

  for (const embedding of allEmbeddings) {
    index.add(embedding);
  }

  // 5. Save index and metadata
  mkdirSync(dirname(config.FAISS_INDEX_PATH), { recursive: true });
  index.write(config.FAISS_INDEX_PATH);

  // Save chunk metadata (text + structured metadata, no embeddings)
  const chunksData = allChunks.map((c) => ({
    text: c.text,
    filename: c.filename,
    filepath: c.filepath,
    platform: c.platform,
    category: c.category,
    objectType: c.objectType,
    status: c.status,
    section: c.section,
    docTitle: c.docTitle,
  }));
  writeFileSync(config.CHUNKS_METADATA_PATH, JSON.stringify(chunksData));

  console.log(`Index saved: ${allEmbeddings.length} vectors, dimension ${dimension}`);
  console.log(`Metadata saved: ${chunksData.length} chunks`);
}

build().catch(console.error);
```

## Cost Estimate

- **text-embedding-3-small** costs $0.02 per 1M tokens
- ~3,000 chunks x ~600 tokens per chunk (larger chunks than before) = ~1.8M tokens
- Cost: ~$0.04 per full re-index
- Query-time cost: negligible (single embedding per question)

## Re-indexing

The index is rebuilt on every Railway deploy (in the Dockerfile `RUN` step). For manual re-indexing without a full deploy:

1. SSH into the Railway service (or use Railway CLI)
2. Pull latest docs: `cd /app/docs && git pull`
3. Run: `npx tsx src/indexer/build-index.ts`
4. The app loads the index on startup, so restart the service: the next request will use the new index

For a more automated approach, add a `/reindex` admin endpoint (protected by API key) that triggers re-indexing in the background and reloads the in-memory index without restarting.

## Testing the Index

Tests should cover the specific document structure of the workflow docs:

```typescript
// tests/indexing.test.ts
import { describe, it, expect } from 'vitest';
import { chunkFile, parseMetadata } from '../src/indexer/chunker.js';

describe('metadata parsing', () => {
  it('extracts platform, category, and object type from the metadata table', () => {
    const content = `# My Workflow

| Field | Value |
|---|---|
| **Platform** | HubSpot |
| **Category** | Marketing |
| **Object type** | Contact |
| **Status** | Active |
| **Last modified** | 2025-12-29 |

## Overview
Does something useful.

## Trigger
List-based enrollment.`;

    const meta = parseMetadata(content);
    expect(meta.title).toBe('My Workflow');
    expect(meta.platform).toBe('HubSpot');
    expect(meta.category).toBe('Marketing');
    expect(meta.objectType).toBe('Contact');
    expect(meta.status).toBe('Active');
  });
});

describe('chunking', () => {
  it('keeps small files as a single chunk', () => {
    const content = `# Small Workflow

| Field | Value |
|---|---|
| **Platform** | Make |
| **Category** | Ops |
| **Status** | Active |

## Overview
This is a small workflow.

## Trigger
Webhook.

## Inputs
| Field | Type |
|---|---|
| id | string |

## Execution steps
1. Receive webhook.
2. Update HubSpot.

## Branches and filters
None.

## Outputs
| Output | Destination |
|---|---|
| Updated contact | HubSpot |

## Notes
Nothing special.`;

    const chunks = chunkFile(content, 'small.md', 'make/small.md');
    expect(chunks).toHaveLength(1);
    expect(chunks[0].platform).toBe('Make');
    expect(chunks[0].docTitle).toBe('Small Workflow');
  });

  it('splits medium files into semantic groups', () => {
    // Build a ~5K char file with all standard sections
    const longExecution = 'Step details. '.repeat(100);
    const content = `# Medium Workflow

| Field | Value |
|---|---|
| **Platform** | HubSpot |
| **Category** | Sales |
| **Object type** | Deal |
| **Status** | Active |

## Overview
This workflow handles deal routing with complex logic.

## Trigger
Deal stage change.

## Inputs
| Field | Type | Source |
|---|---|---|
| dealstage | string | Deal |
| amount | number | Deal |
| pipeline | string | Deal |

## Enrollment / Entry criteria
Deal stage changes to "Qualified".

## Execution steps
${longExecution}

## Branches and filters
| Branch | Condition |
|---|---|
| High value | amount > 10000 |
| Standard | else |

## Outputs
| Output | Destination |
|---|---|
| owner | Deal |

## Linked workflows
None.

## External services
None.

## Error handling and edge cases
None.

## Notes
Standard routing.`;

    const chunks = chunkFile(content, 'medium.md', 'hubspot/medium.md');
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks.every((c) => c.platform === 'HubSpot')).toBe(true);
    expect(chunks.every((c) => c.docTitle === 'Medium Workflow')).toBe(true);
  });

  it('derives platform from folder path when metadata table is missing', () => {
    const content = '# Some Doc\n\nJust text, no metadata table.';
    const chunks = chunkFile(content, 'doc.md', 'railway-n8n6/doc.md');
    expect(chunks[0].platform).toBe('n8n');
  });
});
```

Additional integration-level tests to verify:
- FAISS search returns relevant chunks for known workflow names
- Platform filtering in the RAG fetcher correctly narrows results
- The `category` and `objectType` metadata fields are populated for real files
- Large "Execution steps" sections are sub-split on numbered step boundaries
