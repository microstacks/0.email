import { createHash, randomBytes } from 'node:crypto';

export const opaque = /^[A-Za-z0-9_-]{43}$/;
export const grantHandle = /^pipes_[A-Za-z0-9_-]{43}$/;
export const gmailScopes = [
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.settings.basic',
];
const consentScopes = ['openid', ...gmailScopes];
export const randomToken = () => randomBytes(32).toString('base64url');
export const sha256 = (value: string, encoding: 'hex' | 'base64url' = 'hex') =>
  createHash('sha256').update(value).digest(encoding);

export function cookie(headers: Headers, name: string) {
  const values = (headers.get('cookie') || '').split(';').map(part => part.trim())
    .filter(part => part.startsWith(name + '=')).map(part => part.slice(name.length + 1));
  return values.length === 1 && opaque.test(values[0]) ? values[0] : null;
}

export const sessionCookie = '__Host-stackhub_session';
export const gmailCookie = '__Host-zero_gmail';
export const browserCookies = (headers: Headers) =>
  [sessionCookie, '__Host-stackhub_attempt', '__Host-stackhub_signed_out']
    .flatMap(name => {
      const value = cookie(headers, name);
      return value ? [`${name}=${value}`] : [];
    }).join('; ');

export type StackHubIdentity = { issuer: string; subject: string; name: string; email: string; proof?: string };

export class MailServiceError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export function localUserId(identity: Pick<StackHubIdentity, 'issuer' | 'subject'>) {
  return 'stackhub-' + sha256(JSON.stringify([identity.issuer, identity.subject]));
}

export function browserBinding(headers: Headers, userId: string) {
  const session = cookie(headers, sessionCookie);
  const attempt = cookie(headers, gmailCookie);
  return session && attempt ? sha256(JSON.stringify([userId, session, attempt])) : null;
}

export function createStackHubMail({ issuer, routerKey, installation, fetcher = fetch }: {
  issuer: string;
  routerKey: string;
  installation: string;
  fetcher?: typeof fetch;
}) {
  const headers = { Authorization: 'Bearer ' + installation };
  const authOrigin = 'http://127.0.0.1:18191';
  const gmailOrigin = 'http://127.0.0.1:18190';
  // workerd only supports manual and follow. The status checks below reject 3xx responses.
  const init = { redirect: 'manual', cache: 'no-store' } as const;

  async function identity(browserHeaders: Headers, proof = false): Promise<StackHubIdentity | null> {
    const session = cookie(browserHeaders, sessionCookie);
    if (!session) return null;
    const response = await fetcher(authOrigin + '/session' + (proof ? '?proof=mail' : ''), {
      ...init, signal: AbortSignal.timeout(8000),
      headers: { Authorization: 'Bearer ' + routerKey, Cookie: `${sessionCookie}=${session}`,
        ...(proof && { 'X-StackHub-Mail-Profile': 'gmail-api', 'X-StackHub-Mail-Owner': sha256(installation) }) },
    });
    if (response.status === 401) return null;
    if (!response.ok) throw new MailServiceError('StackHub session check failed', response.status);
    const data = await response.json() as StackHubIdentity;
    if (data.issuer !== issuer || typeof data.subject !== 'string' || !/^user_[A-Za-z0-9]{1,128}$/.test(data.subject) ||
        typeof data.email !== 'string' || data.email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(data.email) ||
        typeof data.name !== 'string' || data.name.length > 150 ||
        (proof && (typeof data.proof !== 'string' || !/^stack_mail_[A-Za-z0-9_-]{43}$/.test(data.proof)))) {
      throw new Error('Invalid StackHub session');
    }
    return data;
  }

  async function begin(proof: string, verifier: string) {
    const response = await fetcher(gmailOrigin + '/attempts', {
      ...init, signal: AbortSignal.timeout(12000), method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ proof, challenge: sha256(verifier, 'base64url'), scopes: consentScopes, browser_handoff: true }),
    });
    if (!response.ok) throw new MailServiceError('Could not start Gmail authorization', response.status);
    const data = await response.json() as { id: string; handoff: string; authorization: string };
    if (!opaque.test(data.id) || !opaque.test(data.handoff) ||
        data.authorization !== issuer + '/api/mail/gmail-api/handoff/' + data.id) {
      throw new Error('Invalid Gmail handoff');
    }
    return data;
  }

  async function status(id: string) {
    if (!opaque.test(id)) throw new Error('Invalid Gmail attempt');
    const response = await fetcher(gmailOrigin + '/attempts/' + id, {
      ...init, headers, signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new MailServiceError('Gmail attempt unavailable', response.status);
    const data = await response.json() as { status: string };
    if (!['pending', 'denied', 'ready'].includes(data.status)) throw new Error('Invalid Gmail state');
    return data.status;
  }

  async function token(fields: Record<string, string>, exchange: boolean) {
    const response = await fetcher(gmailOrigin + '/token', {
      ...init, signal: AbortSignal.timeout(12000), method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...fields, client_id: 'microstacks-mail' }),
    });
    if (!response.ok) throw new MailServiceError('Gmail authorization could not be renewed', response.status);
    const data = await response.json() as { access_token: string; expires_in: number; refresh_token?: string; scope: string };
    if (typeof data.access_token !== 'string' || !data.access_token || !Number.isFinite(data.expires_in) ||
        data.expires_in < 1 || data.expires_in > 86400 ||
        (exchange && (!data.refresh_token || !grantHandle.test(data.refresh_token) ||
          typeof data.scope !== 'string' || !gmailScopes.every(scope => data.scope.split(/\s+/).includes(scope))))) {
      throw new Error('Invalid Gmail token response');
    }
    return { ...data, expiry_date: Date.now() + data.expires_in * 1000 };
  }

  return { identity, begin, status,
    redeem: (id: string, verifier: string) =>
      token({ grant_type: 'authorization_code', code: id, code_verifier: verifier }, true),
    refresh: (handle: string) => {
      if (!grantHandle.test(handle)) throw new Error('Invalid Gmail grant');
      return token({ grant_type: 'refresh_token', refresh_token: handle }, false);
    },
    async proxy(request: Request, route: '/login' | '/logout' | '/login/complete') {
      const outgoing = new Headers({ Cookie: browserCookies(request.headers) });
      const origin = request.headers.get('origin');
      if (origin) outgoing.set('Origin', origin);
      if (route === '/logout') outgoing.set('Content-Type', 'application/x-www-form-urlencoded');
      const query = route === '/login' ? new URL(request.url).search : '';
      return fetcher(authOrigin + route + query, {
        headers: outgoing, method: route === '/logout' ? 'POST' : 'GET',
        ...(route === '/logout' && { body: 'action=logout' }),
        redirect: 'manual', signal: AbortSignal.timeout(12000),
      });
    },
  };
}
