# 0.email on Microstacks

This local preview packages [Mail-0/Zero v0.1](https://github.com/Mail-0/Zero/releases/tag/v0.1)
at `3136e8604ad0818a0b3df32f217e9eaaab2dae68`. The root `.stack` defines
the router and each `.block` defines a block. Zero is a webmail client, not a
mail server.

```text
Caddy router :80 / :443
  /             Zero web app :3000 (React Router SPA)
  /models       Shared Models setup :18194; private inference :18193
  /zero-worker  Zero API :8787 (Wrangler/workerd)
    /credentials  Generated secrets :7373
    /stack-auth   StackHub session service :18191
    /google-auth  Shared Gmail authorization :18190
    /postgres     PostgreSQL 17 :5432
      /credentials  Link to generated secrets
    /redis-http   Upstash-compatible HTTP bridge :8079
      /credentials  Link to generated secrets
      /valkey       Valkey 8 :6379
```

The web block forwards public API paths to the worker's private loopback
endpoint without rewriting them. The internal worker namespace, PostgreSQL,
and the cache aren't public routes.
The worker applies upstream Drizzle migrations before serving traffic. Use
one API instance: its volume holds local Worker state, including Durable
Objects, KV, and R2. Back up that volume, PostgreSQL, and the credentials
volume together.

## Local preview

With Microstacks installed, build the released version in the target Docker
engine, then deploy this local stack:

```sh
ZERO_ORIGIN=https://0-email-v01.microstacks.local sh build.sh
stack deploy --stack . 0.email 0-email-v01.microstacks.local
stack ps -r 0-email-v01.microstacks.local
```

Check `/`, `/health`, and `/api/auth/get-session` at
`https://0-email-v01.microstacks.local`. The gateway uses the Sandbox trusted
wildcard certificate. This preview uses separate volumes
from the published stack and does not modify an existing deployment.

To use a different public origin, rebuild the web image with that origin and set the same
`ZERO_ORIGIN` in `zero-worker/.block`. Keep `0.email` as the definition
name; the credential links use it. Also update the gateway host and the
StackHub Auth block's public origin if you change the hostname.

## Sign in and connect Gmail

Choose **Sign in with StackHub**, then **Connect Gmail**. The first step
creates a 0.email session without granting mail access. Gmail consent uses
StackHub's shared Gmail API profile and hosted callback. Users do not need a
Google client, client secret, or local callback registration. 0.email calls
Gmail directly and renews the Google access token through the shared profile.
Disconnecting in 0.email removes the local connection. Revoke Google consent
in your Google Account to remove the provider grant.

## Connect models

After StackHub sign-in, choose **Connect ChatGPT** on the Models page, complete
the device code flow, and select a default model. No provider API key is needed.
You can also open `/models/connect` later or skip model setup to use mail alone.
The default serves drafting, subject generation, search queries, and the
mail assistant. The assistant has read-only mailbox tools in this preview.
The chat header lists the connected models. Choosing one affects that chat
without changing the default used for drafting and search.

Zero uses the same Models block as DaMail but stores its own provider session.
The first StackHub account to open Models becomes its owner. Zero checks that
identity before sending model requests. The model and Gmail connections are
independent; changing a model or redeploying with the same volumes does not
require Gmail consent again.

This first pass uses local Worker bindings, not upstream's hosted Cloudflare
resources. Workers AI and Vectorize workflows are disabled for the local
preview. Feature-specific integrations such as Keiki, Autumn, Resend, and
OpenRouter are not provisioned. The upstream source is licensed under MIT.
