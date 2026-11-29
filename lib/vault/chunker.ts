/**
 * Section-Aware Overlapping Document Chunker for Slate Vault.
 * Preserves page/sheet/slide labels for accurate source-grounded citations.
 */

import type { DocumentChunkDraft, ExtractedDocumentSection } from './types';

export interface ChunkerOptions {
  maxChunkChars?: number;
  overlapChars?: number;
  maxChunksPerDocument?: number;
}

const DEFAULT_MAX_CHUNK_CHARS = 1100;
const DEFAULT_OVERLAP_CHARS = 180;
const DEFAULT_MAX_CHUNKS = 200;

export function estimateTokenCount(text: string): number {
  return Math.max(1, Math.ceil(text.trim().length / 4));
}

function splitSectionText(text: string, maxChars: number, overlapChars: number): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxChars) return [trimmed];

  const chunks: string[] = [];
  let cursor = 0;

  while (cursor < trimmed.length) {
    let end = Math.min(cursor + maxChars, trimmed.length);

    // Prefer splitting at paragraph, newline, or sentence boundaries when not at EOF
    if (end < trimmed.length) {
      const windowStart = Math.max(cursor + Math.floor(maxChars * 0.55), cursor);
      const slice = trimmed.slice(windowStart, end);
      const paragraphBreak = slice.lastIndexOf('\n\n');
      const lineBreak = slice.lastIndexOf('\n');
      const sentenceBreak = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('? '), slice.lastIndexOf('! '));
      const spaceBreak = slice.lastIndexOf(' ');

      if (paragraphBreak >= 0) {
        end = windowStart + paragraphBreak;
      } else if (lineBreak >= 0) {
        end = windowStart + lineBreak;
      } else if (sentenceBreak >= 0) {
        end = windowStart + sentenceBreak + 1;
      } else if (spaceBreak >= 0) {
        end = windowStart + spaceBreak;
      }
    }

    const segment = trimmed.slice(cursor, end).trim();
    if (segment) {
      chunks.push(segment);
    }

    if (end >= trimmed.length) break;
    const nextCursor = Math.max(cursor + 1, end - overlapChars);
    cursor = nextCursor;
  }

  return chunks;
}

export function chunkDocumentSections(
  sections: ReadonlyArray<ExtractedDocumentSection>,
  options: ChunkerOptions = {},
): DocumentChunkDraft[] {
  const maxChars = Math.max(300, options.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS);
  const overlapChars = Math.min(
    Math.floor(maxChars / 3),
    Math.max(0, options.overlapChars ?? DEFAULT_OVERLAP_CHARS),
  );
  const maxChunks = options.maxChunksPerDocument ?? DEFAULT_MAX_CHUNKS;

  const drafts: DocumentChunkDraft[] = [];

  for (const section of sections) {
    const pieces = splitSectionText(section.text, maxChars, overlapChars);
    for (const content of pieces) {
      if (drafts.length >= maxChunks) {
        return drafts;
      }
      drafts.push({
        chunkIndex: drafts.length,
        pageOrSection: section.label,
        content,
        tokenEstimate: estimateTokenCount(content),
      });
    }
  }

  return drafts;
}
