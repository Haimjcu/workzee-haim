export interface WorkflowMetadata {
  title: string;
  platform: string;
  category: string;
  objectType: string;
  status: string;
  lastModified: string;
}

export interface Chunk {
  text: string;
  filename: string;
  filepath: string;
  platform: string;
  category: string;
  objectType: string;
  status: string;
  section: string;
  docTitle: string;
  charCount: number;
}

interface NamedSection {
  name: string;
  body: string;
}

const SECTION_GROUPS: Record<string, string[]> = {
  identity: ['Overview', 'Trigger'],
  'data-flow': ['Inputs', 'Enrollment/Entry criteria', 'Outputs'],
  logic: ['Execution steps', 'Branches and filters'],
  dependencies: [
    'Linked workflows',
    'External services',
    'Error handling and edge cases',
    'Notes',
  ],
};

function detectPlatformFromPath(filepath: string): string {
  if (filepath.includes('hubspot/')) return 'HubSpot';
  if (filepath.includes('make/')) return 'Make';
  if (filepath.includes('railway-n8n6/')) return 'n8n';
  return '';
}

function extractTableField(
  rows: string[],
  fieldName: string,
): string {
  for (const row of rows) {
    const cells = row
      .split('|')
      .map((c) => c.trim())
      .filter(Boolean);
    if (cells.length < 2) continue;
    const key = cells[0].replace(/\*\*/g, '').trim();
    if (key.toLowerCase() === fieldName.toLowerCase()) {
      return cells[1].replace(/\*\*/g, '').trim();
    }
  }
  return '';
}

export function parseMetadata(
  content: string,
  filepath: string,
): WorkflowMetadata {
  const titleMatch = content.match(/^#\s+(.+)$/m);
  const title = titleMatch ? titleMatch[1].trim() : '';

  const tableRows = content
    .split('\n')
    .filter((line) => line.startsWith('|') && !line.match(/^\|\s*[-:]+/));

  const platform =
    extractTableField(tableRows, 'Platform') ||
    detectPlatformFromPath(filepath);
  const category = extractTableField(tableRows, 'Category');
  const objectType = extractTableField(tableRows, 'Object type');
  const status = extractTableField(tableRows, 'Status');
  const lastModified = extractTableField(tableRows, 'Last modified');

  return { title, platform, category, objectType, status, lastModified };
}

function splitOnHeaders(content: string): NamedSection[] {
  const sections: NamedSection[] = [];
  const parts = content.split(/^## /m);

  // Everything before the first ## is the preamble (title + metadata table)
  if (parts.length > 0) {
    sections.push({ name: '__preamble__', body: parts[0].trim() });
  }

  for (let i = 1; i < parts.length; i++) {
    const newlineIdx = parts[i].indexOf('\n');
    const rawHeader =
      newlineIdx === -1 ? parts[i].trim() : parts[i].substring(0, newlineIdx).trim();
    const body =
      newlineIdx === -1 ? '' : parts[i].substring(newlineIdx + 1).trim();

    // Strip optional numbering like "1. Overview" -> "Overview"
    const name = rawHeader.replace(/^\d+\.\s*/, '').trim();
    sections.push({ name, body });
  }

  return sections;
}

function assignGroup(sectionName: string): string {
  for (const [group, names] of Object.entries(SECTION_GROUPS)) {
    if (names.some((n) => n.toLowerCase() === sectionName.toLowerCase())) {
      return group;
    }
  }
  return 'dependencies';
}

function buildGroupText(
  sections: NamedSection[],
  groupName: string,
): string {
  const parts: string[] = [];

  if (groupName === 'identity') {
    // Include preamble (title + metadata table)
    const preamble = sections.find((s) => s.name === '__preamble__');
    if (preamble && preamble.body) {
      parts.push(preamble.body);
    }
  }

  for (const section of sections) {
    if (section.name === '__preamble__') continue;
    if (assignGroup(section.name) === groupName && section.body) {
      parts.push(`## ${section.name}\n\n${section.body}`);
    }
  }

  return parts.join('\n\n');
}

function subSplitGroup(
  text: string,
  groupName: string,
  maxSize: number,
): string[] {
  if (text.length <= maxSize) return [text];

  // For logic group, try splitting on numbered step boundaries
  if (groupName.startsWith('logic')) {
    const stepParts = text.split(/(?=^\d+\.\s)/m).filter((p) => p.trim());
    if (stepParts.length > 1) {
      return mergeSmallParts(stepParts, maxSize);
    }
  }

  // For other sections, split on double newlines
  const paragraphs = text.split(/\n\n+/).filter((p) => p.trim());
  if (paragraphs.length > 1) {
    return mergeSmallParts(paragraphs, maxSize);
  }

  return [text];
}

function mergeSmallParts(parts: string[], maxSize: number): string[] {
  const result: string[] = [];
  let current = '';

  for (const part of parts) {
    if (current && (current + '\n\n' + part).length > maxSize) {
      result.push(current.trim());
      current = part;
    } else {
      current = current ? current + '\n\n' + part : part;
    }
  }

  if (current.trim()) {
    result.push(current.trim());
  }

  return result;
}

function makeChunk(
  text: string,
  filename: string,
  filepath: string,
  meta: WorkflowMetadata,
  section: string,
): Chunk {
  return {
    text,
    filename,
    filepath,
    platform: meta.platform,
    category: meta.category,
    objectType: meta.objectType,
    status: meta.status,
    section,
    docTitle: meta.title,
    charCount: text.length,
  };
}

export function chunkFile(
  content: string,
  filename: string,
  filepath: string,
): Chunk[] {
  const meta = parseMetadata(content, filepath);
  const totalLength = content.length;

  // Small file: single "full" chunk
  if (totalLength < 4000) {
    return [makeChunk(content.trim(), filename, filepath, meta, 'full')];
  }

  const sections = splitOnHeaders(content);
  const groupNames = ['identity', 'data-flow', 'logic', 'dependencies'] as const;
  const groupTexts = new Map<string, string>();

  for (const g of groupNames) {
    const text = buildGroupText(sections, g);
    if (text.trim()) {
      groupTexts.set(g, text);
    }
  }

  const chunks: Chunk[] = [];

  if (totalLength <= 10000) {
    // Medium file: 4 chunks, one per group
    for (const [group, text] of groupTexts) {
      if (text.length < 200) {
        // Merge tiny group into dependencies
        const existing = groupTexts.get('dependencies') ?? '';
        groupTexts.set('dependencies', existing + '\n\n' + text);
        continue;
      }
      chunks.push(makeChunk(text, filename, filepath, meta, group));
    }
  } else {
    // Large file: sub-split groups > 4000 chars
    for (const [group, text] of groupTexts) {
      if (text.length > 4000) {
        const subParts = subSplitGroup(text, group, 4000);
        for (let i = 0; i < subParts.length; i++) {
          const label = subParts.length === 1 ? group : `${group}-${i + 1}`;
          chunks.push(makeChunk(subParts[i], filename, filepath, meta, label));
        }
      } else if (text.length >= 200) {
        chunks.push(makeChunk(text, filename, filepath, meta, group));
      }
    }
  }

  // Post-process: merge chunks shorter than 200 chars with adjacent
  const filtered: Chunk[] = [];
  for (const chunk of chunks) {
    if (chunk.charCount < 200 && filtered.length > 0) {
      const prev = filtered[filtered.length - 1];
      prev.text = prev.text + '\n\n' + chunk.text;
      prev.charCount = prev.text.length;
    } else if (chunk.charCount < 200 && chunks.indexOf(chunk) < chunks.length - 1) {
      // Will be picked up by next chunk
      const nextIdx = chunks.indexOf(chunk) + 1;
      chunks[nextIdx].text = chunk.text + '\n\n' + chunks[nextIdx].text;
      chunks[nextIdx].charCount = chunks[nextIdx].text.length;
    } else {
      filtered.push(chunk);
    }
  }

  return filtered.length > 0
    ? filtered
    : [makeChunk(content.trim(), filename, filepath, meta, 'full')];
}

export function prepareForEmbedding(chunk: Chunk): string {
  const parts = [
    chunk.docTitle ? `Workflow: ${chunk.docTitle}` : '',
    chunk.platform ? `Platform: ${chunk.platform}` : '',
    chunk.category ? `Category: ${chunk.category}` : '',
    chunk.objectType ? `Object: ${chunk.objectType}` : '',
    chunk.status ? `Status: ${chunk.status}` : '',
    chunk.section ? `Section: ${chunk.section}` : '',
  ].filter(Boolean);

  const prefix = parts.join('. ') + '.';
  return prefix + '\n\n' + chunk.text;
}
