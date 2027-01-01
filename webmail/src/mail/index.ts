import { client } from '#mail-client';
import type { MailClient } from './client';

/** The build picks the implementation: see `vite.config.ts`. There is no fallback between them. */
export const mail: MailClient = client;

export type { MailClient } from './client';
export * from './types';
