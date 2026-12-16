# syntax=docker/dockerfile:1

# Network Operations Agent — container image
#
# Targets:
#   test    type-check, unit tests and dashboard build   (docker build --target test .)
#   dev     local Worker + dashboard on :8787            (docker compose up)
#   deploy  wrangler deploy using an API token           (docker compose run --rm deploy)
#
# Secrets (.dev.vars, .env) are never copied into the image: see .dockerignore.

ARG NODE_VERSION=24

# ---------- base: dependencies + source ----------
# Debian (glibc) rather than Alpine: the workerd runtime used by `wrangler dev` needs glibc.
FROM node:${NODE_VERSION}-bookworm-slim AS base
RUN apt-get update \
	&& apt-get install -y --no-install-recommends ca-certificates \
	&& rm -rf /var/lib/apt/lists/*

ENV CI=true \
	WRANGLER_SEND_METRICS=false \
	NODE_ENV=development

WORKDIR /app
RUN chown node:node /app
USER node

# Install dependencies first so this layer is cached until package files change.
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY --chown=node:node . .
# Local Durable Object state lives here; created now so a mounted volume inherits node ownership.
RUN mkdir -p .wrangler

# ---------- test: fails the build if anything is broken ----------
FROM base AS test
RUN npm run typecheck && npm test && npm run build:dashboard
CMD ["sh", "-c", "npm run typecheck && npm test"]

# ---------- dev: wrangler dev, reachable from the host ----------
# Workers AI only runs remotely. With CLOUDFLARE_API_TOKEN set, investigations use the real model;
# without it, wrangler starts with remote bindings disabled and the app's plain-text fallback is used.
FROM base AS dev
EXPOSE 8787
CMD ["sh", "-c", "if [ -n \"$CLOUDFLARE_API_TOKEN\" ]; then exec npx wrangler dev --ip 0.0.0.0 --port 8787 --test-scheduled; else echo 'CLOUDFLARE_API_TOKEN not set: Workers AI disabled, investigations use the plain-text summary'; exec npx wrangler dev --local --ip 0.0.0.0 --port 8787 --test-scheduled; fi"]

# ---------- deploy: needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID at runtime ----------
FROM base AS deploy
CMD ["npx", "wrangler", "deploy"]
