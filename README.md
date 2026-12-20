# Network Operations Agent

An AI-powered network monitoring and operations agent built on **Cloudflare Workers, Durable Objects, Workers AI and React**.

It checks a set of websites every five minutes, opens and resolves incidents automatically, sends Discord alerts, shows everything on a live dashboard, and uses AI to investigate outages: unusual response times, repeated failures, likely causes and troubleshooting steps, with follow-up questions.

## Live demo

- **Dashboard:** <https://network-operations-agent.abdullahimo.workers.dev>
- **Public API:** [`/api/health`](https://network-operations-agent.abdullahimo.workers.dev/api/health) · [`/api/dashboard`](https://network-operations-agent.abdullahimo.workers.dev/api/dashboard) · [`/api/incidents`](https://network-operations-agent.abdullahimo.workers.dev/api/incidents) · [`/api/investigations`](https://network-operations-agent.abdullahimo.workers.dev/api/investigations)

The dashboard, read-only API and demo chat are public, so you can try the agent without signing in. Saved AI investigations and other admin actions need the admin token.

![Monitoring dashboard](docs/images/dashboard.png)

## Where the four components live

| Component | What it does here | Code |
|---|---|---|
| **LLM** | Workers AI (GLM-4.7-flash) answers chat questions and explains investigation findings | [`src/lib/ai.ts`](src/lib/ai.ts) |
| **Workflow / coordination** | A Cron Trigger runs the monitoring cycle every 5 minutes: check → retry → open or resolve incident → alert. `/ask` routes each question to the right tool | [`src/lib/monitoring.ts`](src/lib/monitoring.ts), [`src/router.ts`](src/router.ts), `scheduled()` in [`src/index.ts`](src/index.ts) |
| **User input** | Chat box on the dashboard, which calls `POST /ask`. Open to visitors, no token needed | [`dashboard/src/components/Chat.tsx`](dashboard/src/components/Chat.tsx) |
| **Memory / state** | A Durable Object (Agents SDK) stores the chat history, checks, incidents and investigations. Recent chat turns are sent back to the model | [`src/agent.ts`](src/agent.ts), [`src/lib/state.ts`](src/lib/state.ts), [`src/lib/visitors.ts`](src/lib/visitors.ts) |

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

### Chat with memory
- Ask questions in plain English from the dashboard. The agent looks up incidents or recent checks, runs a live check, or starts an investigation.
- The conversation is saved in a Durable Object, so it survives reloads and deploys. The last 10 messages are sent to the model, so follow-ups like *"check it again"* work.
- **Visitors** need no token. Each browser gets its own private conversation (last 20 messages, deleted after 7 days). Visitor questions are read-only: they cover the monitored sites only and never change checks, incidents or investigations.
- **Visitor limits:** 5 messages a minute and 15 a day per IP address, and 75 a day in total, sized to keep the demo within the free Workers AI allowance. Only a salted hash of the IP is stored, and the counts reset daily.
- **The admin** (with the token) has a separate conversation (last 40 messages), can check any public URL, and has no message limit.

### Monitoring dashboard (React + TypeScript)
- A status band that says what is happening ("All 3 websites are up") and turns green, amber or red with it.
- One row per website: every recent check drawn as a bar (failed checks in red), plus average and p95 response time and uptime.
- Incidents with cause and duration, total downtime, mean time to recovery, Discord alert history and recent checks.
- AI investigation reports with follow-up questions. Refreshes every 30 seconds, works on phones, with light and dark mode.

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
- All write and admin endpoints need `Authorization: Bearer <ADMIN_API_TOKEN>` (constant-time comparison). The only exception is the read-only, rate-limited visitor chat. If the token is not configured, they are disabled rather than left open.
- Every request body is validated with Zod: content type, 16 KB size limit, strict schemas and length limits. Live checks refuse private and local addresses (SSRF protection).
- The Discord webhook is a secret. Only genuine `discord.com/api/webhooks/...` URLs are accepted, `@everyone`/role mentions are disabled, and the URL is never logged or returned.
- Structured JSON logs with request IDs, with secrets redacted automatically (Workers Logs indexes the fields).
- Errors return consistent JSON. Internal details are logged, never sent to clients.
- Security headers on the dashboard (CSP, `X-Frame-Options`, `nosniff`) and `no-store` on API responses.
- 133 automated unit tests.

## Architecture

![Network Operations Agent architecture](docs/images/architecture.svg)

### Monitoring cycle

![Monitoring cycle](docs/images/monitoring-cycle.svg)

### AI investigation

![AI investigation flow](docs/images/ai-investigation.svg)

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
    ├── visitors.ts       Public chat: private histories and message limits
    ├── dashboard.ts      Builds the /api/dashboard payload
    ├── ai.ts             Workers AI calls, prompts, safe fallback
    ├── discord.ts        Webhook validation + messages
    ├── validation.ts     Zod schemas, body parsing, URL safety
    ├── auth.ts           Bearer-token auth (constant-time)
    └── logger.ts         Structured JSON logging with redaction
dashboard/                React + Vite dashboard (built to dist/dashboard)
test/                     Vitest unit tests
Dockerfile, compose.yaml  Container toolchain: test, dev and deploy targets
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
| POST | `/ask` | 🔒 / 💬 | Natural-language question, remembered in the chat history. Body: `{ "message": string, "investigationId"?: string }` |
| GET | `/api/chat` | 🔒 / 💬 | Stored chat history |
| DELETE | `/api/chat` | 🔒 / 💬 | Clear the chat history |
| POST | `/api/check` | 🔒 | Live check of one URL. The result is recorded, but incidents and alerts are left to the monitoring cycle. Body: `{ "url": string }` |
| POST | `/api/incidents/resolve` | 🔒 | Manually resolve an active incident (e.g. a site removed from monitoring). Body: `{ "url": string }` |
| POST | `/api/monitoring/run` | 🔒 | Run a monitoring cycle now (same as the cron job) |
| POST | `/api/admin/test-discord` | 🔒 | Send a Discord test message |
| * | `/agents/*` | 🔒 | Agents SDK routes |

Read-only endpoints are public so the dashboard can be shared for demos. They never include secrets. 🔒 means `Authorization: Bearer <ADMIN_API_TOKEN>` is required. 💬 means visitors can use it without a token by sending a random UUID in `X-Chat-Session`, which identifies their private conversation.

Errors use one format: `{ "success": false, "error": "...", "details"?: [...], "requestId": "..." }` with 400, 401, 404, 405, 413, 415, 429, 500, 502 or 503.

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

The suite covers incident creation and recovery, duplicate alert prevention, Discord failures, per-site failure isolation, check retries, timeout and connection-error classification, auth, request validation, API error handling, chat memory, visitor limits and privacy, the AI fallback, investigations and follow-ups, anomaly and failure detection, dashboard aggregation and log redaction.

### Run with Docker

The Docker setup gives you a reproducible toolchain: the same Node version and dependencies on every machine and in CI, with nothing to install except Docker. Production still runs on Cloudflare's Workers runtime, not in a container. The image is for developing, testing and deploying.

The [Dockerfile](Dockerfile) has three targets built on one cached dependency layer:

| Target | What it does |
|---|---|
| `test` | Type-checks, runs the unit tests and builds the dashboard. **The build fails if any test fails**, so `docker build --target test .` works as a CI gate. |
| `dev` | Runs `wrangler dev` on port 8787 (Worker, API and dashboard), with local Durable Object state kept in a named volume. |
| `deploy` | Runs `wrangler deploy` using an API token instead of a browser login. |

The containers run as the non-root `node` user. Secrets are never copied into the image (see [.dockerignore](.dockerignore)): `.dev.vars` is mounted read-only at runtime, and Cloudflare credentials come from `.env`.

One-time setup:

```powershell
Copy-Item .dev.vars.example .dev.vars; Copy-Item .env.example .env
```

Then fill in both files. `.env` holds `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, because the container can't use the browser login from `npx wrangler login`. Create the token from the **Edit Cloudflare Workers** template, plus **Workers AI: Read**.

- **`deploy`** needs the token.
- **`dev`** works without it. Workers AI only runs remotely, so without a token the container starts with remote bindings disabled, and investigations use the plain-text summary instead of an AI-written one. Everything else works: monitoring, incidents, Discord alerts and the dashboard.
- **`test`** never needs it.

Run the tests:

```powershell
docker compose run --rm test
```

Start the Worker and dashboard at <http://localhost:8787>:

```powershell
docker compose up --build
```

Or with live sync: edits to `src/`, `dashboard/` and `wrangler.jsonc` are copied into the running container:

```powershell
docker compose watch
```

Trigger the cron job locally:

```powershell
Invoke-RestMethod http://localhost:8787/cdn-cgi/handler/scheduled
```

Deploy from the container:

```powershell
docker compose run --rm deploy
```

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
| Docker + Compose | Reproducible dev, test and deploy environment |
| Discord webhooks | Alerts |

## Design notes

- **Deterministic analysis, AI explanation.** The AI never decides what is wrong on its own. It explains findings computed from real data, which keeps answers accurate and keeps the system working when the model is slow or unavailable.
- **Single Durable Object.** One `network-ops` instance holds all state. Durable Objects process requests one at a time, so incident transitions cannot race. Stored lists are capped (1,500 checks ≈ 5 days at the default schedule, 300 incidents, 100 notifications, 15 investigations) to keep the state small.
- **`MyDurableObject`** is the Milestone 1 demo class. It stays exported because the `v1` migration created it. Removing it needs a `deleted_classes` migration.
