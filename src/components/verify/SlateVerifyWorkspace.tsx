/**
 * Slate Verify — Cross-Document Verification, Rule-Based Invoice vs. Purchase Order
 * Reconciliation, Human Review Queue, and Immutable Audit History.
 *
 * Governance Invariant displayed & enforced:
 * - AI extraction confidence is advisory ONLY and never treated as proof of correctness.
 * - Deterministic rule checks always execute alongside AI extraction.
 * - Uncertain fields and high-impact discrepancies require human adjudication (`verify.decide`).
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCheck,
  FileSearch,
  History,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { VaultDocumentRecord } from '../../../lib/vault/types';
import type {
  ExtractedFinancialDocument,
  VerificationFindingRecord,
  VerificationJobRecord,
  VerifyAuditLogRecord,
  VerifyFindingStatus,
  VerifyTemplateRecord,
} from '../../../lib/verify/types';
import { ClientApiError, slateApi } from '../../lib/api';
import { FeedbackBanner } from '../ui/FeedbackBanner';

type VerifyTab = 'queue' | 'run' | 'templates' | 'audit';

function formatTimestamp(iso: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function formatMoneyValue(amount: number | null, currency?: string | null): string {
  if (amount === null || !Number.isFinite(amount)) return 'Missing';
  return `${currency ? `${currency} ` : ''}${amount.toFixed(2)}`;
}

function SeverityTag({ severity }: { severity: VerificationFindingRecord['severity'] }) {
  const cls: Record<VerificationFindingRecord['severity'], string> = {
    critical: 'text-red-700 dark:text-red-400 font-semibold',
    high: 'text-orange-700 dark:text-orange-400 font-semibold',
    medium: 'text-amber-700 dark:text-amber-400',
    low: 'text-zinc-600 dark:text-zinc-400',
    info: 'text-[#4B6E10] dark:text-[#86BC25]',
  };
  return <span className={`font-mono text-[11px] uppercase ${cls[severity]}`}>{severity}</span>;
}

function JobStatusLabel({ status }: { status: VerificationJobRecord['status'] }) {
  const cls: Record<VerificationJobRecord['status'], string> = {
    queued: 'text-zinc-600 dark:text-zinc-400',
    extracting: 'text-sky-700 dark:text-sky-400',
    comparing: 'text-sky-700 dark:text-sky-400',
    needs_human_review: 'text-amber-700 dark:text-amber-400 font-semibold',
    approved: 'text-[#4B6E10] dark:text-[#86BC25] font-semibold',
    rejected: 'text-red-700 dark:text-red-400 font-semibold',
    failed: 'text-red-700 dark:text-red-400 font-semibold',
  };
  return (
    <span className={`font-mono text-[11px] uppercase ${cls[status]}`}>
      {status.replace(/_/g, ' ')}
    </span>
  );
}

function ExtractedDocColumn({
  label,
  doc,
}: {
  label: string;
  doc: ExtractedFinancialDocument | null;
}) {
  if (!doc) {
    return (
      <div className="rounded border border-zinc-200 p-4 text-xs text-zinc-500 dark:border-zinc-800">
        No structured fields extracted for {label}.
      </div>
    );
  }
  const currency = doc.currency.value;
  return (
    <div className="space-y-3 rounded border border-zinc-200 p-4 dark:border-zinc-800">
      <div className="flex items-center justify-between border-b border-zinc-200 pb-2 dark:border-zinc-800">
        <div>
          <p className="text-[11px] font-mono uppercase text-zinc-500">{label}</p>
          <p className="text-xs font-semibold text-zinc-950 dark:text-zinc-50">
            {doc.documentTitle}
          </p>
        </div>
        <span className="font-mono text-[10px] uppercase text-zinc-500">
          {doc.extractionMode === 'hybrid_ai_and_rules' ? 'AI + Rules' : 'Deterministic Only'}
        </span>
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
        <div>
          <dt className="text-[11px] text-zinc-500">Vendor</dt>
          <dd className="font-medium text-zinc-900 dark:text-zinc-100">
            {doc.vendorName.value ?? 'Missing'}{' '}
            <span className="font-mono text-[10px] text-zinc-400 tabular-nums">
              ({Math.round(doc.vendorName.confidence * 100)}%)
            </span>
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-zinc-500">
            {doc.documentRole === 'invoice' ? 'Invoice #' : 'PO #'}
          </dt>
          <dd className="font-mono text-zinc-900 dark:text-zinc-100">
            {(doc.documentRole === 'invoice'
              ? doc.invoiceNumber.value
              : doc.purchaseOrderNumber.value) ?? 'Missing'}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-zinc-500">PO Reference</dt>
          <dd className="font-mono text-zinc-900 dark:text-zinc-100">
            {doc.purchaseOrderNumber.value ?? 'Missing'}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-zinc-500">Currency</dt>
          <dd className="font-mono text-zinc-900 dark:text-zinc-100">
            {doc.currency.value ?? 'Missing'}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-zinc-500">Subtotal</dt>
          <dd className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
            {formatMoneyValue(doc.subtotalAmount.value, currency)}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-zinc-500">Tax</dt>
          <dd className="font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
            {formatMoneyValue(doc.taxAmount.value, currency)}
          </dd>
        </div>
        <div className="col-span-2 border-t border-zinc-200 pt-2 dark:border-zinc-800">
          <dt className="text-[11px] text-zinc-500">Grand Total</dt>
          <dd className="font-mono text-sm font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
            {formatMoneyValue(doc.totalAmount.value, currency)}{' '}
            <span className="text-[11px] font-normal text-zinc-400">
              (advisory conf. {Math.round(doc.totalAmount.confidence * 100)}%)
            </span>
          </dd>
        </div>
      </dl>

      {doc.lineItems.length > 0 && (
        <div className="space-y-1.5 border-t border-zinc-200 pt-2.5 dark:border-zinc-800">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
            Extracted Line Items ({doc.lineItems.length})
          </p>
          <ul className="divide-y divide-zinc-200 text-[11px] dark:divide-zinc-800">
            {doc.lineItems.map((item) => (
              <li key={item.lineNumber} className="flex items-center justify-between gap-2 py-1.5">
                <span className="min-w-0 truncate text-zinc-800 dark:text-zinc-200">
                  {item.lineNumber}. {item.description}
                </span>
                <span className="font-mono tabular-nums text-zinc-600 dark:text-zinc-400 shrink-0">
                  Qty {item.quantity ?? '—'} · {formatMoneyValue(item.unitPrice, currency)} ·{' '}
                  {formatMoneyValue(item.lineTotal, currency)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {doc.extractionNotes.length > 0 && (
        <div className="rounded border border-amber-300/70 bg-amber-50/60 p-2.5 text-[11px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/20 dark:text-amber-300">
          {doc.extractionNotes.map((note, idx) => (
            <p key={idx}>{note}</p>
          ))}
        </div>
      )}
    </div>
  );
}

export function SlateVerifyWorkspace({
  organizationName,
  workspaceName,
  permissions,
}: {
  organizationName: string;
  workspaceName: string;
  permissions: ReadonlyArray<string>;
}) {
  const canDecide = permissions.includes('verify.decide');
  const canManagePolicies = permissions.includes('verify.manage_policies');

  const [activeTab, setActiveTab] = useState<VerifyTab>('queue');
  const [migrationPending, setMigrationPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [templates, setTemplates] = useState<VerifyTemplateRecord[]>([]);
  const [jobs, setJobs] = useState<VerificationJobRecord[]>([]);
  const [vaultDocs, setVaultDocs] = useState<VaultDocumentRecord[]>([]);
  const [workspaceAuditLogs, setWorkspaceAuditLogs] = useState<VerifyAuditLogRecord[]>([]);

  // Job inspector
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [jobDetail, setJobDetail] = useState<{
    job: VerificationJobRecord;
    findings: VerificationFindingRecord[];
    auditLogs: VerifyAuditLogRecord[];
  } | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [showAllFindings, setShowAllFindings] = useState(false);
  const [findingNotes, setFindingNotes] = useState<Record<string, string>>({});
  const [busyFindingId, setBusyFindingId] = useState<string | null>(null);
  const [jobReviewNotes, setJobReviewNotes] = useState('');
  const [submittingJobReview, setSubmittingJobReview] = useState(false);

  // Run verification form
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [sourceDocId, setSourceDocId] = useState('');
  const [targetDocId, setTargetDocId] = useState('');
  const [customJobTitle, setCustomJobTitle] = useState('');
  const [runningJob, setRunningJob] = useState(false);

  // Custom template form
  const [newTplName, setNewTplName] = useState('');
  const [newTplDesc, setNewTplDesc] = useState('');
  const [newTplTolerance, setNewTplTolerance] = useState('0.05');
  const [newTplMinConf, setNewTplMinConf] = useState('0.85');
  const [creatingTemplate, setCreatingTemplate] = useState(false);

  const loadVerifyData = useCallback(async () => {
    setLoading(true);
    try {
      const [tplRes, jobsRes, docsRes, auditRes] = await Promise.all([
        slateApi.listVerifyTemplates(),
        slateApi.listVerifyJobs(),
        slateApi.listVaultDocuments(),
        slateApi.listVerifyAuditLogs(),
      ]);
      setMigrationPending(
        tplRes.migrationPending || jobsRes.migrationPending || auditRes.migrationPending,
      );
      setTemplates(tplRes.templates);
      setJobs(jobsRes.jobs);
      setVaultDocs(docsRes.documents);
      setWorkspaceAuditLogs(auditRes.auditLogs);
      if (!selectedTemplateId && tplRes.templates[0]) {
        setSelectedTemplateId(tplRes.templates[0].id);
      }
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to load Slate Verify.');
    } finally {
      setLoading(false);
    }
  }, [selectedTemplateId]);

  useEffect(() => {
    void loadVerifyData();
  }, [loadVerifyData]);

  const loadJobDetail = useCallback(async (jobId: string) => {
    setLoadingDetail(true);
    try {
      const detail = await slateApi.getVerifyJobDetail(jobId);
      setJobDetail(detail);
      setJobReviewNotes(detail.job.reviewNotes ?? '');
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to load verification job.');
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    if (selectedJobId) {
      void loadJobDetail(selectedJobId);
    } else {
      setJobDetail(null);
    }
  }, [selectedJobId, loadJobDetail]);

  const indexedVaultDocs = useMemo(
    () => vaultDocs.filter((d) => d.processingStatus === 'indexed'),
    [vaultDocs],
  );

  const reviewQueueCount = useMemo(
    () => jobs.filter((j) => j.status === 'needs_human_review').length,
    [jobs],
  );

  const handleRunVerification = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sourceDocId || !targetDocId) return;
    setError(null);
    setNotice(null);
    setRunningJob(true);
    try {
      const result = await slateApi.runVerifyJob({
        templateId: selectedTemplateId || null,
        sourceDocumentId: sourceDocId,
        targetDocumentId: targetDocId,
        title: customJobTitle.trim() || null,
      });
      setCustomJobTitle('');
      setSelectedJobId(result.job.id);
      setJobDetail(result);
      setActiveTab('queue');
      setNotice(
        `Verification completed (${result.job.overallResult.replace(/_/g, ' ')}). Review findings and record human disposition below.`,
      );
      await loadVerifyData();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Verification job failed.');
    } finally {
      setRunningJob(false);
    }
  };

  const handleFindingDecision = async (
    findingId: string,
    decision: Exclude<VerifyFindingStatus, 'open'>,
  ) => {
    if (!selectedJobId) return;
    setError(null);
    setBusyFindingId(findingId);
    try {
      await slateApi.decideVerifyFinding(findingId, {
        decision,
        note: findingNotes[findingId]?.trim() || null,
      });
      await Promise.all([loadJobDetail(selectedJobId), loadVerifyData()]);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to record finding decision.');
    } finally {
      setBusyFindingId(null);
    }
  };

  const handleJobReview = async (decision: 'approved' | 'rejected') => {
    if (!selectedJobId) return;
    setError(null);
    setNotice(null);
    setSubmittingJobReview(true);
    try {
      const updated = await slateApi.reviewVerifyJob(selectedJobId, {
        decision,
        reviewNotes: jobReviewNotes.trim() || null,
      });
      setJobDetail(updated);
      setNotice(`Verification job ${decision} and recorded in immutable audit history.`);
      await loadVerifyData();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to record review decision.');
    } finally {
      setSubmittingJobReview(false);
    }
  };

  const handleCreateTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    const baseTemplate = templates[0];
    if (!baseTemplate || !newTplName.trim()) return;
    setError(null);
    setCreatingTemplate(true);
    try {
      const tol = Math.max(0, Number(newTplTolerance) || 0.05);
      const minConf = Math.min(0.99, Math.max(0.5, Number(newTplMinConf) || 0.85));
      const rules = baseTemplate.rules.map((r) => ({
        ...r,
        ...(r.ruleType === 'numeric_tolerance' ? { toleranceAbsolute: tol } : {}),
        ...(r.ruleType === 'confidence_gate' ? { minConfidence: minConf } : {}),
      }));
      const { template } = await slateApi.createVerifyTemplate({
        name: newTplName.trim(),
        description:
          newTplDesc.trim() ||
          `Custom Invoice vs. Purchase Order template ($${tol.toFixed(2)} tolerance, ${Math.round(minConf * 100)}% confidence gate).`,
        sourceDocLabel: 'Invoice',
        targetDocLabel: 'Purchase Order',
        rules,
      });
      setNewTplName('');
      setNewTplDesc('');
      setNotice(`Verification template "${template.name}" created.`);
      await loadVerifyData();
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to create template.');
    } finally {
      setCreatingTemplate(false);
    }
  };

  const visibleFindings = useMemo(() => {
    if (!jobDetail) return [];
    if (showAllFindings) return jobDetail.findings;
    const issues = jobDetail.findings.filter((f) => f.category !== 'match');
    return issues.length > 0 ? issues : jobDetail.findings;
  }, [jobDetail, showAllFindings]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200 pb-5 dark:border-zinc-800">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
            Slate Verify
          </h1>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Rule-based cross-document verification and human-in-the-loop review for{' '}
            {organizationName} / {workspaceName}.
          </p>
        </div>

        <div className="inline-flex rounded-md border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
          {(
            [
              { id: 'queue', label: `Review Queue (${reviewQueueCount})`, Icon: ClipboardCheck },
              { id: 'run', label: 'New Verification', Icon: Play },
              { id: 'templates', label: 'Templates & Rules', Icon: SlidersHorizontal },
              { id: 'audit', label: 'Audit History', Icon: History },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                activeTab === id
                  ? 'bg-[#0C0E12] text-white dark:bg-zinc-800 dark:text-[#86BC25]'
                  : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Explicit Governance Principle Banner */}
      <div className="flex items-start gap-3 rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-3 text-xs text-zinc-700 dark:border-zinc-800 dark:bg-[#13161B] dark:text-zinc-300">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#4B6E10] dark:text-[#86BC25]" />
        <p className="leading-relaxed">
          <span className="font-semibold text-zinc-950 dark:text-zinc-50">
            Deterministic Verification Policy:
          </span>{' '}
          Rule-based cross-document checks run independently alongside AI structured extraction.
          Advisory AI confidence is never treated as proof of correctness—uncertain extractions and
          high-impact discrepancies always require human review and immutable audit sign-off.
        </p>
      </div>

      {migrationPending && (
        <FeedbackBanner
          variant="warning"
          message="Slate Verify tables are pending. Apply migration supabase/migrations/20261129000900_slate_verify_tables.sql to persist verification templates, jobs, findings, and immutable audit logs."
        />
      )}
      {error && <FeedbackBanner variant="error" message={error} />}
      {notice && <FeedbackBanner variant="success" message={notice} />}

      {/* TAB 1: REVIEW QUEUE & JOB INSPECTOR */}
      {activeTab === 'queue' && (
        <div className="space-y-6">
          <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
            <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  Verification Jobs &amp; Human Review Queue
                </h2>
                <span className="font-mono text-xs tabular-nums text-zinc-500">{jobs.length}</span>
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setActiveTab('run')}
                  className="inline-flex h-8 items-center gap-1.5 rounded bg-[#86BC25] px-3 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>New Verification</span>
                </button>
                <button
                  type="button"
                  onClick={() => void loadVerifyData()}
                  className="inline-flex items-center gap-1 text-xs text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {loading ? (
              <div className="flex items-center gap-2 px-5 py-10 text-xs text-zinc-500">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Loading verification queue...</span>
              </div>
            ) : jobs.length === 0 ? (
              <div className="px-5 py-10 text-center">
                <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  No verification jobs yet
                </p>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  Upload an Invoice and Purchase Order in Slate Vault, then launch an Invoice vs.
                  Purchase Order verification to inspect findings and review decisions here.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-zinc-200 bg-zinc-50 text-[11px] uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400">
                    <tr>
                      <th className="px-5 py-2.5 font-medium">Verification</th>
                      <th className="px-4 py-2.5 font-medium">Status</th>
                      <th className="px-4 py-2.5 font-medium">Outcome</th>
                      <th className="px-4 py-2.5 font-medium text-right">Discrepancies</th>
                      <th className="px-4 py-2.5 font-medium text-right">Advisory Conf.</th>
                      <th className="px-4 py-2.5 font-medium text-right">Created</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {jobs.map((job) => {
                      const isSelected = selectedJobId === job.id;
                      const issueTotal =
                        job.findingCounts.critical +
                        job.findingCounts.high +
                        job.findingCounts.medium +
                        job.findingCounts.low;
                      return (
                        <tr
                          key={job.id}
                          onClick={() => setSelectedJobId(job.id)}
                          className={`cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-[#86BC25]/10 dark:bg-[#86BC25]/10'
                              : 'hover:bg-zinc-50 dark:hover:bg-zinc-900/50'
                          }`}
                        >
                          <td className="px-5 py-3">
                            <p className="font-medium text-zinc-900 dark:text-zinc-100">
                              {job.title}
                            </p>
                            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                              {job.sourceDocumentTitle} ↔ {job.targetDocumentTitle}
                            </p>
                          </td>
                          <td className="px-4 py-3">
                            <JobStatusLabel status={job.status} />
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px] uppercase text-zinc-700 dark:text-zinc-300">
                            {job.overallResult.replace(/_/g, ' ')}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">
                            {issueTotal > 0 ? (
                              <span className="font-semibold text-red-700 dark:text-red-400">
                                {job.findingCounts.critical}C / {job.findingCounts.high}H /{' '}
                                {job.findingCounts.medium}M
                              </span>
                            ) : (
                              <span className="text-[#4B6E10] dark:text-[#86BC25]">
                                0 ({job.findingCounts.matches} matched)
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                            {job.aiConfidenceSummary !== null
                              ? `${Math.round(job.aiConfidenceSummary * 100)}%`
                              : '—'}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-zinc-500">
                            {formatTimestamp(job.createdAt)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Selected Verification Job Detail Inspector */}
          {selectedJobId && (
            <div className="space-y-6 rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#13161B]">
              {loadingDetail && !jobDetail ? (
                <div className="flex items-center gap-2 text-xs text-zinc-500">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Loading verification findings and audit trail...</span>
                </div>
              ) : jobDetail ? (
                <>
                  {/* Job Header */}
                  <div className="flex flex-wrap items-start justify-between gap-4 border-b border-zinc-200 pb-4 dark:border-zinc-800">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-3">
                        <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                          {jobDetail.job.title}
                        </h3>
                        <JobStatusLabel status={jobDetail.job.status} />
                      </div>
                      {jobDetail.job.reviewReason && (
                        <p className="text-xs text-amber-800 dark:text-amber-300">
                          {jobDetail.job.reviewReason}
                        </p>
                      )}
                    </div>
                    <div className="text-right font-mono text-[11px] text-zinc-500 tabular-nums">
                      <p>Template: {jobDetail.job.templateKey}</p>
                      <p>Model: {jobDetail.job.aiModelId ?? 'Deterministic Parser'}</p>
                    </div>
                  </div>

                  {/* Side-by-Side Extracted Fields */}
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                    <ExtractedDocColumn
                      label="Source — Invoice"
                      doc={jobDetail.job.sourceExtracted}
                    />
                    <ExtractedDocColumn
                      label="Target — Purchase Order"
                      doc={jobDetail.job.targetExtracted}
                    />
                  </div>

                  {/* Findings & Per-Finding Human Adjudication */}
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-400">
                        Verification Findings ({jobDetail.findings.length})
                      </h4>
                      <button
                        type="button"
                        onClick={() => setShowAllFindings((v) => !v)}
                        className="text-xs font-medium text-[#4B6E10] hover:underline dark:text-[#86BC25]"
                      >
                        {showAllFindings ? 'Show discrepancies & warnings only' : 'Show all rules including matches'}
                      </button>
                    </div>

                    <div className="divide-y divide-zinc-200 rounded border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                      {visibleFindings.map((finding) => {
                        const isBusy = busyFindingId === finding.id;
                        const isMatch = finding.category === 'match';
                        return (
                          <div key={finding.id} className="space-y-2.5 p-4 text-xs">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-2.5">
                                  {isMatch ? (
                                    <CheckCircle2 className="h-3.5 w-3.5 text-[#4B6E10] dark:text-[#86BC25]" />
                                  ) : (
                                    <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                                  )}
                                  <span className="font-semibold text-zinc-950 dark:text-zinc-50">
                                    {finding.title}
                                  </span>
                                  <SeverityTag severity={finding.severity} />
                                  <span className="font-mono text-[11px] uppercase text-zinc-500">
                                    {finding.category.replace('_', ' ')}
                                  </span>
                                </div>
                                <p className="text-zinc-700 dark:text-zinc-300">
                                  {finding.description}
                                </p>
                              </div>

                              <div className="text-right font-mono text-[11px] tabular-nums shrink-0">
                                <p className="uppercase text-zinc-700 dark:text-zinc-300">
                                  Status: {finding.status}
                                </p>
                                {finding.aiConfidence !== null && (
                                  <p className="text-zinc-500">
                                    Advisory conf: {Math.round(finding.aiConfidence * 100)}%
                                  </p>
                                )}
                              </div>
                            </div>

                            <div className="grid grid-cols-1 gap-2 rounded bg-zinc-50 p-2.5 text-[11px] dark:bg-zinc-900/60 md:grid-cols-2">
                              <div>
                                <span className="font-mono uppercase text-zinc-500">
                                  Invoice Value:{' '}
                                </span>
                                <span className="font-mono text-zinc-900 dark:text-zinc-100">
                                  {finding.sourceValue ?? '—'}
                                </span>
                                {finding.sourceReference && (
                                  <p className="mt-0.5 truncate text-zinc-500">
                                    {finding.sourceReference.sectionOrLine}: &ldquo;
                                    {finding.sourceReference.excerpt}&rdquo;
                                  </p>
                                )}
                              </div>
                              <div>
                                <span className="font-mono uppercase text-zinc-500">
                                  Purchase Order Value:{' '}
                                </span>
                                <span className="font-mono text-zinc-900 dark:text-zinc-100">
                                  {finding.targetValue ?? '—'}
                                </span>
                                {finding.targetReference && (
                                  <p className="mt-0.5 truncate text-zinc-500">
                                    {finding.targetReference.sectionOrLine}: &ldquo;
                                    {finding.targetReference.excerpt}&rdquo;
                                  </p>
                                )}
                              </div>
                            </div>

                            {canDecide && !isMatch && (
                              <div className="flex flex-wrap items-center gap-2 pt-1">
                                <input
                                  type="text"
                                  value={findingNotes[finding.id] ?? finding.decisionNote ?? ''}
                                  onChange={(e) =>
                                    setFindingNotes((prev) => ({
                                      ...prev,
                                      [finding.id]: e.target.value,
                                    }))
                                  }
                                  placeholder="Optional reviewer justification..."
                                  className="h-7 min-w-[200px] flex-1 rounded border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                                />
                                {(
                                  [
                                    { key: 'resolved', label: 'Resolve' },
                                    { key: 'overridden', label: 'Override' },
                                    { key: 'accepted', label: 'Accept' },
                                    { key: 'rejected', label: 'Reject' },
                                  ] as const
                                ).map(({ key, label }) => (
                                  <button
                                    key={key}
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleFindingDecision(finding.id, key)}
                                    className={`h-7 rounded border px-2.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                                      finding.status === key
                                        ? 'border-[#86BC25] bg-[#86BC25]/15 text-zinc-950 dark:text-[#86BC25]'
                                        : 'border-zinc-300 text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900'
                                    }`}
                                  >
                                    {label}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Final Human Review Decision */}
                  <div className="rounded border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-900/50">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-300">
                      Final Human Review Disposition
                    </h4>
                    {canDecide ? (
                      <div className="mt-2.5 space-y-3">
                        <textarea
                          rows={2}
                          value={jobReviewNotes}
                          onChange={(e) => setJobReviewNotes(e.target.value)}
                          placeholder="Enter review notes or justification (required if approving with open critical/high findings)..."
                          className="w-full rounded border border-zinc-300 bg-white p-2.5 text-xs text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                        />
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={submittingJobReview}
                            onClick={() => void handleJobReview('approved')}
                            className="inline-flex h-8 items-center gap-1.5 rounded bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap"
                          >
                            {submittingJobReview ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Check className="h-3.5 w-3.5" />
                            )}
                            <span>Approve Verification</span>
                          </button>
                          <button
                            type="button"
                            disabled={submittingJobReview}
                            onClick={() => void handleJobReview('rejected')}
                            className="inline-flex h-8 items-center gap-1.5 rounded border border-red-300 px-4 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/30 whitespace-nowrap"
                          >
                            <X className="h-3.5 w-3.5" />
                            <span>Reject Invoice</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="mt-1.5 text-xs text-zinc-500">
                        Your role has read-only access. Users with{' '}
                        <code className="font-mono">verify.decide</code> permission can adjudicate
                        findings and approve or reject verification jobs.
                      </p>
                    )}
                  </div>

                  {/* Immutable Audit Trail for Job */}
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-400">
                      Immutable Verification Audit Trail ({jobDetail.auditLogs.length})
                    </h4>
                    <ul className="divide-y divide-zinc-200 rounded border border-zinc-200 text-xs dark:divide-zinc-800 dark:border-zinc-800">
                      {jobDetail.auditLogs.map((log) => (
                        <li
                          key={log.id}
                          className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5"
                        >
                          <div className="min-w-0">
                            <p className="text-zinc-900 dark:text-zinc-100">{log.summary}</p>
                            <p className="font-mono text-[11px] text-zinc-500">
                              {log.eventType} · {log.actorName}
                            </p>
                          </div>
                          <span className="font-mono text-[11px] tabular-nums text-zinc-500 shrink-0">
                            {formatTimestamp(log.createdAt)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </>
              ) : null}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: RUN NEW VERIFICATION */}
      {activeTab === 'run' && (
        <form
          onSubmit={handleRunVerification}
          className="space-y-4 rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#13161B]"
        >
          <div className="border-b border-zinc-200 pb-3 dark:border-zinc-800">
            <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
              Launch Cross-Document Verification
            </h2>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Select an indexed Invoice and Purchase Order from Slate Vault. Slate Verify extracts
              structured fields, applies deterministic rule checks, and routes findings to the
              human review queue.
            </p>
          </div>

          {indexedVaultDocs.length < 2 && (
            <FeedbackBanner
              variant="info"
              message="Upload and index at least two documents (e.g., an Invoice and its corresponding Purchase Order) in Slate Vault to run a cross-document verification."
            />
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label
                htmlFor="verify-template-select"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                Verification template
              </label>
              <select
                id="verify-template-select"
                value={selectedTemplateId}
                onChange={(e) => setSelectedTemplateId(e.target.value)}
                className="mt-1.5 h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.rules.filter((r) => r.enabled).length} rules)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="verify-job-title"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                Verification job title (optional)
              </label>
              <input
                id="verify-job-title"
                type="text"
                value={customJobTitle}
                onChange={(e) => setCustomJobTitle(e.target.value)}
                placeholder="e.g. Q4 Acme Hardware Invoice #INV-2026-44 vs PO-881"
                className="mt-1.5 h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>

            <div>
              <label
                htmlFor="verify-source-doc"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                Source Document (Invoice)
              </label>
              <select
                id="verify-source-doc"
                required
                value={sourceDocId}
                onChange={(e) => setSourceDocId(e.target.value)}
                className="mt-1.5 h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                <option value="">Select indexed Invoice from Vault...</option>
                {indexedVaultDocs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title} ({d.fileName} · v{d.currentVersion})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="verify-target-doc"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                Target Document (Purchase Order)
              </label>
              <select
                id="verify-target-doc"
                required
                value={targetDocId}
                onChange={(e) => setTargetDocId(e.target.value)}
                className="mt-1.5 h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                <option value="">Select indexed Purchase Order from Vault...</option>
                {indexedVaultDocs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title} ({d.fileName} · v{d.currentVersion})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="submit"
              disabled={runningJob || !sourceDocId || !targetDocId || migrationPending}
              className="inline-flex h-9 items-center gap-2 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap"
            >
              {runningJob ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FileSearch className="h-3.5 w-3.5" />
              )}
              <span>{runningJob ? 'Extracting & Verifying...' : 'Run Verification'}</span>
            </button>
          </div>
        </form>
      )}

      {/* TAB 3: TEMPLATES & RULES */}
      {activeTab === 'templates' && (
        <div className="space-y-6">
          {templates.map((tpl) => (
            <div
              key={tpl.id}
              className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    {tpl.name}
                  </h3>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">{tpl.description}</p>
                </div>
                <span className="font-mono text-[11px] uppercase text-zinc-500">
                  {tpl.sourceDocLabel} vs. {tpl.targetDocLabel}
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-zinc-200 bg-zinc-50 text-[11px] uppercase text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/60">
                    <tr>
                      <th className="px-5 py-2 font-medium">Rule</th>
                      <th className="px-4 py-2 font-medium">Field</th>
                      <th className="px-4 py-2 font-medium">Severity</th>
                      <th className="px-4 py-2 font-medium">Policy Detail</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                    {tpl.rules.map((r) => (
                      <tr key={r.key}>
                        <td className="px-5 py-2.5 font-medium text-zinc-900 dark:text-zinc-100">
                          {r.label}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-zinc-600 dark:text-zinc-400">
                          {r.fieldName}
                        </td>
                        <td className="px-4 py-2.5">
                          <SeverityTag severity={r.severity} />
                        </td>
                        <td className="px-4 py-2.5 text-zinc-600 dark:text-zinc-400">
                          {r.description}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}

          {canManagePolicies && !migrationPending && (
            <form
              onSubmit={handleCreateTemplate}
              className="space-y-3 rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#13161B]"
            >
              <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                Create Custom Invoice vs. PO Policy Template
              </h3>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Template name
                  </label>
                  <input
                    type="text"
                    required
                    value={newTplName}
                    onChange={(e) => setNewTplName(e.target.value)}
                    placeholder="e.g. Strict Enterprise CapEx Verification"
                    className="mt-1 h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Amount tolerance ($)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={newTplTolerance}
                    onChange={(e) => setNewTplTolerance(e.target.value)}
                    className="mt-1 h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs tabular-nums text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Min confidence (0.5–0.99)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.5"
                    max="0.99"
                    value={newTplMinConf}
                    onChange={(e) => setNewTplMinConf(e.target.value)}
                    className="mt-1 h-9 w-full rounded-md border border-zinc-300 bg-white px-3 font-mono text-xs tabular-nums text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <input
                  type="text"
                  value={newTplDesc}
                  onChange={(e) => setNewTplDesc(e.target.value)}
                  placeholder="Optional policy description"
                  className="h-9 min-w-[240px] flex-1 rounded-md border border-zinc-300 bg-white px-3 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
                <button
                  type="submit"
                  disabled={creatingTemplate}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap"
                >
                  {creatingTemplate ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  <span>Save Template</span>
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* TAB 4: WORKSPACE IMMUTABLE AUDIT HISTORY */}
      {activeTab === 'audit' && (
        <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
          <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
            <div>
              <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                Verification Audit History
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Append-only log of all extractions, rule comparisons, finding adjudications, and
                human approvals/rejections.
              </p>
            </div>
            <span className="font-mono text-xs tabular-nums text-zinc-500">
              {workspaceAuditLogs.length} events
            </span>
          </div>
          {workspaceAuditLogs.length === 0 ? (
            <p className="px-5 py-10 text-center text-xs text-zinc-500">
              No verification audit events recorded yet.
            </p>
          ) : (
            <ul className="divide-y divide-zinc-200 text-xs dark:divide-zinc-800">
              {workspaceAuditLogs.map((log) => (
                <li
                  key={log.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-3"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-zinc-900 dark:text-zinc-100">{log.summary}</p>
                    <p className="font-mono text-[11px] text-zinc-500">
                      {log.eventType} · {log.actorName}
                    </p>
                  </div>
                  <span className="font-mono text-[11px] tabular-nums text-zinc-500 shrink-0">
                    {formatTimestamp(log.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
