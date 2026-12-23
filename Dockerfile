# syntax=docker/dockerfile:1.19
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS frontend
ENV HUSKY=0 WRANGLER_SEND_METRICS=false
RUN npm install --global pnpm@10.12.1
WORKDIR /opt/zero
COPY --exclude=.git --from=upstream . .
ARG ZERO_ORIGIN=http://0.email.microstacks.local
RUN pnpm --filter @zero/mail... --filter zero install --frozen-lockfile --ignore-scripts
RUN sed -i '/^    oxlintPlugin(),$/d' apps/mail/vite.config.ts
RUN VITE_PUBLIC_APP_URL="$ZERO_ORIGIN" \
    VITE_PUBLIC_BACKEND_URL="$ZERO_ORIGIN" pnpm --filter @zero/mail build

FROM caddy:2-alpine AS web
COPY Web.Caddyfile /etc/caddy/Caddyfile
COPY --from=frontend /opt/zero/apps/mail/build/client/ /srv/
COPY --from=frontend /opt/zero/LICENSE /usr/share/licenses/zero/LICENSE
RUN test -f /srv/index.html
EXPOSE 3000

FROM node:22-bookworm-slim AS api
ENV HUSKY=0 WRANGLER_SEND_METRICS=false
RUN npm install --global pnpm@10.12.1
WORKDIR /opt/zero
COPY --exclude=.git --from=upstream . .
RUN pnpm --filter @zero/server... --filter zero install --frozen-lockfile --ignore-scripts
COPY worker-config.cjs worker-start.sh /opt/zero/
WORKDIR /opt/zero/apps/server
EXPOSE 8787
CMD ["sh", "/opt/zero/worker-start.sh"]
