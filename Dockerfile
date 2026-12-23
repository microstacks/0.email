# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS source
ENV HUSKY=0 WRANGLER_SEND_METRICS=false
RUN npm install --global pnpm@10.12.1
WORKDIR /opt/zero
COPY --from=upstream . .
RUN pnpm install --frozen-lockfile --ignore-scripts

FROM source AS frontend
ARG ZERO_ORIGIN
RUN test -n "$ZERO_ORIGIN" && VITE_PUBLIC_APP_URL="$ZERO_ORIGIN" \
    VITE_PUBLIC_BACKEND_URL="$ZERO_ORIGIN" pnpm --filter @zero/mail build

FROM caddy:2-alpine AS web
COPY Web.Caddyfile /etc/caddy/Caddyfile
COPY --from=frontend /opt/zero/apps/mail/build/client/ /srv/
COPY --from=frontend /opt/zero/LICENSE /usr/share/licenses/zero/LICENSE
RUN test -f /srv/index.html
EXPOSE 3000

FROM source AS api
COPY worker-config.cjs worker-start.sh /opt/zero/
WORKDIR /opt/zero/apps/server
EXPOSE 8787
CMD ["sh", "/opt/zero/worker-start.sh"]
