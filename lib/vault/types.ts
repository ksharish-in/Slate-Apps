/**
 * Shared Slate Vault Type Definitions.
 * Pure TypeScript interfaces (safe to import with `import type` in client code).
 */

export const VAULT_PROCESSING_STATUSES = [
  'uploaded',
  'pending',
  'processing',
  'indexed',
  'failed',
] as const;

export type VaultProcessingStatus = (typeof VAULT_PROCESSING_STATUSES)[number];

export const VAULT_SUPPORTED_EXTENSIONS = [
  'pdf',
  'docx',
  'xlsx',
  'csv',
  'pptx',
  'txt',
  'md',
] as const;

export type VaultSupportedExtension = (typeof VAULT_SUPPORTED_EXTENSIONS)[number];

export interface ExtractedDocumentSection {
  label: string;
  text: string;
}

export interface ExtractedDocumentResult {
  extension: VaultSupportedExtension;
  mimeType: string;
  fullText: string;
  sections: ExtractedDocumentSection[];
  characterCount: number;
  wordCount: number;
  extractorName: string;
}

export interface DocumentChunkDraft {
  chunkIndex: number;
  pageOrSection: string;
  content: string;
  tokenEstimate: number;
}

export interface VaultDocumentStructuredSummary {
  overview: string;
  keyPoints: string[];
  entities: string[];
  documentType: string;
}

export interface VaultKnowledgeSpace {
  id: string;
  organizationId: string;
  workspaceId: string;
  name: string;
  slug: string;
  description: string | null;
  isDefault: boolean;
  documentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface VaultDocumentRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  spaceId: string;
  title: string;
  fileName: string;
  mimeType: string;
  fileExtension: VaultSupportedExtension;
  sizeBytes: number;
  sha256Hash: string;
  storageBucket: string;
  storagePath: string;
  currentVersion: number;
  processingStatus: VaultProcessingStatus;
  processingError: string | null;
  chunkCount: number;
  tokenCount: number;
  summaryText: string | null;
  summaryJson: VaultDocumentStructuredSummary | null;
  metadata: Record<string, unknown>;
  extractedTextPreview: string | null;
  uploadedBy: string | null;
  indexedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VaultDocumentVersionRecord {
  id: string;
  documentId: string;
  versionNumber: number;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256Hash: string;
  processingStatus: VaultProcessingStatus;
  processingError: string | null;
  chunkCount: number;
  summaryText: string | null;
  indexedAt: string | null;
  createdAt: string;
}

export interface VaultSearchMatch {
  chunkId: string;
  documentId: string;
  versionId: string;
  spaceId: string;
  documentTitle: string;
  fileName: string;
  chunkIndex: number;
  pageOrSection: string;
  content: string;
  similarity: number;
  retrievalMethod: 'pgvector' | 'lexical';
}

export interface VaultQaCitation {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  pageOrSection: string;
  excerpt: string;
  similarity: number;
}

export interface VaultQaResponse {
  answer: string;
  summary: string;
  confidence: 'high' | 'medium' | 'low';
  citations: VaultQaCitation[];
  limitations: string[];
  modelId: string;
}

export interface VaultComparisonDifference {
  topic: string;
  severity: 'high' | 'medium' | 'low';
  documentAStatement: string;
  documentBStatement: string;
  impact: string;
}

export interface VaultComparisonResponse {
  documentA: { id: string; title: string; fileName: string; version: number };
  documentB: { id: string; title: string; fileName: string; version: number };
  executiveSummary: string;
  similarities: string[];
  differences: VaultComparisonDifference[];
  missingInDocumentA: string[];
  missingInDocumentB: string[];
  modelId: string;
}
