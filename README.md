# 0.email on Microstacks

This native Microstacks Block Stack packages [Mail-0/Zero](https://github.com/Mail-0/Zero)
at `4b642dfd9890a1fdcb1b98a177fe74ca3142c445`. The root `.stack` defines
the router and each `.block` defines a block. Zero is a webmail client, not a
mail server.

```text
Caddy router :80
  /             Zero web app :3000 (React Router SPA)
  /zero-worker  Zero API :8787 (Wrangler/workerd)
    /credentials  Generated secrets :7373
    /postgres     PostgreSQL 17 :5432
      /credentials  Link to generated secrets
    /redis-http   Upstash-compatible HTTP bridge :8079
      /credentials  Link to generated secrets
      /valkey       Valkey 8 :6379
```

Caddy forwards the public API paths without losing their original prefix. The
internal worker namespace, PostgreSQL, and the cache aren't public routes.
The worker applies upstream Drizzle migrations before serving traffic. Use
one API instance: its volume holds local Worker state, including Durable
Objects, KV, and R2. Back up that volume, PostgreSQL, and the credentials
volume together.

## Local preview

Build the two application images from the pinned source. The helper builds
images only; it does not generate or assemble the stack.

```sh
ZERO_ORIGIN=http://zero.microstacks.local sh build.sh
```

Make `zero-web:4b642df` and `zero-api:4b642df` available to the Microstacks
Docker engine. If you built them with a separate engine, use `docker save`
and `docker load` to transfer them. For multiple nodes, publish both images
to an accessible registry and update their `.block` references.

From the repository root, deploy the checked-in definition directly:

```sh
stack deploy --stack . 0.email zero.microstacks.local
stack ps -r zero.microstacks.local
```

Check `/`, `/health`, and `/api/public/providers`. For a different public
origin, rebuild the web image with that origin and set the same `ZERO_ORIGIN`
in `zero-worker/.block`. Keep `0.email` as the definition name; the
credential links use it. For HTTPS, terminate TLS in front of the router.

## Google sign-in

The stack generates independent PostgreSQL, Redis, and authentication
secrets at deployment. To connect Gmail, enable Gmail and People APIs and
register `<ZERO_ORIGIN>/api/auth/callback/google` in your Google OAuth
client. Use a Google-approved origin and mount `oauth.json` in the
`zero-oauth` volume under `/run/zero`. The file takes two keys:
`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Keep it out of Git.

This first pass uses local Worker bindings, not upstream's hosted Cloudflare
resources. Workers AI and Vectorize workflows are disabled for the local
preview. Feature-specific integrations such as Keiki, Autumn, Resend, and
OpenRouter are not provisioned. The upstream source is licensed under MIT.
