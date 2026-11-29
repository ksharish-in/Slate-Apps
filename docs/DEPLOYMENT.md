# Deployment Architecture — Hostinger VPS & Docker Compose

**Target Infrastructure:** Hostinger VPS (Ubuntu 24.04 LTS, recommended minimum 4 vCPU / 8 GB RAM / 100 GB NVMe for web + worker + PDF parsing headroom)  
**Orchestration:** Docker Engine + Docker Compose v2  
**Reverse Proxy & TLS:** Caddy 2 (automatic Let's Encrypt HTTPS certificates)  
**CI/CD & Registry:** GitHub Actions + GitHub Container Registry (GHCR)  
**Database & Storage:** Managed Supabase Cloud project (external to VPS—no local Postgres database container in production).

---

## 1. Production Topology

```
                        Internet (HTTPS :443 / HTTP :80 -> 443 redirect)
                                           │
                                           ▼
  ┌────────────────────────────────────────────────────────────────────────────┐
  │  Hostinger VPS  (UFW Firewall: 22/SSH key-only, 80, 443 ONLY)              │
  │                                                                            │
  │  Docker Bridge Network: slate_net (internal, not exposed except Caddy)     │
  │  ┌─────────────────────┐                                                   │
  │  │  caddy              │  Terminates TLS, compresses (zstd/gzip),          │
  │  │  (Ports 80, 443)    │  applies security headers, proxies -> web:3000    │
  │  └──────────┬──────────┘                                                   │
  │             │                                                              │
  │             ▼                                                              │
  │  ┌─────────────────────┐      ┌─────────────────────────────────────────┐  │
  │  │  slate-web          │      │  slate-worker                           │  │
  │  │  Next.js Standalone │      │  Node 22 Background Processor           │  │
  │  │  Port 3000 (internal│      │  Polls Supabase flow_outbox_jobs        │  │
  │  │  only)              │      │  (Vault ingest, Scout, Signal, Flow,    │  │
  │  │  GET /api/health    │      │   Verify auto-audit, Pulse digests)     │  │
  │  └──────────┬──────────┘      └────────────────────┬────────────────────┘  │
  └─────────────┼──────────────────────────────────────┼───────────────────────┘
                │ Outbound HTTPS (443)                 │ Outbound HTTPS (443)
                ▼                                      ▼
        ┌───────────────────┐                  ┌───────────────────┐
        │   Supabase Cloud  │                  │ Google Gemini API │
        │ (DB/Auth/Storage) │                  │ (@google/genai)   │
        └───────────────────┘                  └───────────────────┘
```

### Architectural Note on Single Source of Truth
No separate Redis or local Postgres container is provisioned in v1. Background job queueing, scheduled runs, and idempotency locks use PostgreSQL `FOR UPDATE SKIP LOCKED` on `flow_outbox_jobs` in Supabase. This minimizes VPS memory overhead, eliminates dual-state drift, and adheres strictly to the single-database architecture.

---

## 2. Container Specifications

### 2.1 `slate-web` (`docker/Dockerfile.web`)
- **Base Image:** `node:22-alpine` (multi-stage build: `deps` -> `builder` -> `runner`).
- **Next.js Output Mode:** `output: 'standalone'` in `next.config.ts` to keep the runtime image minimal (~150 MB).
- **Security:** Runs as non-root user (`nextjs:nodejs`, UID 1001).
- **Build-Time vs Runtime Env:** Only public `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `NEXT_PUBLIC_APP_URL` are supplied at build time; all secrets (`GEMINI_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`) are injected exclusively at container runtime via `.env.production`.
- **Healthcheck:** `wget -qO- http://127.0.0.1:3000/api/health || exit 1` every 30s.

### 2.2 `slate-worker` (`docker/Dockerfile.worker`)
- **Base Image:** `node:22-alpine` running bundled `dist/worker/index.js` (compiled via `esbuild`/`tsup` from the same repository).
- **Concurrency:** Configurable `WORKER_CONCURRENCY` (default `4`), graceful `SIGTERM` handling so in-flight jobs finish or cleanly unlock before container replacement.
- **Resource Limits:** Capped via Docker Compose `mem_limit` (e.g., `2g`) to prevent oversized PDF parsing from starving `slate-web`.

### 2.3 `caddy` (`docker/Caddyfile`)
- Automatic Let's Encrypt TLS provisioning and renewal for `app.slateai.yourdomain.com`.
- Enforces HTTP -> HTTPS redirects, HSTS, `nosniff`, and request body limits (30 MB ceiling for any proxied route, while large Vault files upload directly to Supabase Storage via signed URLs).
- Supports SSE streaming (`flush_interval -1`) for `/api/vault/ask` and streaming AI routes.

---

## 3. Target `docker-compose.yml` Blueprint

```yaml
services:
  caddy:
    image: caddy:2.8-alpine
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - ./docker/Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config
    depends_on:
      slate-web:
        condition: service_healthy
    networks:
      - slate_net

  slate-web:
    image: ghcr.io/${GITHUB_ORG}/slate-ai-web:${IMAGE_TAG:-latest}
    restart: unless-stopped
    env_file:
      - .env.production
    expose:
      - "3000"
    healthcheck:
      test: ["CMD-SHELL", "wget -qO- http://127.0.0.1:3000/api/health || exit 1"]
      interval: 30s
      timeout: 5s
      retries: 3
    deploy:
      resources:
        limits:
          memory: 2G
    logging:
      driver: json-file
      options:
        max-size: "20m"
        max-file: "5"
    networks:
      - slate_net

  slate-worker:
    image: ghcr.io/${GITHUB_ORG}/slate-ai-worker:${IMAGE_TAG:-latest}
    restart: unless-stopped
    env_file:
      - .env.production
    deploy:
      resources:
        limits:
          memory: 2G
    logging:
      driver: json-file
      options:
        max-size: "20m"
        max-file: "5"
    networks:
      - slate_net

volumes:
  caddy_data:
  caddy_config:

networks:
  slate_net:
    driver: bridge
```

---

## 4. Environment Variable Contract

| Variable | Scope | Required | Description |
| :--- | :--- | :---: | :--- |
| `NEXT_PUBLIC_APP_URL` | Public (Client + Server) | Yes | Canonical HTTPS origin (e.g., `https://app.slateai.com`), used for Auth callbacks and invite links. |
| `NEXT_PUBLIC_SUPABASE_URL` | Public (Client + Server) | Yes | Supabase project REST/Auth URL. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public (Client + Server) | Yes | Supabase publishable anon key (safe with strict RLS enabled). |
| `SUPABASE_SERVICE_ROLE_KEY` | **Server / Worker ONLY** | Yes | Privileged Supabase key used solely by `slate-worker` and system operations. Never expose to browser. |
| `SUPABASE_PROJECT_ID` | CI / Local CLI | CI | Used by GitHub Actions for `supabase db push` migrations. |
| `SUPABASE_ACCESS_TOKEN` | CI Only | CI | Personal/CI token for running automated Supabase migrations. |
| `GEMINI_API_KEY` | **Server / Worker ONLY** | Yes | Google Gemini API key consumed exclusively by `src/shared/ai/gateway.ts`. |
| `APP_ENCRYPTION_SECRET` | **Server / Worker ONLY** | Yes | 32-byte hex key for encrypting org-level Flow outbound webhook signing secrets at rest. |
| `WORKER_POLL_INTERVAL_MS` | Worker Only | No | Polling interval for `flow_outbox_jobs` (default `2000`). |
| `WORKER_CONCURRENCY` | Worker Only | No | Concurrent jobs per worker instance (default `4`). |
| `NODE_ENV` | Server / Worker | Yes | `production` on VPS, `development` locally. |

---

## 5. GitHub Actions CI/CD Pipeline

### 5.1 Pull Request Workflow (`.github/workflows/ci.yml`)
Runs on every PR targeting `main`:
1. `npm ci`
2. `npm run lint` (ESLint + module boundary rules)
3. `npx tsc --noEmit` (TypeScript strict check)
4. Unit & schema validation tests (`vitest`)
5. `npm run build` (verifies Next.js standalone compilation and `'server-only'` guards)

### 5.2 Production Deployment Workflow (`.github/workflows/deploy.yml`)
Runs on push to `main` (or version tags `v*`):
1. **Run Supabase Migrations:** Executes `supabase db push` against the production Supabase project before deploying new code (migrations must be backward-compatible with the currently running release).
2. **Build & Push Containers:** Builds `slate-ai-web` and `slate-ai-worker` images tagged with both `${GITHUB_SHA}` and `latest`, pushing to GHCR.
3. **Deploy to Hostinger VPS (via SSH):**
   - Copies updated `docker-compose.yml` and `docker/Caddyfile` to `/opt/slate-ai/`.
   - Runs `docker compose pull` and `docker compose up -d --remove-orphans`.
   - Verifies `https://app.slateai.yourdomain.com/api/health` returns `200 OK` within 60 seconds.
4. **Rollback Procedure:** If healthcheck fails, re-run deploy with the previous known-good `IMAGE_TAG=<previous_sha>` and `docker compose up -d`.

---

## 6. Hostinger VPS Hardening & Operations Checklist

- **SSH Hardening:** Dedicated non-root `deploy` user, SSH key authentication only, password & root SSH login disabled.
- **Firewall (UFW):** Default deny incoming; allow only `22/tcp`, `80/tcp`, `443/tcp`.
- **Secrets File Permissions:** `/opt/slate-ai/.env.production` owned by `deploy:deploy` with `chmod 600`. Never committed to Git.
- **Automatic OS Security Updates:** Enable `unattended-upgrades` for Ubuntu security patches.
- **Backups:** Rely on Supabase automated daily backups (and PITR on Pro tier) for database & storage; mirror `/opt/slate-ai/` configuration in Git.
- **Log Retention:** Docker `json-file` driver capped at `20m x 5` files per container to prevent disk exhaustion on VPS NVMe.
