# syntax=docker/dockerfile:1
# API image: build with dev deps, run with production deps only, as a non-root user.
# Build context: the repo root (see docker-compose.yml).

FROM node:22-slim AS pnpm
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/

# The optional "build_ca" secret is an extra CA bundle for building behind a TLS-intercepting
# proxy. A normal VPS does not need it; when absent the install runs as usual.
FROM pnpm AS build
RUN --mount=type=secret,id=build_ca \
    if [ -s /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi; \
    pnpm install --frozen-lockfile --filter @aghora/api...
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @aghora/api build

FROM pnpm AS prod-deps
RUN --mount=type=secret,id=build_ca \
    if [ -s /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi; \
    pnpm install --frozen-lockfile --prod --filter @aghora/api

FROM node:22-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    FILES_DIR=/data/files
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/apps/api/dist ./apps/api/dist
# Uploads live on a volume mounted here; a new volume takes this directory's owner.
RUN mkdir -p /data/files && chown node:node /data/files
USER node
WORKDIR /app/apps/api
EXPOSE 3000
# On start: migrations, idempotent seed, then listen (src/server.ts).
CMD ["node", "dist/server.js"]
