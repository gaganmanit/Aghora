# syntax=docker/dockerfile:1
# Web image: build the PWA with Node, serve it (and proxy /api) with Caddy.
# Build context: the repo root (see docker-compose.yml).

FROM node:22-slim AS build
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
# Optional "build_ca" secret: see api.Dockerfile.
RUN --mount=type=secret,id=build_ca \
    if [ -s /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi; \
    pnpm install --frozen-lockfile --filter @aghora/web...
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN pnpm --filter @aghora/web build

FROM caddy:2-alpine
# Run as an unprivileged user; the caddy binary already has cap_net_bind_service for 80/443.
RUN addgroup -S caddy && adduser -S -G caddy -H -s /sbin/nologin caddy \
    && mkdir -p /data /config /var/lib/aghora-web/assets \
    && chown -R caddy:caddy /data /config /var/lib/aghora-web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/web/dist /srv
COPY deploy/asset-retain.sh /usr/local/bin/asset-retain
COPY deploy/web-start.sh /usr/local/bin/web-start
# /srv/assets -> /opt/aghora-web-run/assets -> the retained volume. web-start re-points the
# second link at the image's own copy if retention fails, so the server always starts.
RUN mv /srv/assets /opt/aghora-public-assets \
    && mkdir -p /opt/aghora-web-run \
    && ln -s /var/lib/aghora-web/assets /opt/aghora-web-run/assets \
    && chown -h caddy:caddy /opt/aghora-web-run /opt/aghora-web-run/assets \
    && ln -s /opt/aghora-web-run/assets /srv/assets \
    && chmod 755 /usr/local/bin/asset-retain /usr/local/bin/web-start
USER caddy
CMD ["web-start", "caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
