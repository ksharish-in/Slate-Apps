# Relational Database Model — Slate AI

**Engine:** Supabase PostgreSQL 15+  
**Extensions Required:** `pgcrypto`, `pg_trgm`, `vector` (`pgvector`)  
**Source of Truth:** Single Supabase database for all relational data, embeddings, audit logs, and background job queues.

---

## 1. Data Modeling Standards

1. **Primary Keys:** `uuid DEFAULT gen_random_uuid()` on all domain tables.
2. **Tenant Discriminator:** Every tenant-owned table includes `organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE` as a first-class column (never rely solely on indirect joins for RLS).
3. **Audit Columns:** All mutable tables include `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL DEFAULT now()` (maintained by trigger), and `created_by uuid REFERENCES auth.users(id)`.
4. **Soft vs. Hard Delete:** High-value entities (`vault_documents`, `scout_briefs`, `flow_workflows`) support `archived_at timestamptz` where audit trails must remain intact; tenant deletion cascades cleanly.
5. **Naming Conventions:** Snake_case tables prefixed by owning module (`vault_*`, `scout_*`, `signal_*`, `pulse_*`, `flow_*`, `verify_*`); core tables unprefixed (`organizations`, `profiles`, `organization_members`, `audit_logs`).

---

## 2. Entity Relationship Overview

```
auth.users (Supabase Auth)
   │ 1:1
   ▼
profiles ◄──┐
            │ N:M (via organization_members: role)
            ▼
      organizations (Tenant Root)
       ├── invitations
       ├── api_keys
       ├── audit_logs
       ├── ai_usage_ledger
       │
       ├── [VAULT]
       │    ├── vault_collections (self-referencing tree)
       │    ├── vault_documents (storage_path, ingestion_status)
       │    └── vault_chunks (content, embedding vector(768), fts tsvector)
       │
       ├── [SCOUT]
       │    ├── scout_monitors (query/urls, schedule_cron)
       │    ├── scout_findings (source_url, entities, relevance_score)
       │    └── scout_briefs (summary_md, vault_document_id?, verify_review_id?)
       │
       ├── [SIGNAL]
       │    ├── signal_rules (source_type, conditions_json, severity)
       │    ├── signals (severity, status, assignee_id, source_refs)
       │    └── signal_events (raw trigger payload -> signal_id)
       │
       ├── [VERIFY]
       │    ├── verify_policies (rubric_json, min_confidence)
       │    ├── verify_reviews (target_type, target_id, verdict, confidence)
       │    ├── verify_claims (claim_text, status, score)
       │    └── verify_citations (claim_id -> vault_chunk_id | scout_finding_id)
       │
       ├── [FLOW]
       │    ├── flow_workflows (trigger_type, status, active_version_id)
       │    ├── flow_versions (dag_definition_json)
       │    ├── flow_runs (trigger_payload, status, paused_for_verify_id?)
       │    ├── flow_step_runs (node_id, input_json, output_json, status)
       │    └── flow_outbox_jobs (durable worker queue: SKIP LOCKED)
       │
       └── [PULSE]
            ├── pulse_dashboards (layout_json)
            ├── pulse_widgets (dashboard_id, widget_type, query_config)
            ├── pulse_metric_snapshots (metric_key, bucket_ts, value_num)
            └── pulse_digests (period_start, period_end, content_md, verify_review_id?)
```

---

## 3. Core Multi-Tenant & Platform Tables

### 3.1 `public.profiles`
Mirrors essential user metadata from `auth.users` (populated via `auth.users` insert trigger).
- `id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE`
- `email text NOT NULL`
- `full_name text`
- `avatar_url text`
- `default_organization_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL`
- `created_at timestamptz NOT NULL DEFAULT now()`
- `updated_at timestamptz NOT NULL DEFAULT now()`

### 3.2 `public.organizations`
- `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
- `name text NOT NULL`
- `slug text NOT NULL UNIQUE` (lowercase URL-safe identifier used in `/w/[orgSlug]`)
- `plan_tier text NOT NULL DEFAULT 'starter'` (`starter`, `pro`, `enterprise`)
- `monthly_token_limit bigint NOT NULL DEFAULT 5000000`
- `storage_limit_bytes bigint NOT NULL DEFAULT 5368709120` (5 GB default)
- `settings jsonb NOT NULL DEFAULT '{}'::jsonb`
- `created_by uuid REFERENCES auth.users(id)`
- `created_at timestamptz NOT NULL DEFAULT now()`
- `updated_at timestamptz NOT NULL DEFAULT now()`

### 3.3 `public.organization_members`
- `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
- `organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE`
- `user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE`
- `role text NOT NULL CHECK (role IN ('owner', 'admin', 'analyst', 'member', 'viewer'))`
- `created_at timestamptz NOT NULL DEFAULT now()`
- `UNIQUE (organization_id, user_id)`

### 3.4 `public.invitations`
- `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
- `organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE`
- `email text NOT NULL`
- `role text NOT NULL CHECK (role IN ('admin', 'analyst', 'member', 'viewer'))`
- `token_hash text NOT NULL UNIQUE` (SHA-256 hash; raw token only sent once via invite link)
- `invited_by uuid NOT NULL REFERENCES auth.users(id)`
- `expires_at timestamptz NOT NULL`
- `accepted_at timestamptz`
- `created_at timestamptz NOT NULL DEFAULT now()`

### 3.5 `public.api_keys`
- `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
- `organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE`
- `name text NOT NULL`
- `key_prefix text NOT NULL` (first 10 chars for display)
- `key_hash text NOT NULL UNIQUE` (SHA-256 hash; raw key never stored)
- `scopes text[] NOT NULL DEFAULT '{}'`
- `last_used_at timestamptz`
- `revoked_at timestamptz`
- `created_by uuid NOT NULL REFERENCES auth.users(id)`
- `created_at timestamptz NOT NULL DEFAULT now()`

### 3.6 `public.audit_logs`
Append-only security and compliance log (no `UPDATE`/`DELETE` policies for regular users).
- `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
- `organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE`
- `actor_id uuid REFERENCES auth.users(id)` (null for system/worker actions)
- `actor_type text NOT NULL CHECK (actor_type IN ('user', 'api_key', 'worker', 'system'))`
- `module text NOT NULL` (`core`, `vault`, `scout`, `signal`, `pulse`, `flow`, `verify`)
- `action text NOT NULL` (e.g., `vault.document.uploaded`, `verify.review.approved`, `member.role.updated`)
- `target_type text NOT NULL`
- `target_id uuid`
- `metadata jsonb NOT NULL DEFAULT '{}'::jsonb`
- `ip_address inet`
- `created_at timestamptz NOT NULL DEFAULT now()`

### 3.7 `public.ai_usage_ledger`
Tracks per-organization Gemini token and embedding consumption for cost control and Pulse analytics.
- `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
- `organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE`
- `user_id uuid REFERENCES auth.users(id)`
- `module text NOT NULL`
- `model text NOT NULL`
- `operation text NOT NULL` (`generate`, `stream`, `embed`, `decision`)
- `prompt_tokens integer NOT NULL DEFAULT 0`
- `output_tokens integer NOT NULL DEFAULT 0`
- `latency_ms integer`
- `status text NOT NULL CHECK (status IN ('success', 'error', 'rate_limited'))`
- `created_at timestamptz NOT NULL DEFAULT now()`

---

## 4. Module Tables

### 4.1 Slate Vault
- **`vault_collections`**: `id`, `organization_id`, `parent_id (self FK)`, `name`, `description`, `created_by`, `created_at`, `updated_at`.
- **`vault_documents`**:
  - `id uuid PK`, `organization_id uuid NOT NULL`, `collection_id uuid REFERENCES vault_collections(id) ON DELETE SET NULL`
  - `title text NOT NULL`, `source_type text NOT NULL CHECK (source_type IN ('upload', 'scout_brief', 'web_clip', 'flow_output'))`
  - `source_ref_id uuid` (optional link back to `scout_briefs.id` or `flow_runs.id`)
  - `storage_bucket text`, `storage_path text`, `mime_type text`, `file_size_bytes bigint`, `content_sha256 text`
  - `ingestion_status text NOT NULL DEFAULT 'pending' CHECK (ingestion_status IN ('pending', 'processing', 'indexed', 'failed'))`
  - `ingestion_error text`, `chunk_count integer NOT NULL DEFAULT 0`, `tags text[] NOT NULL DEFAULT '{}'`
  - `metadata jsonb NOT NULL DEFAULT '{}'::jsonb`, `archived_at timestamptz`, `created_by`, `created_at`, `updated_at`.
- **`vault_chunks`**:
  - `id uuid PK`, `organization_id uuid NOT NULL`, `document_id uuid NOT NULL REFERENCES vault_documents(id) ON DELETE CASCADE`
  - `chunk_index integer NOT NULL`, `content text NOT NULL`, `token_count integer NOT NULL`
  - `embedding vector(768)` (generated via `gemini-embedding-2` with `outputDimensionality: 768` for optimal HNSW speed/memory balance)
  - `embedding_model text NOT NULL DEFAULT 'gemini-embedding-2'`
  - `fts tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED`
  - `metadata jsonb NOT NULL DEFAULT '{}'::jsonb` (page number, heading path, char offsets)
  - `created_at timestamptz NOT NULL DEFAULT now()`
  - `UNIQUE (document_id, chunk_index)`

### 4.2 Slate Scout
- **`scout_monitors`**:
  - `id uuid PK`, `organization_id uuid NOT NULL`, `name text NOT NULL`, `description text`
  - `query_config jsonb NOT NULL` (keywords, domains, seed URLs, entity focus)
  - `schedule_cron text` (nullable = manual only), `status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'archived'))`
  - `last_run_at timestamptz`, `next_run_at timestamptz`, `created_by`, `created_at`, `updated_at`.
- **`scout_findings`**:
  - `id uuid PK`, `organization_id uuid NOT NULL`, `monitor_id uuid REFERENCES scout_monitors(id) ON DELETE SET NULL`
  - `title text NOT NULL`, `summary text NOT NULL`, `source_url text`, `source_domain text`, `published_at timestamptz`
  - `relevance_score numeric(4,3) CHECK (relevance_score BETWEEN 0 AND 1)`
  - `entities jsonb NOT NULL DEFAULT '[]'::jsonb`, `raw_excerpt text`, `content_hash text`
  - `created_at timestamptz NOT NULL DEFAULT now()`.
- **`scout_briefs`**:
  - `id uuid PK`, `organization_id uuid NOT NULL`, `title text NOT NULL`, `content_md text NOT NULL`
  - `finding_ids uuid[] NOT NULL DEFAULT '{}'`
  - `vault_document_id uuid REFERENCES vault_documents(id) ON DELETE SET NULL`
  - `verify_review_id uuid` (soft reference to `verify_reviews.id`)
  - `status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived'))`
  - `created_by`, `created_at`, `updated_at`.

### 4.3 Slate Signal
- **`signal_rules`**:
  - `id uuid PK`, `organization_id uuid NOT NULL`, `name text NOT NULL`, `description text`
  - `source_module text NOT NULL CHECK (source_module IN ('vault', 'scout', 'verify', 'flow', 'all'))`
  - `condition_json jsonb NOT NULL` (keyword, semantic threshold, entity match, or metric rule)
  - `default_severity text NOT NULL CHECK (default_severity IN ('critical', 'high', 'medium', 'low'))`
  - `is_enabled boolean NOT NULL DEFAULT true`, `created_by`, `created_at`, `updated_at`.
- **`signals`**:
  - `id uuid PK`, `organization_id uuid NOT NULL`, `rule_id uuid REFERENCES signal_rules(id) ON DELETE SET NULL`
  - `title text NOT NULL`, `summary text NOT NULL`
  - `severity text NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low'))`
  - `status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'investigating', 'mitigated', 'dismissed'))`
  - `confidence_score numeric(4,3)`, `assignee_id uuid REFERENCES auth.users(id) ON DELETE SET NULL`
  - `source_refs jsonb NOT NULL DEFAULT '[]'::jsonb` (array of `{module, entity_id, label}`)
  - `resolved_at timestamptz`, `created_at`, `updated_at`.
- **`signal_events`**:
  - `id uuid PK`, `organization_id uuid NOT NULL`, `signal_id uuid NOT NULL REFERENCES signals(id) ON DELETE CASCADE`
  - `event_type text NOT NULL` (`detected`, `correlated`, `status_changed`, `assigned`, `comment`)
  - `actor_id uuid REFERENCES auth.users(id)`, `payload jsonb NOT NULL DEFAULT '{}'::jsonb`, `created_at`.

### 4.4 Slate Verify
- **`verify_policies`**:
  - `id uuid PK`, `organization_id uuid NOT NULL`, `name text NOT NULL`, `description text`
  - `rubric_json jsonb NOT NULL` (criteria, citation requirement, auto-approve threshold)
  - `min_confidence numeric(4,3) NOT NULL DEFAULT 0.800`
  - `require_human_approval boolean NOT NULL DEFAULT false`, `is_active boolean NOT NULL DEFAULT true`
  - `created_by`, `created_at`, `updated_at`.
- **`verify_reviews`**:
  - `id uuid PK`, `organization_id uuid NOT NULL`, `policy_id uuid REFERENCES verify_policies(id) ON DELETE SET NULL`
  - `target_module text NOT NULL CHECK (target_module IN ('vault', 'scout', 'signal', 'pulse', 'flow', 'manual'))`
  - `target_id uuid`, `source_text text NOT NULL`
  - `status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_review', 'approved', 'flagged', 'rejected'))`
  - `overall_confidence numeric(4,3)`, `reviewer_id uuid REFERENCES auth.users(id)`, `decision_notes text`, `decided_at timestamptz`
  - `created_by`, `created_at`, `updated_at`.
- **`verify_claims`**:
  - `id uuid PK`, `organization_id uuid NOT NULL`, `review_id uuid NOT NULL REFERENCES verify_reviews(id) ON DELETE CASCADE`
  - `claim_index integer NOT NULL`, `claim_text text NOT NULL`
  - `verdict text NOT NULL CHECK (verdict IN ('supported', 'partially_supported', 'unsupported', 'contradicted', 'needs_review'))`
  - `confidence numeric(4,3)`, `rationale text`, `created_at`.
- **`verify_citations`**:
  - `id uuid PK`, `organization_id uuid NOT NULL`, `claim_id uuid NOT NULL REFERENCES verify_claims(id) ON DELETE CASCADE`
  - `source_type text NOT NULL CHECK (source_type IN ('vault_chunk', 'scout_finding', 'external_url'))`
  - `vault_chunk_id uuid REFERENCES vault_chunks(id) ON DELETE SET NULL`
  - `scout_finding_id uuid REFERENCES scout_findings(id) ON DELETE SET NULL`
  - `external_url text`, `excerpt text NOT NULL`, `similarity_score numeric(4,3)`, `created_at`.

### 4.5 Slate Flow
- **`flow_workflows`**:
  - `id uuid PK`, `organization_id uuid NOT NULL`, `name text NOT NULL`, `description text`
  - `trigger_type text NOT NULL CHECK (trigger_type IN ('manual', 'schedule', 'vault_indexed', 'scout_finding', 'signal_created', 'webhook'))`
  - `trigger_config jsonb NOT NULL DEFAULT '{}'::jsonb`
  - `status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'archived'))`
  - `active_version_id uuid`, `created_by`, `created_at`, `updated_at`.
- **`flow_versions`**:
  - `id uuid PK`, `organization_id uuid NOT NULL`, `workflow_id uuid NOT NULL REFERENCES flow_workflows(id) ON DELETE CASCADE`
  - `version_number integer NOT NULL`, `definition_json jsonb NOT NULL` (typed nodes & edges), `created_by`, `created_at`
  - `UNIQUE (workflow_id, version_number)`.
- **`flow_runs`**:
  - `id uuid PK`, `organization_id uuid NOT NULL`, `workflow_id uuid NOT NULL REFERENCES flow_workflows(id) ON DELETE CASCADE`
  - `version_id uuid NOT NULL REFERENCES flow_versions(id)`
  - `status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'waiting_verify', 'completed', 'failed', 'cancelled'))`
  - `trigger_payload jsonb NOT NULL DEFAULT '{}'::jsonb`, `output_summary jsonb`, `error_message text`
  - `waiting_verify_review_id uuid REFERENCES verify_reviews(id) ON DELETE SET NULL`
  - `started_at timestamptz`, `completed_at timestamptz`, `created_by`, `created_at`.
- **`flow_step_runs`**:
  - `id uuid PK`, `organization_id uuid NOT NULL`, `run_id uuid NOT NULL REFERENCES flow_runs(id) ON DELETE CASCADE`
  - `node_id text NOT NULL`, `node_type text NOT NULL`
  - `status text NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed', 'skipped'))`
  - `input_json jsonb`, `output_json jsonb`, `error_message text`, `attempt integer NOT NULL DEFAULT 1`
  - `started_at timestamptz`, `completed_at timestamptz`.
- **`flow_outbox_jobs`** (Durable Unified Worker Queue):
  - `id uuid PK`, `organization_id uuid NOT NULL`
  - `job_type text NOT NULL` (`vault.ingest`, `scout.monitor_run`, `signal.evaluate`, `flow.execute_run`, `verify.auto_audit`, `pulse.generate_digest`)
  - `payload jsonb NOT NULL`, `idempotency_key text UNIQUE`
  - `status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'locked', 'completed', 'dead_letter'))`
  - `attempts integer NOT NULL DEFAULT 0`, `max_attempts integer NOT NULL DEFAULT 3`
  - `run_at timestamptz NOT NULL DEFAULT now()`, `locked_at timestamptz`, `locked_by text`, `last_error text`
  - `created_at timestamptz NOT NULL DEFAULT now()`.

### 4.6 Slate Pulse
- **`pulse_dashboards`**: `id`, `organization_id`, `name`, `description`, `is_default boolean`, `layout_json jsonb`, `created_by`, `created_at`, `updated_at`.
- **`pulse_widgets`**: `id`, `organization_id`, `dashboard_id REFERENCES pulse_dashboards(id) ON DELETE CASCADE`, `widget_type`, `title`, `config_json`, `position_json`, `created_at`, `updated_at`.
- **`pulse_metric_snapshots`**: `id`, `organization_id`, `metric_key text NOT NULL`, `bucket_date date NOT NULL`, `dimensions jsonb NOT NULL DEFAULT '{}'::jsonb`, `value_num numeric NOT NULL`, `created_at`, `UNIQUE (organization_id, metric_key, bucket_date, dimensions)`.
- **`pulse_digests`**: `id`, `organization_id`, `title`, `cadence CHECK (cadence IN ('daily', 'weekly', 'ad_hoc'))`, `period_start timestamptz`, `period_end timestamptz`, `content_md text NOT NULL`, `metrics_snapshot jsonb`, `verify_review_id uuid REFERENCES verify_reviews(id) ON DELETE SET NULL`, `created_by`, `created_at`.

---

## 5. Indexing & Vector Search Strategy

```sql
-- 1. Multi-tenant composite B-tree indexes on all high-traffic tables
CREATE INDEX idx_vault_docs_org_status ON vault_documents (organization_id, ingestion_status, created_at DESC);
CREATE INDEX idx_scout_findings_org_created ON scout_findings (organization_id, created_at DESC);
CREATE INDEX idx_signals_org_status_sev ON signals (organization_id, status, severity, created_at DESC);
CREATE INDEX idx_verify_reviews_org_status ON verify_reviews (organization_id, status, created_at DESC);
CREATE INDEX idx_flow_runs_org_created ON flow_runs (organization_id, created_at DESC);
CREATE INDEX idx_audit_logs_org_created ON audit_logs (organization_id, created_at DESC);

-- 2. pgvector HNSW index for fast approximate nearest-neighbor cosine search
CREATE INDEX idx_vault_chunks_embedding_hnsw
  ON vault_chunks USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

-- 3. PostgreSQL Full-Text Search (GIN) for hybrid search
CREATE INDEX idx_vault_chunks_fts ON vault_chunks USING gin (fts);
CREATE INDEX idx_vault_chunks_org_doc ON vault_chunks (organization_id, document_id);

-- 4. Partial index for zero-bloat SKIP LOCKED worker polling
CREATE INDEX idx_outbox_pending_jobs
  ON flow_outbox_jobs (run_at ASC)
  WHERE status = 'pending';
```

### Hybrid Search RPC (`match_vault_chunks`)
Combines Reciprocal Rank Fusion (RRF) of `pgvector` cosine distance and `ts_rank_cd(fts, websearch_to_tsquery(...))` inside a `SECURITY INVOKER` SQL function filtered explicitly by `organization_id = p_organization_id` (plus optional `collection_id` and `tags`), guaranteeing both RLS enforcement and high retrieval accuracy.

---

## 6. Supabase Storage Architecture

| Bucket Name | Visibility | Path Convention | Purpose |
| :--- | :--- | :--- | :--- |
| `vault-documents` | **Private** | `{organization_id}/documents/{document_id}/{sanitized_filename}` | Uploaded PDFs, DOCX, CSV, Markdown files. |
| `org-exports` | **Private** | `{organization_id}/exports/{module}/{export_id}.{ext}` | Generated Pulse digest PDFs/CSVs and Verify audit bundles. |
| `org-assets` | **Private** | `{organization_id}/branding/{filename}` | Organization logos and workspace avatars (served via signed URLs). |

---

## 7. Migration & Type Generation Workflow

1. All schema changes are authored as timestamped SQL files under `supabase/migrations/` (never hand-edited directly in the Supabase dashboard in production).
2. Local testing runs via Supabase CLI (`supabase db reset` / `supabase db push`).
3. TypeScript types are regenerated after every migration (`supabase gen types typescript --project-id $SUPABASE_PROJECT_ID > src/shared/types/supabase.types.ts`) and committed to Git so compile-time type checks catch schema drift immediately.
