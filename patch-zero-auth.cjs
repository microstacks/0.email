'use strict';

const fs = require('node:fs');

function patch(file, edits) {
  let source = fs.readFileSync(file, 'utf8');
  for (const [before, after] of edits) {
    if (source.split(before).length !== 2) {
      throw new Error(`Zero source changed; review the local patch for ${file}.`);
    }
    source = source.replace(before, after);
  }
  fs.writeFileSync(file, source);
}

// Optional billing and SMS credentials should not prevent reading a session.
patch('src/lib/auth.ts', [
  ['  const twilioClient = twilio();\n', ''],
  ['          await twilioClient.messages', '          await twilio().messages'],
  ["import { createDb } from '../db';", "import { createDb } from '../db';\nimport { stackHubSessionPlugin } from '../routes/stackhub';"],
  ['    plugins: [\n', '    plugins: [\n      stackHubSessionPlugin(),\n'],
  ["    trustedOrigins: [\n      'https://app.0.email',\n      'https://sapi.0.email',\n      'https://staging.0.email',\n      'https://0.email',\n      'http://localhost:3000',\n    ],", '    trustedOrigins: [env.VITE_PUBLIC_APP_URL],'],
]);
patch('src/main.ts', [[
  "      const autumn = new Autumn({ secretKey: env.AUTUMN_SECRET_KEY });\n      c.set('autumn', autumn);",
  "      if (env.AUTUMN_SECRET_KEY) {\n        c.set('autumn', new Autumn({ secretKey: env.AUTUMN_SECRET_KEY }));\n      }",
], [
  "import { createAuth } from './lib/auth';",
  "import { createAuth } from './lib/auth';\nimport { zeroStackRoutes, zeroStackSignOut } from './routes/stackhub';",
], [
  "    .route('/public', publicRouter)\n",
  "    .route('/public', publicRouter)\n    .route('/stack', zeroStackRoutes)\n",
], [
  '      return c.var.auth.handler(c.req.raw);',
  "      if (c.req.method === 'POST' && c.req.path === '/api/auth/sign-out') {\n" +
  "        return c.var.auth.handler(c.req.raw).then(response => zeroStackSignOut(c.req.raw, response));\n      }\n" +
  '      return c.var.auth.handler(c.req.raw);',
]]);
patch('src/routes/autumn.ts', [[
  "    const { sessionUser } = c.var;\n    c.set(",
  "    const { sessionUser } = c.var;\n    if (sessionUser && !c.var.autumn) return c.json({ error: 'Billing is not configured' }, 503);\n    c.set(",
]]);
patch('src/lib/auth-providers.ts', [[
  '        } else if (provider.required) {',
  "        } else if (provider.required && env.NODE_ENV !== 'development') {",
]]);
patch('src/lib/driver/google.ts', [
  ["import { OAuth2Client } from 'google-auth-library';",
    "import { OAuth2Client } from 'google-auth-library';\nimport { grantHandle } from '../stackhub-mail';\nimport { sharedGmailRefresh } from '../../routes/stackhub';"],
  ["    this.auth = new OAuth2Client(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET);\n\n    if (config.auth)",
    "    if (grantHandle.test(config.auth?.refreshToken ?? '')) {\n" +
    "      this.auth = new OAuth2Client();\n" +
    "      this.auth.refreshHandler = async () => {\n" +
    "        const { access_token, expiry_date } = await sharedGmailRefresh(config.auth.refreshToken);\n" +
    "        return { access_token, expiry_date };\n      };\n" +
    "    } else {\n      this.auth = new OAuth2Client(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET);\n" +
    "      if (config.auth)"],
  ["        scope: this.getScope(),\n      });\n\n    this.gmail", "        scope: this.getScope(),\n      });\n    }\n\n    this.gmail"],
  ["      await this.auth.revokeToken(token);", "      if (grantHandle.test(token)) return false;\n      await this.auth.revokeToken(token);"],
]);
