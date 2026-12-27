# syntax=docker/dockerfile:1.19
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS frontend
ENV HUSKY=0 WRANGLER_SEND_METRICS=false
RUN npm install --global pnpm@10.12.1
WORKDIR /opt/zero
COPY --exclude=.git --from=upstream . .
ARG ZERO_ORIGIN=https://0-email-v01.microstacks.local
RUN pnpm --filter @zero/mail... --filter zero install --frozen-lockfile --ignore-scripts
COPY patch-zero-web.cjs /opt/zero/
RUN node /opt/zero/patch-zero-web.cjs
RUN sed -i '/^    oxlintPlugin(),$/d' apps/mail/vite.config.ts
RUN VITE_PUBLIC_APP_URL="$ZERO_ORIGIN" \
    VITE_PUBLIC_BACKEND_URL="$ZERO_ORIGIN" pnpm --filter @zero/mail build

FROM caddy:2 AS web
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
COPY patch-zero-auth.cjs patch-zero-models.cjs worker-config.cjs worker-runtime.cjs worker-start.sh /opt/zero/
WORKDIR /opt/zero/apps/server
COPY integration/stackhub.ts src/routes/stackhub.ts
COPY integration/stackhub-mail.ts src/lib/stackhub-mail.ts
COPY integration/stackhub-models.ts src/lib/stackhub-models.ts
RUN node /opt/zero/patch-zero-auth.cjs \
    && node /opt/zero/patch-zero-models.cjs \
    && pnpm exec wrangler deploy --dry-run --env="" --outdir .microstacks-worker \
    && test -s .microstacks-worker/main.js
# The slim image lacks a system CA bundle. Make Node's public roots available to workerd.
ENV SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
RUN mkdir -p /etc/ssl/certs \
    && node -e 'process.stdout.write(require("node:tls").rootCertificates.join("\n") + "\n")' > "$SSL_CERT_FILE"
EXPOSE 8787
CMD ["sh", "/opt/zero/worker-start.sh"]

FROM microstacks/models-codex@sha256:d78329252b3e923227298e67ef0fd3fbc50ebd92d9c411f1c84e7f054f5b4d62 AS models
WORKDIR /opt/zero-models
COPY --from=models-source server.mjs local-sso.mjs codex-device.mjs codex-tools.mjs model-preferences.mjs provider-connections.mjs models-setup-page.mjs local-connect.mjs local-owner.mjs ./
