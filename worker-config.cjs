'use strict';

const fs = require('node:fs');
const { createHmac, randomBytes } = require('node:crypto');
const ts = require('typescript');

const parsed = ts.parseConfigFileTextToJson(
  'wrangler.jsonc',
  fs.readFileSync('wrangler.jsonc', 'utf8'),
);
if (parsed.error) throw new Error('Could not parse the upstream Wrangler configuration.');
const { name, compatibility_date, compatibility_flags, env } = parsed.config;
const local = env.local;
const origin = new URL(process.env.ZERO_ORIGIN);

// Keep the upstream binding names, but never connect to its Cloudflare account.
const config = {
  name,
  main: '.microstacks-worker/main.js',
  compatibility_date,
  compatibility_flags,
  durable_objects: local.durable_objects,
  migrations: local.migrations,
  queues: local.queues,
  kv_namespaces: local.kv_namespaces,
  r2_buckets: local.r2_buckets,
  hyperdrive: local.hyperdrive.map(binding => ({
    ...binding,
    localConnectionString: process.env.DATABASE_URL,
  })),
  vars: {
    ...local.vars,
    COOKIE_DOMAIN: origin.hostname,
    VITE_PUBLIC_APP_URL: origin.origin,
    VITE_PUBLIC_BACKEND_URL: origin.origin,
    DISABLE_WORKFLOWS: 'true',
    DISABLE_CALLS: 'true',
    ZERO_MODELS_ENABLED: process.env.ZERO_MODELS_ENABLED || '',
  },
};

const credentials = {};
for (const key of [
  'BETTER_AUTH_SECRET', 'JWT_SECRET', 'REDIS_URL', 'REDIS_TOKEN',
]) {
  if (!process.env[key]) throw new Error(`Missing required setting: ${key}`);
  credentials[key] = process.env[key];
}
credentials.VOICE_SECRET = randomBytes(32).toString('hex');
const issuer = new URL(process.env.ZERO_STACKHUB_ISSUER);
if (origin.protocol !== 'https:' || issuer.protocol !== 'https:' || issuer.origin !== process.env.ZERO_STACKHUB_ISSUER) {
  throw new Error('Zero and StackHub sign-in require HTTPS origins.');
}
credentials.ZERO_STACKHUB_ISSUER = issuer.origin;
credentials.ZERO_STACKHUB_ROUTER_KEY = fs.readFileSync('/run/zero-stack/key', 'utf8').trim();
if (!/^[A-Za-z0-9_-]{43}$/.test(credentials.ZERO_STACKHUB_ROUTER_KEY)) throw new Error('Invalid StackHub router key.');
credentials.ZERO_GMAIL_INSTALLATION = createHmac('sha256', credentials.BETTER_AUTH_SECRET)
  .update('zero-shared-gmail-v1').digest('base64url');
if (process.env.ZERO_MODELS_ENABLED === '1') {
  credentials.ZERO_MODELS_KEY = fs.readFileSync('/mail-model-key/key', 'utf8').trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(credentials.ZERO_MODELS_KEY)) throw new Error('Invalid private Models key.');
}
for (const key of [
  'AUTUMN_SECRET_KEY', 'RESEND_API_KEY', 'OPENROUTER_API_KEY',
  'KEIKI_API_KEY', 'KEIKI_AGENT_ID', 'KEIKI_WEBHOOK_SECRET',
]) {
  if (process.env[key]) credentials[key] = process.env[key];
}
fs.writeFileSync('.microstacks-wrangler.json', JSON.stringify(config), { mode: 0o600 });
fs.writeFileSync('.dev.vars', Object.entries(credentials)
  .map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n') + '\n', { mode: 0o600 });
