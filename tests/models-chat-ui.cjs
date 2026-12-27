'use strict';

const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const origin = new URL(process.env.ZERO_ORIGIN || 'https://0-email-v01.microstacks.local').origin;
const user = { id: 'fixture-user', name: 'Fixture', email: 'fixture@example.test', emailVerified: true };
const session = { id: 'fixture-session', userId: user.id, token: 'synthetic',
  expiresAt: new Date(Date.now() + 3600_000).toISOString() };
const connection = { id: '12345678-1234-1234-1234-123456789012', email: user.email, name: user.name, providerId: 'google' };
const chatUrl = origin + '/mail/inbox?aiSidebar=true&viewMode=popup';
const alternateModel = 'chatgpt/fixture-alternate';

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE, args: ['--no-proxy-server'] });
  try {
    const width = Number(process.env.ZERO_TEST_VIEWPORT_WIDTH || 1280);
    const context = await browser.newContext({
      serviceWorkers: 'block',
      viewport: { width, height: 840 },
      storageState: { cookies: [], origins: [{ origin, localStorage: [{ name: 'hasCompletedOnboarding', value: 'true' }] }] },
    });
    let modelStatus = 'setup';
    let submissions = 0;
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/api/auth/get-session') return route.fulfill({ json: { session, user } });
      if (url.pathname === '/api/stack/models/status') return route.fulfill({ json: {
        status: modelStatus,
        models: modelStatus === 'ready' ? [{ id: 'models/default', name: 'Default: Fixture' },
          { id: alternateModel, name: 'Fixture alternate' }] : [],
      } });
      if (url.pathname.startsWith('/api/autumn/')) {
        return route.fulfill({ status: 503, json: { error: 'Billing is not configured' } });
      }
      if (url.pathname.startsWith('/api/trpc/')) {
        const responses = {
          'connections.getDefault': connection,
          'connections.list': { connections: [connection], disconnectedIds: [] },
          'settings.get': { settings: {} },
          'labels.list': [],
          'mail.listThreads': { threads: [], nextCursor: null },
          'mail.count': [],
          'categories.defaults': [],
        };
        const data = responses[url.pathname.split('/').at(-1)] ?? null;
        return route.fulfill({ json: [{ result: { data: { json: data } } }] });
      }
      if (url.pathname.startsWith('/api/agents/') || url.pathname.startsWith('/agents/')) {
        return route.fulfill({ json: [] });
      }
      if (url.pathname.startsWith('/api/')) return route.fulfill({ json: {} });
      return route.continue();
    });
    await context.routeWebSocket(/^wss?:\/\//, socket => {
      if (new URL(socket.url()).host !== new URL(origin).host || !new URL(socket.url()).pathname.startsWith('/agents/zero-agent/')) {
        return socket.close();
      }
      socket.onMessage(input => {
        const message = JSON.parse(input.toString());
        if (message.type !== 'cf_agent_use_chat_request') return;
        submissions++;
        const payload = JSON.parse(message.init.body);
        assert.equal(payload.messages.at(-1).content, 'Say hello.');
        assert.equal(payload.model, alternateModel, 'the next turn should use the selected model');
        const send = (body, done) => socket.send(JSON.stringify({
          id: message.id, type: 'cf_agent_use_chat_response', body, done,
        }));
        send('0:"Fixture model reply"\n', false);
        send('d:{"finishReason":"stop","usage":{"promptTokens":3,"completionTokens":4}}\n', false);
        send('', true);
      });
    });

    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => console.error('Fixture page error:', error.message));
    if (process.env.DEBUG_CHAT_FIXTURE === '1') {
      page.on('console', message => {
        if (message.type() === 'error') console.error(message.text().slice(0, 450));
      });
    }
    await page.goto(chatUrl);
    const describeFailure = async error => {
      const url = new URL(page.url());
      console.error('Fixture page:', url.pathname + url.search, (await page.locator('body').innerText()).slice(0, 700));
      throw error;
    };
    if (process.env.EXPECT_PRO_PAYWALL === '1') {
      await page.getByText('Upgrade to Zero Pro for unlimited AI chat', { exact: true }).waitFor().catch(describeFailure);
      console.log('Reproduced the old chat paywall with a signed-in mailbox and unavailable hosted billing');
      return;
    }
    await page.getByRole('link', { name: 'Open Models' }).waitFor().catch(describeFailure);
    assert.equal(await page.getByRole('button', { name: 'Send message' }).isDisabled(), true);

    modelStatus = 'ready';
    await page.reload();
    const picker = page.getByRole('combobox', { name: 'Chat model' });
    const send = page.getByRole('button', { name: 'Send message' });
    await picker.waitFor();
    const close = page.getByRole('button', { name: 'Close chat' });
    const [modelBox, closeBox, sendBox] = await Promise.all([picker.boundingBox(), close.boundingBox(), send.boundingBox()]);
    assert.ok(modelBox && closeBox && sendBox);
    assert.ok(Math.abs(modelBox.y + modelBox.height / 2 - closeBox.y - closeBox.height / 2) < 8,
      'the picker should be on the chat header row');
    assert.ok(modelBox.y + modelBox.height < sendBox.y, 'the picker should be above the composer');
    assert.equal(await send.locator('..').getByRole('button').count(), 1, 'Send should be the only button in the composer footer');
    await picker.click();
    await page.getByRole('option', { name: 'Fixture alternate' }).click();
    const editor = page.locator('form [contenteditable="true"]:visible');
    await editor.waitFor().catch(describeFailure);
    assert.equal(await send.isDisabled(), true, 'blank prompts are not sent');
    await editor.fill('Say hello.');
    await send.click();
    await page.getByText('Fixture model reply', { exact: true }).waitFor();
    assert.equal(submissions, 1);
    assert.equal(await page.getByText('Upgrade to Zero Pro', { exact: false }).count(), 0);
    console.log(`PASS (${width}px): selected a model, sent a prompt, and rendered its reply without Zero Pro`);
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
