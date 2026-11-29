/**
 * Slate Verify Server Service Layer.
 *
 * Manages:
 * - Verification templates (auto-seeding Invoice vs. Purchase Order template per workspace)
 * - Verification jobs backed by indexed Slate Vault documents
 * - Hybrid AI + deterministic structured extraction and rule-based cross-document comparison
 * - Human review queue & per-finding / job-level decisions (gated by `verify.decide`)
 * - Immutable audit logging (`verify_audit_logs`, insert-only)
 */

import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AiCoreError } from '../ai/errors';
import { normalizeSupabaseError } from '../supabase/errors';
import { slugifyName } from '../supabase/slug';
import type { Database, Json, TableRow } from '../supabase/types';
import { getVaultDocumentExtractedText } from '../vault/service';
import { compareInvoiceAgainstPurchaseOrder } from './comparator';
import { extractStructuredFinancialDocumentHybrid } from './extractor';
import {
  DEFAULT_INVOICE_VS_PO_RULES,
  DEFAULT_INVOICE_VS_PO_TEMPLATE_KEY,
  DEFAULT_INVOICE_VS_PO_TEMPLATE_SPEC,
} from './templates';
import type {
  ExtractedFinancialDocument,
  VerificationFindingRecord,
  VerificationJobRecord,
  VerifyAuditEventType,
  VerifyAuditLogRecord,
  VerifyFindingCounts,
  VerifyFindingStatus,
  VerifyRuleDefinition,
  VerifySourceReference,
  VerifyTemplateRecord,
} from './types';

export function isVerifyMigrationMissingError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string; message?: string };
  if (e.code === '42P01' || e.code === 'PGRST205') return true;
  if (
    typeof e.message === 'string' &&
    /verify_(templates|jobs|findings|audit_logs)/i.test(e.message)
  ) {
    return true;
  }
  return false;
}

function mapTemplateRow(row: TableRow<'verify_templates'>): VerifyTemplateRecord {
  const rules = Array.isArray(row.rules_json)
    ? (row.rules_json as unknown as VerifyRuleDefinition[])
    : [...DEFAULT_INVOICE_VS_PO_RULES];

  return {
    id: row.id,
    organizationId: row.organization_id,
    workspaceId: row.workspace_id,
    key: row.key,
    name: row.name,
    description: row.description,
    sourceDocLabel: row.source_doc_label,
    targetDocLabel: row.target_doc_label,
    rules,
    isSystemDefault: row.is_system_default,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapFindingCounts(raw: Json): VerifyFindingCounts {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    return {
      critical: Number(obj.critical ?? 0),
      high: Number(obj.high ?? 0),
      medium: Number(obj.medium ?? 0),
      low: Number(obj.low ?? 0),
      matches: Number(obj.matches ?? 0),
      openForReview: Number(obj.openForReview ?? 0),
    };
  }
  return { critical: 0, high: 0, medium: 0, low: 0, matches: 0, openForReview: 0 };
}

function mapJobRow(row: TableRow<'verify_jobs'>): VerificationJobRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    workspaceId: row.workspace_id,
    templateId: row.template_id,
    templateKey: row.template_key,
    title: row.title,
    status: row.status,
    sourceDocumentId: row.source_document_id,
    targetDocumentId: row.target_document_id,
    sourceDocumentTitle: row.source_document_title,
    targetDocumentTitle: row.target_document_title,
    sourceExtracted:
      row.source_extracted_json && typeof row.source_extracted_json === 'object'
        ? (row.source_extracted_json as unknown as ExtractedFinancialDocument)
        : null,
    targetExtracted:
      row.target_extracted_json && typeof row.target_extracted_json === 'object'
        ? (row.target_extracted_json as unknown as ExtractedFinancialDocument)
        : null,
    overallResult: row.overall_result,
    requiresHumanReview: row.requires_human_review,
    reviewReason: row.review_reason,
    aiModelId: row.ai_model_id,
    aiConfidenceSummary:
      row.ai_confidence_summary !== null ? Number(row.ai_confidence_summary) : null,
    findingCounts: mapFindingCounts(row.finding_counts_json),
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    reviewNotes: row.review_notes,
    errorMessage: row.error_message,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapFindingRow(row: TableRow<'verify_findings'>): VerificationFindingRecord {
  return {
    id: row.id,
    jobId: row.job_id,
    ruleKey: row.rule_key,
    fieldName: row.field_name,
    category: row.category,
    severity: row.severity,
    status: row.status,
    requiresHumanReview: row.requires_human_review,
    title: row.title,
    description: row.description,
    sourceValue: row.source_value,
    targetValue: row.target_value,
    expectedRule: row.expected_rule,
    aiConfidence: row.ai_confidence !== null ? Number(row.ai_confidence) : null,
    sourceReference:
      row.source_reference_json && typeof row.source_reference_json === 'object'
        ? (row.source_reference_json as unknown as VerifySourceReference)
        : null,
    targetReference:
      row.target_reference_json && typeof row.target_reference_json === 'object'
        ? (row.target_reference_json as unknown as VerifySourceReference)
        : null,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    decisionNote: row.decision_note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAuditRow(row: TableRow<'verify_audit_logs'>): VerifyAuditLogRecord {
  return {
    id: row.id,
    jobId: row.job_id,
    findingId: row.finding_id,
    actorUserId: row.actor_user_id,
    actorName: row.actor_name,
    eventType: row.event_type,
    summary: row.summary,
    details:
      row.details_json && typeof row.details_json === 'object' && !Array.isArray(row.details_json)
        ? (row.details_json as Record<string, unknown>)
        : {},
    createdAt: row.created_at,
  };
}

async function appendVerifyAuditLog(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  jobId: string;
  findingId?: string | null;
  actorUserId: string | null;
  actorName: string;
  eventType: VerifyAuditEventType;
  summary: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  await params.supabase.from('verify_audit_logs').insert({
    organization_id: params.organizationId,
    workspace_id: params.workspaceId,
    job_id: params.jobId,
    finding_id: params.findingId ?? null,
    actor_user_id: params.actorUserId,
    actor_name: params.actorName,
    event_type: params.eventType,
    summary: params.summary,
    details_json: (params.details ?? {}) as Json,
  });
}

export async function ensureDefaultVerifyTemplate(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  canManageTemplates: boolean;
}): Promise<VerifyTemplateRecord | null> {
  const { data: existing, error } = await params.supabase
    .from('verify_templates')
    .select('*')
    .eq('organization_id', params.organizationId)
    .eq('workspace_id', params.workspaceId)
    .eq('key', DEFAULT_INVOICE_VS_PO_TEMPLATE_KEY)
    .maybeSingle();

  if (error) {
    if (isVerifyMigrationMissingError(error)) {
      throw new AiCoreError({
        code: 'MIGRATION_PENDING',
        message: 'Slate Verify migration 0009 is pending.',
        publicMessage:
          'Slate Verify database tables are not yet provisioned. Apply migration 20261129000900_slate_verify_tables.sql.',
      });
    }
    throw normalizeSupabaseError(error);
  }

  if (existing) {
    return mapTemplateRow(existing);
  }

  if (!params.canManageTemplates) {
    return null;
  }

  const { data: created, error: insertErr } = await params.supabase
    .from('verify_templates')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      key: DEFAULT_INVOICE_VS_PO_TEMPLATE_SPEC.key,
      name: DEFAULT_INVOICE_VS_PO_TEMPLATE_SPEC.name,
      description: DEFAULT_INVOICE_VS_PO_TEMPLATE_SPEC.description,
      source_doc_label: DEFAULT_INVOICE_VS_PO_TEMPLATE_SPEC.sourceDocLabel,
      target_doc_label: DEFAULT_INVOICE_VS_PO_TEMPLATE_SPEC.targetDocLabel,
      rules_json: DEFAULT_INVOICE_VS_PO_TEMPLATE_SPEC.rules as unknown as Json,
      is_system_default: true,
      created_by: params.userId,
    })
    .select('*')
    .single();

  if (insertErr) {
    if (insertErr.code === '23505') {
      const { data: retry } = await params.supabase
        .from('verify_templates')
        .select('*')
        .eq('organization_id', params.organizationId)
        .eq('workspace_id', params.workspaceId)
        .eq('key', DEFAULT_INVOICE_VS_PO_TEMPLATE_KEY)
        .maybeSingle();
      if (retry) return mapTemplateRow(retry);
    }
    // Non-privileged roles might not pass manage_policies RLS insert; return in-memory read-only default safely
    return null;
  }

  return mapTemplateRow(created);
}

export async function listVerifyTemplates(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  canManageTemplates: boolean;
}): Promise<{ migrationPending: boolean; templates: VerifyTemplateRecord[] }> {
  try {
    await ensureDefaultVerifyTemplate(params);
  } catch (err) {
    if (err instanceof AiCoreError && err.code === 'MIGRATION_PENDING') {
      return { migrationPending: true, templates: [] };
    }
    throw err;
  }

  const { data, error } = await params.supabase
    .from('verify_templates')
    .select('*')
    .eq('organization_id', params.organizationId)
    .eq('workspace_id', params.workspaceId)
    .order('is_system_default', { ascending: false })
    .order('created_at', { ascending: true });

  if (error) {
    if (isVerifyMigrationMissingError(error)) {
      return { migrationPending: true, templates: [] };
    }
    throw normalizeSupabaseError(error);
  }

  const templates = (data ?? []).map(mapTemplateRow);

  // If a viewer/analyst visits before an admin seeds the workspace template, still surface the standard policy definition
  if (templates.length === 0) {
    const now = new Date().toISOString();
    templates.push({
      id: 'default-invoice-vs-po',
      organizationId: params.organizationId,
      workspaceId: params.workspaceId,
      key: DEFAULT_INVOICE_VS_PO_TEMPLATE_SPEC.key,
      name: DEFAULT_INVOICE_VS_PO_TEMPLATE_SPEC.name,
      description: DEFAULT_INVOICE_VS_PO_TEMPLATE_SPEC.description,
      sourceDocLabel: DEFAULT_INVOICE_VS_PO_TEMPLATE_SPEC.sourceDocLabel,
      targetDocLabel: DEFAULT_INVOICE_VS_PO_TEMPLATE_SPEC.targetDocLabel,
      rules: [...DEFAULT_INVOICE_VS_PO_RULES],
      isSystemDefault: true,
      createdAt: now,
      updatedAt: now,
    });
  }

  return { migrationPending: false, templates };
}

export async function createVerifyTemplate(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  name: string;
  description: string;
  sourceDocLabel: string;
  targetDocLabel: string;
  rules: VerifyRuleDefinition[];
}): Promise<VerifyTemplateRecord> {
  const baseKey = slugifyName(params.name).replace(/-/g, '_') || 'custom_template';
  const key = `${baseKey}_${crypto.randomBytes(2).toString('hex')}`;

  const { data, error } = await params.supabase
    .from('verify_templates')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      key,
      name: params.name.trim(),
      description: params.description.trim(),
      source_doc_label: params.sourceDocLabel.trim() || 'Invoice',
      target_doc_label: params.targetDocLabel.trim() || 'Purchase Order',
      rules_json: params.rules as unknown as Json,
      is_system_default: false,
      created_by: params.userId,
    })
    .select('*')
    .single();

  if (error) {
    if (isVerifyMigrationMissingError(error)) {
      throw new AiCoreError({ code: 'MIGRATION_PENDING', message: 'Migration 0009 pending.' });
    }
    throw normalizeSupabaseError(error);
  }

  return mapTemplateRow(data);
}

export async function listVerifyJobs(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
}): Promise<{ migrationPending: boolean; jobs: VerificationJobRecord[] }> {
  const { data, error } = await params.supabase
    .from('verify_jobs')
    .select('*')
    .eq('organization_id', params.organizationId)
    .eq('workspace_id', params.workspaceId)
    .order('created_at', { ascending: false })
    .limit(60);

  if (error) {
    if (isVerifyMigrationMissingError(error)) {
      return { migrationPending: true, jobs: [] };
    }
    throw normalizeSupabaseError(error);
  }

  return {
    migrationPending: false,
    jobs: (data ?? []).map(mapJobRow),
  };
}

export async function getVerifyJobDetail(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  jobId: string;
}): Promise<{
  job: VerificationJobRecord;
  findings: VerificationFindingRecord[];
  auditLogs: VerifyAuditLogRecord[];
}> {
  const { data: jobRow, error: jobErr } = await params.supabase
    .from('verify_jobs')
    .select('*')
    .eq('id', params.jobId)
    .eq('organization_id', params.organizationId)
    .eq('workspace_id', params.workspaceId)
    .maybeSingle();

  if (jobErr) {
    if (isVerifyMigrationMissingError(jobErr)) {
      throw new AiCoreError({ code: 'MIGRATION_PENDING', message: 'Migration 0009 pending.' });
    }
    throw normalizeSupabaseError(jobErr);
  }
  if (!jobRow) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'Verification job not found in active workspace.',
      publicMessage: 'Verification job not found in your active workspace.',
    });
  }

  const [findingsRes, logsRes] = await Promise.all([
    params.supabase
      .from('verify_findings')
      .select('*')
      .eq('job_id', jobRow.id)
      .eq('organization_id', params.organizationId)
      .order('created_at', { ascending: true }),
    params.supabase
      .from('verify_audit_logs')
      .select('*')
      .eq('job_id', jobRow.id)
      .eq('organization_id', params.organizationId)
      .order('created_at', { ascending: true }),
  ]);

  if (findingsRes.error) throw normalizeSupabaseError(findingsRes.error);
  if (logsRes.error) throw normalizeSupabaseError(logsRes.error);

  return {
    job: mapJobRow(jobRow),
    findings: (findingsRes.data ?? []).map(mapFindingRow),
    auditLogs: (logsRes.data ?? []).map(mapAuditRow),
  };
}

/**
 * Creates and executes a full Invoice vs. Purchase Order verification job
 * against two indexed Slate Vault documents in the active tenant workspace.
 */
export async function runVerificationJob(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  actorName: string;
  templateId?: string | null;
  sourceDocumentId: string;
  targetDocumentId: string;
  title?: string | null;
}): Promise<{
  job: VerificationJobRecord;
  findings: VerificationFindingRecord[];
  auditLogs: VerifyAuditLogRecord[];
}> {
  if (params.sourceDocumentId === params.targetDocumentId) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'Select two distinct Vault documents (Invoice and Purchase Order).',
      publicMessage: 'Please select two distinct documents (Invoice and Purchase Order).',
    });
  }

  // 1. Load both indexed Vault documents (enforces org + workspace tenant boundary)
  const [sourceDoc, targetDoc] = await Promise.all([
    getVaultDocumentExtractedText({
      supabase: params.supabase,
      organizationId: params.organizationId,
      workspaceId: params.workspaceId,
      documentId: params.sourceDocumentId,
    }),
    getVaultDocumentExtractedText({
      supabase: params.supabase,
      organizationId: params.organizationId,
      workspaceId: params.workspaceId,
      documentId: params.targetDocumentId,
    }),
  ]);

  // 2. Resolve template & rule configuration
  let templateRow: TableRow<'verify_templates'> | null = null;
  if (params.templateId && /^[0-9a-f-]{36}$/i.test(params.templateId)) {
    const { data, error } = await params.supabase
      .from('verify_templates')
      .select('*')
      .eq('id', params.templateId)
      .eq('organization_id', params.organizationId)
      .eq('workspace_id', params.workspaceId)
      .maybeSingle();
    if (error && !isVerifyMigrationMissingError(error)) {
      throw normalizeSupabaseError(error);
    }
    templateRow = data ?? null;
  }

  const rules: VerifyRuleDefinition[] =
    templateRow && Array.isArray(templateRow.rules_json)
      ? (templateRow.rules_json as unknown as VerifyRuleDefinition[])
      : [...DEFAULT_INVOICE_VS_PO_RULES];

  const jobTitle =
    params.title?.trim() ||
    `${sourceDoc.document.title} vs. ${targetDoc.document.title}`;

  // 3. Create job record in `extracting` status
  const { data: createdJob, error: jobErr } = await params.supabase
    .from('verify_jobs')
    .insert({
      organization_id: params.organizationId,
      workspace_id: params.workspaceId,
      template_id: templateRow?.id ?? null,
      template_key: templateRow?.key ?? DEFAULT_INVOICE_VS_PO_TEMPLATE_KEY,
      title: jobTitle.slice(0, 200),
      status: 'extracting',
      source_document_id: sourceDoc.document.id,
      target_document_id: targetDoc.document.id,
      source_document_title: sourceDoc.document.title,
      target_document_title: targetDoc.document.title,
      created_by: params.userId,
    })
    .select('*')
    .single();

  if (jobErr || !createdJob) {
    if (isVerifyMigrationMissingError(jobErr)) {
      throw new AiCoreError({
        code: 'MIGRATION_PENDING',
        message: 'Slate Verify migration 0009 is pending.',
        publicMessage:
          'Slate Verify database tables are not yet provisioned. Apply migration 20261129000900_slate_verify_tables.sql.',
      });
    }
    throw normalizeSupabaseError(jobErr ?? new Error('Unable to create verification job.'));
  }

  await appendVerifyAuditLog({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    jobId: createdJob.id,
    actorUserId: params.userId,
    actorName: params.actorName,
    eventType: 'job_created',
    summary: `Verification job created comparing "${sourceDoc.document.title}" against "${targetDoc.document.title}".`,
    details: {
      templateKey: createdJob.template_key,
      sourceDocumentId: sourceDoc.document.id,
      targetDocumentId: targetDoc.document.id,
    },
  });

  try {
    // 4. Hybrid structured field extraction for both documents
    const [invRes, poRes] = await Promise.all([
      extractStructuredFinancialDocumentHybrid({
        supabase: params.supabase,
        organizationId: params.organizationId,
        workspaceId: params.workspaceId,
        userId: params.userId,
        documentId: sourceDoc.document.id,
        documentTitle: sourceDoc.document.title,
        documentRole: 'invoice',
        text: sourceDoc.extractedText,
      }),
      extractStructuredFinancialDocumentHybrid({
        supabase: params.supabase,
        organizationId: params.organizationId,
        workspaceId: params.workspaceId,
        userId: params.userId,
        documentId: targetDoc.document.id,
        documentTitle: targetDoc.document.title,
        documentRole: 'purchase_order',
        text: targetDoc.extractedText,
      }),
    ]);

    const aiModelId = invRes.aiModelId ?? poRes.aiModelId ?? null;

    await params.supabase
      .from('verify_jobs')
      .update({
        status: 'comparing',
        source_extracted_json: invRes.extracted as unknown as Json,
        target_extracted_json: poRes.extracted as unknown as Json,
        ai_model_id: aiModelId,
      })
      .eq('id', createdJob.id)
      .eq('organization_id', params.organizationId);

    await appendVerifyAuditLog({
      supabase: params.supabase,
      organizationId: params.organizationId,
      workspaceId: params.workspaceId,
      jobId: createdJob.id,
      actorUserId: params.userId,
      actorName: 'Slate Verify Extractor',
      eventType: 'extraction_completed',
      summary: `Structured fields extracted (${invRes.extracted.extractionMode}; ${invRes.extracted.lineItems.length} invoice items, ${poRes.extracted.lineItems.length} PO items).`,
      details: {
        aiModelId,
        invoiceExtractionMode: invRes.extracted.extractionMode,
        poExtractionMode: poRes.extracted.extractionMode,
      },
    });

    // 5. Deterministic rule-based comparison (AI confidence NEVER treated as proof of correctness)
    const outcome = compareInvoiceAgainstPurchaseOrder(invRes.extracted, poRes.extracted, rules);

    if (outcome.findings.length > 0) {
      const findingInserts = outcome.findings.map((f) => ({
        job_id: createdJob.id,
        organization_id: params.organizationId,
        workspace_id: params.workspaceId,
        rule_key: f.ruleKey,
        field_name: f.fieldName,
        category: f.category,
        severity: f.severity,
        status: (f.category === 'match' ? 'accepted' : 'open') as VerifyFindingStatus,
        requires_human_review: f.requiresHumanReview,
        title: f.title,
        description: f.description,
        source_value: f.sourceValue,
        target_value: f.targetValue,
        expected_rule: f.expectedRule,
        ai_confidence: f.aiConfidence,
        source_reference_json: (f.sourceReference ?? null) as unknown as Json,
        target_reference_json: (f.targetReference ?? null) as unknown as Json,
      }));

      const { error: findErr } = await params.supabase
        .from('verify_findings')
        .insert(findingInserts);
      if (findErr) throw normalizeSupabaseError(findErr);
    }

    // Even when rules pass cleanly, route into `needs_human_review` whenever requiresHumanReview is true;
    // when zero discrepancies and zero warnings exist, job awaits explicit human sign-off or stays `needs_human_review`
    // so AI alone never auto-approves an invoice for payment without human review.
    const nextStatus = 'needs_human_review' as const;
    const effectiveReviewReason =
      outcome.reviewReason ??
      'All automated rules reconciled; awaiting human sign-off to finalize approval.';

    await params.supabase
      .from('verify_jobs')
      .update({
        status: nextStatus,
        overall_result: outcome.overallResult,
        requires_human_review: outcome.requiresHumanReview,
        review_reason: effectiveReviewReason,
        ai_confidence_summary: outcome.aiConfidenceSummary,
        finding_counts_json: outcome.findingCounts as unknown as Json,
      })
      .eq('id', createdJob.id)
      .eq('organization_id', params.organizationId);

    await appendVerifyAuditLog({
      supabase: params.supabase,
      organizationId: params.organizationId,
      workspaceId: params.workspaceId,
      jobId: createdJob.id,
      actorUserId: params.userId,
      actorName: 'Slate Verify Rule Engine',
      eventType: 'comparison_completed',
      summary: `Rule comparison finished: ${outcome.overallResult.replace(/_/g, ' ')} (${outcome.findingCounts.critical} critical, ${outcome.findingCounts.high} high, ${outcome.findingCounts.medium} medium, ${outcome.findingCounts.matches} matched).`,
      details: {
        overallResult: outcome.overallResult,
        requiresHumanReview: outcome.requiresHumanReview,
        findingCounts: outcome.findingCounts,
        aiConfidenceSummary: outcome.aiConfidenceSummary,
      },
    });

    return getVerifyJobDetail({
      supabase: params.supabase,
      organizationId: params.organizationId,
      workspaceId: params.workspaceId,
      jobId: createdJob.id,
    });
  } catch (err) {
    const errMsg =
      err instanceof AiCoreError
        ? err.publicMessage
        : err instanceof Error
          ? err.message.slice(0, 260)
          : 'Verification job failed unexpectedly.';

    await params.supabase
      .from('verify_jobs')
      .update({
        status: 'failed',
        overall_result: 'failed',
        error_message: errMsg,
      })
      .eq('id', createdJob.id)
      .eq('organization_id', params.organizationId);

    await appendVerifyAuditLog({
      supabase: params.supabase,
      organizationId: params.organizationId,
      workspaceId: params.workspaceId,
      jobId: createdJob.id,
      actorUserId: params.userId,
      actorName: 'Slate Verify Engine',
      eventType: 'job_failed',
      summary: `Verification failed: ${errMsg}`,
    });

    throw err;
  }
}

export async function recordFindingDecision(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  actorName: string;
  findingId: string;
  decision: Exclude<VerifyFindingStatus, 'open'>;
  note?: string | null;
}): Promise<VerificationFindingRecord> {
  const { data: existing, error: fetchErr } = await params.supabase
    .from('verify_findings')
    .select('*')
    .eq('id', params.findingId)
    .eq('organization_id', params.organizationId)
    .eq('workspace_id', params.workspaceId)
    .maybeSingle();

  if (fetchErr) throw normalizeSupabaseError(fetchErr);
  if (!existing) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'Verification finding not found.',
      publicMessage: 'Verification finding not found in the active workspace.',
    });
  }

  const now = new Date().toISOString();
  const { data: updated, error: updateErr } = await params.supabase
    .from('verify_findings')
    .update({
      status: params.decision,
      decided_by: params.userId,
      decided_at: now,
      decision_note: params.note?.trim() || null,
    })
    .eq('id', existing.id)
    .eq('organization_id', params.organizationId)
    .select('*')
    .single();

  if (updateErr || !updated) {
    throw normalizeSupabaseError(updateErr ?? new Error('Unable to save finding decision.'));
  }

  await appendVerifyAuditLog({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    jobId: existing.job_id,
    findingId: existing.id,
    actorUserId: params.userId,
    actorName: params.actorName,
    eventType: 'finding_reviewed',
    summary: `${params.actorName} marked finding "${existing.title}" as ${params.decision}.`,
    details: {
      ruleKey: existing.rule_key,
      previousStatus: existing.status,
      newStatus: params.decision,
      note: params.note?.trim() || null,
    },
  });

  return mapFindingRow(updated);
}

export async function recordJobReviewDecision(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  userId: string;
  actorName: string;
  jobId: string;
  decision: 'approved' | 'rejected';
  reviewNotes?: string | null;
}): Promise<{
  job: VerificationJobRecord;
  findings: VerificationFindingRecord[];
  auditLogs: VerifyAuditLogRecord[];
}> {
  const { data: existing, error: fetchErr } = await params.supabase
    .from('verify_jobs')
    .select('*')
    .eq('id', params.jobId)
    .eq('organization_id', params.organizationId)
    .eq('workspace_id', params.workspaceId)
    .maybeSingle();

  if (fetchErr) throw normalizeSupabaseError(fetchErr);
  if (!existing) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'Verification job not found.',
      publicMessage: 'Verification job not found in the active workspace.',
    });
  }

  // Enforce governance: cannot approve a job that still has unresolved critical findings without explicit override/resolution or review notes
  if (params.decision === 'approved') {
    const { data: openCritical } = await params.supabase
      .from('verify_findings')
      .select('id, title')
      .eq('job_id', existing.id)
      .eq('organization_id', params.organizationId)
      .eq('status', 'open')
      .in('severity', ['critical', 'high']);

    if (openCritical && openCritical.length > 0 && (!params.reviewNotes || params.reviewNotes.trim().length < 8)) {
      throw new AiCoreError({
        code: 'VALIDATION_ERROR',
        message: 'Unresolved critical/high findings require per-finding adjudication or an audit justification note (8+ chars) before approval.',
        publicMessage: `There are ${openCritical.length} open critical/high finding(s). Resolve or override them first, or enter an audit justification note (at least 8 characters) to approve.`,
      });
    }
  }

  const now = new Date().toISOString();
  const { error: updateErr } = await params.supabase
    .from('verify_jobs')
    .update({
      status: params.decision,
      reviewed_by: params.userId,
      reviewed_at: now,
      review_notes: params.reviewNotes?.trim() || null,
    })
    .eq('id', existing.id)
    .eq('organization_id', params.organizationId);

  if (updateErr) throw normalizeSupabaseError(updateErr);

  await appendVerifyAuditLog({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    jobId: existing.id,
    actorUserId: params.userId,
    actorName: params.actorName,
    eventType: params.decision === 'approved' ? 'job_approved' : 'job_rejected',
    summary: `${params.actorName} ${params.decision} verification "${existing.title}".`,
    details: {
      previousStatus: existing.status,
      newStatus: params.decision,
      reviewNotes: params.reviewNotes?.trim() || null,
    },
  });

  return getVerifyJobDetail({
    supabase: params.supabase,
    organizationId: params.organizationId,
    workspaceId: params.workspaceId,
    jobId: existing.id,
  });
}

export async function listVerifyAuditLogs(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
}): Promise<{ migrationPending: boolean; auditLogs: VerifyAuditLogRecord[] }> {
  const { data, error } = await params.supabase
    .from('verify_audit_logs')
    .select('*')
    .eq('organization_id', params.organizationId)
    .eq('workspace_id', params.workspaceId)
    .order('created_at', { ascending: false })
    .limit(100);

  if (error) {
    if (isVerifyMigrationMissingError(error)) {
      return { migrationPending: true, auditLogs: [] };
    }
    throw normalizeSupabaseError(error);
  }

  return {
    migrationPending: false,
    auditLogs: (data ?? []).map(mapAuditRow),
  };
}
