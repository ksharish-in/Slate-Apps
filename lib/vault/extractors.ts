/**
 * Server-Only Multi-Format Document Text Extraction Engine for Slate Vault.
 *
 * Supported formats:
 * - PDF  (`unpdf` — serverless pdfjs extraction with per-page sections)
 * - DOCX (`mammoth` — raw text extraction)
 * - XLSX (`jszip` — safe OOXML sharedStrings + sheet XML parser with zip-bomb caps)
 * - PPTX (`jszip` — safe OOXML slide XML parser ordered by slide index)
 * - CSV  (RFC 4180 streaming state-machine parser formatted into readable rows)
 * - TXT / MD (UTF-8 normalization)
 */

import JSZip from 'jszip';
import mammoth from 'mammoth';
import { extractText as extractPdfText } from 'unpdf';
import { AiCoreError } from '../ai/errors';
import type {
  ExtractedDocumentResult,
  ExtractedDocumentSection,
  VaultSupportedExtension,
} from './types';

export const MAX_VAULT_FILE_BYTES = 15 * 1024 * 1024; // 15 MB
const MAX_ZIP_ENTRIES = 250;
const MAX_ZIP_UNCOMPRESSED_BYTES = 15 * 1024 * 1024;

const EXTENSION_TO_MIME: Record<VaultSupportedExtension, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  csv: 'text/csv',
  txt: 'text/plain',
  md: 'text/markdown',
};

const MIME_TO_EXTENSION: Record<string, VaultSupportedExtension> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'text/csv': 'csv',
  'application/csv': 'csv',
  'text/plain': 'txt',
  'text/markdown': 'md',
};

export function resolveVaultFileFormat(
  fileName: string,
  mimeType?: string,
): { extension: VaultSupportedExtension; mimeType: string } {
  const lower = fileName.trim().toLowerCase();
  const extMatch = lower.match(/\.([a-z0-9]{1,8})$/);
  const extFromName = extMatch?.[1] as VaultSupportedExtension | undefined;

  if (extFromName && extFromName in EXTENSION_TO_MIME) {
    return {
      extension: extFromName,
      mimeType: EXTENSION_TO_MIME[extFromName],
    };
  }

  const normalizedMime = (mimeType ?? '').split(';')[0].trim().toLowerCase();
  const extFromMime = MIME_TO_EXTENSION[normalizedMime];
  if (extFromMime) {
    return {
      extension: extFromMime,
      mimeType: EXTENSION_TO_MIME[extFromMime],
    };
  }

  throw new AiCoreError({
    code: 'VALIDATION_ERROR',
    message: `Unsupported document format "${fileName}" (${mimeType ?? 'unknown'}).`,
    publicMessage:
      'Unsupported file format. Slate Vault supports PDF, DOCX, XLSX, CSV, PPTX, TXT, and MD files.',
  });
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code >= 9 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code >= 9 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    });
}

function normalizeWhitespace(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Loads an OOXML ZIP archive with strict entry count and uncompressed size guards
 * to prevent zip-bomb resource exhaustion.
 */
async function loadSafeZip(buffer: Buffer): Promise<JSZip> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch (err) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'Document archive is invalid or corrupted.',
      publicMessage: 'Unable to open document archive. Verify the file is a valid Office document.',
      cause: err,
    });
  }

  const entries = Object.values(zip.files);
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: `Archive exceeds maximum safe entry limit (${MAX_ZIP_ENTRIES}).`,
      publicMessage: 'Document archive exceeds safety limits and cannot be processed.',
    });
  }

  return zip;
}

async function readZipEntryBounded(
  entry: JSZip.JSZipObject,
  remainingBytes: { value: number },
): Promise<string> {
  const bytes = await entry.async('uint8array');
  remainingBytes.value -= bytes.byteLength;
  if (remainingBytes.value < 0) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'Uncompressed archive content exceeded safety budget.',
      publicMessage: 'Document uncompressed size exceeds the maximum allowed processing limit.',
    });
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

function parseCsvRows(raw: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && next === '\n') i++;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) {
    rows.push(row);
  }
  return rows;
}

function extractCsvSections(rawText: string): ExtractedDocumentSection[] {
  const rows = parseCsvRows(rawText);
  if (rows.length === 0) return [];

  const header = rows[0];
  const lines: string[] = [];
  lines.push(`Columns: ${header.join(' | ')}`);
  for (let i = 1; i < rows.length; i++) {
    const cells = rows[i];
    const formatted = cells
      .map((val, idx) => `${header[idx] || `Col ${idx + 1}`}: ${val}`)
      .join(' | ');
    lines.push(`Row ${i}: ${formatted}`);
  }

  return [{ label: 'CSV Table', text: normalizeWhitespace(lines.join('\n')) }];
}

async function extractXlsxSections(buffer: Buffer): Promise<ExtractedDocumentSection[]> {
  const zip = await loadSafeZip(buffer);
  const budget = { value: MAX_ZIP_UNCOMPRESSED_BYTES };

  // 1. Parse sharedStrings.xml if present
  const sharedStrings: string[] = [];
  const sharedEntry = zip.file('xl/sharedStrings.xml');
  if (sharedEntry) {
    const xml = await readZipEntryBounded(sharedEntry, budget);
    const siMatches = xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/gi);
    for (const m of siMatches) {
      const inner = m[1];
      const parts = Array.from(inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)).map((t) =>
        decodeXmlEntities(t[1]),
      );
      sharedStrings.push(parts.join(''));
    }
  }

  // 2. Discover worksheet display names from workbook.xml if available
  const sheetNameByIndex = new Map<number, string>();
  const wbEntry = zip.file('xl/workbook.xml');
  if (wbEntry) {
    const wbXml = await readZipEntryBounded(wbEntry, budget);
    let idx = 1;
    for (const m of wbXml.matchAll(/<sheet\b[^>]*name="([^"]+)"[^>]*\/?>/gi)) {
      sheetNameByIndex.set(idx, decodeXmlEntities(m[1]));
      idx++;
    }
  }

  // 3. Extract each worksheet in numeric order
  const sheetEntries = Object.keys(zip.files)
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = Number(a.match(/sheet(\d+)\.xml$/i)?.[1] ?? 0);
      const nb = Number(b.match(/sheet(\d+)\.xml$/i)?.[1] ?? 0);
      return na - nb;
    });

  const sections: ExtractedDocumentSection[] = [];
  for (const sheetPath of sheetEntries) {
    const num = Number(sheetPath.match(/sheet(\d+)\.xml$/i)?.[1] ?? 1);
    const label = `Sheet: ${sheetNameByIndex.get(num) ?? `Sheet ${num}`}`;
    const entry = zip.file(sheetPath);
    if (!entry) continue;
    const sheetXml = await readZipEntryBounded(entry, budget);

    const rowLines: string[] = [];
    for (const rowMatch of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/gi)) {
      const rowXml = rowMatch[1];
      const cellValues: string[] = [];
      for (const cellMatch of rowXml.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/gi)) {
        const attrs = cellMatch[1];
        const body = cellMatch[2];
        const typeMatch = attrs.match(/\bt="([^"]+)"/i);
        const cellType = typeMatch?.[1] ?? '';

        if (cellType === 'inlineStr') {
          const inlineParts = Array.from(body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)).map((t) =>
            decodeXmlEntities(t[1]),
          );
          const val = inlineParts.join('').trim();
          if (val) cellValues.push(val);
        } else {
          const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i);
          if (!vMatch) continue;
          const rawVal = decodeXmlEntities(vMatch[1]).trim();
          if (cellType === 's') {
            const idx = Number(rawVal);
            const str = Number.isInteger(idx) ? sharedStrings[idx] : undefined;
            if (str) cellValues.push(str.trim());
          } else if (rawVal) {
            cellValues.push(rawVal);
          }
        }
      }
      if (cellValues.length > 0) {
        rowLines.push(cellValues.join(' | '));
      }
    }

    const text = normalizeWhitespace(rowLines.join('\n'));
    if (text) {
      sections.push({ label, text });
    }
  }

  return sections;
}

async function extractPptxSections(buffer: Buffer): Promise<ExtractedDocumentSection[]> {
  const zip = await loadSafeZip(buffer);
  const budget = { value: MAX_ZIP_UNCOMPRESSED_BYTES };

  const slidePaths = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)\.xml$/i)?.[1] ?? 0);
      const nb = Number(b.match(/slide(\d+)\.xml$/i)?.[1] ?? 0);
      return na - nb;
    });

  const sections: ExtractedDocumentSection[] = [];
  for (const slidePath of slidePaths) {
    const slideNum = Number(slidePath.match(/slide(\d+)\.xml$/i)?.[1] ?? 1);
    const entry = zip.file(slidePath);
    if (!entry) continue;
    const xml = await readZipEntryBounded(entry, budget);

    const paragraphs: string[] = [];
    for (const pMatch of xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/gi)) {
      const runs = Array.from(pMatch[1].matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/gi)).map((t) =>
        decodeXmlEntities(t[1]),
      );
      const line = runs.join('').trim();
      if (line) paragraphs.push(line);
    }

    const text = normalizeWhitespace(paragraphs.join('\n'));
    if (text) {
      sections.push({ label: `Slide ${slideNum}`, text });
    }
  }

  return sections;
}

async function extractPdfSections(buffer: Buffer): Promise<ExtractedDocumentSection[]> {
  try {
    const result = await extractPdfText(new Uint8Array(buffer), { mergePages: false });
    const rawPages = Array.isArray(result.text) ? result.text : [String(result.text ?? '')];
    const sections: ExtractedDocumentSection[] = [];
    rawPages.forEach((pageText, idx) => {
      const cleaned = normalizeWhitespace(pageText);
      if (cleaned) {
        sections.push({ label: `Page ${idx + 1}`, text: cleaned });
      }
    });
    return sections;
  } catch (err) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'Failed to parse PDF document.',
      publicMessage: 'Unable to extract text from this PDF file. Ensure it is not password-protected or corrupted.',
      cause: err,
    });
  }
}

async function extractDocxSections(buffer: Buffer): Promise<ExtractedDocumentSection[]> {
  try {
    const result = await mammoth.extractRawText({ buffer });
    const cleaned = normalizeWhitespace(result.value ?? '');
    return cleaned ? [{ label: 'Document', text: cleaned }] : [];
  } catch (err) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'Failed to parse DOCX document.',
      publicMessage: 'Unable to extract text from this DOCX file. Verify it is a valid Word document.',
      cause: err,
    });
  }
}

/**
 * Extracts structured, section-labeled text from any supported Slate Vault document.
 */
export async function extractDocumentText(params: {
  buffer: Buffer;
  fileName: string;
  mimeType?: string;
}): Promise<ExtractedDocumentResult> {
  if (params.buffer.byteLength === 0) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'Uploaded file is empty.',
      publicMessage: 'The uploaded file is empty and cannot be indexed.',
    });
  }
  if (params.buffer.byteLength > MAX_VAULT_FILE_BYTES) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: `File exceeds maximum size of ${MAX_VAULT_FILE_BYTES} bytes.`,
      publicMessage: 'File exceeds the 15 MB Slate Vault upload limit.',
    });
  }

  const { extension, mimeType } = resolveVaultFileFormat(params.fileName, params.mimeType);
  let sections: ExtractedDocumentSection[] = [];
  let extractorName = 'utf8';

  switch (extension) {
    case 'pdf':
      extractorName = 'unpdf';
      sections = await extractPdfSections(params.buffer);
      break;
    case 'docx':
      extractorName = 'mammoth';
      sections = await extractDocxSections(params.buffer);
      break;
    case 'xlsx':
      extractorName = 'jszip-ooxml-xlsx';
      sections = await extractXlsxSections(params.buffer);
      break;
    case 'pptx':
      extractorName = 'jszip-ooxml-pptx';
      sections = await extractPptxSections(params.buffer);
      break;
    case 'csv': {
      extractorName = 'rfc4180-csv';
      const raw = new TextDecoder('utf-8', { fatal: false }).decode(params.buffer);
      sections = extractCsvSections(raw);
      break;
    }
    case 'txt':
    case 'md': {
      extractorName = 'utf8-text';
      const raw = new TextDecoder('utf-8', { fatal: false }).decode(params.buffer);
      const cleaned = normalizeWhitespace(raw);
      sections = cleaned ? [{ label: 'Document', text: cleaned }] : [];
      break;
    }
  }

  const fullText = sections
    .map((s) => (sections.length > 1 ? `[${s.label}]\n${s.text}` : s.text))
    .join('\n\n')
    .trim();

  if (!fullText) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'No readable text could be extracted from the uploaded file.',
      publicMessage:
        'No extractable text was found in this document. Scanned image-only PDFs without embedded text require OCR.',
    });
  }

  const wordCount = fullText.split(/\s+/).filter(Boolean).length;

  return {
    extension,
    mimeType,
    fullText,
    sections,
    characterCount: fullText.length,
    wordCount,
    extractorName,
  };
}
