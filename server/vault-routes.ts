/**
 * Express API Routes for Slate Vault.
 *
 * Security invariants:
 * - Resolves user, active organization, active workspace, and RBAC permissions exclusively on the server.
 * - Enforces `vault.read` for read/search/Q&A/compare and `vault.write` for upload/version/space creation/delete.
 * - All binary files stored in Private Supabase Storage (`slate-vault-private`) under tenant-prefixed paths.
 * - Never trusts client-provided organizationId, workspaceId, or storage paths.
 */

import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { AiCoreError, toSafeAiErrorResponse } from '../lib/ai/errors';
import { SupabaseFoundationError } from '../lib/supabase/errors';
import {
  askVaultGroundedQuestion,
  compareVaultDocuments,
  createKnowledgeSpace,
  deleteVaultDocument,
  getVaultDocumentDetail,
  getVaultDocumentDownloadUrl,
  listKnowledgeSpaces,
  listVaultDocuments,
  reprocessVaultDocument,
  semanticSearchVault,
  uploadVaultDocument,
  uploadVaultDocumentVersion,
} from '../lib/vault/service';
import {
  assertValidUuid,
  createSupabaseForExpress,
  isGoogleOAuthConfigured,
  requireSupabaseConfigured,
  sendApiError,
} from './middleware';
import { buildSessionBootstrap } from './session-context';

const createSpaceBodySchema = z
  .object({
    name: z.string().trim().min(2, 'Space name must be at least 2 characters.').max(80),
    description: z.string().trim().max(300).optional().nullable(),
  })
  .strict();

const uploadDocumentBodySchema = z
  .object({
    spaceId: z.string().uuid().optional().nullable(),
    title: z.string().trim().min(1).max(200).optional().nullable(),
    fileName: z.string().trim().min(1, 'File name is required.').max(180),
    mimeType: z.string().trim().min(3).max(160).default('application/octet-stream'),
    base64Data: z.string().min(1, 'File content is required.').max(22_000_000),
  })
  .strict();

const uploadVersionBodySchema = z
  .object({
    fileName: z.string().trim().min(1, 'File name is required.').max(180),
    mimeType: z.string().trim().min(3).max(160).default('application/octet-stream'),
    base64Data: z.string().min(1, 'File content is required.').max(22_000_000),
  })
  .strict();

const semanticSearchBodySchema = z
  .object({
    query: z.string().trim().min(1, 'Search query cannot be empty.').max(1000),
    spaceId: z.string().uuid().optional().nullable(),
    documentIds: z.array(z.string().uuid()).max(20).optional().nullable(),
    limit: z.number().int().min(1).max(20).optional(),
  })
  .strict();

const qaBodySchema = z
  .object({
    question: z.string().trim().min(3, 'Enter a question to ask Slate Vault.').max(2000),
    spaceId: z.string().uuid().optional().nullable(),
    documentIds: z.array(z.string().uuid()).max(10).optional().nullable(),
  })
  .strict();

const compareBodySchema = z
  .object({
    documentAId: z.string().uuid('Select Document A.'),
    documentBId: z.string().uuid('Select Document B.'),
    focusPrompt: z.string().trim().max(600).optional().nullable(),
  })
  .strict();

function sendVaultError(res: Response, err: unknown): void {
  if (err instanceof AiCoreError) {
    const safe = toSafeAiErrorResponse(err);
    if (safe.headers) {
      for (const [k, v] of Object.entries(safe.headers)) {
        res.setHeader(k, v);
      }
    }
    res.status(safe.status).json(safe.body);
    return;
  }
  sendApiError(res, err);
}

function parseStrict<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    const msg = result.error.issues.map((i) => i.message).join(' ');
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: msg,
      publicMessage: msg,
    });
  }
  return result.data;
}

async function resolveVaultContext(
  req: Request,
  res: Response,
  requiredPermission: 'vault.read' | 'vault.write',
) {
  const supabase = createSupabaseForExpress(req, res);
  const session = await buildSessionBootstrap(supabase, isGoogleOAuthConfigured());

  if (!session.authenticated || !session.user) {
    throw new SupabaseFoundationError({
      code: 'UNAUTHENTICATED',
      message: 'Authentication required for Slate Vault.',
      publicMessage: 'You must be signed in to access Slate Vault.',
    });
  }
  if (!session.activeOrganization || !session.activeWorkspace) {
    throw new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: 'Active organization and workspace required.',
      publicMessage: 'Select or create an organization workspace first.',
    });
  }
  if (!session.permissions.includes(requiredPermission)) {
    throw new SupabaseFoundationError({
      code: 'FORBIDDEN',
      message: `Missing required permission "${requiredPermission}".`,
      publicMessage: `Your role does not include "${requiredPermission}" permission.`,
    });
  }

  return {
    supabase,
    user: session.user,
    organizationId: session.activeOrganization.id,
    workspaceId: session.activeWorkspace.id,
    permissions: session.permissions,
  };
}

function decodeBase64File(base64Data: string): Buffer {
  const cleaned = base64Data.includes(',') ? base64Data.split(',').pop() ?? '' : base64Data;
  const buf = Buffer.from(cleaned.trim(), 'base64');
  if (buf.byteLength === 0) {
    throw new AiCoreError({
      code: 'VALIDATION_ERROR',
      message: 'Decoded file payload is empty.',
      publicMessage: 'Uploaded file appears to be empty.',
    });
  }
  return buf;
}

export function registerVaultRoutes(app: Express): void {
  // List Knowledge Spaces
  app.get('/api/vault/spaces', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveVaultContext(req, res, 'vault.read');
      const result = await listKnowledgeSpaces({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
        userId: ctx.user.id,
        canWrite: ctx.permissions.includes('vault.write'),
      });
      res.status(200).json(result);
    } catch (err) {
      sendVaultError(res, err);
    }
  });

  // Create Knowledge Space
  app.post('/api/vault/spaces', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveVaultContext(req, res, 'vault.write');
      const input = parseStrict(createSpaceBodySchema, req.body);
      const space = await createKnowledgeSpace({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
        userId: ctx.user.id,
        name: input.name,
        description: input.description,
      });
      res.status(201).json({ space });
    } catch (err) {
      sendVaultError(res, err);
    }
  });

  // List Documents
  app.get('/api/vault/documents', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveVaultContext(req, res, 'vault.read');
      const spaceId =
        typeof req.query.spaceId === 'string' && req.query.spaceId.trim()
          ? assertValidUuid(req.query.spaceId.trim(), 'space')
          : null;
      const result = await listVaultDocuments({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
        spaceId,
      });
      res.status(200).json(result);
    } catch (err) {
      sendVaultError(res, err);
    }
  });

  // Upload Document (stores in private Storage + enqueues background indexing)
  app.post('/api/vault/documents', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveVaultContext(req, res, 'vault.write');
      const input = parseStrict(uploadDocumentBodySchema, req.body);
      const buffer = decodeBase64File(input.base64Data);
      const result = await uploadVaultDocument({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
        userId: ctx.user.id,
        spaceId: input.spaceId ?? null,
        title: input.title ?? null,
        fileName: input.fileName,
        mimeType: input.mimeType,
        buffer,
      });
      res.status(201).json(result);
    } catch (err) {
      sendVaultError(res, err);
    }
  });

  // Get Document Detail (metadata + versions + indexed chunks preview)
  app.get(
    '/api/vault/documents/:documentId',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveVaultContext(req, res, 'vault.read');
        const documentId = assertValidUuid(req.params.documentId, 'document');
        const detail = await getVaultDocumentDetail({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          workspaceId: ctx.workspaceId,
          documentId,
        });
        res.status(200).json(detail);
      } catch (err) {
        sendVaultError(res, err);
      }
    },
  );

  // Upload New Document Version
  app.post(
    '/api/vault/documents/:documentId/versions',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveVaultContext(req, res, 'vault.write');
        const documentId = assertValidUuid(req.params.documentId, 'document');
        const input = parseStrict(uploadVersionBodySchema, req.body);
        const buffer = decodeBase64File(input.base64Data);
        const result = await uploadVaultDocumentVersion({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          workspaceId: ctx.workspaceId,
          userId: ctx.user.id,
          documentId,
          fileName: input.fileName,
          mimeType: input.mimeType,
          buffer,
        });
        res.status(201).json(result);
      } catch (err) {
        sendVaultError(res, err);
      }
    },
  );

  // Reprocess / Re-index Document
  app.post(
    '/api/vault/documents/:documentId/reprocess',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveVaultContext(req, res, 'vault.write');
        const documentId = assertValidUuid(req.params.documentId, 'document');
        const document = await reprocessVaultDocument({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          workspaceId: ctx.workspaceId,
          userId: ctx.user.id,
          documentId,
        });
        res.status(202).json({ document });
      } catch (err) {
        sendVaultError(res, err);
      }
    },
  );

  // Signed Private Storage Download URL (60s TTL)
  app.get(
    '/api/vault/documents/:documentId/download',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveVaultContext(req, res, 'vault.read');
        const documentId = assertValidUuid(req.params.documentId, 'document');
        const versionNum =
          typeof req.query.version === 'string' && /^\d+$/.test(req.query.version)
            ? Number(req.query.version)
            : undefined;
        const result = await getVaultDocumentDownloadUrl({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          workspaceId: ctx.workspaceId,
          documentId,
          versionNumber: versionNum,
        });
        res.status(200).json(result);
      } catch (err) {
        sendVaultError(res, err);
      }
    },
  );

  // Delete Document (and private Storage objects)
  app.delete(
    '/api/vault/documents/:documentId',
    requireSupabaseConfigured,
    async (req: Request, res: Response) => {
      try {
        const ctx = await resolveVaultContext(req, res, 'vault.write');
        const documentId = assertValidUuid(req.params.documentId, 'document');
        await deleteVaultDocument({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          workspaceId: ctx.workspaceId,
          documentId,
        });
        res.status(200).json({ ok: true });
      } catch (err) {
        sendVaultError(res, err);
      }
    },
  );

  // Semantic Search (pgvector + lexical fallback)
  app.post('/api/vault/search', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveVaultContext(req, res, 'vault.read');
      const input = parseStrict(semanticSearchBodySchema, req.body);
      const result = await semanticSearchVault({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
        query: input.query,
        spaceId: input.spaceId ?? null,
        documentIds: input.documentIds ?? null,
        limit: input.limit,
      });
      res.status(200).json(result);
    } catch (err) {
      sendVaultError(res, err);
    }
  });

  // Source-Grounded Q&A
  app.post('/api/vault/qa', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveVaultContext(req, res, 'vault.read');
      const input = parseStrict(qaBodySchema, req.body);
      const result = await askVaultGroundedQuestion({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
        userId: ctx.user.id,
        question: input.question,
        spaceId: input.spaceId ?? null,
        documentIds: input.documentIds ?? null,
      });
      res.status(200).json(result);
    } catch (err) {
      sendVaultError(res, err);
    }
  });

  // Side-by-Side Document Comparison
  app.post('/api/vault/compare', requireSupabaseConfigured, async (req: Request, res: Response) => {
    try {
      const ctx = await resolveVaultContext(req, res, 'vault.read');
      const input = parseStrict(compareBodySchema, req.body);
      const result = await compareVaultDocuments({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
        userId: ctx.user.id,
        documentAId: input.documentAId,
        documentBId: input.documentBId,
        focusPrompt: input.focusPrompt ?? null,
      });
      res.status(200).json(result);
    } catch (err) {
      sendVaultError(res, err);
    }
  });
}
