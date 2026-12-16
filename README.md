# Network Operations Agent

An AI-powered network monitoring and operations agent built on **Cloudflare Workers, Durable Objects, Workers AI and React**.

It checks a set of websites every five minutes, opens and resolves incidents automatically, sends Discord alerts, shows everything on a live dashboard, and uses AI to investigate outages: unusual response times, repeated failures, likely causes and troubleshooting steps, with follow-up questions.

## Live demo

- **Dashboard:** <https://network-operations-agent.abdullahimo.workers.dev>
- **Public API:** [`/api/health`](https://network-operations-agent.abdullahimo.workers.dev/api/health) · [`/api/dashboard`](https://network-operations-agent.abdullahimo.workers.dev/api/dashboard) · [`/api/incidents`](https://network-operations-agent.abdullahimo.workers.dev/api/incidents) · [`/api/investigations`](https://network-operations-agent.abdullahimo.workers.dev/api/investigations)

The dashboard and read-only API are public. Running AI investigations and the other admin actions needs the admin token.

![Monitoring dashboard](docs/images/dashboard.png)

## Features

### Automated monitoring
- Checks every configured website every 5 minutes (Cloudflare Cron Trigger), in parallel, with a 5-second timeout.
- Records HTTP status, response time and failure type (`timeout`, `network_error`, `http_error`).
- Re-checks a failing site once before declaring an outage, so a single network blip does not page anyone.

### Incident management
- Opens an incident when a site goes down and resolves it when it recovers.
- Prevents duplicates: one active incident and one alert per outage, however long it lasts.
- Stores history in a Durable Object, so state survives restarts and deploys.

### Discord alerting
- Outage and recovery messages, including the outage duration on recovery.
- Flags a *widespread* outage when every site fails at once (likely a monitoring-side or shared-dependency problem).
- Delivery success or failure is recorded. A Discord failure never stops monitoring.

![Discord outage and recovery notifications](docs/images/discord-notifications.png)

### Monitoring dashboard (React + TypeScript)
- Overall status, websites online, uptime (24h), average response time, active incidents, total downtime, mean time to recovery.
- Per-site cards: uptime, average and p95 response time, a response-time chart with hover tooltips, and an up/down check strip.
- Active incidents, incident history, downtime by website, recent checks and Discord notification history.
- AI investigation panel with follow-up chat. Auto-refreshes every 30 seconds, with light and dark mode.

### AI investigation
A deterministic analysis engine runs first. Workers AI then explains its findings, so answers are grounded in real data and never invent metrics.
- **Unusual response-time patterns:** median/MAD baseline, degrading trends and isolated spikes.
- **Repeated failures:** incidents in the last 24h, consecutive failed checks, failure rate, flapping detection.
- **Incident history analysis:** MTTR, longest incident, incidents and downtime per site, failure-reason breakdown.
- **Potential causes** with confidence and evidence (timeouts, DNS/TLS/connection errors, 5xx vs 502/504 gateway errors, 503 overload, 429 rate limiting, 403 WAF blocks, 404 moved URLs, degradation before an outage, flapping, widespread outage).
- **Troubleshooting steps** for each cause.
- **Incident summaries** in plain English.
- **Follow-up questions:** investigations are stored, and later questions are answered with the original findings as context.
- If Workers AI is unavailable, a deterministic summary is returned instead of an error.

### Security and reliability
- All write, AI and admin endpoints need `Authorization: Bearer <ADMIN_API_TOKEN>` (constant-time comparison). If the token is not configured, they are disabled rather than left open.
- Every request body is validated with Zod: content type, 16 KB size limit, strict schemas and length limits. Live checks refuse private and local addresses (SSRF protection).
- The Discord webhook is a secret. Only genuine `discord.com/api/webhooks/...` URLs are accepted, `@everyone`/role mentions are disabled, and the URL is never logged or returned.
- Structured JSON logs with request IDs, with secrets redacted automatically (Workers Logs indexes the fields).
- Errors return consistent JSON. Internal details are logged, never sent to clients.
- Security headers on the dashboard (CSP, `X-Frame-Options`, `nosniff`) and `no-store` on API responses.
- 110 automated unit tests.

## Architecture

```mermaid
flowchart LR
    subgraph Cloudflare
        CRON[Cron Trigger<br/>every 5 min] --> W
        W[Worker<br/>src/index.ts] -->|RPC| DO[(NetworkOperationsAgent<br/>Durable Object<br/>SQLite state)]
        W -->|explain findings| AI[Workers AI<br/>GLM-4.7-flash]
        ASSETS[Static assets<br/>React dashboard] 
    end
    W -->|HTTP checks| SITES[Monitored websites]
    W -->|webhook| DISCORD[Discord channel]
    USER[Browser] -->|GET /| ASSETS
    USER -->|GET /api/dashboard| W
    ADMIN[Operator / curl] -->|Bearer token<br/>/api/investigate, /ask| W
```

### Monitoring cycle

```mermaid
sequenceDiagram
    participant C as Cron Trigger
    participant W as Worker
    participant S as Website
    participant D as Durable Object
    participant X as Discord
    C->>W: scheduled()
    par for every site
        W->>S: GET (5s timeout)
        S-->>W: status / timeout
        opt failed
            W->>S: re-check once
        end
    end
    loop each result
        W->>D: processCheck(result)
        D-->>W: opened | resolved | none
        alt opened
            W->>X: 🔴 WEBSITE DOWN
        else resolved
            W->>X: 🟢 WEBSITE RECOVERED (+ duration)
        end
        W->>D: recordNotification(success / error)
    end
```

### AI investigation

```mermaid
flowchart LR
    Q[Question + optional URL] --> A[Deterministic analysis<br/>anomalies · repeated failures<br/>history · causes · steps]
    ST[(Checks & incidents)] --> A
    A --> F[Findings JSON]
    F --> LLM[Workers AI]
    LLM -->|summary| INV[(Stored investigation)]
    F -->|AI unavailable| FB[Deterministic summary] --> INV
    INV --> FU[Follow-up questions<br/>with findings as context]
```

### Code layout

```text
src/
├── index.ts              Worker entry: fetch → router, scheduled → monitoring cycle
├── agent.ts              NetworkOperationsAgent Durable Object (persists state)
├── router.ts             HTTP API: routing, auth, validation, error handling
├── types.ts              Shared types (Worker, tests and dashboard)
└── lib/
    ├── monitoring.ts     Endpoint checks + monitoring cycle (retry, alerts, isolation)
    ├── state.ts          Pure incident/state transitions (duplicate prevention, caps)
    ├── investigation.ts  Anomaly detection, failure analysis, causes, recommendations
    ├── analytics.ts      Uptime, response time, downtime, MTTR, percentiles
    ├── dashboard.ts      Builds the /api/dashboard payload
    ├── ai.ts             Workers AI calls, prompts, safe fallback
    ├── discord.ts        Webhook validation + messages
    ├── validation.ts     Zod schemas, body parsing, URL safety
    ├── auth.ts           Bearer-token auth (constant-time)
    └── logger.ts         Structured JSON logging with redaction
dashboard/                React + Vite dashboard (built to dist/dashboard)
test/                     Vitest unit tests
```

All logic in `src/lib` and `src/router.ts` is plain TypeScript with injected dependencies. It has no `cloudflare:` imports, so it is unit-tested in Node without a Workers runtime.

## API

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/` | – | Monitoring dashboard |
| GET | `/api/health` | – | Liveness check |
| GET | `/api/dashboard` | – | Status, per-site metrics, incidents, downtime, checks, notifications, investigations |
| GET | `/api/incidents` | – | Incident history with durations |
| GET | `/api/investigations` | – | Investigation list |
| GET | `/api/investigations/:id` | – | Full investigation with findings and follow-ups |
| POST | `/api/investigate` | 🔒 | Start an investigation. Body: `{ "url"?: string, "question"?: string }` |
| POST | `/api/investigations/:id/messages` | 🔒 | Follow-up question. Body: `{ "question": string }` |
| POST | `/ask` | 🔒 | Natural-language question. Body: `{ "message": string, "investigationId"?: string }` |
| POST | `/api/check` | 🔒 | Live check of one URL. Body: `{ "url": string }` |
| POST | `/api/incidents/resolve` | 🔒 | Manually resolve an active incident (e.g. a site removed from monitoring). Body: `{ "url": string }` |
| POST | `/api/monitoring/run` | 🔒 | Run a monitoring cycle now (same as the cron job) |
| POST | `/api/admin/test-discord` | 🔒 | Send a Discord test message |
| * | `/agents/*` | 🔒 | Agents SDK routes |

Read-only endpoints are public so the dashboard can be shared for demos. They never include secrets. 🔒 means `Authorization: Bearer <ADMIN_API_TOKEN>` is required.

Errors use one format: `{ "success": false, "error": "...", "details"?: [...], "requestId": "..." }` with 400, 401, 404, 405, 413, 415, 500, 502 or 503.

Example (PowerShell):

```powershell
$h = @{ Authorization = "Bearer $env:ADMIN_API_TOKEN" }
Invoke-RestMethod -Method Post -Uri https://network-operations-agent.abdullahimo.workers.dev/ask -Headers $h -ContentType 'application/json' -Body '{"message":"Why did example.com go down?"}'
```

Example questions for `/ask`:
- *Why did example.com go down?* → investigation
- *Are there any unusual response-time patterns?* → investigation
- *Show me the incident history* / *What is the total downtime?*
- *Which website has the worst uptime?* / *Show recent network checks*
- *Is cloudflare.com online?* → live check

## Setup

Requires Node.js 20+ and a Cloudflare account.

```powershell
git clone https://github.com/AbdullahiMo938/network-operations-agent.git
```

```powershell
cd network-operations-agent; npm install
```

Create `.dev.vars` from the example and fill in your values (this file is git-ignored):

```powershell
Copy-Item .dev.vars.example .dev.vars
```

| Variable | Type | Purpose |
|---|---|---|
| `DISCORD_WEBHOOK_URL` | secret | Discord channel webhook (Server Settings → Integrations → Webhooks) |
| `ADMIN_API_TOKEN` | secret | Bearer token for protected endpoints. At least 16 characters, ideally a random 48-character hex string |
| `MONITORED_URLS` | var (`wrangler.jsonc`) | Comma-separated list of URLs to monitor |

Generate a token:

```powershell
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

### Run locally

```powershell
npm run dev
```

This builds the dashboard and starts the Worker at <http://localhost:8787>. Workers AI runs remotely, so you need to be logged in (`npx wrangler login`). To trigger the cron job locally, start with `npx wrangler dev --test-scheduled` and open <http://localhost:8787/cdn-cgi/handler/scheduled>.

For hot-reloading dashboard work, run `npm run dev` and `npm run dev:dashboard` side by side. Vite serves the UI on its own port and proxies `/api` to the Worker. (`wrangler dev` does not pick up rebuilt dashboard assets until it restarts.)

### Tests and type-checking

```powershell
npm test
```

```powershell
npm run typecheck
```

The suite covers incident creation and recovery, duplicate alert prevention, Discord failures, per-site failure isolation, check retries, timeout and connection-error classification, auth, request validation, API error handling, the AI fallback, investigations and follow-ups, anomaly and failure detection, dashboard aggregation and log redaction.

## Deployment

1. Log in to Cloudflare:

   ```powershell
   npx wrangler login
   ```

2. Set the production secrets (you are prompted for each value, so it never lands in shell history or the repo):

   ```powershell
   npx wrangler secret put DISCORD_WEBHOOK_URL
   ```

   ```powershell
   npx wrangler secret put ADMIN_API_TOKEN
   ```

3. Deploy. This builds the dashboard, uploads the Worker and assets, applies the Durable Object migrations and registers the `*/5 * * * *` Cron Trigger:

   ```powershell
   npm run deploy
   ```

4. Verify production:

   ```powershell
   Invoke-RestMethod https://<your-worker>.workers.dev/api/health
   ```

   ```powershell
   $h = @{ Authorization = "Bearer <ADMIN_API_TOKEN>" }; Invoke-RestMethod -Method Post -Uri https://<your-worker>.workers.dev/api/admin/test-discord -Headers $h
   ```

   ```powershell
   Invoke-RestMethod -Method Post -Uri https://<your-worker>.workers.dev/api/monitoring/run -Headers $h
   ```

   - The dashboard at `https://<your-worker>.workers.dev/` shows live data.
   - In the Cloudflare dashboard, **Workers & Pages → network-operations-agent → Settings → Triggers** lists the cron schedule. **Durable Objects** lists `NetworkOperationsAgent`.
   - Logs: `npx wrangler tail --format pretty`, or **Observability** in the Cloudflare dashboard.

## Technology stack

| Technology | Purpose |
|---|---|
| TypeScript | Worker, dashboard and tests |
| Cloudflare Workers | Serverless runtime and API |
| Durable Objects (Agents SDK) | Persistent, strongly consistent monitoring state |
| Workers AI | Investigation summaries and follow-up answers |
| Cron Triggers | Scheduled monitoring |
| Workers Static Assets | Hosting the dashboard |
| React + Vite | Dashboard |
| Zod | Request validation |
| Vitest | Unit tests |
| Discord webhooks | Alerts |

## Design notes

- **Deterministic analysis, AI explanation.** The AI never decides what is wrong on its own. It explains findings computed from real data, which keeps answers accurate and keeps the system working when the model is slow or unavailable.
- **Single Durable Object.** One `network-ops` instance holds all state. Durable Objects process requests one at a time, so incident transitions cannot race. Stored lists are capped (1,500 checks ≈ 5 days at the default schedule, 300 incidents, 100 notifications, 15 investigations) to keep the state small.
- **`MyDurableObject`** is the Milestone 1 demo class. It stays exported because the `v1` migration created it. Removing it needs a `deleted_classes` migration.
