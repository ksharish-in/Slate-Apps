/**
 * Shared Slate Verify Type Definitions.
 * Pure TypeScript interfaces (safe for `import type` in browser components).
 */

export type VerifyJobStatus =
  | 'queued'
  | 'extracting'
  | 'comparing'
  | 'needs_human_review'
  | 'approved'
  | 'rejected'
  | 'failed';

export type VerifyOverallResult =
  | 'pending'
  | 'passed'
  | 'passed_with_warnings'
  | 'discrepancies_found'
  | 'failed';

export type VerifyFindingCategory =
  | 'mismatch'
  | 'missing_info'
  | 'inconsistency'
  | 'arithmetic'
  | 'low_confidence'
  | 'match';

export type VerifyFindingSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export type VerifyFindingStatus =
  | 'open'
  | 'accepted'
  | 'overridden'
  | 'resolved'
  | 'rejected';

export type VerifyAuditEventType =
  | 'job_created'
  | 'extraction_completed'
  | 'comparison_completed'
  | 'finding_reviewed'
  | 'job_approved'
  | 'job_rejected'
  | 'job_failed';

export interface VerifyRuleDefinition {
  key: string;
  label: string;
  fieldName: string;
  ruleType:
    | 'normalized_text_match'
    | 'required_presence'
    | 'cross_reference_match'
    | 'exact_match'
    | 'numeric_tolerance'
    | 'line_items_match'
    | 'arithmetic_check'
    | 'confidence_gate';
  severity: Exclude<VerifyFindingSeverity, 'info'>;
  enabled: boolean;
  toleranceAbsolute?: number;
  tolerancePercent?: number;
  minConfidence?: number;
  highValueThreshold?: number;
  description: string;
}

export interface VerifyTemplateRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  key: string;
  name: string;
  description: string;
  sourceDocLabel: string;
  targetDocLabel: string;
  rules: VerifyRuleDefinition[];
  isSystemDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface VerifySourceReference {
  documentId: string | null;
  documentTitle: string;
  sectionOrLine: string;
  excerpt: string;
}

export interface ExtractedField<T> {
  value: T | null;
  rawText: string | null;
  confidence: number; // Advisory AI/parser indicator in [0, 1] — NEVER proof of correctness
  sourceReference: VerifySourceReference | null;
}

export interface ExtractedLineItem {
  lineNumber: number;
  description: string;
  quantity: number | null;
  unitPrice: number | null;
  lineTotal: number | null;
  confidence: number;
  sourceReference: VerifySourceReference | null;
}

export interface ExtractedFinancialDocument {
  documentRole: 'invoice' | 'purchase_order';
  documentId: string | null;
  documentTitle: string;
  extractionMode: 'hybrid_ai_and_rules' | 'deterministic_only';
  vendorName: ExtractedField<string>;
  invoiceNumber: ExtractedField<string>;
  purchaseOrderNumber: ExtractedField<string>;
  documentDate: ExtractedField<string>;
  currency: ExtractedField<string>;
  subtotalAmount: ExtractedField<number>;
  taxAmount: ExtractedField<number>;
  totalAmount: ExtractedField<number>;
  lineItems: ExtractedLineItem[];
  extractionNotes: string[];
}

export interface VerificationFindingDraft {
  ruleKey: string;
  fieldName: string;
  category: VerifyFindingCategory;
  severity: VerifyFindingSeverity;
  requiresHumanReview: boolean;
  title: string;
  description: string;
  sourceValue: string | null;
  targetValue: string | null;
  expectedRule: string;
  aiConfidence: number | null;
  sourceReference: VerifySourceReference | null;
  targetReference: VerifySourceReference | null;
}

export interface VerificationFindingRecord extends VerificationFindingDraft {
  id: string;
  jobId: string;
  status: VerifyFindingStatus;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VerifyFindingCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
  matches: number;
  openForReview: number;
}

export interface VerificationJobRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  templateId: string | null;
  templateKey: string;
  title: string;
  status: VerifyJobStatus;
  sourceDocumentId: string | null;
  targetDocumentId: string | null;
  sourceDocumentTitle: string;
  targetDocumentTitle: string;
  sourceExtracted: ExtractedFinancialDocument | null;
  targetExtracted: ExtractedFinancialDocument | null;
  overallResult: VerifyOverallResult;
  requiresHumanReview: boolean;
  reviewReason: string | null;
  aiModelId: string | null;
  aiConfidenceSummary: number | null;
  findingCounts: VerifyFindingCounts;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNotes: string | null;
  errorMessage: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VerifyAuditLogRecord {
  id: string;
  jobId: string;
  findingId: string | null;
  actorUserId: string | null;
  actorName: string;
  eventType: VerifyAuditEventType;
  summary: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface ComparisonOutcome {
  findings: VerificationFindingDraft[];
  overallResult: VerifyOverallResult;
  requiresHumanReview: boolean;
  reviewReason: string | null;
  aiConfidenceSummary: number;
  findingCounts: VerifyFindingCounts;
}
