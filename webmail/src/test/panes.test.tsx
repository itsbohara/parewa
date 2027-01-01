import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { clampPane, paneBounds, paneTrack } from '../state/panes';
import { loadPrefs, prefsStore, setPrefs } from '../state/prefs';

describe('pane limits', () => {
  it('keeps a width between the smallest pane and the room left for the next one', () => {
    expect(clampPane('list', 100, 1200)).toBe(380);
    expect(clampPane('list', 520.4, 1200)).toBe(520);
    expect(clampPane('list', 5000, 1200)).toBe(800);
    expect(clampPane('list', 5000, 3000)).toBe(1200);
    expect(clampPane('sidebar', 20, 1440)).toBe(180);
    expect(clampPane('sidebar', 900, 1440)).toBe(320);
    expect(clampPane('sidebar', 900, 700)).toBe(260);
  });

  it('never puts the maximum below the minimum', () => {
    expect(paneBounds('list', 500)).toEqual({ min: 380, max: 380 });
  });

  it('leaves room for list and reader beside the widest sidebar at the narrowest split', () => {
    const list = paneBounds('list', 1100 - paneBounds('sidebar', 1100).max);
    expect(list.max).toBeGreaterThanOrEqual(list.min);
  });

  it('gives the browser the same limits', () => {
    expect(paneTrack('list', 520)).toBe('clamp(380px, 520px, min(1200px, 100% - 400px))');
    expect(paneTrack('sidebar', null)).toBe('clamp(180px, var(--sidebar), min(320px, 100% - 440px))');
  });
});

describe('dividers', () => {
  // jsdom has no layout: containers are 1200px wide and a pane is as wide as its track asks.
  const CONTAINER = 1200;
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function offsetWidth(this: HTMLElement) {
      const pane = this.matches('.sidebar') ? 'sidebar' : this.matches('.list-pane') ? 'list' : null;
      if (!pane) return CONTAINER;
      const asked = /, (\d+)px,/.exec(this.parentElement?.style.getPropertyValue(`--${pane}-track`) ?? '');
      return asked ? Number(asked[1]) : pane === 'sidebar' ? 224 : 492;
    });
    HTMLElement.prototype.setPointerCapture = () => {};
  });
  afterEach(() => setPrefs({ sidebarWidth: null, listWidth: null }));

  const open = async () => {
    window.location.hash = '#/mail/inbox/t-phish';
    render(<App />);
    return screen.findByRole('separator', { name: 'Resize message list' });
  };
  const track = (divider: HTMLElement) => divider.parentElement?.style.getPropertyValue('--list-track');

  it('resizes with the keyboard and stops at the limits', async () => {
    const divider = await open();
    expect(divider.getAttribute('aria-orientation')).toBe('vertical');
    fireEvent.keyDown(divider, { key: 'ArrowRight' });
    expect(prefsStore.get().listWidth).toBe(508);
    fireEvent.keyDown(divider, { key: 'ArrowLeft', shiftKey: true });
    expect(prefsStore.get().listWidth).toBe(444);
    fireEvent.keyDown(divider, { key: 'End' });
    expect(prefsStore.get().listWidth).toBe(800);
    fireEvent.keyDown(divider, { key: 'ArrowRight' });
    expect(prefsStore.get().listWidth).toBe(800);
    fireEvent.keyDown(divider, { key: 'Home' });
    expect(prefsStore.get().listWidth).toBe(380);
    fireEvent.keyDown(divider, { key: 'Enter' });
    expect(prefsStore.get().listWidth).toBeNull();
  });

  it('saves a drag once, at the end, and resets on double-click', async () => {
    const divider = await open();
    fireEvent.pointerDown(divider, { button: 0, isPrimary: true, clientX: 700 });
    fireEvent.pointerMove(divider, { clientX: 740 });
    expect(track(divider)).toBe(paneTrack('list', 532));
    expect(prefsStore.get().listWidth).toBeNull();
    fireEvent.pointerUp(divider);
    expect(prefsStore.get().listWidth).toBe(532);
    expect(document.documentElement.dataset.resizing).toBeUndefined();
    fireEvent.doubleClick(divider);
    expect(track(divider)).toBe(paneTrack('list', null));
  });

  it('stops the browser dragging a row link while resizing, and only then', async () => {
    const divider = await open();
    const link = await screen.findByText('The bicycle is fixed');
    fireEvent.pointerDown(divider, { button: 0, isPrimary: true, clientX: 700 });
    expect(fireEvent.dragStart(link)).toBe(false);
    fireEvent.pointerUp(divider);
    expect(fireEvent.dragStart(link)).toBe(true);
  });

  it('puts the width back when the browser cancels a drag', async () => {
    const divider = await open();
    fireEvent.pointerDown(divider, { button: 0, isPrimary: true, clientX: 700 });
    fireEvent.pointerMove(divider, { clientX: 760 });
    fireEvent.pointerCancel(divider);
    expect(track(divider)).toBe(paneTrack('list', null));
    expect(prefsStore.get().listWidth).toBeNull();
  });

  it('remembers widths across reloads and ignores damaged ones', async () => {
    const divider = await open();
    fireEvent.keyDown(divider, { key: 'ArrowRight' });
    fireEvent.keyDown(screen.getByRole('separator', { name: 'Resize sidebar' }), { key: 'ArrowRight' });
    expect(loadPrefs()).toMatchObject({ listWidth: 508, sidebarWidth: 240 });
    localStorage.setItem('parewa.prefs', '{"listWidth":"wide","sidebarWidth":300}');
    expect(loadPrefs()).toMatchObject({ listWidth: null, sidebarWidth: 300 });
  });

  it('has no list divider when no conversation is open', async () => {
    window.location.hash = '#/mail/inbox';
    render(<App />);
    await screen.findByRole('separator', { name: 'Resize sidebar' });
    expect(screen.queryByRole('separator', { name: 'Resize message list' })).toBeNull();
  });
});
