'use strict';

const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const requireServer = createRequire('/opt/zero/apps/server/package.json');
const { Miniflare } = createRequire(requireServer.resolve('wrangler/package.json'))('miniflare');

async function main() {
  const runtime = new Miniflare({ modules: true, script: `
    export default { async fetch() {
      const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
        signal: AbortSignal.timeout(10000), redirect: 'manual',
      });
      await response.body?.cancel();
      return new Response(String(response.status));
    } };`
  });
  try {
    const response = await runtime.dispatchFetch('http://localhost/');
    assert.equal(response.status, 200, 'workerd should finish the HTTPS request');
    assert.equal(await response.text(), '401', 'Gmail should reject the unauthenticated probe, not fail TLS');
    console.log('PASS: workerd verified Gmail TLS and received the expected HTTP 401');
  } finally {
    await runtime.dispose();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
