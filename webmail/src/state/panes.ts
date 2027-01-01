import type { CSSProperties } from 'react';

export type Pane = 'sidebar' | 'list';

/**
 * In pixels. `rest` always stays free for what is to the right of the pane. At the narrowest
 * split view (1100px) the widest sidebar still leaves room for the smallest list and reader.
 */
const LIMITS: Record<Pane, { min: number; max: number; rest: number }> = {
  sidebar: { min: 180, max: 320, rest: 440 },
  list: { min: 380, max: 1200, rest: 400 },
};

export function paneBounds(pane: Pane, container: number): { min: number; max: number } {
  const { min, max, rest } = LIMITS[pane];
  return { min, max: Math.max(min, Math.min(max, Math.round(container) - rest)) };
}

export function clampPane(pane: Pane, width: number, container: number): number {
  const { min, max } = paneBounds(pane, container);
  return Math.min(max, Math.max(min, Math.round(width)));
}

/**
 * The same limits as a CSS length, so the browser clamps again whenever the window changes. The
 * saved width is kept, and returns when there is room. Without one, the default in tokens.css applies.
 */
export function paneTrack(pane: Pane, width: number | null): string {
  const { min, max, rest } = LIMITS[pane];
  return `clamp(${min}px, ${width === null ? `var(--${pane})` : `${width}px`}, min(${max}px, 100% - ${rest}px))`;
}

export const paneStyle = (pane: Pane, width: number | null) => ({ [`--${pane}-track`]: paneTrack(pane, width) }) as CSSProperties;
