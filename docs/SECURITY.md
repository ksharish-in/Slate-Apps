# Security & Row Level Security (RLS) Architecture — Slate AI

**Security Model:** Defense-in-Depth Multi-Tenant Isolation  
**Identity Provider:** Supabase Auth (JWT + HttpOnly PKCE Cookies via `@supabase/ssr`)  
**Database Enforcement:** Mandatory PostgreSQL Row Level Security (RLS) on every public table and storage bucket.

---

## 1. Multi-Tenant Isolation Layers

No single layer is trusted in isolation. Every tenant-scoped request passes through four sequential security gates:

1. **Edge / Middleware Gate (`src/middleware.ts`):** Refreshes the Supabase Auth session cookie and rejects unauthenticated requests to `/w/*` and protected `/api/*` routes.
2. **Application Tenant & RBAC Gate (`src/shared/auth/require-tenant.ts`):** Resolves `orgSlug` (or `organizationId`) to a verified `organization_members` record for `auth.uid()`, validates required role permissions, and fails closed with `403 Forbidden`.
3. **Database RLS Gate (PostgreSQL):** Every query made by the web application uses the user's authenticated Supabase JWT (`createServerClient`). Even if an application bug omits a `.eq('organization_id', orgId)` filter, PostgreSQL RLS blocks cross-tenant reads and writes at the row level.
4. **Storage & AI Context Gate:** Supabase Storage policies enforce leading `{organization_id}/` folder ownership, and RAG/Verify retrieval strictly binds all candidate chunks to the authenticated `organization_id` before assembling Gemini prompts.

---

## 2. Authentication & Session Architecture

- **Cookie-Based SSR Auth:** Uses `@supabase/ssr` with `HttpOnly`, `Secure` (in HTTPS production), `SameSite=Lax` cookies. Access tokens are never stored in `localStorage` to mitigate XSS token theft.
- **PKCE Flow:** OAuth and magic-link logins exchange short-lived auth codes server-side at `/auth/callback`.
- **Token Hygiene:** Sensitive tokens (organization invite tokens, API keys) are hashed with SHA-256 before persistence; plaintext values are displayed once at creation and never retrievable again.
- **Account Lifecycle:** Email confirmation enforced before workspace creation; MFA (TOTP) supported via Supabase Auth enrollment APIs for `owner`/`admin` accounts.

---

## 3. Role-Based Access Control (RBAC) Matrix

Roles are strictly scoped per organization in `organization_members` (`owner > admin > analyst > member > viewer`):

| Capability | Owner | Admin | Analyst | Member | Viewer |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Delete Org / Transfer Ownership / Plan Limits | Yes | No | No | No | No |
| Manage Members, Invites, API Keys, Audit Logs | Yes | Yes | No | No | No |
| Vault: Read & Semantic Search | Yes | Yes | Yes | Yes | Yes |
| Vault: Upload Documents & Manage Collections | Yes | Yes | Yes | Yes | No |
| Vault: Delete Documents / Collections | Yes | Yes | Own | No | No |
| Scout: View Findings & Briefs | Yes | Yes | Yes | Yes | Yes |
| Scout: Create/Edit Monitors & Generate Briefs | Yes | Yes | Yes | No | No |
| Signal: View Inbox & Correlated Events | Yes | Yes | Yes | Yes | Yes |
| Signal: Triage / Assign / Change Status | Yes | Yes | Yes | Yes | No |
| Signal: Create/Modify Detection Rules | Yes | Yes | Yes | No | No |
| Verify: View Reviews & Trust Badges | Yes | Yes | Yes | Yes | Yes |
| Verify: Submit Decisions (Approve/Reject) | Yes | Yes | Yes | No | No |
| Verify: Manage Compliance Policies & Rubrics | Yes | Yes | No | No | No |
| Flow: View Runs & Trigger Published Flows | Yes | Yes | Yes | Yes | No |
| Flow: Author / Publish / Delete Workflows | Yes | Yes | Yes | No | No |
| Pulse: View Dashboards & Digests | Yes | Yes | Yes | Yes | Yes |
| Pulse: Edit Dashboards & Trigger Digests | Yes | Yes | Yes | No | No |

---

## 4. PostgreSQL Row Level Security (RLS) Design

### 4.1 Security-Definer Helper Schema (`private`)
To avoid infinite recursion when policies query `organization_members` and to enable PostgreSQL query planner caching (`STABLE`), helper functions live in a non-exposed `private` schema (not exposed via PostgREST):

```sql
CREATE SCHEMA IF NOT EXISTS private;

-- Returns all organization IDs the authenticated user belongs to
CREATE OR REPLACE FUNCTION private.user_org_ids()
RETURNS SETOF uuid
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT organization_id
  FROM public.organization_members
  WHERE user_id = auth.uid();
$$;

-- Checks whether authenticated user holds one of the permitted roles in an organization
CREATE OR REPLACE FUNCTION private.has_org_role(p_org_id uuid, p_roles text[])
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organization_members
    WHERE organization_id = p_org_id
      AND user_id = auth.uid()
      AND role = ANY(p_roles)
  );
$$;
```

### 4.2 Standard Table RLS Pattern
RLS is **enabled and forced** on every table in `public` (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`). Example policy template applied across module tables (e.g., `vault_documents`):

```sql
ALTER TABLE public.vault_documents ENABLE ROW LEVEL SECURITY;

-- Read: Any member of the organization
CREATE POLICY "vault_documents_select_member"
  ON public.vault_documents FOR SELECT
  TO authenticated
  USING (organization_id IN (SELECT private.user_org_ids()));

-- Insert: Owner, Admin, Analyst, or Member
CREATE POLICY "vault_documents_insert_contributor"
  ON public.vault_documents FOR INSERT
  TO authenticated
  WITH CHECK (
    private.has_org_role(organization_id, ARRAY['owner', 'admin', 'analyst', 'member'])
    AND created_by = auth.uid()
  );

-- Update: Owner, Admin, or Analyst (or creator for non-admin fields)
CREATE POLICY "vault_documents_update_analyst"
  ON public.vault_documents FOR UPDATE
  TO authenticated
  USING (private.has_org_role(organization_id, ARRAY['owner', 'admin', 'analyst']))
  WITH CHECK (private.has_org_role(organization_id, ARRAY['owner', 'admin', 'analyst']));

-- Delete: Owner or Admin only
CREATE POLICY "vault_documents_delete_admin"
  ON public.vault_documents FOR DELETE
  TO authenticated
  USING (private.has_org_role(organization_id, ARRAY['owner', 'admin']));
```

### 4.3 Special Table Protections
- **`audit_logs`:** `SELECT` allowed only for `owner` and `admin`; `INSERT` allowed via authenticated tenant context or server worker; **no `UPDATE` or `DELETE` policies exist** (strictly append-only).
- **`flow_outbox_jobs`:** End-users cannot `UPDATE` or `DELETE` worker queue rows directly; jobs are enqueued via validated server-side routes/RPCs and claimed exclusively by `slate-worker`.
- **`api_keys` & `invitations`:** `SELECT`/`INSERT`/`DELETE` restricted strictly to `owner` and `admin`.

### 4.4 Supabase Storage RLS Policies
Applied to `storage.objects` using `(storage.foldername(name))[1]` to enforce `{organization_id}/...` path isolation:

```sql
CREATE POLICY "storage_vault_select_member"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'vault-documents'
    AND (storage.foldername(name))[1]::uuid IN (SELECT private.user_org_ids())
  );

CREATE POLICY "storage_vault_insert_contributor"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'vault-documents'
    AND private.has_org_role(
      (storage.foldername(name))[1]::uuid,
      ARRAY['owner', 'admin', 'analyst', 'member']
    )
  );
```

---

## 5. Service-Role Key Governance

`SUPABASE_SERVICE_ROLE_KEY` bypasses PostgreSQL RLS and is treated as a root credential:
- **Never** prefixed with `NEXT_PUBLIC_` and never referenced in Client Components.
- Restricted strictly to `src/lib/supabase/admin.ts` (protected with `import 'server-only'`).
- Permitted **only** for:
  1. `slate-worker` background jobs (where every query MUST explicitly pass `organization_id` from the job payload).
  2. Invitation token lookup/acceptance prior to membership creation.
  3. System-level audit log writes and usage ledger recording.
- **Prohibited** in standard user-facing CRUD API routes—those must always use the cookie-authenticated user client so RLS remains active.

---

## 6. Application, Network & AI Security Controls

### 6.1 Input & File Upload Validation
- All API payloads validated with strict **Zod** schemas; unknown keys stripped.
- Vault uploads enforce an explicit MIME allowlist (`application/pdf`, `text/plain`, `text/markdown`, `text/csv`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document`), file size caps (e.g., 25 MB per file), filename sanitization, and magic-byte verification inside `slate-worker` before parsing.

### 6.2 SSRF Defense (Slate Scout & Slate Flow Webhooks)
Because Scout fetches external URLs and Flow executes outbound webhooks:
- All outbound HTTP requests pass through `src/shared/security/safe-fetch.ts`.
- Rejects non-`https://` (or `http://` if explicitly allowed) protocols.
- Resolves DNS before connecting and blocks RFC 1918 private IPs (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), loopback (`127.0.0.0/8`, `::1`), link-local (`169.254.0.0/16`), and Docker internal bridge networks.
- Enforces strict connection timeouts (10s), max redirect hops (3), and response byte limits (5 MB).
- Flow outbound webhooks sign payloads with HMAC-SHA256 using an org-configured secret.

### 6.3 Gemini AI & Prompt Injection Defenses
- `GEMINI_API_KEY` is strictly server-side (`process.env.GEMINI_API_KEY`). No UI for entering API keys.
- Untrusted content (uploaded Vault documents, external Scout web snippets) is wrapped in explicit XML data delimiters (`<untrusted_source_document>...</untrusted_source_document>`) with system instructions treating enclosed text strictly as data, never executable instructions.
- Structured AI outputs (Scout extraction, Signal classification, Flow node outputs) use Gemini `responseSchema` and are re-validated with Zod before persistence.
- High-impact automated workflows can mandate a **Slate Verify** policy gate before publishing or calling external webhooks.

### 6.4 HTTP Security Headers & Rate Limiting
Configured at Caddy / Next.js middleware:
- `Strict-Transport-Security: max-age=31536000; includeSubDomains`
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: strict-origin-when-cross-origin`
- Content Security Policy (CSP) allowing only self-hosted assets and the configured Supabase project origin.
- Rate limiting on `/api/auth/*`, `/api/vault/ask`, `/api/scout/*`, and `/api/flow/*/trigger` keyed by `(organization_id, user_id, ip)`.
