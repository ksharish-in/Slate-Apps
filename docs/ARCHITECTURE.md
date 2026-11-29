# Technical Architecture — Slate AI

**Architecture Style:** Modular Monolith (Single deployable Next.js application + companion Node.js worker sharing one TypeScript codebase)  
**Primary Stack:** Next.js (App Router), React 19, TypeScript, Tailwind CSS v4, shadcn/ui, Supabase (Postgres + Auth + Storage + pgvector), Google Gemini API (`@google/genai`), Docker Compose on Hostinger VPS.

---

## 1. Current Repository Inspection & Gap Analysis

An inspection of the existing workspace files was completed prior to defining the architecture.

### 1.1 Existing Workspace Inventory
| File / Area | Current State |
| :--- | :--- |
| **Framework** | **Vite 8.3.0** SPA (`vite.config.ts`) + React 19.0.1 (`src/main.tsx`, `src/App.tsx`). |
| **UI Entry** | `src/App.tsx` renders an empty `<div></div>`; no routes, layouts, or components exist yet. |
| **Styling** | Tailwind CSS v4 (`@tailwindcss/vite`, `@import "tailwindcss";` in `src/index.css`). No `shadcn/ui` installed yet. |
| **Backend** | `express` (`^4.21.2`) and `tsx` (`^4.21.0`) are installed in `package.json`, but no `server.ts` exists. Dev script runs `vite --port=3000 --host=0.0.0.0`. |
| **AI SDK** | `@google/genai` `^2.4.0` installed (requires upgrade to `>= 2.29.1` / `@latest` for Gemini 4 models, embeddings, and Decisions API). |
| **Database / Auth** | None installed (`@supabase/supabase-js` and `@supabase/ssr` are not yet present). |
| **Other Packages** | `lucide-react` (`^0.546.0`), `motion` (`^12.23.24`), `dotenv` (`^17.2.3`), `typescript` (`^7.0.2`). |
| **Deployment** | No `Dockerfile`, `docker-compose.yml`, or GitHub Actions workflows exist yet. |

### 1.2 Architectural Delta (Critical Alignment Required in Milestone 0)
The current repository is a **Vite + React** starter template, whereas the finalized target stack specifies **Next.js (App Router) + shadcn/ui + Supabase + Docker Compose**.
- **Action Plan:** In Milestone 0 (once approved), we will transition the workspace cleanly to **Next.js App Router** (with `output: 'standalone'` for Docker deployment on Hostinger VPS), configure `shadcn/ui` on Tailwind CSS v4, upgrade `@google/genai` to `@latest`, and install `@supabase/supabase-js`, `@supabase/ssr`, and `zod`.
- **Constraint Check:** Any preview environment requiring port `3000` will continue to be served directly via `next dev -p 3000 -H 0.0.0.0` / `next start -p 3000 -H 0.0.0.0`.

---

## 2. High-Level System Architecture

```
                         ┌──────────────────────────────────────────┐
                         │         Hostinger VPS (Ubuntu)           │
                         │                                          │
  Internet (HTTPS/443) ──┼──► [Caddy Reverse Proxy / Auto-TLS]      │
                         │                │                         │
                         │                ▼                         │
                         │    ┌───────────────────────────────┐     │
                         │    │  slate-web (Next.js App)      │     │
                         │    │  - App Router (RSC + Client)  │     │
                         │    │  - Route Handlers (/api/*)    │     │
                         │    │  - Auth Middleware            │     │
                         │    │  - 6 Domain Modules           │     │
                         │    └───────┬───────────────┬───────┘     │
                         │            │               │             │
                         │            │  Job Enqueue  │             │
                         │            │  (Postgres)   │             │
                         │            ▼               │             │
                         │    ┌───────────────────────────────┐     │
                         │    │  slate-worker (Node/TS)       │     │
                         │    │  - Vault Chunking & Embed     │     │
                         │    │  - Scout Scheduled Polling    │     │
                         │    │  - Signal Rule Evaluator      │     │
                         │    │  - Flow DAG Step Runner       │     │
                         │    │  - Pulse Digest Scheduler     │     │
                         │    └───────┬───────────────┬───────┘     │
                         └────────────┼───────────────┼─────────────┘
                                      │               │
                 ┌────────────────────┘               └────────────────────┐
                 ▼                                                         ▼
┌─────────────────────────────────────────┐       ┌─────────────────────────────────┐
│     Supabase (Single Source of Truth)   │       │        Google Gemini API        │
│  - PostgreSQL 15+ (Relational + RLS)    │       │  - gemini-4-hydrogen (Fast/RAG) │
│  - pgvector (HNSW Semantic Index)       │       │  - gemini-4-neon (Synthesis)    │
│  - Supabase Auth (JWT + Sessions)       │       │  - gemini-embedding-2 (Vectors) │
│  - Supabase Storage (Tenant Files)      │       │  - gemini-decision-1 (Verify)   │
│  - Supabase Realtime (Signal/Run Live)  │       │  - Server-side SDK only         │
└─────────────────────────────────────────┘       └─────────────────────────────────┘
```

### Why a Modular Monolith?
1. **Single Codebase & Type Safety:** Shared TypeScript domain contracts, Zod schemas, and generated Supabase database types across all 6 modules and the background worker.
2. **Transactional Integrity:** Cross-module writes (e.g., promoting a Scout Brief to Vault and emitting a Signal) can execute atomically against one Supabase Postgres database.
3. **Operational Simplicity on Hostinger VPS:** Only two application containers (`slate-web` and `slate-worker`) plus `caddy`, eliminating microservice network overhead, distributed tracing complexity, and service mesh maintenance.
4. **Clean Future Extraction:** Strict module boundaries allow any high-load module (e.g., Scout crawlers or Flow runner) to be scaled independently later without rewriting domain logic.

---

## 3. Application Route Map

All workspace routes live under an organization-scoped segment (`/w/[orgSlug]/...`) so deep links are tenant-explicit, bookmarkable, and immune to cross-tab workspace confusion.

### 3.1 Public & Authentication Routes
| Route | Rendering | Purpose |
| :--- | :--- | :--- |
| `/` | Server | Redirects authenticated users to `/w/[defaultOrgSlug]/pulse`, or renders Slate AI product entry/sign-in gateway. |
| `/login` | Client/Server | Email/password, magic link, and OAuth authentication via Supabase Auth. |
| `/signup` | Client/Server | Account registration with email verification. |
| `/auth/callback` | Route Handler | PKCE code exchange for Supabase Auth callbacks and email confirmations. |
| `/invite/[token]` | Server/Client | Organization invitation acceptance flow. |
| `/onboarding` | Server/Client | Create first organization workspace if user has zero memberships. |

### 3.2 Unified Workspace Routes (`/w/[orgSlug]/...`)
| Module | Route | Purpose |
| :--- | :--- | :--- |
| **Shell** | `/w/[orgSlug]` | Redirects to `/w/[orgSlug]/pulse` (default executive home). |
| **Pulse** | `/w/[orgSlug]/pulse` | Executive intelligence overview, live KPI widgets, module health. |
| | `/w/[orgSlug]/pulse/digests` | Scheduled executive briefings & digest archive. |
| | `/w/[orgSlug]/pulse/dashboards/[dashboardId]` | Custom dashboard viewer & widget layout editor. |
| **Vault** | `/w/[orgSlug]/vault` | Document repository, collections tree, upload dropzone, filters. |
| | `/w/[orgSlug]/vault/search` | Hybrid semantic + keyword search and grounded RAG Q&A console. |
| | `/w/[orgSlug]/vault/documents/[documentId]` | Document detail, preview, extracted chunks, embedding status, citations. |
| **Scout** | `/w/[orgSlug]/scout` | Active intelligence monitors, recent findings feed, relevance filters. |
| | `/w/[orgSlug]/scout/monitors/[monitorId]` | Monitor configuration, run logs, extracted entities/findings. |
| | `/w/[orgSlug]/scout/briefs` | Synthesized intelligence briefs library. |
| | `/w/[orgSlug]/scout/briefs/[briefId]` | Brief viewer with source citations, Verify status, and "Save to Vault" action. |
| **Signal** | `/w/[orgSlug]/signal` | Real-time Signal triage inbox (severity, status, assignee, correlation). |
| | `/w/[orgSlug]/signal/incidents/[signalId]` | Signal detail, correlated Vault/Scout evidence, timeline, linked Flow runs. |
| | `/w/[orgSlug]/signal/rules` | Signal detection rules builder & threshold configuration. |
| **Flow** | `/w/[orgSlug]/flow` | Workflow library (active, draft, scheduled) and recent execution health. |
| | `/w/[orgSlug]/flow/builder/[workflowId]` | Structured step/DAG workflow editor, trigger & node inspector. |
| | `/w/[orgSlug]/flow/runs` | Cross-workflow execution log with status/latency/token telemetry. |
| | `/w/[orgSlug]/flow/runs/[runId]` | Step-by-step run inspector (inputs, outputs, retries, Verify pauses). |
| **Verify** | `/w/[orgSlug]/verify` | Human-in-the-loop verification queue & trust score overview. |
| | `/w/[orgSlug]/verify/reviews/[reviewId]` | Claim-by-claim audit workbench comparing statements against Vault/Scout citations. |
| | `/w/[orgSlug]/verify/policies` | Verification rubrics, citation requirements, and auto-gate thresholds. |
| **Settings** | `/w/[orgSlug]/settings` | Organization profile, members & RBAC roles, invitations. |
| | `/w/[orgSlug]/settings/security` | Audit log explorer, scoped API keys, allowed webhook domains. |
| | `/w/[orgSlug]/settings/usage` | AI token consumption, storage quota, and worker job metrics. |

### 3.3 Internal API Route Handlers (`/api/...`)
| Endpoint Prefix | Purpose |
| :--- | :--- |
| `GET /api/health` | Liveness & readiness probe (verifies app boot + Supabase reachability) for Docker/Caddy. |
| `POST /api/orgs/*` | Workspace creation, member invites, role updates. |
| `POST /api/vault/upload-url` | Issues tenant-scoped Supabase Storage signed upload URL & creates `vault_documents` metadata row. |
| `POST /api/vault/search` | Executes hybrid `pgvector` + FTS search via Supabase RPC. |
| `POST /api/vault/ask` | Streams grounded RAG answers via SSE using `@google/genai`. |
| `POST /api/scout/monitors/[id]/run` | Triggers on-demand Scout discovery job. |
| `POST /api/scout/briefs/generate` | Generates structured intelligence brief from selected findings. |
| `POST /api/signal/evaluate` | Manually evaluates or ingests a signal event against active org rules. |
| `PATCH /api/signal/[id]/triage` | Updates signal status, severity, assignment, and writes audit log. |
| `POST /api/flow/[id]/trigger` | Enqueues a new durable workflow run into `flow_outbox_jobs`. |
| `POST /api/verify/reviews` | Runs claim extraction and automated rubric scoring (`gemini-decision-1` / `gemini-4-neon`). |
| `POST /api/verify/reviews/[id]/decide` | Records human approve/reject decision and resumes paused Flow runs if linked. |
| `POST /api/pulse/digests/generate` | Generates an executive digest on demand. |

---

## 4. Target Folder Structure

```text
slate-ai/
├── docs/                           # Architecture, PRD, DB, Security, Deployment, Roadmap
├── docker/
│   ├── Dockerfile.web              # Multi-stage Next.js standalone image
│   ├── Dockerfile.worker           # Lightweight Node/TS background worker image
│   └── Caddyfile                   # Reverse proxy & automatic TLS config
├── docker-compose.yml              # Production/staging container orchestration
├── .github/workflows/
│   ├── ci.yml                      # Lint, typecheck, unit tests, build verification
│   └── deploy.yml                  # Build images -> GHCR -> VPS deploy + DB migrations
├── supabase/
│   ├── config.toml                 # Local Supabase CLI config
│   ├── migrations/                 # Sequential SQL migrations (schema, RLS, RPCs, indexes)
│   └── seed.sql                    # Local dev seed data (never run in prod)
├── src/
│   ├── app/                        # Next.js App Router (routing & composition only—thin layer)
│   │   ├── (auth)/                 # /login, /signup, /invite/[token], /onboarding
│   │   ├── (workspace)/w/[orgSlug]/
│   │   │   ├── layout.tsx          # Tenant resolution, RBAC context, App Shell
│   │   │   ├── pulse/
│   │   │   ├── vault/
│   │   │   ├── scout/
│   │   │   ├── signal/
│   │   │   ├── flow/
│   │   │   ├── verify/
│   │   │   └── settings/
│   │   ├── api/                    # Thin HTTP route handlers delegating to module services
│   │   ├── layout.tsx              # Root layout, fonts, theme provider, Toaster
│   │   └── globals.css             # Tailwind v4 + shadcn/ui design tokens
│   ├── modules/                    # Strictly isolated domain modules
│   │   ├── vault/                  # components/, services/, schemas/, queries/, types.ts, index.ts
│   │   ├── scout/                  # components/, services/, schemas/, queries/, types.ts, index.ts
│   │   ├── signal/                 # components/, services/, schemas/, queries/, types.ts, index.ts
│   │   ├── pulse/                  # components/, services/, schemas/, queries/, types.ts, index.ts
│   │   ├── flow/                   # components/, services/, schemas/, queries/, types.ts, index.ts
│   │   └── verify/                 # components/, services/, schemas/, queries/, types.ts, index.ts
│   ├── shared/                     # Cross-cutting platform primitives & UI shell
│   │   ├── ui/                     # shadcn/ui components (button, dialog, table, sheet, etc.)
│   │   ├── shell/                  # AppSidebar, TopBar, OrgSwitcher, CommandPalette
│   │   ├── auth/                   # Session guards, RBAC permission helpers, TenantContext
│   │   ├── ai/                     # Server-only Gemini client, model router, usage metering
│   │   ├── events/                 # Domain event dispatcher & outbox job enqueue helper
│   │   ├── audit/                  # Audit log writer service
│   │   └── types/                  # Shared domain types & generated supabase.types.ts
│   ├── lib/
│   │   ├── supabase/
│   │   │   ├── client.ts           # Browser Supabase client (anon key only)
│   │   │   ├── server.ts           # RSC / Route Handler client (@supabase/ssr cookies)
│   │   │   ├── middleware.ts       # Session refresh & protected route matcher
│   │   │   └── admin.ts            # Service-role client (worker/system-only; strict lint guard)
│   │   ├── env.ts                  # Zod-validated environment variable parser
│   │   └── utils.ts                # Formatting, cn(), error normalization
│   └── worker/                     # Standalone background job runtime (compiled to worker image)
│       ├── index.ts                # Graceful shutdown loop & job poller
│       ├── queues/                 # SKIP LOCKED Postgres job claimer & retry handler
│       └── handlers/               # vault-ingest, scout-run, signal-eval, flow-step, pulse-digest
├── next.config.ts
├── tsconfig.json
└── package.json
```

---

## 5. Shared Services & Module Boundaries

### 5.1 Architectural Boundary Rules (Enforced via Code Review & ESLint)
1. **Thin App Router Layer:** Files in `src/app/` handle routing, auth session extraction, request parsing, and response streaming. They **never** embed raw SQL/Supabase queries or Gemini prompts directly—they delegate to `src/modules/<module>/index.ts`.
2. **Public Module Facades:** Each module exposes an explicit public contract via `src/modules/<module>/index.ts`. Module A must **never** import internal files (`queries/`, `components/`, `services/`) from Module B.
3. **Table Ownership:** Every database table is owned by exactly one module (or `core`). Other modules may read via a published service facade or Postgres view, never mutate another module's tables directly.
4. **Asynchronous Decoupling via Outbox:** Cross-module reactions (e.g., `vault.document.indexed` -> trigger Flow; `scout.finding.created` -> evaluate Signal rules) are written to `flow_outbox_jobs` in the same transaction or dispatched through `src/shared/events/`.
5. **Server-Only AI & Secrets:** `src/shared/ai/*` and `src/lib/supabase/admin.ts` import `'server-only'` to guarantee Next.js fails the build if accidentally imported by any Client Component.

### 5.2 Shared Core Services (`src/shared/`)
| Service | Responsibility | Consumers |
| :--- | :--- | :--- |
| **Tenant & RBAC Guard** (`shared/auth`) | Resolves `orgSlug` -> `organization_id`, verifies membership & role, supplies typed `TenantContext`. | All Route Handlers, Server Components, Server Actions. |
| **Gemini AI Gateway** (`shared/ai`) | Singleton `@google/genai` server client, model selection router, structured JSON schema validation, retry/backoff, and automatic logging to `ai_usage_ledger`. | All 6 modules + worker handlers. |
| **Job Outbox Service** (`shared/events`) | Enqueues typed, idempotent background jobs into Postgres with `organization_id`, `run_at`, `max_attempts`, and `idempotency_key`. | Vault, Scout, Signal, Flow, Pulse, Verify. |
| **Audit Service** (`shared/audit`) | Records immutable actor, tenant, action, target entity, and diff metadata to `audit_logs`. | All mutating mutations across all 6 modules. |
| **Storage Service** (`shared/storage`) | Generates tenant-prefixed signed upload/download URLs and enforces MIME/size policies on Supabase Storage. | Vault, Scout (snapshots), Pulse (exports). |

---

## 6. Supabase Integration Architecture

Supabase serves as the **single source of truth** across four integrated capabilities:

1. **Supabase Auth (`@supabase/ssr`):**
   - Cookie-based PKCE authentication managed in Next.js `src/middleware.ts`, keeping JWTs refreshed on every navigation without exposing long-lived tokens to `localStorage`.
   - Every user-initiated database query runs through the cookie-bound `createServerClient()` so PostgreSQL `auth.uid()` is automatically populated and RLS policies execute natively.
2. **Supabase PostgreSQL + `pgvector`:**
   - Houses all relational business tables, vector embeddings (`vault_chunks.embedding`), full-text search indexes, and the durable background job queue (`flow_outbox_jobs`).
   - Hybrid search (`match_vault_chunks`) is implemented as a `SECURITY INVOKER` PostgreSQL RPC function so RLS applies seamlessly inside vector search queries.
3. **Supabase Storage:**
   - Private buckets (`vault-documents`, `org-exports`) protected by `storage.objects` RLS policies checking the leading `{organization_id}/` folder segment against user org membership.
   - Files upload directly from browser -> Supabase Storage via short-lived signed upload URLs issued by `/api/vault/upload-url`, avoiding buffering large files through the Next.js server.
4. **Supabase Realtime:**
   - Broadcasts live updates (subject to RLS) for `signals` (new alerts in Signal inbox), `vault_documents` (ingestion progress), and `flow_runs` (live step execution updates).

---

## 7. Gemini API Integration Architecture

All Gemini API calls execute exclusively on the server via `@google/genai` (never in browser bundles):

| Use Case | Module(s) | Model | Key Pattern |
| :--- | :--- | :--- | :--- |
| Fast summarization, tagging, RAG Q&A, digest drafts | Vault, Signal, Pulse | `gemini-4-hydrogen` | `generateContent` / `generateContentStream` (SSE), `ThinkingLevel.LOW` or default |
| Complex synthesis, multi-source Scout briefs, Flow reasoning nodes | Scout, Flow, Verify | `gemini-4-neon` | Structured JSON via `responseMimeType: "application/json"` + `responseSchema` |
| Document & query vector embeddings | Vault, Signal | `gemini-embedding-2` | `embedContent` -> stored in `vault_chunks.embedding` (`pgvector`) |
| Calibrated policy compliance, claim verdict & rubric scoring | Verify, Signal | `gemini-decision-1` | Decisions API (`ai.decisions.create`) for deterministic calibrated scoring |
| External web intelligence & URL extraction | Scout | `gemini-4-hydrogen` / `gemini-4-neon` | Google Search grounding (`googleSearch`) & URL context with mandatory source URI extraction |

**Governance Controls:**
- Every Gemini call passes through `src/shared/ai/gateway.ts`, which attaches `User-Agent: 'aistudio-build'`, enforces per-org monthly token budgets, applies exponential backoff on HTTP 429/503, and records token counts (`prompt_tokens`, `output_tokens`, `model`, `module`) in `ai_usage_ledger`.
- Never use deprecated models (`gemini-1.5-*`, `gemini-2.0-*`) or deprecated SDKs (`@google/generative-ai`).

---

## 8. Technical Risks & Mitigations Register

| # | Risk | Severity | Impact | Mitigation |
| :--- | :--- | :--- | :--- | :--- |
| **R1** | **Vite-to-Next.js Framework Migration** | High | Current repo is Vite 8 SPA; target stack is Next.js App Router + shadcn/ui. | Execute a clean Milestone 0 scaffold preserving `metadata.json` and port `3000` compatibility before writing any feature modules. |
| **R2** | **Outdated `@google/genai` SDK (`2.4.0`)** | High | Gemini 4 models, `ThinkingLevel`, and Decisions API require `@google/genai >= 3.2.0` (`@latest`). | Upgrade `@google/genai` to `@latest` in Milestone 0 and pin contract tests in CI. |
| **R3** | **Long-Running Jobs Blocking Web Requests** | High | PDF parsing, embedding generation, Scout sweeps, and multi-step Flows can exceed HTTP timeouts and starve Next.js event loop. | Offload all async work to `slate-worker` consuming `flow_outbox_jobs` via `FOR UPDATE SKIP LOCKED`; web tier returns `202 Accepted` immediately. |
| **R4** | **RLS Performance & Recursive Policy Loops** | High | Naive RLS policies querying `organization_members` on every row cause severe latency or infinite recursion errors. | Use `SECURITY DEFINER` cached helper functions (`private.user_org_ids()`) with indexed `organization_id` columns on every table and `EXPLAIN ANALYZE` verification. |
| **R5** | **Cross-Tenant RAG / Embedding Leakage** | Critical | Vector similarity search returning chunks from another organization breaks multi-tenant trust. | Enforce `organization_id = p_org_id` predicate inside `SECURITY INVOKER` search RPC + RLS on `vault_chunks`; run automated cross-tenant isolation tests in CI. |
| **R6** | **SSRF via Scout URLs & Flow Webhooks** | High | Malicious tenant-configured URLs could probe Hostinger VPS internal Docker network or cloud metadata IPs. | Centralize outbound HTTP in a hardened fetch wrapper blocking private/loopback/link-local CIDRs, DNS rebinding, and non-HTTP(S) schemes. |
| **R7** | **Gemini Cost Spikes & Rate Limits** | Medium | Runaway Flow loops or massive Vault uploads could exhaust Gemini quotas. | Enforce max step depth per Flow run, file size/page caps in Vault, concurrency limits in `slate-worker`, and per-org token budgets in `ai_usage_ledger`. |
| **R8** | **Vector Dimension Lock-In** | Medium | Changing embedding dimensions later requires re-indexing all chunks. | Standardize on `vector(768)` (or `1536` via Matryoshka `outputDimensionality`) with `embedding_model` metadata stored per chunk to support zero-downtime re-embedding migrations. |
