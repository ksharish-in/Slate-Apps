-- ============================================================================
-- Migration 0008: Slate Vault — Knowledge Spaces, Versioned Documents,
-- Private Supabase Storage Bucket + RLS, pgvector Chunks & Semantic Search RPC
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. vault_knowledge_spaces
-- ----------------------------------------------------------------------------
CREATE TABLE public.vault_knowledge_spaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 100),
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  description text,
  is_default boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vault_knowledge_spaces_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT vault_knowledge_spaces_ws_slug_unique UNIQUE (workspace_id, slug)
);

CREATE INDEX idx_vault_spaces_org_ws
  ON public.vault_knowledge_spaces (organization_id, workspace_id, created_at ASC);

CREATE TRIGGER trg_vault_spaces_set_updated_at
  BEFORE UPDATE ON public.vault_knowledge_spaces
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.vault_knowledge_spaces ENABLE ROW LEVEL SECURITY;

CREATE POLICY vault_spaces_select_member ON public.vault_knowledge_spaces
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.read')
  );

CREATE POLICY vault_spaces_insert_writer ON public.vault_knowledge_spaces
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.write')
  );

CREATE POLICY vault_spaces_update_writer ON public.vault_knowledge_spaces
  FOR UPDATE TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.write')
  )
  WITH CHECK (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.write')
  );

CREATE POLICY vault_spaces_delete_manager ON public.vault_knowledge_spaces
  FOR DELETE TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'org.manage')
      OR public.has_org_permission(organization_id, 'workspace.manage')
    )
  );

-- ----------------------------------------------------------------------------
-- 2. vault_documents
-- Document lifecycle: uploaded -> pending -> processing -> indexed -> failed
-- ----------------------------------------------------------------------------
CREATE TABLE public.vault_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  space_id uuid NOT NULL REFERENCES public.vault_knowledge_spaces(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 220),
  file_name text NOT NULL CHECK (char_length(trim(file_name)) BETWEEN 1 AND 220),
  mime_type text NOT NULL,
  file_extension text NOT NULL CHECK (file_extension IN ('pdf', 'docx', 'xlsx', 'csv', 'pptx', 'txt', 'md')),
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0 AND size_bytes <= 15728640),
  sha256_hash text NOT NULL,
  storage_bucket text NOT NULL DEFAULT 'slate-vault-private',
  storage_path text NOT NULL,
  current_version integer NOT NULL DEFAULT 1 CHECK (current_version >= 1),
  processing_status text NOT NULL DEFAULT 'uploaded' CHECK (
    processing_status IN ('uploaded', 'pending', 'processing', 'indexed', 'failed')
  ),
  processing_error text,
  chunk_count integer NOT NULL DEFAULT 0 CHECK (chunk_count >= 0),
  token_count integer NOT NULL DEFAULT 0 CHECK (token_count >= 0),
  summary_text text,
  summary_json jsonb,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  extracted_text_preview text,
  uploaded_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  indexed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vault_documents_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_vault_documents_org_ws_updated
  ON public.vault_documents (organization_id, workspace_id, updated_at DESC);

CREATE INDEX idx_vault_documents_space_status
  ON public.vault_documents (space_id, processing_status, updated_at DESC);

CREATE TRIGGER trg_vault_documents_set_updated_at
  BEFORE UPDATE ON public.vault_documents
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.vault_documents ENABLE ROW LEVEL SECURITY;

CREATE POLICY vault_documents_select_member ON public.vault_documents
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.read')
  );

CREATE POLICY vault_documents_insert_writer ON public.vault_documents
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.write')
  );

CREATE POLICY vault_documents_update_writer ON public.vault_documents
  FOR UPDATE TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.write')
  )
  WITH CHECK (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.write')
  );

CREATE POLICY vault_documents_delete_writer ON public.vault_documents
  FOR DELETE TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND (
      public.has_org_permission(organization_id, 'org.manage')
      OR uploaded_by = auth.uid()
    )
  );

-- ----------------------------------------------------------------------------
-- 3. vault_document_versions
-- ----------------------------------------------------------------------------
CREATE TABLE public.vault_document_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES public.vault_documents(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number >= 1),
  file_name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0 AND size_bytes <= 15728640),
  sha256_hash text NOT NULL,
  storage_bucket text NOT NULL DEFAULT 'slate-vault-private',
  storage_path text NOT NULL,
  processing_status text NOT NULL DEFAULT 'uploaded' CHECK (
    processing_status IN ('uploaded', 'pending', 'processing', 'indexed', 'failed')
  ),
  processing_error text,
  extracted_text text,
  chunk_count integer NOT NULL DEFAULT 0 CHECK (chunk_count >= 0),
  summary_text text,
  uploaded_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  indexed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vault_doc_versions_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT vault_doc_versions_unique UNIQUE (document_id, version_number)
);

CREATE INDEX idx_vault_doc_versions_doc
  ON public.vault_document_versions (document_id, version_number DESC);

ALTER TABLE public.vault_document_versions ENABLE ROW LEVEL SECURITY;

CREATE POLICY vault_doc_versions_select_member ON public.vault_document_versions
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.read')
  );

CREATE POLICY vault_doc_versions_insert_writer ON public.vault_document_versions
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.write')
  );

CREATE POLICY vault_doc_versions_update_writer ON public.vault_document_versions
  FOR UPDATE TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.write')
  )
  WITH CHECK (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.write')
  );

-- ----------------------------------------------------------------------------
-- 4. vault_document_chunks (pgvector 768-dim cosine embeddings)
-- ----------------------------------------------------------------------------
CREATE TABLE public.vault_document_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES public.vault_documents(id) ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES public.vault_document_versions(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  space_id uuid NOT NULL REFERENCES public.vault_knowledge_spaces(id) ON DELETE CASCADE,
  chunk_index integer NOT NULL CHECK (chunk_index >= 0),
  page_or_section text NOT NULL DEFAULT 'Document',
  content text NOT NULL,
  token_estimate integer NOT NULL DEFAULT 0 CHECK (token_estimate >= 0),
  embedding extensions.vector(768),
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vault_doc_chunks_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE,
  CONSTRAINT vault_doc_chunks_version_index_unique UNIQUE (version_id, chunk_index)
);

CREATE INDEX idx_vault_chunks_org_ws_doc
  ON public.vault_document_chunks (organization_id, workspace_id, document_id, chunk_index ASC);

CREATE INDEX idx_vault_chunks_embedding_hnsw
  ON public.vault_document_chunks
  USING hnsw (embedding extensions.vector_cosine_ops);

ALTER TABLE public.vault_document_chunks ENABLE ROW LEVEL SECURITY;

CREATE POLICY vault_chunks_select_member ON public.vault_document_chunks
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.read')
  );

CREATE POLICY vault_chunks_insert_writer ON public.vault_document_chunks
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.write')
  );

CREATE POLICY vault_chunks_delete_writer ON public.vault_document_chunks
  FOR DELETE TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.write')
  );

-- ----------------------------------------------------------------------------
-- 5. vault_processing_jobs
-- ----------------------------------------------------------------------------
CREATE TABLE public.vault_processing_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES public.vault_documents(id) ON DELETE CASCADE,
  version_id uuid NOT NULL REFERENCES public.vault_document_versions(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('uploaded', 'pending', 'processing', 'indexed', 'failed')
  ),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  started_at timestamptz,
  completed_at timestamptz,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vault_jobs_workspace_org_fkey
    FOREIGN KEY (workspace_id, organization_id)
    REFERENCES public.workspaces(id, organization_id) ON DELETE CASCADE
);

CREATE INDEX idx_vault_jobs_org_status
  ON public.vault_processing_jobs (organization_id, workspace_id, status, created_at DESC);

CREATE TRIGGER trg_vault_jobs_set_updated_at
  BEFORE UPDATE ON public.vault_processing_jobs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.vault_processing_jobs ENABLE ROW LEVEL SECURITY;

CREATE POLICY vault_jobs_select_member ON public.vault_processing_jobs
  FOR SELECT TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.read')
  );

CREATE POLICY vault_jobs_insert_writer ON public.vault_processing_jobs
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.write')
  );

CREATE POLICY vault_jobs_update_writer ON public.vault_processing_jobs
  FOR UPDATE TO authenticated
  USING (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.write')
  )
  WITH CHECK (
    public.is_org_member(organization_id)
    AND public.has_org_permission(organization_id, 'vault.write')
  );

-- ----------------------------------------------------------------------------
-- 6. Tenant-Aware pgvector Similarity Search RPC (SECURITY INVOKER -> RLS Active)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.match_vault_document_chunks(
  p_organization_id uuid,
  p_workspace_id uuid,
  p_query_embedding text,
  p_match_count integer DEFAULT 8,
  p_match_threshold double precision DEFAULT 0.25,
  p_space_id uuid DEFAULT NULL,
  p_document_ids uuid[] DEFAULT NULL
)
RETURNS TABLE (
  chunk_id uuid,
  document_id uuid,
  version_id uuid,
  space_id uuid,
  document_title text,
  file_name text,
  chunk_index integer,
  page_or_section text,
  content text,
  similarity double precision
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, extensions
AS $$
DECLARE
  v_embedding extensions.vector(768);
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_match_count, 8), 25));
BEGIN
  IF NOT public.is_org_member(p_organization_id)
     OR NOT public.has_org_permission(p_organization_id, 'vault.read') THEN
    RAISE EXCEPTION 'Forbidden: insufficient vault.read permission for organization.'
      USING ERRCODE = '42501';
  END IF;

  v_embedding := p_query_embedding::extensions.vector(768);

  RETURN QUERY
  SELECT
    c.id AS chunk_id,
    c.document_id,
    c.version_id,
    c.space_id,
    d.title AS document_title,
    d.file_name,
    c.chunk_index,
    c.page_or_section,
    c.content,
    (1 - (c.embedding <=> v_embedding))::double precision AS similarity
  FROM public.vault_document_chunks c
  INNER JOIN public.vault_documents d ON d.id = c.document_id
  WHERE c.organization_id = p_organization_id
    AND c.workspace_id = p_workspace_id
    AND d.processing_status = 'indexed'
    AND c.embedding IS NOT NULL
    AND (p_space_id IS NULL OR c.space_id = p_space_id)
    AND (p_document_ids IS NULL OR c.document_id = ANY(p_document_ids))
    AND (1 - (c.embedding <=> v_embedding)) >= COALESCE(p_match_threshold, 0.25)
  ORDER BY c.embedding <=> v_embedding ASC
  LIMIT v_limit;
END;
$$;

GRANT EXECUTE ON FUNCTION public.match_vault_document_chunks(
  uuid, uuid, text, integer, double precision, uuid, uuid[]
) TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. Private Supabase Storage Bucket & Tenant-Scoped Storage RLS Policies
-- Storage path convention: {organization_id}/{workspace_id}/{document_id}/v{version}/{filename}
-- ----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'slate-vault-private',
  'slate-vault-private',
  false,
  15728640,
  ARRAY[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/csv',
    'text/plain',
    'text/markdown'
  ]
)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE POLICY slate_vault_storage_select ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'slate-vault-private'
    AND (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND public.is_org_member(((storage.foldername(name))[1])::uuid)
    AND public.has_org_permission(((storage.foldername(name))[1])::uuid, 'vault.read')
  );

CREATE POLICY slate_vault_storage_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'slate-vault-private'
    AND (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND public.is_org_member(((storage.foldername(name))[1])::uuid)
    AND public.has_org_permission(((storage.foldername(name))[1])::uuid, 'vault.write')
  );

CREATE POLICY slate_vault_storage_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'slate-vault-private'
    AND (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND public.is_org_member(((storage.foldername(name))[1])::uuid)
    AND public.has_org_permission(((storage.foldername(name))[1])::uuid, 'org.manage')
  );
