/**
 * Slate Vault — Enterprise Knowledge Repository, pgvector Semantic Search,
 * Source-Grounded Q&A, and Side-by-Side Document Comparison.
 *
 * Security:
 * - Zero localStorage/sessionStorage usage.
 * - Downloads use short-lived signed URLs via invisible anchor click (no window.open).
 * - Tenant isolation and RBAC (`vault.read` / `vault.write`) enforced server-side.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Download,
  FileDiff,
  FileText,
  FolderPlus,
  History,
  Loader2,
  MessageSquareText,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  VaultComparisonResponse,
  VaultDocumentRecord,
  VaultDocumentVersionRecord,
  VaultKnowledgeSpace,
  VaultProcessingStatus,
  VaultQaResponse,
  VaultSearchMatch,
} from '../../../lib/vault/types';
import { ClientApiError, slateApi } from '../../lib/api';
import { FeedbackBanner } from '../ui/FeedbackBanner';

type VaultTab = 'documents' | 'search' | 'qa' | 'compare';

const ACCEPTED_FILE_EXTENSIONS = '.pdf,.docx,.xlsx,.csv,.pptx,.txt,.md';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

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

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.split(',').pop() ?? '' : result;
      if (!base64) {
        reject(new Error('Unable to read file bytes.'));
        return;
      }
      resolve(base64);
    };
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.readAsDataURL(file);
  });
}

function StatusLabel({ status }: { status: VaultProcessingStatus }) {
  const styles: Record<VaultProcessingStatus, string> = {
    uploaded: 'text-zinc-600 dark:text-zinc-300',
    pending: 'text-amber-700 dark:text-amber-400',
    processing: 'text-sky-700 dark:text-sky-400',
    indexed: 'text-[#4B6E10] dark:text-[#86BC25]',
    failed: 'text-red-700 dark:text-red-400',
  };
  const Icon =
    status === 'indexed'
      ? CheckCircle2
      : status === 'failed'
        ? AlertCircle
        : status === 'processing'
          ? Loader2
          : Clock;

  return (
    <span className={`inline-flex items-center gap-1.5 font-mono text-[11px] uppercase ${styles[status]}`}>
      <Icon
        className={`h-3.5 w-3.5 ${status === 'processing' ? 'animate-spin' : ''}`}
        aria-hidden="true"
      />
      <span>{status}</span>
    </span>
  );
}

export function SlateVaultWorkspace({
  organizationName,
  workspaceName,
  permissions,
}: {
  organizationName: string;
  workspaceName: string;
  permissions: ReadonlyArray<string>;
}) {
  const canWrite = permissions.includes('vault.write');

  const [activeTab, setActiveTab] = useState<VaultTab>('documents');
  const [migrationPending, setMigrationPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [spaces, setSpaces] = useState<VaultKnowledgeSpace[]>([]);
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(null);
  const [documents, setDocuments] = useState<VaultDocumentRecord[]>([]);

  // New Knowledge Space form
  const [showNewSpaceForm, setShowNewSpaceForm] = useState(false);
  const [newSpaceName, setNewSpaceName] = useState('');
  const [newSpaceDescription, setNewSpaceDescription] = useState('');
  const [creatingSpace, setCreatingSpace] = useState(false);

  // Document upload
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const versionInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadingVersion, setUploadingVersion] = useState(false);

  // Document detail inspector
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [docDetail, setDocDetail] = useState<{
    document: VaultDocumentRecord;
    versions: VaultDocumentVersionRecord[];
    chunksPreview: Array<{
      id: string;
      chunkIndex: number;
      pageOrSection: string;
      content: string;
      tokenEstimate: number;
    }>;
  } | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [busyDocAction, setBusyDocAction] = useState<string | null>(null);

  // Semantic Search
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<{
    matches: VaultSearchMatch[];
    retrievalMethod: 'pgvector' | 'lexical';
  } | null>(null);

  // Grounded Q&A
  const [qaQuestion, setQaQuestion] = useState('');
  const [qaScopeDocId, setQaScopeDocId] = useState<string>('');
  const [askingQa, setAskingQa] = useState(false);
  const [qaResponse, setQaResponse] = useState<VaultQaResponse | null>(null);

  // Compare Documents
  const [compareDocAId, setCompareDocAId] = useState('');
  const [compareDocBId, setCompareDocBId] = useState('');
  const [compareFocus, setCompareFocus] = useState('');
  const [comparing, setComparing] = useState(false);
  const [comparisonResult, setComparisonResult] = useState<VaultComparisonResponse | null>(null);

  const loadVaultData = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const [spacesRes, docsRes] = await Promise.all([
          slateApi.listVaultSpaces(),
          slateApi.listVaultDocuments(selectedSpaceId),
        ]);
        setMigrationPending(spacesRes.migrationPending || docsRes.migrationPending);
        setSpaces(spacesRes.spaces);
        setDocuments(docsRes.documents);
      } catch (err) {
        if (!silent) {
          setError(err instanceof ClientApiError ? err.message : 'Unable to load Slate Vault.');
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [selectedSpaceId],
  );

  useEffect(() => {
    void loadVaultData(false);
  }, [loadVaultData]);

  const loadDocumentDetail = useCallback(async (documentId: string) => {
    setLoadingDetail(true);
    try {
      const detail = await slateApi.getVaultDocumentDetail(documentId);
      setDocDetail(detail);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to load document details.');
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    if (selectedDocId) {
      void loadDocumentDetail(selectedDocId);
    } else {
      setDocDetail(null);
    }
  }, [selectedDocId, loadDocumentDetail]);

  // Poll automatically while any document is still uploaded/pending/processing
  const hasInFlightDocuments = useMemo(
    () =>
      documents.some(
        (d) =>
          d.processingStatus === 'uploaded' ||
          d.processingStatus === 'pending' ||
          d.processingStatus === 'processing',
      ),
    [documents],
  );

  useEffect(() => {
    if (!hasInFlightDocuments) return;
    const timer = window.setInterval(() => {
      void loadVaultData(true);
      if (selectedDocId) {
        void loadDocumentDetail(selectedDocId);
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [hasInFlightDocuments, loadVaultData, selectedDocId, loadDocumentDetail]);

  const indexedDocuments = useMemo(
    () => documents.filter((d) => d.processingStatus === 'indexed'),
    [documents],
  );

  const handleCreateSpace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSpaceName.trim()) return;
    setError(null);
    setCreatingSpace(true);
    try {
      const { space } = await slateApi.createVaultSpace({
        name: newSpaceName.trim(),
        description: newSpaceDescription.trim() || null,
      });
      setNewSpaceName('');
      setNewSpaceDescription('');
      setShowNewSpaceForm(false);
      setSelectedSpaceId(space.id);
      setNotice(`Knowledge space "${space.name}" created.`);
      await loadVaultData(true);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to create knowledge space.');
    } finally {
      setCreatingSpace(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setNotice(null);
    setUploading(true);
    try {
      const base64Data = await readFileAsBase64(file);
      const { document } = await slateApi.uploadVaultDocument({
        spaceId: selectedSpaceId ?? spaces[0]?.id ?? null,
        title: uploadTitle.trim() || null,
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        base64Data,
      });
      setUploadTitle('');
      setSelectedDocId(document.id);
      setNotice(
        `Uploaded "${document.title}" to private storage. Background extraction and indexing started.`,
      );
      await loadVaultData(true);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to upload document.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleVersionUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedDocId) return;
    setError(null);
    setNotice(null);
    setUploadingVersion(true);
    try {
      const base64Data = await readFileAsBase64(file);
      const { document } = await slateApi.uploadVaultDocumentVersion(selectedDocId, {
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        base64Data,
      });
      setNotice(`Uploaded version v${document.currentVersion} of "${document.title}". Re-indexing queued.`);
      await Promise.all([loadVaultData(true), loadDocumentDetail(selectedDocId)]);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to upload new version.');
    } finally {
      setUploadingVersion(false);
      if (versionInputRef.current) versionInputRef.current.value = '';
    }
  };

  const handleDownloadVersion = async (documentId: string, versionNumber?: number) => {
    setError(null);
    setBusyDocAction('download');
    try {
      const { signedUrl, fileName } = await slateApi.getVaultDocumentDownloadUrl(
        documentId,
        versionNumber,
      );
      const anchor = document.createElement('a');
      anchor.href = signedUrl;
      anchor.download = fileName;
      anchor.rel = 'noopener noreferrer';
      anchor.target = '_blank';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to generate secure download link.');
    } finally {
      setBusyDocAction(null);
    }
  };

  const handleReprocess = async (documentId: string) => {
    setError(null);
    setBusyDocAction('reprocess');
    try {
      await slateApi.reprocessVaultDocument(documentId);
      setNotice('Document queued for background re-indexing.');
      await Promise.all([loadVaultData(true), loadDocumentDetail(documentId)]);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to re-index document.');
    } finally {
      setBusyDocAction(null);
    }
  };

  const handleDeleteDocument = async (documentId: string) => {
    setError(null);
    setBusyDocAction('delete');
    try {
      await slateApi.deleteVaultDocument(documentId);
      setSelectedDocId(null);
      setDocDetail(null);
      setNotice('Document and private storage versions removed.');
      await loadVaultData(true);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to delete document.');
    } finally {
      setBusyDocAction(null);
    }
  };

  const handleSemanticSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setError(null);
    setSearching(true);
    try {
      const res = await slateApi.semanticSearchVault({
        query: searchQuery.trim(),
        spaceId: selectedSpaceId,
        limit: 10,
      });
      setSearchResults(res);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Semantic search failed.');
    } finally {
      setSearching(false);
    }
  };

  const handleAskVault = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!qaQuestion.trim()) return;
    setError(null);
    setAskingQa(true);
    try {
      const res = await slateApi.askVaultQuestion({
        question: qaQuestion.trim(),
        spaceId: qaScopeDocId ? null : selectedSpaceId,
        documentIds: qaScopeDocId ? [qaScopeDocId] : null,
      });
      setQaResponse(res);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to complete grounded Q&A.');
    } finally {
      setAskingQa(false);
    }
  };

  const handleCompareDocuments = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!compareDocAId || !compareDocBId) return;
    setError(null);
    setComparing(true);
    try {
      const res = await slateApi.compareVaultDocuments({
        documentAId: compareDocAId,
        documentBId: compareDocBId,
        focusPrompt: compareFocus.trim() || null,
      });
      setComparisonResult(res);
    } catch (err) {
      setError(err instanceof ClientApiError ? err.message : 'Unable to compare selected documents.');
    } finally {
      setComparing(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-zinc-200 pb-5 dark:border-zinc-800">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
            Slate Vault
          </h1>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Private tenant knowledge repository for {organizationName} / {workspaceName} — PDF,
            DOCX, XLSX, CSV, PPTX &amp; TXT extraction, pgvector search, grounded Q&amp;A, and
            document comparison.
          </p>
        </div>

        <div className="inline-flex rounded-md border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
          {(
            [
              { id: 'documents', label: 'Documents', Icon: FileText },
              { id: 'search', label: 'Semantic Search', Icon: Search },
              { id: 'qa', label: 'Grounded Q&A', Icon: MessageSquareText },
              { id: 'compare', label: 'Compare', Icon: FileDiff },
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

      {migrationPending && (
        <FeedbackBanner
          variant="warning"
          message="Slate Vault tables & private Storage bucket are pending. Apply migration supabase/migrations/20261129000800_slate_vault_tables_and_storage.sql to enable persistent document storage and pgvector search."
        />
      )}
      {error && <FeedbackBanner variant="error" message={error} />}
      {notice && <FeedbackBanner variant="success" message={notice} />}

      {/* Main Split Layout: Knowledge Spaces Rail + Active Workspace */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Knowledge Spaces Sidebar */}
        <aside className="space-y-3 lg:col-span-3">
          <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
            <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-400">
                Knowledge Spaces
              </h2>
              {canWrite && !migrationPending && (
                <button
                  type="button"
                  onClick={() => setShowNewSpaceForm((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#4B6E10] hover:underline dark:text-[#86BC25]"
                >
                  <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>New</span>
                </button>
              )}
            </div>

            {showNewSpaceForm && (
              <form
                onSubmit={handleCreateSpace}
                className="space-y-2.5 border-b border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-900/50"
              >
                <input
                  type="text"
                  required
                  value={newSpaceName}
                  onChange={(e) => setNewSpaceName(e.target.value)}
                  placeholder="e.g. Vendor Contracts"
                  className="h-8 w-full rounded border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
                <input
                  type="text"
                  value={newSpaceDescription}
                  onChange={(e) => setNewSpaceDescription(e.target.value)}
                  placeholder="Optional description"
                  className="h-8 w-full rounded border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowNewSpaceForm(false)}
                    className="h-7 rounded border border-zinc-300 px-2.5 text-xs text-zinc-700 dark:border-zinc-700 dark:text-zinc-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={creatingSpace}
                    className="inline-flex h-7 items-center gap-1 rounded bg-[#86BC25] px-3 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                  >
                    {creatingSpace && <Loader2 className="h-3 w-3 animate-spin" />}
                    <span>Create</span>
                  </button>
                </div>
              </form>
            )}

            <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
              <li>
                <button
                  type="button"
                  onClick={() => setSelectedSpaceId(null)}
                  className={`flex w-full items-center justify-between px-4 py-2.5 text-left text-xs transition-colors ${
                    selectedSpaceId === null
                      ? 'bg-zinc-100 font-semibold text-zinc-950 dark:bg-zinc-800/80 dark:text-[#86BC25]'
                      : 'text-zinc-700 hover:bg-zinc-50 dark:text-zinc-300 dark:hover:bg-zinc-900'
                  }`}
                >
                  <span>All Workspace Spaces</span>
                  <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                    {spaces.reduce((acc, s) => acc + s.documentCount, 0)}
                  </span>
                </button>
              </li>
              {spaces.map((space) => (
                <li key={space.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedSpaceId(space.id)}
                    className={`flex w-full items-center justify-between px-4 py-2.5 text-left text-xs transition-colors ${
                      selectedSpaceId === space.id
                        ? 'bg-zinc-100 font-semibold text-zinc-950 dark:bg-zinc-800/80 dark:text-[#86BC25]'
                        : 'text-zinc-700 hover:bg-zinc-50 dark:text-zinc-300 dark:hover:bg-zinc-900'
                    }`}
                  >
                    <div className="min-w-0 pr-2">
                      <p className="truncate">{space.name}</p>
                      {space.description && (
                        <p className="truncate text-[11px] font-normal text-zinc-500 dark:text-zinc-400">
                          {space.description}
                        </p>
                      )}
                    </div>
                    <span className="font-mono text-[11px] tabular-nums text-zinc-500 shrink-0">
                      {space.documentCount}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-lg border border-zinc-200 bg-white p-4 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-[#13161B] dark:text-zinc-400">
            <p className="font-semibold text-zinc-900 dark:text-zinc-100">
              Private Storage &amp; Indexing
            </p>
            <p className="mt-1 leading-relaxed">
              Files are encrypted in private Supabase Storage under tenant-scoped paths. Lifecycle:
              Uploaded → Pending → Processing → Indexed.
            </p>
          </div>
        </aside>

        {/* Main Panel */}
        <div className="space-y-6 lg:col-span-9">
          {/* TAB 1: DOCUMENTS */}
          {activeTab === 'documents' && (
            <div className="space-y-5">
              {/* Upload Bar */}
              {canWrite && !migrationPending && (
                <div className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]">
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="min-w-[200px] flex-1 space-y-1">
                      <label
                        htmlFor="vault-upload-title"
                        className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                      >
                        Document title (optional)
                      </label>
                      <input
                        id="vault-upload-title"
                        type="text"
                        value={uploadTitle}
                        onChange={(e) => setUploadTitle(e.target.value)}
                        placeholder="Defaults to uploaded filename"
                        className="h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                      />
                    </div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept={ACCEPTED_FILE_EXTENSIONS}
                      onChange={handleFileUpload}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={uploading}
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex h-9 items-center gap-2 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      {uploading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>{uploading ? 'Uploading...' : 'Upload Document'}</span>
                    </button>
                  </div>
                  <p className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                    Supported formats: PDF, DOCX, XLSX, CSV, PPTX, TXT, MD · Max 15 MB · Stored in
                    private bucket <code className="font-mono">slate-vault-private</code>.
                  </p>
                </div>
              )}

              {/* Documents Table */}
              <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                      Documents
                    </h2>
                    <span className="font-mono text-xs tabular-nums text-zinc-500">
                      {documents.length}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadVaultData(false)}
                    className="inline-flex items-center gap-1.5 text-xs text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                </div>

                {loading ? (
                  <div className="flex items-center gap-2 px-5 py-10 text-sm text-zinc-500">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Loading Vault documents...</span>
                  </div>
                ) : documents.length === 0 ? (
                  <div className="px-5 py-10 text-center">
                    <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                      No documents in this knowledge space yet
                    </p>
                    <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                      Upload an invoice, purchase order, policy, spreadsheet, or brief above to
                      extract text, generate embeddings, and enable Q&amp;A and verification.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-zinc-200 bg-zinc-50 text-[11px] uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400">
                        <tr>
                          <th className="px-5 py-2.5 font-medium">Document</th>
                          <th className="px-4 py-2.5 font-medium">Format</th>
                          <th className="px-4 py-2.5 font-medium">Version</th>
                          <th className="px-4 py-2.5 font-medium">Status</th>
                          <th className="px-4 py-2.5 font-medium text-right">Chunks</th>
                          <th className="px-4 py-2.5 font-medium text-right">Updated</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                        {documents.map((doc) => {
                          const isSelected = selectedDocId === doc.id;
                          return (
                            <tr
                              key={doc.id}
                              onClick={() => setSelectedDocId(doc.id)}
                              className={`cursor-pointer transition-colors ${
                                isSelected
                                  ? 'bg-[#86BC25]/10 dark:bg-[#86BC25]/10'
                                  : 'hover:bg-zinc-50 dark:hover:bg-zinc-900/50'
                              }`}
                            >
                              <td className="px-5 py-3">
                                <p className="font-medium text-zinc-900 dark:text-zinc-100">
                                  {doc.title}
                                </p>
                                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                                  {doc.fileName} · {formatBytes(doc.sizeBytes)}
                                </p>
                              </td>
                              <td className="px-4 py-3 font-mono uppercase text-zinc-600 dark:text-zinc-300">
                                {doc.fileExtension}
                              </td>
                              <td className="px-4 py-3 font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                                v{doc.currentVersion}
                              </td>
                              <td className="px-4 py-3">
                                <StatusLabel status={doc.processingStatus} />
                              </td>
                              <td className="px-4 py-3 text-right font-mono tabular-nums text-zinc-600 dark:text-zinc-400">
                                {doc.chunkCount}
                              </td>
                              <td className="px-4 py-3 text-right font-mono tabular-nums text-zinc-500">
                                {formatTimestamp(doc.updatedAt)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Document Detail & Versioning Inspector */}
              {selectedDocId && (
                <div className="rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#13161B]">
                  {loadingDetail && !docDetail ? (
                    <div className="flex items-center gap-2 text-xs text-zinc-500">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Loading document metadata and version history...</span>
                    </div>
                  ) : docDetail ? (
                    <div className="space-y-5">
                      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-zinc-200 pb-4 dark:border-zinc-800">
                        <div className="space-y-1">
                          <div className="flex items-center gap-3">
                            <h3 className="text-base font-semibold text-zinc-950 dark:text-zinc-50">
                              {docDetail.document.title}
                            </h3>
                            <StatusLabel status={docDetail.document.processingStatus} />
                          </div>
                          <p className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                            {docDetail.document.fileName} · v{docDetail.document.currentVersion} ·{' '}
                            {formatBytes(docDetail.document.sizeBytes)} ·{' '}
                            {docDetail.document.chunkCount} chunks ·{' '}
                            {docDetail.document.tokenCount} est. tokens
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={busyDocAction === 'download'}
                            onClick={() => void handleDownloadVersion(docDetail.document.id)}
                            className="inline-flex h-8 items-center gap-1.5 rounded border border-zinc-300 px-3 text-xs font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900 whitespace-nowrap"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>Download</span>
                          </button>

                          {canWrite && (
                            <>
                              <input
                                ref={versionInputRef}
                                type="file"
                                accept={ACCEPTED_FILE_EXTENSIONS}
                                onChange={handleVersionUpload}
                                className="hidden"
                              />
                              <button
                                type="button"
                                disabled={uploadingVersion}
                                onClick={() => versionInputRef.current?.click()}
                                className="inline-flex h-8 items-center gap-1.5 rounded border border-zinc-300 px-3 text-xs font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900 whitespace-nowrap"
                              >
                                {uploadingVersion ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Upload className="h-3.5 w-3.5" />
                                )}
                                <span>New Version</span>
                              </button>
                              <button
                                type="button"
                                disabled={busyDocAction === 'reprocess'}
                                onClick={() => void handleReprocess(docDetail.document.id)}
                                className="inline-flex h-8 items-center gap-1.5 rounded border border-zinc-300 px-3 text-xs font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900 whitespace-nowrap"
                              >
                                <RefreshCw className="h-3.5 w-3.5" />
                                <span>Re-index</span>
                              </button>
                              <button
                                type="button"
                                disabled={busyDocAction === 'delete'}
                                onClick={() => void handleDeleteDocument(docDetail.document.id)}
                                className="inline-flex h-8 items-center gap-1.5 rounded border border-red-300 px-3 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/30 whitespace-nowrap"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                <span>Delete</span>
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {docDetail.document.processingError && (
                        <FeedbackBanner
                          variant="error"
                          message={`Processing error: ${docDetail.document.processingError}`}
                        />
                      )}

                      {/* Structured Summary */}
                      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                        <div className="space-y-2.5">
                          <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-400">
                            Document Summary
                          </h4>
                          {docDetail.document.summaryText ? (
                            <div className="space-y-3 text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
                              <p>{docDetail.document.summaryText}</p>
                              {docDetail.document.summaryJson?.keyPoints &&
                                docDetail.document.summaryJson.keyPoints.length > 0 && (
                                  <ul className="list-disc space-y-1 pl-4">
                                    {docDetail.document.summaryJson.keyPoints.map((pt, idx) => (
                                      <li key={idx}>{pt}</li>
                                    ))}
                                  </ul>
                                )}
                              {docDetail.document.summaryJson?.entities &&
                                docDetail.document.summaryJson.entities.length > 0 && (
                                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                                    <span className="font-semibold text-zinc-700 dark:text-zinc-300">
                                      Key entities:
                                    </span>{' '}
                                    {docDetail.document.summaryJson.entities.join(' · ')}
                                  </p>
                                )}
                            </div>
                          ) : (
                            <p className="text-xs text-zinc-500 dark:text-zinc-400">
                              {docDetail.document.processingStatus === 'indexed'
                                ? 'No AI summary generated (configure GEMINI_API_KEY on the server and click Re-index).'
                                : 'Summary will appear automatically once indexing finishes.'}
                            </p>
                          )}
                        </div>

                        {/* Version History */}
                        <div className="space-y-2.5">
                          <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-400">
                            <History className="h-3.5 w-3.5" />
                            <span>Version History ({docDetail.versions.length})</span>
                          </h4>
                          <ul className="divide-y divide-zinc-200 rounded border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                            {docDetail.versions.map((ver) => (
                              <li
                                key={ver.id}
                                className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                              >
                                <div className="min-w-0">
                                  <p className="font-mono font-medium text-zinc-900 dark:text-zinc-100">
                                    v{ver.versionNumber} · {ver.fileName}
                                  </p>
                                  <p className="text-[11px] text-zinc-500 tabular-nums">
                                    {formatBytes(ver.sizeBytes)} · {ver.chunkCount} chunks ·{' '}
                                    {formatTimestamp(ver.createdAt)}
                                  </p>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                  <StatusLabel status={ver.processingStatus} />
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleDownloadVersion(
                                        docDetail.document.id,
                                        ver.versionNumber,
                                      )
                                    }
                                    className="text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                                    title={`Download v${ver.versionNumber}`}
                                  >
                                    <Download className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </li>
                            ))}
                          </ul>
                        </div>
                      </div>

                      {/* Extracted Text / Chunks Preview */}
                      {docDetail.chunksPreview.length > 0 && (
                        <div className="space-y-2">
                          <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-400">
                            Indexed Chunk Preview ({docDetail.chunksPreview.length} of{' '}
                            {docDetail.document.chunkCount})
                          </h4>
                          <div className="max-h-56 space-y-2 overflow-y-auto rounded border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-950">
                            {docDetail.chunksPreview.slice(0, 4).map((chunk) => (
                              <div
                                key={chunk.id}
                                className="border-b border-zinc-200 pb-2 last:border-b-0 last:pb-0 dark:border-zinc-800"
                              >
                                <p className="font-mono text-[11px] text-[#4B6E10] dark:text-[#86BC25]">
                                  #{chunk.chunkIndex + 1} · {chunk.pageOrSection} ·{' '}
                                  {chunk.tokenEstimate} tokens
                                </p>
                                <p className="mt-1 whitespace-pre-wrap text-xs text-zinc-700 dark:text-zinc-300">
                                  {chunk.content.slice(0, 420)}
                                  {chunk.content.length > 420 ? '...' : ''}
                                </p>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: SEMANTIC SEARCH */}
          {activeTab === 'search' && (
            <div className="space-y-5">
              <form
                onSubmit={handleSemanticSearch}
                className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]"
              >
                <label
                  htmlFor="vault-semantic-query"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  Semantic search across indexed Slate Vault chunks (pgvector cosine similarity)
                </label>
                <div className="mt-2 flex gap-2">
                  <input
                    id="vault-semantic-query"
                    type="text"
                    required
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="e.g. payment terms net 30, vendor liability cap, sales tax calculation"
                    className="h-9 flex-1 rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                  />
                  <button
                    type="submit"
                    disabled={searching}
                    className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {searching ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Search className="h-3.5 w-3.5" />
                    )}
                    <span>Search</span>
                  </button>
                </div>
              </form>

              {searchResults && (
                <div className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#13161B]">
                  <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3 dark:border-zinc-800">
                    <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      {searchResults.matches.length} matching passage(s)
                    </span>
                    <span className="font-mono text-[11px] uppercase text-zinc-500">
                      Method: {searchResults.retrievalMethod}
                    </span>
                  </div>
                  {searchResults.matches.length === 0 ? (
                    <p className="px-5 py-8 text-center text-xs text-zinc-500">
                      No matching indexed passages found in this workspace scope.
                    </p>
                  ) : (
                    <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
                      {searchResults.matches.map((m) => (
                        <li key={m.chunkId} className="space-y-1.5 px-5 py-4">
                          <div className="flex items-center justify-between gap-3">
                            <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                              {m.documentTitle}{' '}
                              <span className="font-mono font-normal text-zinc-500">
                                · {m.pageOrSection}
                              </span>
                            </p>
                            <span className="font-mono text-xs font-semibold tabular-nums text-[#4B6E10] dark:text-[#86BC25]">
                              {Math.round(m.similarity * 100)}% match
                            </span>
                          </div>
                          <p className="whitespace-pre-wrap text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
                            {m.content}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: SOURCE-GROUNDED Q&A */}
          {activeTab === 'qa' && (
            <div className="space-y-5">
              <form
                onSubmit={handleAskVault}
                className="space-y-3 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]"
              >
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  <div className="md:col-span-2">
                    <label
                      htmlFor="vault-qa-question"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                    >
                      Ask a source-grounded question
                    </label>
                    <input
                      id="vault-qa-question"
                      type="text"
                      required
                      value={qaQuestion}
                      onChange={(e) => setQaQuestion(e.target.value)}
                      placeholder="What are the renewal terms and total fees in the uploaded vendor agreement?"
                      className="mt-1.5 h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="vault-qa-scope"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                    >
                      Document scope
                    </label>
                    <select
                      id="vault-qa-scope"
                      value={qaScopeDocId}
                      onChange={(e) => setQaScopeDocId(e.target.value)}
                      className="mt-1.5 h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    >
                      <option value="">All indexed docs in current space</option>
                      {indexedDocuments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.title} (v{d.currentVersion})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={askingQa}
                    className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50"
                  >
                    {askingQa ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <MessageSquareText className="h-3.5 w-3.5" />
                    )}
                    <span>Ask Slate Vault</span>
                  </button>
                </div>
              </form>

              {qaResponse && (
                <div className="space-y-4 rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#13161B]">
                  <div className="flex items-center justify-between border-b border-zinc-200 pb-3 dark:border-zinc-800">
                    <p className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                      {qaResponse.summary}
                    </p>
                    <span className="font-mono text-[11px] uppercase text-zinc-500">
                      Confidence: {qaResponse.confidence} · {qaResponse.modelId}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-zinc-800 dark:text-zinc-200">
                    {qaResponse.answer}
                  </p>
                  {qaResponse.limitations.length > 0 && (
                    <div className="rounded border border-amber-300/70 bg-amber-50/60 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/20 dark:text-amber-300">
                      <p className="font-semibold">Evidence caveats:</p>
                      <ul className="mt-1 list-disc pl-4">
                        {qaResponse.limitations.map((lim, i) => (
                          <li key={i}>{lim}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {qaResponse.citations.length > 0 && (
                    <div className="space-y-2 pt-1">
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-400">
                        Verified Source Citations ({qaResponse.citations.length})
                      </h4>
                      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                        {qaResponse.citations.map((c) => (
                          <div
                            key={c.chunkId}
                            className="rounded border border-zinc-200 bg-zinc-50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/60"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                                {c.documentTitle}
                              </span>
                              <span className="font-mono text-[11px] tabular-nums text-[#4B6E10] dark:text-[#86BC25]">
                                {Math.round(c.similarity * 100)}%
                              </span>
                            </div>
                            <p className="font-mono text-[11px] text-zinc-500">{c.pageOrSection}</p>
                            <p className="mt-1.5 text-zinc-600 dark:text-zinc-300">
                              &ldquo;{c.excerpt}&rdquo;
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 4: DOCUMENT COMPARISON */}
          {activeTab === 'compare' && (
            <div className="space-y-5">
              <form
                onSubmit={handleCompareDocuments}
                className="space-y-3 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#13161B]"
              >
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div>
                    <label
                      htmlFor="vault-compare-a"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                    >
                      Document A (Indexed)
                    </label>
                    <select
                      id="vault-compare-a"
                      required
                      value={compareDocAId}
                      onChange={(e) => setCompareDocAId(e.target.value)}
                      className="mt-1.5 h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    >
                      <option value="">Select first document...</option>
                      {indexedDocuments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.title} (v{d.currentVersion})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor="vault-compare-b"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                    >
                      Document B (Indexed)
                    </label>
                    <select
                      id="vault-compare-b"
                      required
                      value={compareDocBId}
                      onChange={(e) => setCompareDocBId(e.target.value)}
                      className="mt-1.5 h-9 w-full rounded-md border border-zinc-300 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    >
                      <option value="">Select second document...</option>
                      {indexedDocuments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.title} (v{d.currentVersion})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  <div className="min-w-[200px] flex-1">
                    <label
                      htmlFor="vault-compare-focus"
                      className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                    >
                      Comparison focus (optional)
                    </label>
                    <input
                      id="vault-compare-focus"
                      type="text"
                      value={compareFocus}
                      onChange={(e) => setCompareFocus(e.target.value)}
                      placeholder="e.g. Pricing schedule, SLA commitments, termination notice"
                      className="mt-1.5 h-9 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 focus:border-[#86BC25] focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={comparing || !compareDocAId || !compareDocBId}
                    className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#86BC25] px-4 text-xs font-semibold text-[#0A0C0F] hover:bg-[#75A61E] disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {comparing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <FileDiff className="h-3.5 w-3.5" />
                    )}
                    <span>Compare Documents</span>
                  </button>
                </div>
              </form>

              {comparisonResult && (
                <div className="space-y-5 rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#13161B]">
                  <div className="border-b border-zinc-200 pb-3 dark:border-zinc-800">
                    <p className="text-xs font-mono text-zinc-500">
                      {comparisonResult.documentA.title} (v{comparisonResult.documentA.version}) vs.{' '}
                      {comparisonResult.documentB.title} (v{comparisonResult.documentB.version})
                    </p>
                    <p className="mt-1.5 text-sm text-zinc-900 dark:text-zinc-100">
                      {comparisonResult.executiveSummary}
                    </p>
                  </div>

                  {comparisonResult.differences.length > 0 && (
                    <div className="space-y-2">
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-400">
                        Key Differences ({comparisonResult.differences.length})
                      </h4>
                      <div className="overflow-x-auto rounded border border-zinc-200 dark:border-zinc-800">
                        <table className="w-full text-left text-xs">
                          <thead className="border-b border-zinc-200 bg-zinc-50 text-[11px] uppercase text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/60">
                            <tr>
                              <th className="px-3 py-2 font-medium">Topic</th>
                              <th className="px-3 py-2 font-medium">Severity</th>
                              <th className="px-3 py-2 font-medium">Document A</th>
                              <th className="px-3 py-2 font-medium">Document B</th>
                              <th className="px-3 py-2 font-medium">Impact</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                            {comparisonResult.differences.map((diff, idx) => (
                              <tr key={idx}>
                                <td className="px-3 py-2.5 font-medium text-zinc-900 dark:text-zinc-100">
                                  {diff.topic}
                                </td>
                                <td className="px-3 py-2.5 font-mono uppercase">
                                  <span
                                    className={
                                      diff.severity === 'high'
                                        ? 'text-red-700 dark:text-red-400'
                                        : diff.severity === 'medium'
                                          ? 'text-amber-700 dark:text-amber-400'
                                          : 'text-zinc-600 dark:text-zinc-400'
                                    }
                                  >
                                    {diff.severity}
                                  </span>
                                </td>
                                <td className="px-3 py-2.5 text-zinc-700 dark:text-zinc-300">
                                  {diff.documentAStatement}
                                </td>
                                <td className="px-3 py-2.5 text-zinc-700 dark:text-zinc-300">
                                  {diff.documentBStatement}
                                </td>
                                <td className="px-3 py-2.5 text-zinc-600 dark:text-zinc-400">
                                  {diff.impact}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                    <div className="space-y-1.5 rounded border border-zinc-200 p-3 text-xs dark:border-zinc-800">
                      <h5 className="font-semibold text-zinc-900 dark:text-zinc-100">
                        Aligned Points ({comparisonResult.similarities.length})
                      </h5>
                      <ul className="list-disc space-y-1 pl-4 text-zinc-600 dark:text-zinc-400">
                        {comparisonResult.similarities.map((s, i) => (
                          <li key={i}>{s}</li>
                        ))}
                      </ul>
                    </div>
                    <div className="space-y-1.5 rounded border border-zinc-200 p-3 text-xs dark:border-zinc-800">
                      <h5 className="font-semibold text-zinc-900 dark:text-zinc-100">
                        Missing in Doc A ({comparisonResult.missingInDocumentA.length})
                      </h5>
                      <ul className="list-disc space-y-1 pl-4 text-zinc-600 dark:text-zinc-400">
                        {comparisonResult.missingInDocumentA.map((s, i) => (
                          <li key={i}>{s}</li>
                        ))}
                      </ul>
                    </div>
                    <div className="space-y-1.5 rounded border border-zinc-200 p-3 text-xs dark:border-zinc-800">
                      <h5 className="font-semibold text-zinc-900 dark:text-zinc-100">
                        Missing in Doc B ({comparisonResult.missingInDocumentB.length})
                      </h5>
                      <ul className="list-disc space-y-1 pl-4 text-zinc-600 dark:text-zinc-400">
                        {comparisonResult.missingInDocumentB.map((s, i) => (
                          <li key={i}>{s}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
