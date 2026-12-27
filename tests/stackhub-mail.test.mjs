import assert from 'node:assert/strict';
import test from 'node:test';
import { browserBinding, browserCookies, createStackHubMail, gmailScopes, localUserId, sha256 } from '../integration/stackhub-mail.ts';

const issuer = 'https://stackhub.example';
const install = 'a'.repeat(43);
const session = 'b'.repeat(43);
const nonce = 'c'.repeat(43);
const attempt = 'd'.repeat(43);
const verifier = 'e'.repeat(43);
const handoff = 'f'.repeat(43);
const refresh = 'pipes_' + 'g'.repeat(43);
const auth = { issuer, subject: 'user_1', email: 'one@example.test', name: 'One' };
const headers = new Headers({ Cookie: `__Host-stackhub_session=${session}; __Host-zero_gmail=${nonce}` });
const setup = fetcher => createStackHubMail({ issuer, routerKey: 'private-router-key', installation: install, fetcher });

test('mailbox identity and pending consent are bound to the signed-in subject and browser', async () => {
  const user = localUserId(auth);
  assert.equal(user, localUserId({ ...auth, email: 'renamed@example.test' }));
  assert.notEqual(user, localUserId({ ...auth, subject: 'user_2' }));
  assert.notEqual(browserBinding(headers, user), browserBinding(headers, 'another-user'));
  assert.equal(browserBinding(new Headers({ Cookie: headers.get('Cookie') + '; __Host-zero_gmail=' + nonce }), user), null);
  assert.equal(browserCookies(headers), `__Host-stackhub_session=${session}`);

  const mail = setup(async (url, init) => {
    assert.equal(url, 'http://127.0.0.1:18191/session?proof=mail');
    assert.equal(init.headers.Authorization, 'Bearer private-router-key');
    assert.equal(init.headers['X-StackHub-Mail-Profile'], 'gmail-api');
    assert.equal(init.headers['X-StackHub-Mail-Owner'], sha256(install));
    assert.equal(init.headers.Cookie, `__Host-stackhub_session=${session}`);
    return Response.json({ ...auth, proof: 'stack_mail_' + 'p'.repeat(43) });
  });
  assert.equal((await mail.identity(headers, true)).subject, auth.subject);
  assert.equal(await mail.identity(new Headers({ 'X-StackHub-Subject': auth.subject })), null);
  await assert.rejects(() => setup(async () => Response.json({ ...auth, issuer: 'https://wrong.example' })).identity(headers));
});

test('shared Gmail exchanges the browser handoff and renews via an installation-bound grant', async () => {
  const calls = [];
  const mail = setup(async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, 'http://127.0.0.1:18190');
    assert.equal(init.headers.Authorization, 'Bearer ' + install);
    assert.equal(init.redirect, 'manual');
    calls.push(url.pathname);
    if (url.pathname === '/attempts') {
      assert.deepEqual(JSON.parse(init.body), { proof: 'verified', challenge: sha256(verifier, 'base64url'),
        scopes: ['openid', ...gmailScopes], browser_handoff: true });
      return Response.json({ id: attempt, handoff, authorization: issuer + '/api/mail/gmail-api/handoff/' + attempt });
    }
    if (url.pathname === '/attempts/' + attempt) return Response.json({ status: 'ready' });
    const body = Object.fromEntries(init.body);
    assert.equal(body.client_id, 'microstacks-mail');
    assert.equal(body.client_secret, undefined);
    if (body.grant_type === 'authorization_code') {
      assert.equal(body.code, attempt);
      assert.equal(body.code_verifier, verifier);
      return Response.json({ access_token: 'initial', refresh_token: refresh, expires_in: 3600, scope: gmailScopes.join(' ') });
    }
    assert.equal(body.grant_type, 'refresh_token');
    assert.equal(body.refresh_token, refresh);
    return Response.json({ access_token: 'renewed', expires_in: 3600 });
  });
  assert.equal((await mail.begin('verified', verifier)).handoff, handoff);
  assert.equal(await mail.status(attempt), 'ready');
  assert.equal((await mail.redeem(attempt, verifier)).refresh_token, refresh);
  assert.equal((await mail.refresh(refresh)).access_token, 'renewed');
  assert.deepEqual(calls, ['/attempts', '/attempts/' + attempt, '/token', '/token']);
  assert.throws(() => mail.refresh('google-refresh-token'));
});

test('rejects a handoff to the wrong origin and a grant missing Gmail scopes', async () => {
  const badHandoff = setup(async () => Response.json({ id: attempt, handoff,
    authorization: 'https://wrong.example/api/mail/gmail-api/handoff/' + attempt }));
  await assert.rejects(() => badHandoff.begin('proof', verifier), /Invalid Gmail handoff/);
  const narrowGrant = setup(async () => Response.json({ access_token: 'test', refresh_token: refresh,
    expires_in: 3600, scope: 'openid' }));
  await assert.rejects(() => narrowGrant.redeem(attempt, verifier), /Invalid Gmail token response/);
});

test('refuses redirects without following them in workerd', async () => {
  const mail = setup(async (_url, init) => {
    assert.equal(init.redirect, 'manual');
    return new Response(null, { status: 303, headers: { Location: 'https://wrong.example/' } });
  });
  await assert.rejects(() => mail.identity(headers), /StackHub session check failed/);
  await assert.rejects(() => mail.begin('proof', verifier), /Could not start Gmail authorization/);
  await assert.rejects(() => mail.status(attempt), /Gmail attempt unavailable/);
  await assert.rejects(() => mail.refresh(refresh), /Gmail authorization could not be renewed/);
});
