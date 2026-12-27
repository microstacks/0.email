'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { createServer } = require('node:http');
const { mkdirSync, writeFileSync } = require('node:fs');

const origin = process.env.ZERO_ORIGIN;
const issuer = process.env.ZERO_STACKHUB_ISSUER;
const authKey = 'a'.repeat(43);
const authCookie = '__Host-stackhub_session=' + 'b'.repeat(43);
const attempt = 'c'.repeat(43);
const handoff = 'd'.repeat(43);
const refresh = 'pipes_' + 'f'.repeat(43);
const modelKey = 'm'.repeat(43);
const alternateModel = 'chatgpt/fixture-alternate';
const gmailScopes = ['https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/gmail.settings.basic'];
const local = 'http://127.0.0.1:8787';
const json = (res, data, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));

async function main() {
  mkdirSync('/run/zero-stack', { recursive: true, mode: 0o700 });
  writeFileSync('/run/zero-stack/key', authKey, { mode: 0o600 });
  mkdirSync('/mail-model-key', { recursive: true, mode: 0o700 });
  writeFileSync('/mail-model-key/key', modelKey, { mode: 0o600 });
  process.env.ZERO_MODELS_ENABLED = '1';
  const auth = createServer((req, res) => {
    if (req.url === '/logout') return res.writeHead(303, { Location: '/' }).end();
    if (req.url === '/login/complete') {
      if (req.method !== 'GET') return res.writeHead(405).end();
      return res.writeHead(303, { Location: req.headers.cookie === authCookie ? '/api/auth/stack-session' : '/login' }).end();
    }
    if (req.headers.cookie !== authCookie || req.headers.authorization !== 'Bearer ' + authKey) {
      return json(res, {}, 401);
    }
    return json(res, { issuer, subject: 'user_test', email: 'zero-fixture@example.test', name: 'Zero Fixture',
      ...(req.url === '/session?proof=mail' && { proof: 'stack_mail_' + 'e'.repeat(43) }) });
  }).listen(18191, '127.0.0.1');
  let authorizationStatus = 'pending';
  let challenge;
  let redemptions = 0;
  const gmail = createServer(async (req, res) => {
    if (req.url === '/attempts/' + attempt) return json(res, { status: authorizationStatus });
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.url === '/token') {
      const form = new URLSearchParams(Buffer.concat(chunks).toString());
      if (form.get('grant_type') === 'refresh_token' && form.get('refresh_token') === refresh) {
        return json(res, { access_token: 'fixture-access', expires_in: 3600 });
      }
      const verifier = form.get('code_verifier');
      if (form.get('code') !== attempt || form.get('client_id') !== 'microstacks-mail' ||
          form.get('grant_type') !== 'authorization_code' || !verifier ||
          createHash('sha256').update(verifier).digest('base64url') !== challenge) {
        return json(res, { error: 'invalid_grant' }, 400);
      }
      redemptions++;
      return json(res, { access_token: 'fixture-access', refresh_token: refresh,
        expires_in: 3600, scope: ['openid', ...gmailScopes].join(' ') });
    }
    if (req.url !== '/attempts') return json(res, {}, 404);
    const body = JSON.parse(Buffer.concat(chunks));
    if (body.browser_handoff !== true || !/^[A-Za-z0-9_-]{43}$/.test(body.challenge) ||
        !body.proof?.startsWith('stack_mail_') || !Array.isArray(body.scopes) ||
        !['openid', ...gmailScopes].every(scope => body.scopes.includes(scope))) {
      return json(res, {}, 400);
    }
    challenge = body.challenge;
    return json(res, { id: attempt, handoff, authorization: issuer + '/api/mail/gmail-api/handoff/' + attempt }, 201);
  }).listen(18190, '127.0.0.1');
  const request = (path, opts) => fetch(local + path, { redirect: 'manual', signal: AbortSignal.timeout(7000), ...opts });
  let worker;
  let profileRequests = 0;
  let modelAllowed = false;
  let modelSelected = false;
  const modelRequests = [];
  try {
    const options = { cwd: '/opt/zero/apps/server', stdio: 'inherit', timeout: 20000 };
    execFileSync('node', ['/opt/zero/worker-config.cjs'], options);
    execFileSync('pnpm', ['db:migrate'], options);
    const { createRuntime } = require('/opt/zero/worker-runtime.cjs');
    worker = createRuntime({ outboundService: async req => {
      const url = new URL(req.url);
      if (['http://127.0.0.1:18190', 'http://127.0.0.1:18191', new URL(process.env.REDIS_URL).origin].includes(url.origin)) {
        return fetch(req.url, { method: req.method, headers: Object.fromEntries(req.headers),
          body: req.body ? await req.arrayBuffer() : undefined, redirect: 'manual' });
      }
      if (url.href === 'https://gmail.googleapis.com/gmail/v1/users/me/profile' &&
          req.headers.get('authorization') === 'Bearer fixture-access') {
        profileRequests++;
        return Response.json({ emailAddress: 'fixture-mailbox@example.test' });
      }
      if (url.hostname === 'gmail.googleapis.com' && url.pathname === '/gmail/v1/users/me/threads') {
        return Response.json({ threads: [], resultSizeEstimate: 0 });
      }
      if (url.href === 'http://127.0.0.1:18194/_models/local-ready') {
        assert.equal(req.headers.get('cookie'), authCookie);
        return new Response(null, { status: modelAllowed ? 204 : 403 });
      }
      if (url.href === 'http://127.0.0.1:18193/v1/models') {
        assert.equal(req.headers.get('authorization'), 'Bearer ' + modelKey);
        return Response.json({ data: modelSelected ? [{ id: 'models/default' }, { id: alternateModel, name: 'Fixture alternate' }] : [] });
      }
      if (url.href === 'http://127.0.0.1:18193/v1/chat/completions') {
        assert.equal(req.headers.get('authorization'), 'Bearer ' + modelKey);
        assert.equal(req.headers.get('cookie'), null);
        const body = await req.json();
        assert.equal(body.model, body.stream === true ? alternateModel : 'models/default');
        modelRequests.push(body);
        if (body.stream === true) {
          const chunk = (delta, reason) => ({ id: 'chatcmpl-stream', object: 'chat.completion.chunk',
            created: 1, model: 'models/default', choices: [{ index: 0, delta, finish_reason: reason }] });
          return new Response([
            chunk({ role: 'assistant', content: 'Fixture streamed reply' }, null),
            chunk({}, 'stop'),
          ].map(item => 'data: ' + JSON.stringify(item) + '\n\n').join('') + 'data: [DONE]\n\n',
          { headers: { 'Content-Type': 'text/event-stream' } });
        }
        const content = body.response_format ? '{"query":"is:unread subject:fixture"}' : 'Fixture subject';
        return Response.json({
          id: 'chatcmpl-fixture', created: 1, model: 'models/default',
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
        });
      }
      return new Response(null, { status: 502 });
    } });
    await worker.ready;
    assert.equal((await request('/health')).status, 200, 'Zero worker should be ready');
    const setupDone = await request('/api/stack/models-complete', { headers: { Cookie: authCookie } });
    assert.equal(setupDone.status, 303);
    assert.equal(setupDone.headers.get('location'), '/api/auth/stack-session', 'Models Continue should return to Zero sign-in');
    const native = await request('/api/auth/stack-session', { headers: { Cookie: authCookie } });
    assert.equal(native.status, 302, 'a verified StackHub session should create a Zero session');
    assert.equal(native.headers.get('location'), '/api/stack/mailbox');
    const appCookie = native.headers.getSetCookie().map(item => item.split(';')[0]).join('; ');
    assert.match(appCookie, /session_token=/);
    const headers = { Cookie: authCookie + '; ' + appCookie };
    const current = await request('/api/auth/get-session', { headers });
    assert.equal((await current.json()).user.email, 'zero-fixture@example.test');

    const mailbox = await request('/api/stack/mailbox', { headers });
    assert.equal(mailbox.status, 200);
    assert.equal(mailbox.headers.get('referrer-policy'), 'same-origin',
      'the mailbox page must allow the browser to send Origin on its same-site form POST');
    assert.match(await mailbox.text(), /Connect Gmail/);
    const opaqueOrigin = await request('/api/stack/gmail/start', {
      method: 'POST', headers: { ...headers, Origin: 'null' },
    });
    assert.equal(opaqueOrigin.status, 403, 'the endpoint must still reject an opaque origin');
    const start = await request('/api/stack/gmail/start', { method: 'POST', headers: { ...headers, Origin: origin } });
    assert.equal(start.status, 200, 'signed-in Zero users should get a shared Gmail handoff');
    assert.match(await start.text(), /\/api\/mail\/gmail-api\/handoff\//);
    const gmailCookie = start.headers.get('set-cookie');
    assert.match(gmailCookie, /__Host-zero_gmail=[A-Za-z0-9_-]{43};/);
    const completion = '/api/stack/gmail/complete?attempt=' + attempt;
    const bound = { Cookie: headers.Cookie + '; ' + gmailCookie.split(';')[0] };
    const mismatch = await request(completion, { headers });
    assert.equal(mismatch.status, 409, 'a return without the matching browser attempt must not grant mailbox access');
    assert.equal((await request(completion, { headers: bound })).status, 409, 'pending consent must not be redeemed');
    authorizationStatus = 'ready';
    const completed = await request(completion, { headers: bound });
    assert.equal(completed.status, 303, 'Gmail consent must create the mailbox and redirect to mail');
    assert.equal(completed.headers.get('location'), '/mail/inbox');
    assert.match(completed.headers.get('set-cookie'), /__Host-zero_gmail=; Max-Age=0/);
    assert.equal((await request('/api/stack/mailbox', { headers })).headers.get('location'), '/mail/inbox');
    assert.equal((await request(completion, { headers: bound })).status, 409, 'the same return cannot be replayed');
    assert.equal(redemptions, 1);
    assert.equal(profileRequests, 1);
    console.log('PASS: workerd created the Zero session, redeemed Gmail consent, and saved the mailbox');
    const call = (route, input, cookieHeaders = headers) => request('/api/trpc/ai.' + route, {
      method: 'POST', headers: { ...cookieHeaders, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ json: input }),
    });
    const denied = await call('generateEmailSubject', { message: 'Fixture message' });
    assert.equal(denied.status, 403, 'a non-owner cannot send mail context to the model');
    const unsigned = await call('generateEmailSubject', { message: 'Fixture message' }, {});
    assert.equal(unsigned.status, 401, 'a signed-out caller cannot use the model');
    assert.equal(modelRequests.length, 0);
    const modelStatus = async (opts) => (await (await request('/api/stack/models/status', opts)).json()).status;
    assert.equal(await modelStatus(), 'session');
    assert.equal(await modelStatus({ headers }), 'session', 'non-owners cannot read Models readiness');
    modelAllowed = true;
    assert.equal(await modelStatus({ headers }), 'setup', 'skipping setup must not unlock chat');
    modelSelected = true;
    assert.equal(await modelStatus({ headers }), 'ready');
    const catalog = await (await request('/api/stack/models/status', { headers })).json();
    assert.deepEqual(catalog.models.map(model => model.id), ['models/default', alternateModel]);
    const subject = await call('generateEmailSubject', { message: 'Fixture message' });
    assert.equal(subject.status, 200, 'Zero subject generation should use the selected Models default');
    assert.equal((await subject.json()).result.data.json.subject, 'Fixture subject');
    const search = await call('generateSearchQuery', { query: 'Show unread fixture messages' });
    assert.equal(search.status, 200, 'Zero search should use structured output from Models');
    assert.equal((await search.json()).result.data.json.query, 'is:unread subject:fixture');
    assert.equal(modelRequests[1].response_format.type, 'json_schema');
    assert.equal((await request('/agents/zero-agent/00000000-0000-0000-0000-000000000001', { headers })).status, 403,
      'a signed-in user cannot open a different mailbox agent');
    console.log('PASS: only the signed-in Models owner can draft subjects and generate mailbox searches');

    const active = await request('/api/trpc/connections.getDefault', { headers });
    const { id } = (await active.json()).result.data.json;
    const upgrade = await worker.dispatchFetch(local + '/agents/zero-agent/' + id, {
      headers: { ...headers, Origin: origin, Upgrade: 'websocket' },
    });
    assert.equal(upgrade.status, 101, 'an authenticated owner can open their mailbox assistant');
    const socket = upgrade.webSocket;
    socket.accept();
    try {
      const reply = await new Promise((resolve, reject) => {
        const deadline = setTimeout(() => reject(new Error('Assistant reply timed out')), 10000);
        const chunks = [];
        socket.addEventListener('message', ({ data }) => {
          const message = JSON.parse(data);
          if (message.type !== 'cf_agent_use_chat_response' || message.id !== 'fixture-assistant') return;
          chunks.push(message.body);
          if (message.done) {
            clearTimeout(deadline);
            resolve(chunks.join(''));
          }
        });
        socket.send(JSON.stringify({ type: 'cf_agent_use_chat_request', id: 'fixture-assistant', init: {
          method: 'POST', body: JSON.stringify({ model: alternateModel,
            messages: [{ id: 'fixture-chat-user', role: 'user', content: 'Say hello.' }] }),
        } }));
      });
      assert.match(reply, /Fixture streamed reply/);
      assert.deepEqual(modelRequests.at(-1).tools.map(tool => tool.function.name).sort(), ['getThread', 'searchMailbox']);
      console.log('PASS: Zero assistant streamed the chosen model with read-only mailbox tools');
    } finally {
      socket.close(1000);
    }
  } finally {
    await worker?.dispose();
    auth.close();
    gmail.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
