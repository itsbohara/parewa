import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { mockControls } from '../mail/mock/active';
import { closeComposer } from '../state/composer';
import { sessionStore } from '../state/session';
import { toastStore } from '../state/toasts';

// Browser features jsdom does not have.
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
vi.stubGlobal('CSS', { escape: (value: string) => value });
window.matchMedia = (query: string) =>
  ({ matches: query.includes('min-width'), media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
Element.prototype.scrollTo = () => {};
HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
HTMLDialogElement.prototype.close = function close() { this.open = false; };

beforeEach(() => {
  sessionStorage.removeItem('parewa.oauth');
  sessionStorage.removeItem('parewa.pkce');
  window.location.hash = '';
  mockControls.reset();
  sessionStore.set({ signedIn: true, accountId: 'family' });
});
afterEach(() => {
  closeComposer();
  cleanup();
  toastStore.set([]);
});
