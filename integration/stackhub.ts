import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthEndpoint, getSessionFromCtx } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { and, eq, gt, like, lt } from 'drizzle-orm';
import { Hono } from 'hono';
import { TRPCError } from '@trpc/server';
import { createDb } from '../db';
import { connection, user, userSettings, verification } from '../db/schema';
import type { HonoContext } from '../ctx';
import { env as workerEnv } from 'cloudflare:workers';
import { browserBinding, cookie, createStackHubMail, gmailCookie, localUserId, MailServiceError, opaque,
  randomToken, sessionCookie } from '../lib/stackhub-mail';
import { availableModels, modelsEnabled, modelSetupStatus } from '../lib/stackhub-models';

const env = workerEnv as typeof workerEnv & {
  ZERO_STACKHUB_ISSUER?: string;
  ZERO_STACKHUB_ROUTER_KEY?: string;
  ZERO_GMAIL_INSTALLATION?: string;
};

export function sharedAuthEnabled() {
  return Boolean(env.ZERO_STACKHUB_ISSUER);
}

function mail() {
  if (!env.ZERO_STACKHUB_ISSUER || !env.ZERO_STACKHUB_ROUTER_KEY || !env.ZERO_GMAIL_INSTALLATION) {
    throw new Error('StackHub is not configured');
  }
  return createStackHubMail({ issuer: env.ZERO_STACKHUB_ISSUER, routerKey: env.ZERO_STACKHUB_ROUTER_KEY,
    installation: env.ZERO_GMAIL_INSTALLATION });
}

async function database<T>(run: (db: ReturnType<typeof createDb>['db']) => Promise<T>) {
  const { db, conn } = createDb(env.HYPERDRIVE.connectionString);
  try { return await run(db); }
  finally { await conn.end(); }
}

async function modelsAccess(request: Request, actor: string | undefined) {
  if (!modelsEnabled()) return 503;
  const token = cookie(request.headers, sessionCookie);
  if (!actor || !token) return 401;
  try {
    const identity = await mail().identity(request.headers);
    if (!identity || localUserId(identity) !== actor) return 403;
    return modelSetupStatus(token);
  } catch {
    return 503;
  }
}

export async function requireZeroModels(request: Request, actor: string) {
  const status = await modelsAccess(request, actor);
  if (status === 204) return;
  if (status === 401 || status === 403) throw new TRPCError({ code: 'FORBIDDEN',
    message: 'Sign in as the owner of this Models connection.' });
  throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Choose a default model in Models.' });
}

export async function authorizeZeroAgent(request: Request, actor: string | undefined) {
  const path = new URL(request.url).pathname;
  const match = /^\/agents\/zero-agent\/(general|[a-f0-9-]{36})(?:\/|$)/.exec(path);
  if (!actor || !match || (request.headers.has('origin') && request.headers.get('origin') !== env.VITE_PUBLIC_APP_URL)) {
    return false;
  }
  if (match[1] === 'general') return true;
  const mailbox = await database(db => db.query.connection.findFirst({
    columns: { id: true }, where: and(eq(connection.id, match[1]), eq(connection.userId, actor)),
  }));
  return Boolean(mailbox) && await modelsAccess(request, actor) === 204;
}

export function stackHubSessionPlugin(): BetterAuthPlugin {
  return { id: 'zero-stackhub-session', endpoints: {
    stackHubSession: createAuthEndpoint('/stack-session', { method: 'GET', requireHeaders: true }, async ctx => {
      const identity = await mail().identity(ctx.headers ?? new Headers());
      if (!identity) throw ctx.redirect('/login');
      const id = localUserId(identity);
      const profile = await database(db => db.transaction(async tx => {
        const now = new Date();
        await tx.insert(user).values({ id, name: identity.name || identity.email, email: identity.email.toLowerCase(),
          emailVerified: false, createdAt: now, updatedAt: now }).onConflictDoNothing();
        const row = await tx.query.user.findFirst({ where: eq(user.id, id) });
        if (!row) return null;
        await tx.insert(userSettings).values({ id: crypto.randomUUID(), userId: id, createdAt: now, updatedAt: now })
          .onConflictDoNothing();
        return row;
      }));
      if (!profile) throw new APIError('CONFLICT', { message: 'This email already belongs to another Zero account.' });
      const adapter = ctx.context.internalAdapter;
      const current = await getSessionFromCtx(ctx);
      if (current && current.user.id !== id) await adapter.deleteSession(current.session.token);
      const session = current?.user.id === id ? current.session : await adapter.createSession(id, ctx);
      if (!session) throw new APIError('INTERNAL_SERVER_ERROR', { message: 'Could not create a Zero session.' });
      await setSessionCookie(ctx, { session, user: profile });
      ctx.setHeader('Cache-Control', 'no-store');
      throw ctx.redirect('/api/stack/mailbox');
    }),
  } };
}

const security = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
const redirect = (location: string, clear = false) => new Response(null, { status: 303,
  headers: { ...security, Location: location, ...(clear && { 'Set-Cookie': gmailAttemptCookie('', 0) }) } });
const gmailAttemptCookie = (value: string, age: number) =>
  `${gmailCookie}=${value}; Max-Age=${age}; Path=/; Secure; HttpOnly; SameSite=Lax`;

function page(title: string, content: string, status = 200, extra: Record<string, string> = {}, script = '') {
  const nonce = randomToken();
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style nonce="${nonce}">body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:24px;box-sizing:border-box;background:#101010;color:#fafafa;font:16px/1.5 system-ui,sans-serif}main{width:min(100%,400px)}h1{margin:0 0 12px;font-size:30px}p{color:#bdbdbd}button{padding:10px 16px;border-radius:6px;border:0;font:inherit;font-weight:600;cursor:pointer}a{color:#ddd}form+form{margin-top:12px}.secondary{background:none;color:#ccc;padding-left:0}</style>
<main><h1>${title}</h1>${content}</main>${script ? `<script nonce="${nonce}">${script}</script>` : ''}</html>`, {
    status, headers: { ...security, 'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'`,
      ...extra },
  });
}
const failed = (retry = true, message = 'Return to Zero to try connecting Gmail again.', clear = false) =>
  page('Gmail was not connected', `<p>${message}</p><a href="/api/stack/mailbox?manage=1">Return to Zero</a>`,
    retry ? 409 : 503, clear ? { 'Set-Cookie': gmailAttemptCookie('', 0) } : {});

function gmailFailure(route: 'start' | 'complete', step: string, error?: unknown) {
  const detail = error instanceof MailServiceError ? error.status : 'unavailable';
  console.warn('[zero-gmail]', route, step, detail);
}

export const zeroStackRoutes = new Hono<HonoContext>()
  .get('/login', async c => {
    if (!sharedAuthEnabled()) return c.notFound();
    try { return await mail().proxy(c.req.raw, '/login'); }
    catch { return page('StackHub sign-in unavailable', '<a href="/login">Back to sign-in</a>', 503); }
  })
  .get('/models-complete', async c => {
    if (!modelsEnabled()) return c.notFound();
    try { return await mail().proxy(c.req.raw, '/login/complete'); }
    catch { return page('Models unavailable', '<a href="/models/connect">Back to Models</a>', 503); }
  })
  .get('/models/status', async c => {
    if (!modelsEnabled()) return c.notFound();
    const access = await modelsAccess(c.req.raw, c.var.sessionUser?.id);
    if (access === 204) return c.json(await availableModels(), 200, security);
    const status = access === 401 || access === 403 ? 'session'
      : access === 409 ? 'setup' : 'unavailable';
    return c.json({ status, models: [] }, 200, security);
  })
  .get('/mailbox', async c => {
    if (!sharedAuthEnabled()) return c.notFound();
    if (!c.var.sessionUser || !cookie(c.req.raw.headers, sessionCookie)) return redirect('/login');
    const id = c.var.sessionUser.id;
    const linked = await database(db => db.query.connection.findFirst({
      columns: { id: true }, where: eq(connection.userId, id),
    }));
    if (linked && c.req.query('manage') !== '1') return redirect('/mail/inbox');
    return page('Connect Gmail', '<p>Choose the mailbox you want to use in Zero.</p>' +
      '<form method="post" action="/api/stack/gmail/start"><button type="submit">Connect Gmail</button></form>' +
      (linked ? '<p><a href="/mail/inbox">Back to mail</a></p>' : '') +
      (modelsEnabled() ? '<p><a href="/models/connect">Models</a></p>' : '') +
      '<form method="post" action="/api/stack/logout"><button class="secondary" type="submit">Sign out</button></form>',
      // Preserve Origin on local form POSTs without sending referrers to other sites.
      200, { 'Referrer-Policy': 'same-origin' });
  })
  .post('/gmail/start', async c => {
    if (!sharedAuthEnabled()) return c.notFound();
    const req = c.req.raw;
    if (req.headers.get('origin') !== env.VITE_PUBLIC_APP_URL) return c.text('Forbidden', 403);
    const actor = c.var.sessionUser?.id;
    if (!actor) return redirect('/login');
    let step = 'verify-session';
    try {
      const broker = mail();
      // Verify the browser's StackHub identity before requesting the one-time proof.
      const identity = await broker.identity(req.headers);
      if (!identity || localUserId(identity) !== actor) return redirect('/login');
      step = 'request-proof';
      const verified = await broker.identity(req.headers, true);
      if (!verified?.proof || localUserId(verified) !== actor) return redirect('/login');
      const verifier = randomToken();
      step = 'start-authorization';
      const pending = await broker.begin(verified.proof, verifier);
      const nonce = randomToken();
      const binding = new Headers({ Cookie: `${sessionCookie}=${cookie(req.headers, sessionCookie)}; ${gmailCookie}=${nonce}` });
      step = 'save-attempt';
      await database(async db => {
        await db.delete(verification).where(and(like(verification.identifier, 'zero-mail:%'), lt(verification.expiresAt, new Date())));
        await db.insert(verification).values({ id: pending.id, identifier: 'zero-mail:' + browserBinding(binding, actor),
          value: verifier, expiresAt: new Date(Date.now() + 5 * 60_000) });
      });
      // The form uses a validated broker URL and an opaque, one-use handoff.
      return page('Connecting Gmail', `<form method="post" action="${pending.authorization}"><input type="hidden" name="handoff" value="${pending.handoff}"><button>Continue to Google</button></form>`,
        200, { 'Set-Cookie': gmailAttemptCookie(nonce, 300), 'Referrer-Policy': 'origin' }, 'document.forms[0].submit()');
    } catch (error) {
      gmailFailure('start', step, error);
      return failed(false);
    }
  })
  .get('/gmail/complete', async c => {
    if (!sharedAuthEnabled()) return c.notFound();
    const req = c.req.raw;
    const actor = c.var.sessionUser?.id;
    const attempts = new URL(req.url).searchParams.getAll('attempt');
    if (!actor) return redirect('/login', true);
    const binding = browserBinding(req.headers, actor);
    if (attempts.length !== 1 || !opaque.test(attempts[0]) || !binding) {
      gmailFailure('complete', 'unbound-return');
      return failed(true, 'This Gmail request was not started in this browser session. Start a new connection in Zero.');
    }
    const id = attempts[0];
    let step = 'verify-session';
    try {
      const broker = mail();
      const identity = await broker.identity(req.headers);
      if (!identity || localUserId(identity) !== actor) return redirect('/login', true);
      const where = and(eq(verification.id, id), eq(verification.identifier, 'zero-mail:' + binding),
        gt(verification.expiresAt, new Date()));
      step = 'find-attempt';
      const pending = await database(db => db.query.verification.findFirst({ where, columns: { id: true } }));
      if (!pending) {
        gmailFailure('complete', 'attempt-not-found');
        return failed(true, 'This Gmail request has expired or was already used. Start a new connection in Zero.');
      }
      step = 'check-authorization';
      const status = await broker.status(id);
      if (status === 'pending') {
        gmailFailure('complete', 'authorization-pending');
        return failed(true, 'Gmail authorization is not finished. Complete the Google prompt, then return to Zero.');
      }
      step = 'consume-attempt';
      const [consumed] = await database(db => db.delete(verification).where(where).returning({ verifier: verification.value }));
      if (!consumed || !opaque.test(consumed.verifier)) return failed();
      if (status !== 'ready') {
        gmailFailure('complete', 'authorization-denied');
        return failed(true, 'StackHub could not obtain Gmail access. Try again and grant all requested Gmail permissions.', true);
      }
      step = 'redeem-authorization';
      const token = await broker.redeem(id, consumed.verifier);
      if (!token.refresh_token) throw new Error('Gmail refresh grant missing');
      step = 'get-gmail-profile';
      const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
        headers: { Authorization: 'Bearer ' + token.access_token }, redirect: 'manual', signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) throw new MailServiceError('Gmail mailbox lookup failed', response.status);
      const profile = await response.json() as { emailAddress: string };
      if (typeof profile.emailAddress !== 'string' || profile.emailAddress.length > 254 ||
          !/^[^\s@]+@[^\s@]+$/.test(profile.emailAddress)) throw new Error('Invalid Gmail mailbox');
      const email = profile.emailAddress.toLowerCase();
      const grant = { accessToken: token.access_token, refreshToken: token.refresh_token,
        scope: token.scope, expiresAt: new Date(token.expiry_date), updatedAt: new Date() };
      step = 'save-mailbox';
      await database(db => db.transaction(async tx => {
        const [mailbox] = await tx.insert(connection).values({ ...grant, id: crypto.randomUUID(), userId: actor,
          providerId: 'google', email, name: email, createdAt: new Date() }).onConflictDoUpdate({
          target: [connection.userId, connection.email], set: grant, setWhere: eq(connection.providerId, 'google'),
        }).returning({ id: connection.id });
        if (!mailbox) throw new Error('Mailbox belongs to another provider');
        await tx.update(user).set({ defaultConnectionId: mailbox.id }).where(eq(user.id, actor));
      }));
      return redirect('/mail/inbox', true);
    } catch (error) {
      gmailFailure('complete', step, error);
      return failed(false);
    }
  })
  .post('/logout', async c => {
    if (!sharedAuthEnabled()) return c.notFound();
    const req = c.req.raw;
    if (req.headers.get('origin') !== env.VITE_PUBLIC_APP_URL) return c.text('Forbidden', 403);
    const native = await c.var.auth.api.signOut({ headers: req.headers, asResponse: true });
    return zeroStackSignOut(req, native, true);
  });

export async function zeroStackSignOut(req: Request, native: Response, navigate = false) {
  if (!native.ok || !sharedAuthEnabled()) return native;
  if (req.headers.get('origin') !== env.VITE_PUBLIC_APP_URL) return native;
  const gateway = await mail().proxy(req, '/logout').catch(() => null);
  const headers = new Headers(native.headers);
  if (gateway?.status === 303) {
    for (const value of gateway.headers.getSetCookie()) headers.append('Set-Cookie', value);
  } else {
    headers.append('Set-Cookie', `${sessionCookie}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax`);
  }
  headers.append('Set-Cookie', gmailAttemptCookie('', 0));
  if (navigate) {
    headers.set('Location', '/login');
    return new Response(null, { status: 303, headers });
  }
  return new Response(native.body, { status: native.status, headers });
}

export const sharedGmailRefresh = (handle: string) => mail().refresh(handle);
