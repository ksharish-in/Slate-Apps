/**
 * Private Supabase Storage Helper for Slate Vault.
 *
 * Security invariants:
 * - Bucket `slate-vault-private` is strictly private (`public = false`).
 * - Object paths ALWAYS start with server-verified `{organizationId}/{workspaceId}/{documentId}/v{version}/`.
 * - Filenames are sanitized to eliminate path traversal (`..`, slashes, control chars).
 * - Downloads use short-lived (60s) signed URLs generated only after server-side RLS verification.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { AiCoreError } from '../ai/errors';
import type { Database } from '../supabase/types';

export const SLATE_VAULT_STORAGE_BUCKET = 'slate-vault-private';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function sanitizeVaultFileName(rawName: string): string {
  const base = rawName
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    ?.replace(/\.\.+/g, '.')
    .replace(/[^a-zA-Z0-9._ -]/g, '_')
    .replace(/\s+/g, '_')
    .trim();

  if (!base || base === '.' || base === '..') {
    return 'document.txt';
  }
  return base.slice(0, 140);
}

export function buildVaultStoragePath(params: {
  organizationId: string;
  workspaceId: string;
  documentId: string;
  versionNumber: number;
  fileName: string;
}): string {
  if (
    !UUID_RE.test(params.organizationId) ||
    !UUID_RE.test(params.workspaceId) ||
    !UUID_RE.test(params.documentId)
  ) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'Invalid tenant or document UUID for storage path.',
    });
  }
  if (!Number.isInteger(params.versionNumber) || params.versionNumber < 1) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'Invalid document version number.',
    });
  }

  const safeName = sanitizeVaultFileName(params.fileName);
  const fullPath = `${params.organizationId}/${params.workspaceId}/${params.documentId}/v${params.versionNumber}/${safeName}`;

  if (fullPath.includes('..') || !fullPath.startsWith(`${params.organizationId}/${params.workspaceId}/`)) {
    throw new AiCoreError({
      code: 'ACTION_FORBIDDEN',
      message: 'Storage path failed tenant confinement check.',
    });
  }

  return fullPath;
}

export function assertStoragePathBelongsToTenant(
  storagePath: string,
  organizationId: string,
  workspaceId: string,
): void {
  const expectedPrefix = `${organizationId}/${workspaceId}/`;
  if (!storagePath.startsWith(expectedPrefix) || storagePath.includes('..')) {
    throw new AiCoreError({
      code: 'ACTION_FORBIDDEN',
      message: 'Attempted cross-tenant storage access blocked.',
      publicMessage: 'You do not have permission to access this document file.',
    });
  }
}

export async function uploadToPrivateVaultStorage(params: {
  supabase: SupabaseClient<Database>;
  storagePath: string;
  buffer: Buffer;
  mimeType: string;
}): Promise<void> {
  const { error } = await params.supabase.storage
    .from(SLATE_VAULT_STORAGE_BUCKET)
    .upload(params.storagePath, params.buffer, {
      contentType: params.mimeType,
      upsert: false,
    });

  if (error) {
    throw new AiCoreError({
      code: 'PROVIDER_UNAVAILABLE',
      message: `Private storage upload failed: ${error.message}`,
      publicMessage:
        'Unable to store file in private Supabase Storage. Ensure migration 20261129000800_slate_vault_tables_and_storage.sql is applied.',
      cause: error,
    });
  }
}

export async function downloadFromPrivateVaultStorage(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  storagePath: string;
}): Promise<Buffer> {
  assertStoragePathBelongsToTenant(params.storagePath, params.organizationId, params.workspaceId);

  const { data, error } = await params.supabase.storage
    .from(SLATE_VAULT_STORAGE_BUCKET)
    .download(params.storagePath);

  if (error || !data) {
    throw new AiCoreError({
      code: 'PROVIDER_UNAVAILABLE',
      message: `Private storage download failed: ${error?.message ?? 'empty payload'}`,
      publicMessage: 'Unable to retrieve the document file from private storage.',
      cause: error,
    });
  }

  const arrayBuffer = await data.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

export async function createVaultSignedDownloadUrl(params: {
  supabase: SupabaseClient<Database>;
  organizationId: string;
  workspaceId: string;
  storagePath: string;
  expiresInSeconds?: number;
}): Promise<{ signedUrl: string; expiresInSeconds: number }> {
  assertStoragePathBelongsToTenant(params.storagePath, params.organizationId, params.workspaceId);
  const ttl = Math.min(300, Math.max(30, params.expiresInSeconds ?? 60));

  const { data, error } = await params.supabase.storage
    .from(SLATE_VAULT_STORAGE_BUCKET)
    .createSignedUrl(params.storagePath, ttl);

  if (error || !data?.signedUrl) {
    throw new AiCoreError({
      code: 'PROVIDER_UNAVAILABLE',
      message: `Failed to generate signed download URL: ${error?.message ?? 'unknown'}`,
      publicMessage: 'Unable to create a secure download link for this document.',
      cause: error,
    });
  }

  return { signedUrl: data.signedUrl, expiresInSeconds: ttl };
}
