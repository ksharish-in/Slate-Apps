# Product Requirements Document (PRD) — Slate AI

**Product Name:** Slate AI — Unified Intelligence Platform  
**Architecture Paradigm:** Multi-Tenant SaaS Modular Monolith  
**System of Record:** Supabase (PostgreSQL, Auth, Storage, pgvector)  
**AI Engine:** Google Gemini API (`@google/genai`, server-side only)  
**Status:** Engineering Foundation Baseline (v1.0)

---

## 1. Product Vision & Strategic Objectives

Slate AI is a unified, multi-tenant intelligence operating system designed for organizations that ingest unstructured knowledge, monitor external developments, detect actionable signals, orchestrate AI-assisted workflows, verify factual claims, and report executive outcomes—all inside one cohesive platform.

Instead of stitching together disconnected knowledge bases, market trackers, alerting tools, automation platforms, and compliance reviewers, Slate AI unifies six tightly integrated modules over a single tenant-isolated data foundation.

### Core Product Principles
1. **Unified Intelligence Graph:** Every artifact (document, finding, signal, workflow output, verification record, KPI digest) belongs to an organization and links cleanly across modules.
2. **Evidence-First AI:** AI-generated insights must cite concrete sources stored in Vault or captured by Scout, and high-stakes outputs can be gated through Verify.
3. **Strict Multi-Tenant Isolation:** Organizations operate in hard-isolated workspaces enforced at both the application boundary and the PostgreSQL Row Level Security (RLS) layer.
4. **Human-in-the-Loop Governance:** Automated pipelines (Flow) and detection engines (Signal) support human approval, verification rubrics, and full auditability.
5. **Single Source of Truth:** All transactional records, embeddings (`pgvector`), files (Supabase Storage), and identity bindings live in Supabase—no secondary databases or fragmented state stores.

---

## 2. Target Users & Organization Roles

Slate AI is built for B2B intelligence, research, operations, risk, and strategy teams operating in multi-tenant workspaces (`organizations`).

| Role | Primary Responsibilities | Module Scope |
| :--- | :--- | :--- |
| **Owner** | Organization lifecycle, billing/plan governance, security settings, API keys, member ownership transfer. | Full access across all 6 modules + org deletion/billing. |
| **Admin** | Workspace configuration, user invitations, role assignment, verification policies, workflow publishing, integration secrets. | Full operational access across all 6 modules + member/policy admin. |
| **Analyst** | Ingesting Vault assets, configuring Scout monitors, triaging Signals, executing Verify reviews, authoring Pulse views and Flow automations. | Read/Write across intelligence modules; cannot change billing or org security. |
| **Member** | Searching Vault, reading Scout briefs, viewing Pulse dashboards, triggering approved Flows, flagging Signals. | Standard workspace collaborator; limited write permissions. |
| **Viewer** | Executive stakeholders or auditors consuming Pulse dashboards, verified reports, and read-only Vault collections. | Read-only across permitted resources. |

---

## 3. Unified Platform Capabilities (Core Shell)

Before any module-specific workflow runs, the core platform provides:
- **Authentication & Onboarding:** Email/password, magic link, and OAuth sign-in via Supabase Auth; guided organization creation and team invitations.
- **Multi-Tenant Workspace Switcher:** Users may belong to multiple organizations with distinct roles per tenant; all URLs and queries are scoped to the active organization context.
- **Global Command & Cross-Module Search:** Unified command bar (`Cmd/Ctrl+K`) searching Vault documents, Scout briefs, active Signals, Flows, and Verify reviews.
- **Unified Activity & Audit Trail:** Immutable log of critical user and AI actions across modules.
- **AI Usage & Quota Visibility:** Per-organization token, embedding, and workflow execution metering.

---

## 4. Module Specifications

### 4.1 Slate Vault (Knowledge & Semantic Memory)
**Purpose:** The authoritative multi-tenant knowledge repository powering retrieval-augmented generation (RAG), citation grounding, and institutional memory.

- **Capabilities:**
  - Hierarchical collections/folders with tag-based taxonomy and document versioning.
  - Multi-format upload (PDF, DOCX, TXT, Markdown, CSV, JSON) persisted in tenant-scoped Supabase Storage buckets.
  - Asynchronous ingestion pipeline: text extraction, semantic chunking, `gemini-embedding-2` vector generation, and `pgvector` indexing.
  - Hybrid search combining dense vector similarity (`pgvector` HNSW) with PostgreSQL full-text search (`tsvector`).
  - Grounded Knowledge Q&A interface with inline chunk citations and source previews.
- **Outputs to Other Modules:** Context retrieval for Flow and Scout; primary ground-truth evidence corpus for Verify; knowledge growth metrics for Pulse.

### 4.2 Slate Scout (Discovery & External Intelligence)
**Purpose:** Continuous intelligence gathering, competitive/market monitoring, and structured research synthesis.

- **Capabilities:**
  - Configurable **Monitors** tracking topics, domains, competitors, regulatory keywords, or specific URLs on scheduled or on-demand cadences.
  - Gemini-powered research synthesis with web grounding and structured extraction into typed **Findings** (entities, summaries, relevance scores, source URLs).
  - Curated **Intelligence Briefs** aggregating multiple findings into shareable narratives.
  - One-click promotion of Scout briefs/sources into Slate Vault for long-term semantic memory.
- **Outputs to Other Modules:** Raw events fed into Signal rule evaluation; source citations passed to Verify; briefs archived into Vault.

### 4.3 Slate Signal (Detection, Triage & Alerting)
**Purpose:** Real-time detection of anomalies, emerging risks, threshold breaches, and high-priority shifts across internal (Vault) and external (Scout) intelligence.

- **Capabilities:**
  - Declarative and AI-assisted **Signal Rules** (keyword/entity match, sentiment shift, semantic similarity threshold, frequency spike).
  - Prioritized **Signal Inbox** with severity tiers (`critical`, `high`, `medium`, `low`), status workflow (`open`, `investigating`, `mitigated`, `dismissed`), and assignee tracking.
  - Signal correlation grouping related events from Scout and Vault into a single actionable incident.
  - Real-time UI updates via Supabase Realtime and webhook/email dispatch hooks.
- **Outputs to Other Modules:** Triggers automated responses in Flow; feeds risk/alert metrics into Pulse; escalates unverified high-severity claims to Verify.

### 4.4 Slate Pulse (Executive Analytics & Briefings)
**Purpose:** Real-time executive visibility into organizational intelligence health, signal velocity, verification confidence, and operational throughput.

- **Capabilities:**
  - Configurable **Executive Dashboards** composed of modular widgets (Signal volume by severity, Scout coverage trends, Vault ingestion health, Verify pass/fail rates, Flow execution SLAs).
  - Automated **Scheduled Digests** (daily/weekly executive summaries synthesized by Gemini from verified Signals, Scout findings, and KPI deltas).
  - Snapshot persistence for historical trend comparison across date ranges.
  - Exportable executive briefing summaries.
- **Inputs from Other Modules:** Read-only aggregated metrics and verified artifacts from Vault, Scout, Signal, Flow, and Verify.

### 4.5 Slate Flow (Intelligence Workflow Automation)
**Purpose:** Orchestrating repeatable multi-step intelligence pipelines connecting all Slate modules and external webhooks.

- **Capabilities:**
  - Structured DAG/step-based **Workflow Definitions** with version history and draft/published states.
  - Supported **Triggers:** New Vault document indexed, new Scout finding, Signal threshold met, cron schedule, or manual/API trigger.
  - Supported **Step Nodes:** Vault semantic lookup, Gemini structured analysis/synthesis, Verify policy gate (auto-pass or pause for human review), Signal creation, Vault archive, outbound signed webhook.
  - Detailed **Run Inspector** displaying per-step inputs, outputs, latency, token usage, retries, and failure diagnostics.
- **Execution Model:** Postgres-backed durable job queue (`flow_outbox_jobs`) processed by the VPS background worker container.

### 4.6 Slate Verify (Trust, Claim Auditing & Governance)
**Purpose:** Ensuring factual accuracy, citation integrity, policy compliance, and human accountability for AI-generated outputs and critical intelligence.

- **Capabilities:**
  - **Claim Extraction:** Breaks down reports, Scout briefs, or Flow outputs into discrete verifiable claims.
  - **Automated Evidence Cross-Checking:** Matches claims against Vault chunks and Scout source artifacts, producing calibrated confidence and rubric scores via Gemini (`gemini-decision-1` / `gemini-4-neon`).
  - **Verification Policies:** Organization-defined compliance rubrics (e.g., mandatory primary-source citation, prohibited speculative language, minimum confidence threshold).
  - **Human-in-the-Loop (HITL) Review Queue:** Side-by-side claim vs. source evidence workspace allowing analysts to `approve`, `flag`, `request_revision`, or `reject` with mandatory rationale logged to the audit trail.
- **Outputs to Other Modules:** Verification badges/trust scores surfaced on Scout briefs, Pulse digests, Vault records, and Flow gate resumes.

---

## 5. Cross-Module Intelligence Loop

```
  [External Sources / Uploads]
        │              │
        ▼              ▼
  [Slate Vault]  [Slate Scout]
        │              │
        └──────┬───────┘
               ▼
         [Slate Signal] ──(triggers)──► [Slate Flow]
               │                             │
               ▼                             ▼
         [Slate Verify] ◄──(policy gate)─────┘
               │
               ├──(approved knowledge)──► [Slate Vault]
               ▼
         [Slate Pulse] (Executive Dashboards & Verified Digests)
```

---

## 6. Non-Functional Requirements

| Category | Requirement |
| :--- | :--- |
| **Multi-Tenancy** | 100% of tenant data isolated via `organization_id` and enforced by PostgreSQL RLS policies; zero cross-tenant leakage across DB, Storage, vector search, or AI prompt context. |
| **Performance** | Interactive page loads (TTFB) < 300ms; hybrid Vault search < 400ms p95; streaming AI responses begin within 1.5s; heavy ingestion/workflows offloaded to background worker. |
| **Reliability** | Idempotent background jobs with exponential backoff and dead-letter tracking; graceful degradation if upstream Gemini API rate limits occur. |
| **Security** | Zero API secrets exposed to browser bundles; strict server-side Gemini proxy; SSRF protection on Scout/Flow outbound fetches; comprehensive audit trail. |
| **Observability** | Structured JSON logs across web and worker containers; `/api/health` readiness probes; per-tenant AI token usage tracking. |
| **Maintainability** | Strict modular monolith boundaries; TypeScript strict mode; versioned SQL migrations in `supabase/migrations/`. |
