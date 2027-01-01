import { createMockMail } from './client';

const mock = createMockMail({ latency: import.meta.env.MODE === 'test' ? 0 : 260 });

export const client = mock.client;
/** Drives the state switcher and the tests. */
export const mockControls = mock.controls;
