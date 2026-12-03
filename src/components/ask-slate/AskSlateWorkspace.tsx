/**
 * Ask Slate — Global Conversational Assistant UI powered by Slate AI Core.
 *
 * Security & Architecture invariants:
 * - Zero client-side Gemini SDK imports or API key inputs.
 * - Zero localStorage/sessionStorage usage.
 * - Never sends organizationId/workspaceId/permissions to establish authority;
 *   all tenant scope and RBAC checks are enforced server-side.
 * - Safe React text rendering (no raw HTML injection).
 * - Full 7-state Action Proposal lifecycle (draft, pending_approval, approved,
 *   rejected, executing, completed, failed) with approval governance for sensitive tools.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUpRight,
  BookOpen,
  Check,
  CheckCircle2,
  Clock,
  FileText,
  History,
  Info,
  Loader2,
  MessageSquarePlus,
  Paperclip,
  Play,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type {
  ActionProposalRecord,
  ActionProposalState,
  AiAttachmentInput,
  AiCitation,
  AiExecutionRecord,
  StoredAttachmentMeta,
  StructuredAiResponse,
} from '../../../lib/ai/types';
import type { TableRow } from '../../../lib/supabase/types';
import {
  ClientApiError,
  slateApi,
  type AiActionCommand,
  type AiSendMessageResponse,
  type AiStatusResponse,
} from '../../lib/api';
import { FeedbackBanner } from '../ui/FeedbackBanner';
import { formatRelativeTime } from '../widgets/CommandCenterWidgets';

const ALLOWED_TEXT_MIME = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
]);

const ALLOWED_BINARY_MIME = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
]);

const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
const MAX_ATTACHMENTS = 3;

function inferMimeType(file: File): string {
  if (file.type && (ALLOWED_TEXT_MIME.has(file.type) || ALLOWED_BINARY_MIME.has(file.type))) {
    return file.type;
  }
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.md')) return 'text/markdown';
  if (lower.endsWith('.csv')) return 'text/csv';
  if (lower.endsWith('.json')) return 'application/json';
  if (lower.endsWith('.txt')) return 'text/plain';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return file.type || 'application/octet-stream';
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '$0.0000';
  if (amount < 0.01) return `$${amount.toFixed(5)}`;
  return `$${amount.toFixed(4)}`;
}

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error(`Unable to read ${file.name}.`));
    reader.readAsText(file);
  });
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error(`Unable to encode ${file.name}.`));
        return;
      }
      const commaIdx = reader.result.indexOf(',');
      resolve(commaIdx >= 0 ? reader.result.slice(commaIdx + 1) : reader.result);
    };
    reader.onerror = () => reject(new Error(`Unable to read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

const ACTION_STATE_META: Record<
  ActionProposalState,
  { label: string; className: string }
> = {
  draft: {
    label: 'Draft',
    className:
      'border-zinc-300 bg-zinc-100 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
  },
  pending_approval: {
    label: 'Pending approval',
    className:
      'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-300',
  },
  approved: {
    label: 'Approved',
    className:
      'border-[#86BC25]/50 bg-[#86BC25]/10 text-[#3F5D0D] dark:border-[#86BC25]/40 dark:bg-[#86BC25]/15 dark:text-[#A4D844]',
  },
  rejected: {
    label: 'Rejected',
    className:
      'border-red-300 bg-red-50 text-red-700 dark:border-red-800/60 dark:bg-red-950/40 dark:text-red-300',
  },
  executing: {
    label: 'Executing',
    className:
      'border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-800/60 dark:bg-sky-950/40 dark:text-sky-300',
  },
  completed: {
    label: 'Completed',
    className:
      'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300',
  },
  failed: {
    label: 'Failed',
    className:
      'border-red-300 bg-red-50 text-red-700 dark:border-red-800/60 dark:bg-red-950/40 dark:text-red-300',
  },
};

function ActionProposalCard({
  action,
  permissions,
  currentUserId,
  busy,
  onTransition,
}: {
  action: ActionProposalRecord;
  permissions: ReadonlyArray<string>;
  currentUserId: string;
  busy: boolean;
  onTransition: (actionId: string, command: AiActionCommand, rejectionReason?: string) => Promise<void>;
}) {
  const [rejecting, setRejecting] = useState(false);
  const [rejectReason, setRejectReason] = useState('');

  const stateMeta = ACTION_STATE_META[action.state];
  const hasOrgManage = permissions.includes('org.manage');
  const hasToolPerm = permissions.includes(action.requiredPermission) || hasOrgManage;
  const canApproveSensitive = permissions.includes('verify.decide') || hasOrgManage;
  const canApprove = action.sensitivity === 'sensitive' ? canApproveSensitive : hasToolPerm;
  const canReject =
    action.proposedByUserId === currentUserId || canApproveSensitive || hasToolPerm;
  const canExecute = hasToolPerm;

  const argEntries = Object.entries(action.arguments ?? {});

  return (
    <div className="rounded-md border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-[#0D1014]">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-zinc-950 dark:text-zinc-50">
              {action.title}
            </span>
            <span
              className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wide ${stateMeta.className}`}
            >
              {stateMeta.label}
            </span>
          </div>
          <p className="text-xs text-zinc-600 dark:text-zinc-400">{action.summary}</p>
        </div>

        <div className="flex items-center gap-1.5 text-[11px] font-mono text-zinc-500 dark:text-zinc-400 shrink-0">
          {action.sensitivity === 'sensitive' ? (
            <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
              <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
              Sensitive
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-zinc-500 dark:text-zinc-400">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Standard
            </span>
          )}
          <span>·</span>
          <span>{action.toolName}</span>
        </div>
      </div>

      {argEntries.length > 0 && (
        <dl className="mt-2.5 grid grid-cols-1 gap-1.5 rounded border border-zinc-200/80 bg-white px-3 py-2 text-[11px] sm:grid-cols-2 dark:border-zinc-800 dark:bg-zinc-950">
          {argEntries.map(([key, val]) => (
            <div key={key} className="min-w-0">
              <dt className="font-mono uppercase text-[10px] text-zinc-400">{key}</dt>
              <dd className="truncate font-mono text-zinc-800 dark:text-zinc-200">
                {typeof val === 'string' ? val : JSON.stringify(val)}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {action.state === 'completed' && action.executionResult && (
        <div className="mt-2.5 flex items-start gap-2 rounded border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200">
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-medium">Action executed in active workspace</p>
            <p className="mt-0.5 font-mono text-[11px] opacity-90 break-all">
              {JSON.stringify(action.executionResult)}
            </p>
          </div>
        </div>
      )}

      {action.state === 'rejected' && action.rejectionReason && (
        <p className="mt-2 text-xs text-red-700 dark:text-red-400">
          Rejection reason: {action.rejectionReason}
        </p>
      )}

      {action.state === 'failed' && action.errorMessage && (
        <div className="mt-2.5 flex items-start gap-2 rounded border border-red-200 bg-red-50/80 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
          <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{action.errorMessage}</span>
        </div>
      )}

      {rejecting ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="Optional rejection reason..."
            className="h-8 min-w-0 w-full sm:w-auto sm:min-w-[200px] flex-1 rounded border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
          />
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              await onTransition(action.id, 'reject', rejectReason.trim() || undefined);
              setRejecting(false);
              setRejectReason('');
            }}
            className="inline-flex h-8 items-center gap-1 rounded bg-red-600 px-3 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
          >
            Confirm reject
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setRejecting(false);
              setRejectReason('');
            }}
            className="inline-flex h-8 items-center rounded border border-zinc-300 px-2.5 text-xs text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Cancel
          </button>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {action.state === 'draft' && (
              <>
                {action.requiresApproval ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void onTransition(action.id, 'submit_for_approval')}
                    className="inline-flex h-7 items-center gap-1.5 rounded bg-[#0C0E12] px-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-800 dark:hover:bg-zinc-700"
                  >
                    {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Clock className="h-3 w-3" />}
                    <span>Submit for approval</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy || !canApprove}
                    onClick={() => void onTransition(action.id, 'approve')}
                    className="inline-flex h-7 items-center gap-1.5 rounded bg-[#86BC25] px-2.5 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                  >
                    {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                    <span>Approve</span>
                  </button>
                )}
                {canReject && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setRejecting(true)}
                    className="inline-flex h-7 items-center gap-1 rounded border border-zinc-300 px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <X className="h-3 w-3" />
                    <span>Reject</span>
                  </button>
                )}
              </>
            )}

            {action.state === 'pending_approval' && (
              <>
                {canApprove ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void onTransition(action.id, 'approve')}
                    className="inline-flex h-7 items-center gap-1.5 rounded bg-[#86BC25] px-2.5 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                  >
                    {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                    <span>Approve action</span>
                  </button>
                ) : (
                  <span className="text-[11px] text-amber-700 dark:text-amber-400">
                    Awaiting approval ({action.sensitivity === 'sensitive' ? 'verify.decide or org.manage' : action.requiredPermission})
                  </span>
                )}
                {canReject && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setRejecting(true)}
                    className="inline-flex h-7 items-center gap-1 rounded border border-zinc-300 px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <X className="h-3 w-3" />
                    <span>Reject</span>
                  </button>
                )}
              </>
            )}

            {action.state === 'approved' && (
              <>
                <button
                  type="button"
                  disabled={busy || !canExecute}
                  onClick={() => void onTransition(action.id, 'execute')}
                  className="inline-flex h-7 items-center gap-1.5 rounded bg-[#86BC25] px-3 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                >
                  {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                  <span>Execute now</span>
                </button>
                {canReject && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setRejecting(true)}
                    className="inline-flex h-7 items-center gap-1 rounded border border-zinc-300 px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <X className="h-3 w-3" />
                    <span>Cancel</span>
                  </button>
                )}
              </>
            )}

            {action.state === 'failed' && canExecute && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void onTransition(action.id, 'retry')}
                className="inline-flex h-7 items-center gap-1.5 rounded border border-zinc-300 bg-white px-2.5 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                <span>Retry execution</span>
              </button>
            )}
          </div>

          <span className="font-mono text-[10px] text-zinc-400 tabular-nums">
            {formatRelativeTime(action.updatedAt)}
          </span>
        </div>
      )}
    </div>
  );
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      tokens.push(
        <strong key={`b-${keyIdx++}`} className="font-semibold text-zinc-950 dark:text-zinc-50">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      tokens.push(
        <code
          key={`c-${keyIdx++}`}
          className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-[12px] text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      tokens.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }
  return tokens;
}

function FormattedProse({ text, isStreaming = false }: { text: string; isStreaming?: boolean }) {
  const blocks = useMemo(() => text.split(/\n{2,}/).filter((b) => b.trim().length > 0), [text]);
  const cursor = isStreaming ? (
    <span
      aria-hidden="true"
      className="ml-1 inline-block h-[1.05em] w-[2px] translate-y-[2px] animate-pulse rounded-full bg-[#86BC25]"
    />
  ) : null;

  return (
    <div className="space-y-2.5 text-sm leading-relaxed text-zinc-800 break-words dark:text-zinc-200">
      {blocks.map((block, idx) => {
        const isLastBlock = idx === blocks.length - 1;
        const lines = block.split('\n').filter((l) => l.length > 0);
        const isBulletList = lines.length > 0 && lines.every((l) => /^\s*[-*•]\s+/.test(l));
        const isNumberedList = lines.length > 0 && lines.every((l) => /^\s*\d+\.\s+/.test(l));

        if (isBulletList) {
          return (
            <ul key={idx} className="list-disc space-y-1.5 pl-5">
              {lines.map((line, li) => (
                <li key={li}>
                  {renderInlineMarkdown(line.replace(/^\s*[-*•]\s+/, ''))}
                  {isLastBlock && li === lines.length - 1 ? cursor : null}
                </li>
              ))}
            </ul>
          );
        }

        if (isNumberedList) {
          return (
            <ol key={idx} className="list-decimal space-y-1.5 pl-5">
              {lines.map((line, li) => (
                <li key={li}>
                  {renderInlineMarkdown(line.replace(/^\s*\d+\.\s+/, ''))}
                  {isLastBlock && li === lines.length - 1 ? cursor : null}
                </li>
              ))}
            </ol>
          );
        }

        if (lines.length === 1 && /^#{1,3}\s+/.test(lines[0])) {
          return (
            <h3
              key={idx}
              className="pt-1 text-sm font-semibold tracking-tight text-zinc-950 dark:text-zinc-50"
            >
              {renderInlineMarkdown(lines[0].replace(/^#{1,3}\s+/, ''))}
              {isLastBlock ? cursor : null}
            </h3>
          );
        }

        return (
          <p key={idx} className="whitespace-pre-wrap">
            {lines.map((line, li) => (
              <React.Fragment key={li}>
                {li > 0 && <br />}
                {renderInlineMarkdown(line)}
              </React.Fragment>
            ))}
            {isLastBlock ? cursor : null}
          </p>
        );
      })}
    </div>
  );
}

function parseStructuredFromRow(row: TableRow<'ai_messages'>): StructuredAiResponse | null {
  const raw = row.structured_response_json;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.answer !== 'string') return null;
  return {
    answer: obj.answer,
    summary: typeof obj.summary === 'string' ? obj.summary : '',
    confidence:
      obj.confidence === 'high' || obj.confidence === 'medium' || obj.confidence === 'low'
        ? obj.confidence
        : 'medium',
    citations: Array.isArray(obj.citations) ? (obj.citations as AiCitation[]) : [],
    followUpSuggestions: Array.isArray(obj.followUpSuggestions)
      ? (obj.followUpSuggestions as string[])
      : [],
    proposedActions: [],
    dataLimitations: Array.isArray(obj.dataLimitations) ? (obj.dataLimitations as string[]) : [],
  };
}

function parseTokenUsageFromRow(row: TableRow<'ai_messages'>): {
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
} {
  const raw = row.token_usage_json;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };
  }
  const obj = raw as Record<string, unknown>;
  return {
    inputTokens: typeof obj.inputTokens === 'number' ? obj.inputTokens : 0,
    outputTokens: typeof obj.outputTokens === 'number' ? obj.outputTokens : 0,
    estimatedCostUsd: typeof obj.estimatedCostUsd === 'number' ? obj.estimatedCostUsd : 0,
  };
}

function parseAttachmentsFromRow(row: TableRow<'ai_messages'>): StoredAttachmentMeta[] {
  const raw = row.attachments_json;
  if (!Array.isArray(raw)) return [];
  return raw as unknown as StoredAttachmentMeta[];
}

export function AskSlateWorkspace({
  organizationName,
  workspaceName,
  currentUserId,
  permissions,
  navigationId,
  onWorkspaceMutated,
}: {
  organizationName: string;
  workspaceName: string;
  currentUserId: string;
  permissions: ReadonlyArray<string>;
  navigationId?: number;
  onWorkspaceMutated: () => Promise<void>;
}) {
  const [status, setStatus] = useState<AiStatusResponse | null>(null);
  const [conversations, setConversations] = useState<TableRow<'ai_conversations'>[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<TableRow<'ai_messages'>[]>([]);
  const [actions, setActions] = useState<ActionProposalRecord[]>([]);
  const [executions, setExecutions] = useState<AiExecutionRecord[]>([]);

  const [selectedModelId, setSelectedModelId] = useState<string>('gemini-4-hydrogen');
  const [streamEnabled, setStreamEnabled] = useState(true);
  const [rightPanel, setRightPanel] = useState<'chat' | 'executions'>('chat');
  const [mobileHistoryOpen, setMobileHistoryOpen] = useState(false);

  const [loadingInit, setLoadingInit] = useState(true);
  const [loadingThread, setLoadingThread] = useState(false);
  const [sending, setSending] = useState(false);
  const [streamingStage, setStreamingStage] = useState<'idle' | 'thinking' | 'streaming'>('idle');
  const [streamingDraft, setStreamingDraft] = useState('');
  const [streamingMeta, setStreamingMeta] = useState<{
    summary?: string;
    confidence?: string;
  } | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [draftInput, setDraftInput] = useState('');
  const [attachments, setAttachments] = useState<AiAttachmentInput[]>([]);

  const abortControllerRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const threadContainerRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const userScrolledUpRef = useRef(false);

  // Smooth line-by-line progressive reveal engine refs
  const targetStreamTextRef = useRef('');
  const rawDeltaBufferRef = useRef('');
  const revealedLengthRef = useRef(0);
  const revealTimerRef = useRef<number | null>(null);
  const pendingCompletionRef = useRef<AiSendMessageResponse | null>(null);
  const optimisticUserIdRef = useRef<string | null>(null);
  const stopRequestedRef = useRef(false);

  const clearRevealTimer = useCallback(() => {
    if (revealTimerRef.current !== null) {
      window.clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
  }, []);

  const scrollThreadToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const container = threadContainerRef.current;
    if (!container) return;
    container.scrollTo({
      top: container.scrollHeight,
      behavior,
    });
  }, []);

  const handleThreadScroll = useCallback(() => {
    const container = threadContainerRef.current;
    if (!container) return;
    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    const nearBottom = distanceFromBottom < 72;
    userScrolledUpRef.current = !nearBottom;
    setShowScrollToBottom(!nearBottom);
  }, []);

  const refreshStatusAndExecutions = useCallback(async () => {
    try {
      const [statusRes, execRes] = await Promise.all([
        slateApi.getAiStatus(),
        slateApi.listAiExecutions(),
      ]);
      setStatus(statusRes);
      setExecutions(execRes.executions);
      setSelectedModelId((curr) =>
        statusRes.models.some((m) => m.id === curr) ? curr : statusRes.defaultModelId,
      );
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to load Slate AI status.');
    }
  }, []);

  const commitCompletedResponse = useCallback(
    (payload: AiSendMessageResponse, truncatedContent?: string) => {
      const assistantMessage =
        typeof truncatedContent === 'string'
          ? { ...payload.assistantMessage, content: truncatedContent }
          : payload.assistantMessage;

      setStreamingDraft('');
      setStreamingMeta(null);
      setStreamingStage('idle');
      setSending(false);
      pendingCompletionRef.current = null;
      const optId = optimisticUserIdRef.current;
      optimisticUserIdRef.current = null;

      setMessages((prev) => {
        const withoutDupes = prev.filter(
          (m) =>
            m.id !== optId &&
            m.id !== payload.userMessage.id &&
            m.id !== assistantMessage.id,
        );
        return [...withoutDupes, payload.userMessage, assistantMessage];
      });
      if (payload.actions.length > 0) {
        setActions((prev) => [...prev, ...payload.actions]);
      }

      void Promise.all([
        slateApi.listAiConversations(),
        refreshStatusAndExecutions(),
      ])
        .then(([convRes]) => {
          setConversations(convRes.conversations);
        })
        .catch(() => {
          // Non-fatal background refresh
        });
    },
    [refreshStatusAndExecutions],
  );

  const scheduleRevealStep = useCallback(() => {
    if (revealTimerRef.current !== null || stopRequestedRef.current) return;

    const step = () => {
      revealTimerRef.current = null;
      if (stopRequestedRef.current) return;

      const fullText = targetStreamTextRef.current;
      const currentLen = revealedLengthRef.current;

      if (currentLen >= fullText.length) {
        if (pendingCompletionRef.current) {
          commitCompletedResponse(pendingCompletionRef.current);
        }
        return;
      }

      const remaining = fullText.slice(currentLen);
      const newlineIdx = remaining.indexOf('\n');
      const baseChunk = remaining.length > 900 ? 18 : remaining.length > 400 ? 12 : 7;

      let advance = Math.min(baseChunk, remaining.length);
      let crossedLineBreak = false;
      let crossedParagraphBreak = false;

      if (newlineIdx >= 0 && newlineIdx <= advance + 6) {
        // Land cleanly right on the line break for authentic line-by-line cadence
        advance = newlineIdx + 1;
        crossedLineBreak = true;
        if (remaining[advance] === '\n') {
          advance += 1;
          crossedParagraphBreak = true;
        }
      } else if (advance < remaining.length) {
        // Snap forward slightly to the next space so whole words appear cleanly
        const nextSpace = remaining.indexOf(' ', advance);
        if (nextSpace >= 0 && nextSpace - advance <= 8) {
          advance = nextSpace + 1;
        }
      }

      const nextLen = Math.min(fullText.length, currentLen + Math.max(1, advance));
      revealedLengthRef.current = nextLen;
      setStreamingStage('streaming');
      setStreamingDraft(fullText.slice(0, nextLen));

      const nextDelayMs = crossedParagraphBreak ? 135 : crossedLineBreak ? 80 : 22;
      revealTimerRef.current = window.setTimeout(step, nextDelayMs);
    };

    revealTimerRef.current = window.setTimeout(step, 20);
  }, [commitCompletedResponse]);

  const loadConversation = useCallback(
    async (conversationId: string) => {
      clearRevealTimer();
      abortControllerRef.current?.abort();
      pendingCompletionRef.current = null;
      setSending(false);
      setStreamingStage('idle');
      setStreamingDraft('');
      setStreamingMeta(null);
      setLoadingThread(true);
      setError(null);
      try {
        const detail = await slateApi.getAiConversation(conversationId);
        setActiveConversationId(detail.conversation.id);
        setMessages(detail.messages);
        setActions(detail.actions);
        if (detail.conversation.model_id) {
          setSelectedModelId(detail.conversation.model_id);
        }
        setMobileHistoryOpen(false);
        userScrolledUpRef.current = false;
        setShowScrollToBottom(false);
      } catch (err) {
        setError(err instanceof ClientApiError ? err.message : 'Unable to open conversation.');
      } finally {
        setLoadingThread(false);
      }
    },
    [clearRevealTimer],
  );

  // Initial load on mount or org/workspace change
  useEffect(() => {
    let cancelled = false;
    clearRevealTimer();
    setLoadingInit(true);
    setError(null);
    setActiveConversationId(null);
    setMessages([]);
    setActions([]);
    setStreamingDraft('');
    setStreamingMeta(null);
    setStreamingStage('idle');
    setSending(false);

    Promise.all([
      slateApi.getAiStatus(),
      slateApi.listAiConversations(),
      slateApi.listAiExecutions(),
    ])
      .then(([statusRes, convRes, execRes]) => {
        if (cancelled) return;
        setStatus(statusRes);
        setSelectedModelId(statusRes.defaultModelId);
        setConversations(convRes.conversations);
        setExecutions(execRes.executions);
        if (convRes.conversations.length > 0 && !convRes.migrationPending) {
          void loadConversation(convRes.conversations[0].id);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof ClientApiError ? err.message : 'Unable to initialize Ask Slate.');
      })
      .finally(() => {
        if (!cancelled) setLoadingInit(false);
      });

    return () => {
      cancelled = true;
      clearRevealTimer();
      abortControllerRef.current?.abort();
    };
  }, [organizationName, workspaceName, loadConversation, clearRevealTimer]);

  const scrollToPromptInput = useCallback((shouldFocusDesktop = false) => {
    const composer = composerRef.current;
    if (!composer) return;
    composer.scrollIntoView({ behavior: 'smooth', block: 'end' });
    if (shouldFocusDesktop && typeof window !== 'undefined' && window.innerWidth >= 1024) {
      window.setTimeout(() => {
        promptTextareaRef.current?.focus({ preventScroll: true });
      }, 280);
    }
  }, []);

  // By default on entering Ask Slate (or re-selecting Ask Slate in nav), smoothly guide
  // the user straight to the prompt input entry point — especially helpful on mobile & tablet
  // where the conversations list stacks above the chat panel.
  useEffect(() => {
    if (rightPanel !== 'chat') return;
    const isCompactViewport = typeof window !== 'undefined' && window.innerWidth < 1024;
    const timer = window.setTimeout(
      () => {
        scrollToPromptInput(!isCompactViewport);
      },
      loadingInit ? 180 : 120,
    );
    return () => window.clearTimeout(timer);
  }, [loadingInit, navigationId, rightPanel, scrollToPromptInput]);

  // Keep ONLY the internal chat thread scrolled gently when streaming (never hijacking window scroll)
  useEffect(() => {
    if (!userScrolledUpRef.current && (sending || streamingDraft.length > 0)) {
      scrollThreadToBottom('auto');
    }
  }, [streamingDraft, sending, messages.length, scrollThreadToBottom]);

  const geminiHealth = status?.providers.find((p) => p.provider === 'gemini');
  const providerReady = Boolean(geminiHealth?.configured);
  const migrationPending = Boolean(status?.migrationPending);

  const handleStopGeneration = () => {
    stopRequestedRef.current = true;
    clearRevealTimer();
    abortControllerRef.current?.abort();

    const completed = pendingCompletionRef.current;
    if (completed) {
      const partial = targetStreamTextRef.current.slice(0, revealedLengthRef.current).trim();
      commitCompletedResponse(
        completed,
        partial.length > 0 ? partial : completed.assistantMessage.content,
      );
    } else {
      setStreamingDraft('');
      setStreamingMeta(null);
      setStreamingStage('idle');
      setSending(false);
    }
  };

  const handleNewConversation = () => {
    stopRequestedRef.current = true;
    clearRevealTimer();
    abortControllerRef.current?.abort();
    pendingCompletionRef.current = null;
    setActiveConversationId(null);
    setMessages([]);
    setActions([]);
    setStreamingDraft('');
    setStreamingMeta(null);
    setStreamingStage('idle');
    setSending(false);
    setError(null);
    setRightPanel('chat');
    setMobileHistoryOpen(false);
    userScrolledUpRef.current = false;
    setShowScrollToBottom(false);
  };

  const handleDeleteConversation = async (convId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setError(null);
    try {
      await slateApi.deleteAiConversation(convId);
      setConversations((prev) => prev.filter((c) => c.id !== convId));
      if (activeConversationId === convId) {
        setActiveConversationId(null);
        setMessages([]);
        setActions([]);
      }
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to archive conversation.');
    }
  };

  const handleAttachFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;

    setError(null);
    const next: AiAttachmentInput[] = [...attachments];

    for (const file of files) {
      if (next.length >= MAX_ATTACHMENTS) {
        setError(`You can attach at most ${MAX_ATTACHMENTS} files per message.`);
        break;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        setError(`"${file.name}" exceeds the 2 MB per-file attachment limit.`);
        continue;
      }

      const mimeType = inferMimeType(file);
      try {
        if (ALLOWED_TEXT_MIME.has(mimeType)) {
          const textContent = await readFileAsText(file);
          next.push({
            name: file.name,
            mimeType,
            sizeBytes: file.size,
            textContent: textContent.slice(0, 40_000),
          });
        } else if (ALLOWED_BINARY_MIME.has(mimeType)) {
          const base64Data = await readFileAsBase64(file);
          next.push({
            name: file.name,
            mimeType,
            sizeBytes: file.size,
            base64Data,
          });
        } else {
          setError(
            `Unsupported file type for "${file.name}". Supported: TXT, MD, CSV, JSON, PDF, PNG, JPEG, WEBP.`,
          );
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : `Unable to read "${file.name}".`);
      }
    }

    setAttachments(next);
  };

  const handleSendMessage = async (overrideText?: string) => {
    const content = (overrideText ?? draftInput).trim();
    if (!content || sending) return;

    if (migrationPending) {
      setError(
        'Apply Supabase migration 20261129000700_slate_ai_core_tables.sql (`supabase db push`) before starting Ask Slate conversations.',
      );
      return;
    }

    clearRevealTimer();
    stopRequestedRef.current = false;
    targetStreamTextRef.current = '';
    rawDeltaBufferRef.current = '';
    revealedLengthRef.current = 0;
    pendingCompletionRef.current = null;
    userScrolledUpRef.current = false;
    setShowScrollToBottom(false);

    setError(null);
    setSending(true);
    setStreamingStage('thinking');
    setStreamingDraft('');
    setStreamingMeta(null);
    setRightPanel('chat');

    const pendingAttachments = [...attachments];
    if (!overrideText) {
      setDraftInput('');
      setAttachments([]);
    }

    // Immediately show the user's message bubble inside the thread
    const optimisticId = `optimistic-user-${Date.now()}`;
    optimisticUserIdRef.current = optimisticId;
    const optimisticUserRow: TableRow<'ai_messages'> = {
      id: optimisticId,
      conversation_id: activeConversationId ?? 'pending',
      organization_id: '',
      workspace_id: '',
      user_id: currentUserId,
      role: 'user',
      content,
      attachments_json: pendingAttachments.map((att) => ({
        name: att.name,
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes,
      })) as unknown as TableRow<'ai_messages'>['attachments_json'],
      structured_response_json: null,
      citations_json: [] as unknown as TableRow<'ai_messages'>['citations_json'],
      provider: 'gemini',
      model_id: selectedModelId,
      token_usage_json: null,
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUserRow]);
    window.requestAnimationFrame(() => scrollThreadToBottom('smooth'));

    const controller = new AbortController();
    abortControllerRef.current = controller;

    let handedOffToRevealLoop = false;

    try {
      let targetConversationId = activeConversationId;
      if (!targetConversationId) {
        const created = await slateApi.createAiConversation({
          title: content.replace(/\s+/g, ' ').slice(0, 72),
          modelId: selectedModelId,
        });
        targetConversationId = created.conversation.id;
        setActiveConversationId(targetConversationId);
        setConversations((prev) => [created.conversation, ...prev]);
      }

      await slateApi.sendAiMessageStream(
        targetConversationId,
        {
          content,
          modelId: selectedModelId,
          stream: streamEnabled,
          attachments: pendingAttachments.length > 0 ? pendingAttachments : undefined,
        },
        {
          onUserMessage: (userMsg) => {
            setMessages((prev) => {
              const filtered = prev.filter(
                (m) => m.id !== optimisticUserIdRef.current && m.id !== userMsg.id,
              );
              return [...filtered, userMsg];
            });
          },
          onDelta: (delta) => {
            if (!streamEnabled || stopRequestedRef.current) return;
            rawDeltaBufferRef.current += delta;
            // If the model streams structured JSON, wait for clean parsed prose in onComplete
            if (/^\s*\{/.test(rawDeltaBufferRef.current)) return;
            targetStreamTextRef.current += delta;
            setStreamingStage('streaming');
            scheduleRevealStep();
          },
          onComplete: (payload) => {
            if (stopRequestedRef.current) return;
            const structured = parseStructuredFromRow(payload.assistantMessage);

            if (!streamEnabled) {
              commitCompletedResponse(payload);
              return;
            }

            // Stream the complete structured answer cleanly line-by-line like ChatGPT
            setStreamingMeta({
              summary: structured?.summary || undefined,
              confidence: structured?.confidence || undefined,
            });
            pendingCompletionRef.current = payload;
            targetStreamTextRef.current = payload.assistantMessage.content;
            if (revealedLengthRef.current > targetStreamTextRef.current.length) {
              revealedLengthRef.current = targetStreamTextRef.current.length;
            }
            handedOffToRevealLoop = true;
            setStreamingStage('streaming');
            scheduleRevealStep();
          },
        },
        controller.signal,
      );

      if (!handedOffToRevealLoop && !pendingCompletionRef.current && !stopRequestedRef.current) {
        setSending(false);
        setStreamingStage('idle');
      }
    } catch (err) {
      clearRevealTimer();
      pendingCompletionRef.current = null;
      setStreamingDraft('');
      setStreamingMeta(null);
      setStreamingStage('idle');
      setSending(false);
      if ((err as { name?: string })?.name === 'AbortError') {
        setError('Response generation stopped.');
      } else {
        setError(
          err instanceof ClientApiError
            ? err.message
            : 'Unable to complete Ask Slate request.',
        );
      }
      await refreshStatusAndExecutions();
    } finally {
      abortControllerRef.current = null;
    }
  };

  const handleTransitionAction = async (
    actionId: string,
    command: AiActionCommand,
    rejectionReason?: string,
  ) => {
    setBusyActionId(actionId);
    setError(null);
    try {
      const res = await slateApi.transitionAiAction(actionId, {
        command,
        rejectionReason,
      });
      setActions((prev) => prev.map((a) => (a.id === actionId ? res.action : a)));
      if (res.action.state === 'completed') {
        await onWorkspaceMutated();
        await refreshStatusAndExecutions();
      }
    } catch (err) {
      setError(
        err instanceof ClientApiError
          ? err.message
          : 'Unable to update action proposal state.',
      );
    } finally {
      setBusyActionId(null);
    }
  };

  const totalGroundedRecords = useMemo(() => {
    const c = status?.capabilities.recordCounts;
    if (!c) return 0;
    return (
      c.briefings +
      c.metrics +
      c.documents +
      c.discoveries +
      c.alerts +
      c.workflows +
      c.approvals +
      c.tasks
    );
  }, [status]);

  return (
    <div className="min-w-0 w-full space-y-4">
      {/* Top Title & Controls Strip */}
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-zinc-200 pb-4 dark:border-zinc-800">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
              Ask Slate
            </h1>
            <span className="truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
              {organizationName} / {workspaceName}
            </span>
          </div>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Server-authorized workspace intelligence assistant with citations, structured responses, and approval-gated action proposals.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setMobileHistoryOpen((v) => !v)}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 lg:hidden dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
          >
            <History className="h-3.5 w-3.5" aria-hidden="true" />
            <span>History ({conversations.length})</span>
          </button>

          <div className="inline-flex rounded-md border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
            <button
              type="button"
              onClick={() => setRightPanel('chat')}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                rightPanel === 'chat'
                  ? 'bg-[#0C0E12] text-white dark:bg-zinc-800 dark:text-[#86BC25]'
                  : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              Assistant
            </button>
            <button
              type="button"
              onClick={() => {
                setRightPanel('executions');
                void refreshStatusAndExecutions();
              }}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                rightPanel === 'executions'
                  ? 'bg-[#0C0E12] text-white dark:bg-zinc-800 dark:text-[#86BC25]'
                  : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              <Activity className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Usage &amp; Executions</span>
            </button>
          </div>
        </div>
      </div>

      {migrationPending && (
        <FeedbackBanner
          variant="warning"
          title="Slate AI Core database migration required"
          message="Apply migration 20261129000700_slate_ai_core_tables.sql to your Supabase project (`supabase db push`) to persist Ask Slate conversations, action proposals, execution history, and usage logs."
        />
      )}

      {!loadingInit && status && !providerReady && (
        <FeedbackBanner
          variant="warning"
          title="Gemini AI provider not configured on server"
          message="Set GEMINI_API_KEY in the server runtime environment to enable live Ask Slate responses. Slate AI never exposes or requests AI credentials in the browser."
        />
      )}

      {error && <FeedbackBanner variant="error" message={error} />}

      {/* Main Split Shell: Conversation History + Active Assistant / Telemetry */}
      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left Rail: Conversation History */}
        <aside
          className={`${
            mobileHistoryOpen ? 'block' : 'hidden'
          } min-w-0 lg:col-span-3 lg:block rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]`}
        >
          <div className="flex items-center justify-between border-b border-zinc-200 p-3 dark:border-zinc-800">
            <span className="font-mono text-[11px] font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Conversations
            </span>
            <button
              type="button"
              onClick={handleNewConversation}
              className="inline-flex h-7 items-center gap-1 rounded bg-[#86BC25] px-2.5 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] whitespace-nowrap"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>New</span>
            </button>
          </div>

          <div className="max-h-[460px] overflow-y-auto divide-y divide-zinc-100 dark:divide-zinc-800/70">
            {loadingInit ? (
              <div className="flex items-center gap-2 p-4 text-xs text-zinc-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Loading history...</span>
              </div>
            ) : conversations.length === 0 ? (
              <div className="p-4 text-xs text-zinc-500 dark:text-zinc-400">
                No conversations in this workspace yet. Start a new thread on the right.
              </div>
            ) : (
              conversations.map((conv) => {
                const isActive = conv.id === activeConversationId;
                return (
                  <div
                    key={conv.id}
                    onClick={() => void loadConversation(conv.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        void loadConversation(conv.id);
                      }
                    }}
                    className={`group flex cursor-pointer items-start justify-between gap-2 px-3 py-2.5 transition-colors ${
                      isActive
                        ? 'bg-zinc-100/90 dark:bg-zinc-800/80'
                        : 'hover:bg-zinc-50 dark:hover:bg-zinc-800/40'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <p
                        className={`truncate text-xs ${
                          isActive
                            ? 'font-semibold text-zinc-950 dark:text-zinc-50'
                            : 'font-medium text-zinc-700 dark:text-zinc-300'
                        }`}
                      >
                        {conv.title}
                      </p>
                      <p className="mt-0.5 font-mono text-[10px] text-zinc-400 tabular-nums">
                        {conv.model_id} · {formatRelativeTime(conv.last_message_at)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => void handleDeleteConversation(conv.id, e)}
                      aria-label={`Archive ${conv.title}`}
                      className="rounded p-1 text-zinc-400 opacity-0 transition-opacity hover:bg-zinc-200 hover:text-red-600 group-hover:opacity-100 focus:opacity-100 dark:hover:bg-zinc-700 dark:hover:text-red-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {/* Grounding & Scope Summary Footer */}
          {status && (
            <div className="border-t border-zinc-200 p-3 text-[11px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-mono uppercase text-[10px]">Workspace records</span>
                <span className="font-mono font-semibold text-zinc-800 tabular-nums dark:text-zinc-200">
                  {totalGroundedRecords}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="font-mono uppercase text-[10px]">Requests today</span>
                <span className="font-mono font-semibold text-zinc-800 tabular-nums dark:text-zinc-200">
                  {status.usageToday.requestsToday}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="font-mono uppercase text-[10px]">Est. cost today</span>
                <span className="font-mono font-semibold text-zinc-800 tabular-nums dark:text-zinc-200">
                  {formatUsd(status.usageToday.estimatedCostUsdToday)}
                </span>
              </div>
              <p className="pt-1 text-[10px] leading-snug text-zinc-400">
                External connectors ({status.capabilities.unconfiguredIntegrations.slice(0, 3).join(', ')}) are not configured.
              </p>
            </div>
          )}
        </aside>

        {/* Right Main Area */}
        <section className="min-w-0 lg:col-span-9 flex flex-col rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
          {rightPanel === 'executions' ? (
            <div className="p-5 space-y-5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-md border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-900/50">
                  <p className="font-mono text-[10px] uppercase text-zinc-500">Requests Today</p>
                  <p className="mt-1 text-xl font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                    {status?.usageToday.requestsToday ?? 0}
                  </p>
                  <p className="mt-0.5 text-[11px] text-zinc-500 tabular-nums">
                    {status?.rateLimit.userRemainingPerMinute ?? 15}/{status?.rateLimit.userLimitPerMinute ?? 15} req/min remaining
                  </p>
                </div>
                <div className="rounded-md border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-900/50">
                  <p className="font-mono text-[10px] uppercase text-zinc-500">Tokens Today</p>
                  <p className="mt-1 text-xl font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                    {(status?.usageToday.tokensToday ?? 0).toLocaleString()}
                  </p>
                  <p className="mt-0.5 text-[11px] text-zinc-500 tabular-nums">
                    Org daily cap: {(status?.rateLimit.orgDailyTokenLimit ?? 500000).toLocaleString()}
                  </p>
                </div>
                <div className="rounded-md border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-900/50">
                  <p className="font-mono text-[10px] uppercase text-zinc-500">Estimated Cost Today</p>
                  <p className="mt-1 text-xl font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                    {formatUsd(status?.usageToday.estimatedCostUsdToday ?? 0)}
                  </p>
                  <p className="mt-0.5 text-[11px] text-zinc-500">
                    Provider: Google Gemini
                  </p>
                </div>
              </div>

              <div>
                <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  Recent AI Executions
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Tenant-scoped execution audit log recording provider, model, token usage, latency, and safety flags.
                </p>

                {executions.length === 0 ? (
                  <p className="mt-4 rounded border border-dashed border-zinc-200 py-8 text-center text-xs text-zinc-500 dark:border-zinc-800">
                    No AI executions recorded in this workspace yet.
                  </p>
                ) : (
                  <div className="mt-3 overflow-x-auto rounded border border-zinc-200 dark:border-zinc-800">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-zinc-200 bg-zinc-50 font-mono text-[10px] uppercase text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/60">
                        <tr>
                          <th className="px-3 py-2">Time</th>
                          <th className="px-3 py-2">Model</th>
                          <th className="px-3 py-2">Status</th>
                          <th className="px-3 py-2 text-right">Tokens</th>
                          <th className="px-3 py-2 text-right">Est. Cost</th>
                          <th className="px-3 py-2 text-right">Latency</th>
                          <th className="px-3 py-2">Safety</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                        {executions.map((ex) => (
                          <tr key={ex.id} className="hover:bg-zinc-50/70 dark:hover:bg-zinc-900/40">
                            <td className="px-3 py-2 font-mono text-[11px] text-zinc-500 whitespace-nowrap tabular-nums">
                              {formatRelativeTime(ex.createdAt)}
                            </td>
                            <td className="px-3 py-2 font-mono text-[11px] text-zinc-900 dark:text-zinc-100 whitespace-nowrap">
                              {ex.provider}/{ex.modelId}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <span
                                className={`font-mono text-[10px] uppercase ${
                                  ex.status === 'completed'
                                    ? 'text-[#4B6E10] dark:text-[#86BC25]'
                                    : 'text-red-600 dark:text-red-400'
                                }`}
                              >
                                {ex.status}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                              {ex.totalTokens.toLocaleString()}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                              {formatUsd(ex.estimatedCostUsd)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-500">
                              {ex.latencyMs}ms
                            </td>
                            <td className="px-3 py-2 font-mono text-[10px] text-zinc-500">
                              {ex.safetyFlags.length > 0 ? ex.safetyFlags.join(', ') : 'clean'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <>
              {/* Chat Subheader: Model Selection + Streaming Control */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
                <div className="flex min-w-0 items-center gap-2">
                  <label htmlFor="ask-slate-model" className="shrink-0 font-mono text-[10px] uppercase text-zinc-500">
                    Model
                  </label>
                  <select
                    id="ask-slate-model"
                    value={selectedModelId}
                    onChange={(e) => setSelectedModelId(e.target.value)}
                    disabled={sending}
                    className="h-8 min-w-0 max-w-full rounded border border-zinc-200 bg-white px-2 text-xs font-medium text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  >
                    {(status?.models ?? []).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.displayName} ({m.tier})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex shrink-0 items-center gap-3">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-400">
                    <input
                      type="checkbox"
                      checked={streamEnabled}
                      onChange={(e) => setStreamEnabled(e.target.checked)}
                      disabled={sending}
                      className="h-3.5 w-3.5 accent-[#86BC25]"
                    />
                    <span>Stream response</span>
                  </label>
                </div>
              </div>

              {/* Message Thread Area (Internal scroll only — never hijacks outer viewport) */}
              <div className="relative flex-1 min-w-0">
                <div
                  ref={threadContainerRef}
                  onScroll={handleThreadScroll}
                  className="min-h-[420px] max-h-[600px] overflow-y-auto p-4 sm:p-5 space-y-5"
                >
                {loadingThread ? (
                  <div className="flex items-center justify-center gap-2 py-16 text-xs text-zinc-500">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Loading conversation...</span>
                  </div>
                ) : messages.length === 0 && !streamingDraft ? (
                  <div className="mx-auto max-w-2xl py-6 space-y-6">
                    <div className="space-y-2">
                      <div className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-[#4B6E10] dark:text-[#86BC25]">
                        <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Slate AI Core · Grounded in Supabase</span>
                      </div>
                      <h2 className="text-lg font-semibold text-zinc-950 dark:text-zinc-50">
                        Ask anything about {workspaceName}
                      </h2>
                      <p className="text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
                        Ask Slate retrieves authorized records from this workspace (briefings, metrics, Vault documents, Scout discoveries, Signal alerts, Flow workflows, approvals, and tasks), cites verified sources, and drafts governance-checked action proposals.
                      </p>
                    </div>

                    {/* Contextual Suggestions */}
                    {status && status.suggestions.length > 0 && (
                      <div className="space-y-2">
                        <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                          Contextual suggestions
                        </p>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          {status.suggestions.map((suggestion) => (
                            <button
                              key={suggestion}
                              type="button"
                              disabled={sending || migrationPending}
                              onClick={() => void handleSendMessage(suggestion)}
                              className="flex items-start justify-between gap-2 rounded-md border border-zinc-200 bg-zinc-50/70 p-3 text-left text-xs text-zinc-800 transition-colors hover:border-[#86BC25] hover:bg-white disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-200 dark:hover:bg-zinc-900"
                            >
                              <span className="leading-snug">{suggestion}</span>
                              <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Honest Capability Disclosure */}
                    {status && (
                      <div className="rounded-md border border-zinc-200 bg-zinc-50/60 p-3.5 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/40 dark:text-zinc-400">
                        <div className="flex items-start gap-2">
                          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
                          <div className="space-y-1">
                            <p>
                              <strong className="font-medium text-zinc-800 dark:text-zinc-200">
                                Authorized tools ({status.authorizedTools.length}):
                              </strong>{' '}
                              {status.authorizedTools.length > 0
                                ? status.authorizedTools
                                    .map((t) => `${t.name}${t.requiresApproval ? ' (approval required)' : ''}`)
                                    .join(', ')
                                : 'Read-only role (no write tools authorized)'}
                            </p>
                            <p>
                              <strong className="font-medium text-zinc-800 dark:text-zinc-200">
                                Not connected:
                              </strong>{' '}
                              {status.capabilities.unconfiguredIntegrations.join(', ')}
                            </p>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  messages.map((msg) => {
                    const isUser = msg.role === 'user';
                    const structured = !isUser ? parseStructuredFromRow(msg) : null;
                    const usageMeta = !isUser ? parseTokenUsageFromRow(msg) : null;
                    const msgAttachments = isUser ? parseAttachmentsFromRow(msg) : [];
                    const msgActions = actions.filter((a) => a.messageId === msg.id);

                    return (
                      <div
                        key={msg.id}
                        className={isUser ? 'flex justify-end' : 'space-y-3'}
                      >
                        {isUser ? (
                          <div className="max-w-[85%] rounded-lg border border-zinc-200 bg-zinc-100 px-4 py-3 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800/90 dark:text-zinc-100">
                            <p className="whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                            {msgAttachments.length > 0 && (
                              <div className="mt-2 flex flex-wrap gap-1.5 border-t border-zinc-200 pt-2 dark:border-zinc-700">
                                {msgAttachments.map((att, idx) => (
                                  <span
                                    key={`${att.name}-${idx}`}
                                    className="inline-flex items-center gap-1 rounded border border-zinc-300 bg-white px-2 py-0.5 font-mono text-[10px] text-zinc-700 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-300"
                                  >
                                    <FileText className="h-3 w-3" aria-hidden="true" />
                                    <span>{att.name}</span>
                                    <span className="text-zinc-400">({formatBytes(att.sizeBytes)})</span>
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="space-y-3 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#0F1216]">
                            {/* Structured Executive Summary & Confidence */}
                            {structured && structured.summary && (
                              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200/80 pb-2.5 dark:border-zinc-800">
                                <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                                  {structured.summary}
                                </p>
                                <span className="font-mono text-[10px] uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                                  Confidence: {structured.confidence}
                                </span>
                              </div>
                            )}

                            <FormattedProse text={msg.content} />

                            {/* Verified Source Citations */}
                            {structured && structured.citations.length > 0 && (
                              <div className="space-y-1.5 border-t border-zinc-200/80 pt-3 dark:border-zinc-800">
                                <p className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                                  <BookOpen className="h-3 w-3" aria-hidden="true" />
                                  <span>Verified workspace citations ({structured.citations.length})</span>
                                </p>
                                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                                  {structured.citations.map((cit) => (
                                    <div
                                      key={cit.sourceId}
                                      className="rounded border border-zinc-200 bg-zinc-50/70 px-2.5 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900/50"
                                    >
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="font-mono text-[10px] font-semibold text-[#4B6E10] dark:text-[#86BC25]">
                                          [{cit.sourceId}] {cit.module}
                                        </span>
                                        {cit.isDemo && (
                                          <span className="font-mono text-[10px] text-amber-600 dark:text-amber-400">
                                            Dev demo
                                          </span>
                                        )}
                                      </div>
                                      <p className="mt-0.5 font-medium text-zinc-900 dark:text-zinc-100">
                                        {cit.title}
                                      </p>
                                      {cit.excerpt && (
                                        <p className="mt-0.5 line-clamp-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                                          {cit.excerpt}
                                        </p>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            {/* Honest Data Limitations */}
                            {structured && structured.dataLimitations.length > 0 && (
                              <div className="flex items-start gap-2 rounded border border-amber-200/80 bg-amber-50/60 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
                                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <div className="space-y-0.5">
                                  <p className="font-medium">Data &amp; integration scope notes</p>
                                  <ul className="list-disc pl-4 space-y-0.5">
                                    {structured.dataLimitations.map((lim, i) => (
                                      <li key={i}>{lim}</li>
                                    ))}
                                  </ul>
                                </div>
                              </div>
                            )}

                            {/* Action Proposals Attached to This Turn */}
                            {msgActions.length > 0 && (
                              <div className="space-y-2 border-t border-zinc-200/80 pt-3 dark:border-zinc-800">
                                <p className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                                  Action proposals ({msgActions.length})
                                </p>
                                <div className="space-y-2">
                                  {msgActions.map((act) => (
                                    <ActionProposalCard
                                      key={act.id}
                                      action={act}
                                      permissions={permissions}
                                      currentUserId={currentUserId}
                                      busy={busyActionId === act.id}
                                      onTransition={handleTransitionAction}
                                    />
                                  ))}
                                </div>
                              </div>
                            )}

                            {/* Follow-up Suggestions */}
                            {structured && structured.followUpSuggestions.length > 0 && (
                              <div className="flex flex-wrap gap-1.5 pt-1">
                                {structured.followUpSuggestions.map((sug) => (
                                  <button
                                    key={sug}
                                    type="button"
                                    disabled={sending}
                                    onClick={() => void handleSendMessage(sug)}
                                    className="rounded border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-left text-[11px] text-zinc-700 hover:border-[#86BC25] hover:text-zinc-950 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:text-white"
                                  >
                                    {sug}
                                  </button>
                                ))}
                              </div>
                            )}

                            {/* Model / Usage Audit Footer */}
                            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-2 font-mono text-[10px] text-zinc-400 tabular-nums dark:border-zinc-800/70">
                              <span>
                                {msg.provider ?? 'gemini'} · {msg.model_id ?? selectedModelId}
                              </span>
                              <span>
                                {(usageMeta?.inputTokens ?? 0).toLocaleString()} in / {(usageMeta?.outputTokens ?? 0).toLocaleString()} out · {formatUsd(usageMeta?.estimatedCostUsd ?? 0)}
                              </span>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })
                )}

                {/* Live Interactive Line-by-Line Streaming Bubble */}
                {sending && (
                  <div
                    aria-live="polite"
                    className="space-y-3 rounded-lg border border-[#86BC25]/45 bg-white p-4 shadow-xs dark:border-[#86BC25]/35 dark:bg-[#0F1216]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 pb-2 dark:border-zinc-800/80">
                      <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-wider text-[#4B6E10] dark:text-[#86BC25]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
                        <span>
                          {streamingStage === 'streaming'
                            ? `Ask Slate is responding (${selectedModelId})`
                            : `Analyzing workspace context (${selectedModelId})...`}
                        </span>
                      </div>
                      {streamingMeta?.confidence && (
                        <span className="font-mono text-[10px] uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                          Confidence: {streamingMeta.confidence}
                        </span>
                      )}
                    </div>

                    {streamingMeta?.summary && streamingDraft.length > 0 && (
                      <p className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                        {streamingMeta.summary}
                      </p>
                    )}

                    {streamingDraft ? (
                      <FormattedProse text={streamingDraft} isStreaming />
                    ) : (
                      <div className="space-y-2 py-1" aria-hidden="true">
                        <div className="h-3 w-3/4 animate-pulse rounded bg-zinc-200/80 dark:bg-zinc-800" />
                        <div className="h-3 w-1/2 animate-pulse rounded bg-zinc-200/60 dark:bg-zinc-800/70" />
                      </div>
                    )}
                  </div>
                )}
                </div>

                {showScrollToBottom && (
                  <button
                    type="button"
                    onClick={() => {
                      userScrolledUpRef.current = false;
                      setShowScrollToBottom(false);
                      scrollThreadToBottom('smooth');
                    }}
                    aria-label="Scroll to latest message"
                    className="absolute bottom-3 right-4 z-10 inline-flex h-8 items-center gap-1.5 rounded-full border border-zinc-200 bg-white/95 px-3 text-xs font-medium text-zinc-700 shadow-md backdrop-blur-sm transition-colors hover:border-[#86BC25] hover:text-zinc-950 dark:border-zinc-700 dark:bg-zinc-900/95 dark:text-zinc-200 dark:hover:text-white"
                  >
                    <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Latest</span>
                  </button>
                )}
              </div>

              {/* Composer */}
              <div
                id="ask-slate-input"
                ref={composerRef}
                className="scroll-mb-6 border-t border-zinc-200 p-3.5 dark:border-zinc-800"
              >
                {attachments.length > 0 && (
                  <div className="mb-2.5 flex flex-wrap gap-1.5">
                    {attachments.map((att, idx) => (
                      <span
                        key={`${att.name}-${idx}`}
                        className="inline-flex items-center gap-1.5 rounded border border-zinc-200 bg-zinc-50 px-2 py-1 text-xs text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                      >
                        <FileText className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                        <span className="max-w-[180px] truncate">{att.name}</span>
                        <span className="font-mono text-[10px] text-zinc-400">
                          {formatBytes(att.sizeBytes)}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setAttachments((prev) => prev.filter((_, i) => i !== idx))
                          }
                          aria-label={`Remove ${att.name}`}
                          className="text-zinc-400 hover:text-red-600"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex min-w-0 items-end gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept=".txt,.md,.csv,.json,.pdf,.png,.jpg,.jpeg,.webp"
                    onChange={(e) => void handleAttachFiles(e)}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={sending || attachments.length >= MAX_ATTACHMENTS}
                    onClick={() => fileInputRef.current?.click()}
                    title="Attach file (TXT, MD, CSV, JSON, PDF, PNG, JPEG, WEBP — max 2 MB)"
                    aria-label="Attach file"
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <Paperclip className="h-4 w-4" aria-hidden="true" />
                  </button>

                  <textarea
                    ref={promptTextareaRef}
                    value={draftInput}
                    onChange={(e) => setDraftInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSendMessage();
                      }
                    }}
                    rows={2}
                    disabled={sending || migrationPending}
                    placeholder="Ask about workspace briefings, alerts, documents, approvals, or propose an action..."
                    className="min-h-[42px] max-h-36 min-w-0 flex-1 resize-y rounded-md border border-zinc-300 bg-white px-3 py-2 text-base sm:text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-[#86BC25] focus:outline-none focus:ring-2 focus:ring-[#86BC25]/20 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />

                  {sending ? (
                    <button
                      type="button"
                      onClick={handleStopGeneration}
                      className="inline-flex h-10 items-center gap-1.5 rounded-md border border-red-300 bg-red-50 px-3.5 text-xs font-semibold text-red-700 hover:bg-red-100 whitespace-nowrap shrink-0 dark:border-red-800 dark:bg-red-950/50 dark:text-red-300"
                    >
                      <Square className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Stop</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={!draftInput.trim() || migrationPending}
                      onClick={() => void handleSendMessage()}
                      className="inline-flex h-10 items-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <Send className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Send</span>
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
