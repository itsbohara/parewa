import { createJmapMail } from './client';
import { createOAuth } from './oauth';

export const auth = createOAuth({
  clientId: import.meta.env.VITE_OAUTH_CLIENT_ID || 'parewa-webmail',
  redirectUri: () => `${window.location.origin}${window.location.pathname}`,
});
export const jmap = createJmapMail({ auth });
export const client = jmap.client;
