'use strict';

const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');

const origin = new URL(process.env.ZERO_ORIGIN || 'https://0-email-v01.microstacks.local').origin;
const user = { id: 'fixture-user', name: 'Fixture', email: 'fixture@example.test', emailVerified: true };
const session = { id: 'fixture-session', userId: user.id, token: 'synthetic',
  expiresAt: new Date(Date.now() + 3600_000).toISOString() };

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE,
    args: ['--no-proxy-server'] });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    let signedIn = true;
    let billingRequests = 0;
    let signOutRequests = 0;
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/api/auth/get-session') return route.fulfill({ json: signedIn ? { session, user } : null });
      if (url.pathname === '/api/auth/sign-out') {
        signOutRequests++;
        signedIn = false;
        return route.fulfill({ json: { success: true } });
      }
      if (url.pathname.startsWith('/api/autumn/')) {
        billingRequests++;
        return route.fulfill({ status: 503, json: { error: 'Billing is not configured' } });
      }
      if (url.pathname.startsWith('/api/trpc/')) {
        const data = url.pathname.endsWith('/connections.list') ? { connections: [], disconnectedIds: [] }
          : url.pathname.endsWith('/settings.get') ? { settings: {} } : null;
        return route.fulfill({ json: [{ result: { data: { json: data } } }] });
      }
      if (url.pathname.startsWith('/api/')) return route.fulfill({ json: {} });
      return route.continue();
    });
    const page = await context.newPage();
    await page.goto(origin + '/mail/inbox', { waitUntil: 'networkidle' });
    assert.ok(billingRequests > 0, 'the inbox must exercise the unavailable billing service');
    assert.equal(signOutRequests, 0, 'a billing outage must not sign out an authenticated user');
    assert.equal(new URL(page.url()).pathname, '/mail/inbox');

    signedIn = false;
    await page.goto(origin + '/mail/inbox');
    await page.waitForURL(origin + '/login');
    console.log('PASS: unavailable billing leaves the inbox session intact, and signed-out users still go to login');
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
