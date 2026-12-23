# 0.email on Microstacks

This stack packages [Mail-0/Zero](https://github.com/Mail-0/Zero) at
`4b642dfd9890a1fdcb1b98a177fe74ca3142c445`. It is a webmail client,
not a mail server.

```text
Caddy router :80
  /             Zero web app :3000 (React Router SPA)
  /zero-worker  Zero API :8787 (Wrangler/workerd)
    /postgres   PostgreSQL 17 :5432
    /redis-http Upstash-compatible HTTP bridge :8079
      /valkey   Valkey 8 :6379
```

Caddy forwards the public API paths without losing their original prefix. The
internal worker namespace, PostgreSQL, and the cache aren't public routes.
The worker applies upstream Drizzle migrations before serving traffic. Use
one API instance: its volume holds local Worker state, including Durable
Objects, KV, and R2. Back up that volume and PostgreSQL.

## Local preview

1. Set values from `.env.example` in your shell. Generate independent random
   secrets locally. For Google OAuth, enable Gmail and People APIs and register
   `<ZERO_ORIGIN>/api/auth/callback/google`. Google restricts callback
   origins; for real sign-in use an allowed HTTPS test origin.
2. Run `sh build.sh`. Build on the Microstacks runtime's Docker engine, or
   transfer the two built images to that engine with `docker save` and
   `docker load`. Rebuild the web image if the public origin changes. For
   multi-node use, push the images to a registry and set `ZERO_WEB_IMAGE`
   and `ZERO_API_IMAGE` to accessible image references.
3. Run `sh stack.sh`, then `stack deploy zero zero.microstacks.local`. Change
   the deployment domain to match your origin. For HTTPS, configure TLS on
   the ingress in front of the Caddy router.
4. Check `stack ps -r zero.microstacks.local`, the web page at `/`, and the
   API at `/health` and `/api/public/providers`.

This first pass uses local Worker bindings, not upstream's hosted Cloudflare
resources. Workers AI and Vectorize workflows are disabled for the local
preview. Feature-specific integrations such as Keiki, Autumn, Resend, and
OpenRouter are not provisioned. Do not commit credentials or pack a stack
configured with real secrets. The upstream source is licensed under MIT.
