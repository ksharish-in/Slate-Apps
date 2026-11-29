# Implementation Roadmap & Milestones — Slate AI

**Strategy:** Incremental vertical delivery built on a rock-solid multi-tenant foundation. Each milestone produces a working, verifiable, secure increment with passing typechecks, RLS verification, and production build readiness.

---

## Milestone Overview

| Milestone | Focus | Key Modules / Systems |
| :---: | :--- | :--- |
| **M0** | Engineering Foundation & Stack Alignment | Next.js App Router, Tailwind v4, shadcn/ui, Supabase SDK, `@google/genai` upgrade, Docker baseline |
| **M1** | Core Platform, Multi-Tenancy & Unified Shell | Supabase Auth, Org/Member Schema + RLS, Workspace Shell, RBAC, Audit Logs, Healthcheck |
| **M2** | Slate Vault (Knowledge & Semantic Memory) | Supabase Storage uploads, Worker ingestion/chunking, `gemini-embedding-2` + `pgvector`, Hybrid Search & RAG Q&A |
| **M3** | Slate Scout (External Discovery & Research) | Monitors, Gemini Search/URL extraction, Findings feed, Structured Briefs, Save-to-Vault promotion |
| **M4** | Slate Signal (Detection & Alerting) | Signal rules, Event correlation, Real-time Signal Inbox (Supabase Realtime), Triage workflow |
| **M5** | Slate Verify (Trust, Citations & Governance) | Claim extraction, Citation matching, Verification policies (`gemini-decision-1`), HITL review queue |
| **M6** | Slate Flow (Workflow Automation) | Workflow builder, Durable `flow_outbox_jobs` runner, Cross-module action nodes, Verify pause/resume, Webhooks |
| **M7** | Slate Pulse & Production VPS Launch | Executive dashboards, Scheduled Gemini digests, Usage telemetry, Security audit, Hostinger VPS go-live |

---

## Detailed Milestone Breakdown

### Milestone 0: Engineering Foundation & Stack Alignment
**Objective:** Align the existing Vite starter repository with the finalized Next.js modular monolith stack and establish developer tooling.
- **Deliverables:**
  - Migrate project scaffold from Vite SPA to **Next.js App Router** (`output: 'standalone'`, port `3000`).
  - Configure **Tailwind CSS v4** + initialize **shadcn/ui** component library (`src/shared/ui/`).
  - Upgrade `@google/genai` from `2.4.0` to `@latest`; install `@supabase/supabase-js`, `@supabase/ssr`, `zod`, `server-only`.
  - Create Zod-validated `src/lib/env.ts`, Supabase client factories (`client.ts`, `server.ts`, `middleware.ts`, `admin.ts`), and `src/shared/ai/gateway.ts`.
  - Add `/api/health`, baseline `docker/Dockerfile.web`, `docker/Dockerfile.worker`, `docker-compose.yml`, and `.github/workflows/ci.yml`.
- **Exit Criteria:** `npm run lint`, `tsc --noEmit`, and `npm run build` pass cleanly; `/api/health` responds `200 OK`.

### Milestone 1: Core Multi-Tenant Platform, Auth & Unified Shell
**Objective:** Establish Supabase Auth, multi-tenant organization isolation with RLS, and the unified Slate AI navigation shell.
- **Deliverables:**
  - SQL Migration `0001_core_multi_tenancy.sql`: `profiles`, `organizations`, `organization_members`, `invitations`, `api_keys`, `audit_logs`, `ai_usage_ledger`, `private.user_org_ids()`, `private.has_org_role()`, and strict RLS policies.
  - Auth pages (`/login`, `/signup`, `/auth/callback`, `/onboarding`, `/invite/[token]`).
  - Unified Workspace Shell (`/w/[orgSlug]/layout.tsx`): persistent left rail for all 6 modules, Workspace Switcher, Global Command Bar shell, user menu.
  - Organization Settings (`/w/[orgSlug]/settings`): team invitations, RBAC role management, Audit Log viewer.
- **Exit Criteria:** Two test users in separate organizations cannot read or write each other's data via UI or direct Supabase queries; all 6 module routes resolve cleanly inside the shell.

### Milestone 2: Slate Vault (Knowledge Foundation)
**Objective:** Build the authoritative multi-tenant document repository and semantic retrieval engine that powers the rest of the platform.
- **Deliverables:**
  - SQL Migration `0002_slate_vault.sql`: `vault_collections`, `vault_documents`, `vault_chunks` (`pgvector` HNSW + `tsvector` GIN), `match_vault_chunks` hybrid search RPC, and `vault-documents` Storage bucket RLS.
  - Signed URL upload flow (`/api/vault/upload-url`) with MIME/size validation.
  - `slate-worker` bootstrap (`flow_outbox_jobs` poller) + `vault.ingest` handler (PDF/DOCX/MD/TXT parsing, chunking, `gemini-embedding-2` batch embedding).
  - Vault UI: Collection tree, Document library with live ingestion status, Hybrid Search console, and streaming RAG Q&A (`/api/vault/ask`) with inline chunk citations.
- **Exit Criteria:** Uploading a PDF indexes chunks into `pgvector`, hybrid search returns tenant-scoped matches in < 400ms, and RAG answers cite exact document chunks.

### Milestone 3: Slate Scout (Discovery & Intelligence Gathering)
**Objective:** Enable automated and on-demand external research, entity extraction, and brief authoring.
- **Deliverables:**
  - SQL Migration `0003_slate_scout.sql`: `scout_monitors`, `scout_findings`, `scout_briefs` + RLS.
  - Hardened SSRF-safe outbound fetch utility (`src/shared/security/safe-fetch.ts`).
  - `scout.monitor_run` worker handler using Gemini Search grounding & structured JSON extraction (`responseSchema`).
  - Scout UI: Monitor CRUD, Findings feed with relevance scores/entities, Brief generator, and one-click "Promote to Vault" workflow.
- **Exit Criteria:** A monitor produces structured findings with verified URLs, generates a brief, and promotes that brief into Slate Vault where it becomes semantically searchable.

### Milestone 4: Slate Signal (Detection & Real-Time Alerting)
**Objective:** Surface timely risks, anomalies, and priority shifts across Vault and Scout data.
- **Deliverables:**
  - SQL Migration `0004_slate_signal.sql`: `signal_rules`, `signals`, `signal_events` + RLS + Supabase Realtime publication on `signals`.
  - `signal.evaluate` worker handler triggered automatically on new Scout findings and indexed Vault documents.
  - Signal UI: Real-time triage inbox with severity/status filters, Signal incident detail view showing correlated sources, assignment & audit trail, and Rule Builder.
- **Exit Criteria:** Matching Scout findings or Vault uploads automatically generate a prioritized Signal visible in real time without page refresh.

### Milestone 5: Slate Verify (Trust, Claim Auditing & Governance)
**Objective:** Introduce evidence-backed verification, calibrated policy scoring, and human-in-the-loop approval gates.
- **Deliverables:**
  - SQL Migration `0005_slate_verify.sql`: `verify_policies`, `verify_reviews`, `verify_claims`, `verify_citations` + RLS.
  - Verification engine: extracts atomic claims, retrieves supporting/contradicting chunks from Vault & Scout, and evaluates rubric compliance via `gemini-decision-1` / `gemini-4-neon`.
  - Verify UI: Review queue, side-by-side Claim vs. Citation Workbench, human approve/flag/reject actions with audit logging, Policy Manager, and verification trust badges surfaced in Scout & Vault.
- **Exit Criteria:** Any Scout brief or submitted text can be audited into claims with linked Vault/Scout citations and moved through a full human review lifecycle.

### Milestone 6: Slate Flow (Multi-Module Workflow Automation)
**Objective:** Connect all modules into repeatable, durable automated pipelines with optional Verify approval gates.
- **Deliverables:**
  - SQL Migration `0006_slate_flow.sql`: `flow_workflows`, `flow_versions`, `flow_runs`, `flow_step_runs` + RLS.
  - Durable DAG step runner in `slate-worker` supporting triggers (`manual`, `schedule`, `vault_indexed`, `scout_finding`, `signal_created`) and nodes (`vault_search`, `gemini_analyze`, `verify_gate`, `create_signal`, `save_to_vault`, `signed_webhook`).
  - Pause/resume coordination between `flow_runs` (`waiting_verify`) and `verify_reviews`.
  - Flow UI: Structured Workflow Builder, version management, and real-time Run/Step Inspector.
- **Exit Criteria:** An end-to-end automated pipeline (e.g., Scout Finding -> Gemini Analysis -> Verify Gate -> Human Approval -> Archive to Vault + Webhook) executes reliably with full step telemetry.

### Milestone 7: Slate Pulse & Production VPS Deployment
**Objective:** Deliver executive visibility and harden the full platform for Hostinger VPS production launch.
- **Deliverables:**
  - SQL Migration `0007_slate_pulse.sql`: `pulse_dashboards`, `pulse_widgets`, `pulse_metric_snapshots`, `pulse_digests` + RLS.
  - `pulse.generate_digest` scheduled worker job synthesizing verified cross-module executive briefings.
  - Pulse UI: Executive overview dashboard, customizable KPI widgets, Digest archive, and AI usage/quota view (`/settings/usage`).
  - Production readiness: Cross-tenant RLS penetration tests, load testing on `slate-worker`, Caddy TLS setup on Hostinger VPS, GitHub Actions CD workflow verification, and rollback drill.
- **Exit Criteria:** Slate AI runs cleanly on Hostinger VPS via Docker Compose with HTTPS, automated migrations, healthchecks, and verified multi-tenant isolation.

---

## Definition of Done (Every Milestone)

1. All database changes delivered via versioned SQL migrations in `supabase/migrations/` with updated generated TypeScript types.
2. Every new table has RLS enabled, explicit role-scoped policies, and tenant-isolation verification.
3. Zero secrets or `@google/genai` imports present in client bundles.
4. `npm run lint`, `tsc --noEmit`, and `npm run build` pass with zero errors.
5. Audit logging and `ai_usage_ledger` metering wired for all mutating and AI operations.
