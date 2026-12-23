'use strict';

const fs = require('node:fs');
const { randomBytes } = require('node:crypto');
const ts = require('typescript');

const parsed = ts.parseConfigFileTextToJson(
  'wrangler.jsonc',
  fs.readFileSync('wrangler.jsonc', 'utf8'),
);
if (parsed.error) throw new Error('Could not parse the upstream Wrangler configuration.');
const { name, main, compatibility_date, compatibility_flags, env } = parsed.config;
const local = env.local;
const origin = new URL(process.env.ZERO_ORIGIN);

// Keep the upstream binding names, but never connect to its Cloudflare account.
const config = {
  name,
  main,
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
let oauth = {};
try {
  oauth = JSON.parse(fs.readFileSync('/run/zero/oauth.json', 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw new Error('Invalid /run/zero/oauth.json.');
}
if (!oauth || typeof oauth !== 'object' || Array.isArray(oauth)) {
  throw new Error('/run/zero/oauth.json must contain an object.');
}
const googleId = process.env.GOOGLE_CLIENT_ID || oauth.GOOGLE_CLIENT_ID;
const googleSecret = process.env.GOOGLE_CLIENT_SECRET || oauth.GOOGLE_CLIENT_SECRET;
if (googleId || googleSecret) {
  if (typeof googleId !== 'string' || !googleId || typeof googleSecret !== 'string' || !googleSecret) {
    throw new Error('Google sign-in requires both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.');
  }
  credentials.GOOGLE_CLIENT_ID = googleId;
  credentials.GOOGLE_CLIENT_SECRET = googleSecret;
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
