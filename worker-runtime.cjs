'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { createRequire } = require('node:module');

const server = '/opt/zero/apps/server';
const requireServer = createRequire(path.join(server, 'package.json'));
const requireWrangler = createRequire(requireServer.resolve('wrangler/package.json'));
const { Miniflare } = requireWrangler('miniflare');
const { unstable_getMiniflareWorkerOptions } = requireServer('wrangler');

const config = path.join(server, '.microstacks-wrangler.json');
const { name } = JSON.parse(fs.readFileSync(config, 'utf8'));
const { main, workerOptions, externalWorkers } = unstable_getMiniflareWorkerOptions(config);
const scriptPath = path.resolve(server, main);
delete workerOptions.modulesRules;

function createRuntime(workerOverrides = {}) {
  return new Miniflare({
    host: process.env.BIND_ADDRESS || '0.0.0.0',
    port: 8787,
    defaultPersistRoot: '/var/lib/zero/v3',
    workers: [
      { ...workerOptions, name, modules: true, scriptPath, modulesRoot: path.dirname(scriptPath), ...workerOverrides },
      ...Object.values(externalWorkers),
    ],
  });
}

if (require.main === module) {
  const runtime = createRuntime();
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => {
      runtime.dispose().catch((error) => {
        console.error('Zero Worker shutdown failed:', error.message);
        process.exitCode = 1;
      });
    });
  }
  runtime.ready.then(() => console.log('Zero Worker listening on port 8787')).catch(async (error) => {
    console.error('Zero Worker startup failed:', error.message);
    process.exitCode = 1;
    await runtime.dispose();
  });
} else {
  module.exports = { createRuntime };
}
