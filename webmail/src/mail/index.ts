import type { MailClient } from './client';
import { createMockMail } from './mock/client';

const mock = createMockMail({ latency: import.meta.env.MODE === 'test' ? 0 : 260 });

/** The only place that chooses an implementation. Replace `mock.client` with a JMAP client. */
export const mail: MailClient = mock.client;

/** Prototype only: drives the state switcher. Remove together with the mock. */
export const mockControls = mock.controls;

export type { MailClient } from './client';
export * from './types';
