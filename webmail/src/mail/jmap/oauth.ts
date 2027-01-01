/**
 * Sign-in with OAuth 2.0 authorization code and PKCE (RFC 6749, RFC 7636) against
 * Stalwart. The password is typed on the server's own page; this app never sees it.
 *
 * Kept: the access token in memory, the refresh token in `sessionStorage` (this tab
 * only, gone when it closes), and for the length of one redirect the PKCE verifier
 * and state. Token requests go to this page's own origin, never to a URL the server names.
 */
import { MailError } from '../types';

const SCOPE = 'urn:ietf:params:oauth:scope:mail';
const TOKENS = 'parewa.oauth';
const PENDING = 'parewa.pkce';

export interface OAuthOptions {
  clientId: string;
  /** Where Stalwart sends the browser back to. Must be registered for the client. */
  redirectUri: () => string;
  go?: (url: string) => void;
  fetch?: typeof fetch;
}

interface TokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  error?: unknown;
}

export const unreachable = () => new MailError('offline', 'Can’t reach the mail server.');

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

function readJson(key: string): Record<string, unknown> {
  try {
    return (JSON.parse(sessionStorage.getItem(key) ?? '{}') ?? {}) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function createOAuth(options: OAuthOptions) {
  const request = options.fetch ?? ((input, init) => fetch(input, init));
  const go = options.go ?? ((url) => window.location.assign(url));
  let access: { token: string; until: number } | null = null;
  let refreshing: Promise<string> | null = null;
  /** Goes up on sign-out, so a refresh still in flight cannot sign the tab in again. */
  let generation = 0;
  let onEnd = () => {};

  const storedRefresh = () => {
    const value = readJson(TOKENS).refreshToken;
    return typeof value === 'string' ? value : null;
  };

  function forget(): void {
    generation += 1;
    access = null;
    refreshing = null;
    sessionStorage.removeItem(TOKENS);
    sessionStorage.removeItem(PENDING);
  }

  async function metadata(): Promise<{ issuer: string; authorize: URL }> {
    let found: { issuer?: unknown; authorization_endpoint?: unknown };
    try {
      const response = await request('/.well-known/oauth-authorization-server', { cache: 'no-store', redirect: 'error' });
      if (!response.ok) throw unreachable();
      found = (await response.json()) as typeof found;
    } catch {
      throw unreachable();
    }
    const authorize = new URL(String(found.authorization_endpoint), window.location.href);
    const local = authorize.hostname === 'localhost' || authorize.hostname === '127.0.0.1';
    if (authorize.protocol !== 'https:' && !(authorize.protocol === 'http:' && local)) {
      throw new MailError('server', 'The mail server offers sign-in without encryption. Ask whoever runs it.');
    }
    return { issuer: String(found.issuer), authorize };
  }

  async function token(body: Record<string, string>): Promise<{ status: number; body: TokenResponse }> {
    try {
      const response = await request('/auth/token', {
        method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: options.clientId, ...body }).toString(),
      });
      if (response.status >= 500 || response.status === 429) throw unreachable();
      return { status: response.status, body: (await response.json()) as TokenResponse };
    } catch {
      throw unreachable();
    }
  }

  function keep(result: TokenResponse): string {
    if (typeof result.access_token !== 'string') throw new MailError('server', 'The mail server sent no access token.');
    const seconds = typeof result.expires_in === 'number' ? result.expires_in : 600;
    // Renew a minute early, so a request does not race the expiry.
    access = { token: result.access_token, until: Date.now() + Math.max(0, seconds - 60) * 1000 };
    if (typeof result.refresh_token === 'string') sessionStorage.setItem(TOKENS, JSON.stringify({ refreshToken: result.refresh_token }));
    return result.access_token;
  }

  function end(): MailError {
    // Without a token there is no session to lose: this is a request that outlived sign-out.
    const signedIn = storedRefresh() !== null;
    forget();
    if (signedIn) onEnd();
    return new MailError('auth', 'Your session has ended. Sign in again.');
  }

  /** One refresh at a time: Stalwart ends the whole grant when an old refresh token is reused. */
  function refresh(): Promise<string> {
    if (refreshing) return refreshing;
    const refreshToken = storedRefresh();
    if (!refreshToken) return Promise.reject(end());
    const mine = generation;
    const running = token({ grant_type: 'refresh_token', refresh_token: refreshToken })
      .then((result) => {
        if (mine !== generation) throw new MailError('auth', 'Signed out.');
        if (result.status !== 200) throw end();
        return keep(result.body);
      })
      .finally(() => {
        if (refreshing === running) refreshing = null;
      });
    refreshing = running;
    return running;
  }

  return {
    onEnd(listener: () => void) {
      onEnd = listener;
    },
    signedIn: () => storedRefresh() !== null,
    /** Drops this tab's tokens without revoking them: another tab is still using the grant. */
    drop: forget,

    /** Leaves the page for the server's sign-in screen. */
    async start(): Promise<void> {
      const { authorize } = await metadata();
      const verifier = random();
      const state = random();
      const redirectUri = options.redirectUri();
      sessionStorage.setItem(PENDING, JSON.stringify({ verifier, state, redirectUri }));
      const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
      authorize.search = new URLSearchParams({
        response_type: 'code', client_id: options.clientId, redirect_uri: redirectUri, scope: SCOPE,
        state, code_challenge: challenge, code_challenge_method: 'S256',
      }).toString();
      go(authorize.href);
    },

    /** Finishes a sign-in when the server has sent the browser back. Resolves false when there is nothing to finish. */
    async finish(query: string): Promise<boolean> {
      const params = new URLSearchParams(query);
      if (!params.has('code') && !params.has('error')) return false;
      const pending = readJson(PENDING);
      sessionStorage.removeItem(PENDING);
      const failed = new MailError('auth', 'Sign-in did not finish. Try again.');
      // Only a response to a request this tab made is accepted.
      if (typeof pending.state !== 'string' || params.get('state') !== pending.state) throw failed;
      if (params.has('error')) {
        throw params.get('error') === 'access_denied' ? new MailError('auth', 'Sign-in was cancelled.') : failed;
      }
      const iss = params.get('iss');
      if (iss !== null && iss !== (await metadata()).issuer) throw failed;
      const result = await token({
        grant_type: 'authorization_code', code: params.get('code') ?? '',
        code_verifier: String(pending.verifier), redirect_uri: String(pending.redirectUri),
      });
      if (result.status !== 200) throw failed;
      keep(result.body);
      return true;
    },

    async accessToken(): Promise<string> {
      return access && Date.now() < access.until ? access.token : refresh();
    },
    /** The server refused `used`. Returns a newer token, or ends the session. */
    async renew(used: string): Promise<string> {
      if (access && access.token !== used) return access.token;
      access = null;
      return refresh();
    },
    end,

    /** Forgets the tokens here and asks the server to revoke the whole grant. */
    async signOut(): Promise<void> {
      const refreshToken = storedRefresh();
      forget();
      if (!refreshToken) return;
      try {
        await request('/auth/revoke', {
          method: 'POST', credentials: 'omit', keepalive: true, redirect: 'error',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ client_id: options.clientId, token: refreshToken }).toString(),
        });
      } catch {
        // Unreachable: the tokens are gone from this browser; the server drops the grant when it idles out.
      }
    },
  };
}

export type OAuth = ReturnType<typeof createOAuth>;
