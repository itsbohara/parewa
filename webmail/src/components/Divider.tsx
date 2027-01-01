import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { clampPane, paneBounds, paneTrack, type Pane } from '../state/panes';
import { setPrefs } from '../state/prefs';

const STEP = 16;
const BIG_STEP = 64;

/**
 * Resizes the pane before it. Its parent lays the panes out with `--<pane>-track`. A drag writes
 * that property directly and saves once at the end, so the panes do not render on every move.
 */
export function Divider({ pane, label }: { pane: Pane; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; from: number; before: string; width: number | null } | null>(null);
  const [size, setSize] = useState({ now: 0, min: 0, max: 0 });

  const measure = () => {
    const parent = ref.current?.parentElement;
    const before = ref.current?.previousElementSibling as HTMLElement | null | undefined;
    return { parent, container: parent?.offsetWidth ?? 0, width: before?.offsetWidth ?? 0 };
  };

  const show = (track: string) => ref.current?.parentElement?.style.setProperty(`--${pane}-track`, track);

  // Shown here as well as by the parent's next render, so the next key or click starts from this width.
  const save = (width: number | null) => {
    show(paneTrack(pane, width));
    setPrefs(pane === 'sidebar' ? { sidebarWidth: width } : { listWidth: width });
  };

  useEffect(() => {
    const element = ref.current;
    const parent = element?.parentElement;
    const before = element?.previousElementSibling as HTMLElement | null | undefined;
    if (!parent || !before) return;
    const observer = new ResizeObserver(() => {
      const next = { now: before.offsetWidth, ...paneBounds(pane, parent.offsetWidth) };
      setSize((old) => (old.now === next.now && old.min === next.min && old.max === next.max ? old : next));
    });
    observer.observe(parent);
    observer.observe(before);
    // The browser may start to drag the link of a row that has grown under the pointer. That would cancel the resize.
    const onNativeDrag = (event: Event) => drag.current && event.preventDefault();
    document.addEventListener('dragstart', onNativeDrag);
    return () => {
      observer.disconnect();
      document.removeEventListener('dragstart', onNativeDrag);
      if (drag.current) delete document.documentElement.dataset.resizing;
    };
  }, [pane]);

  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    const { parent, width } = measure();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, from: width, before: parent?.style.getPropertyValue(`--${pane}-track`) ?? '', width: null };
    // Turns off text selection, and pointer events in the mail frame, for the whole page.
    document.documentElement.dataset.resizing = '';
  };

  const move = (event: PointerEvent) => {
    const current = drag.current;
    if (!current || (current.width === null && event.clientX === current.x)) return;
    const { container } = measure();
    current.width = clampPane(pane, current.from + event.clientX - current.x, container);
    show(paneTrack(pane, current.width));
  };

  const finish = (keep: boolean) => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    delete document.documentElement.dataset.resizing;
    if (current.width === null) return;
    if (keep) save(current.width);
    else show(current.before);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const { container, width } = measure();
    const { min, max } = paneBounds(pane, container);
    const step = event.shiftKey ? BIG_STEP : STEP;
    const next = { ArrowLeft: width - step, ArrowRight: width + step, Home: min, End: max, Enter: null }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    save(next === null ? null : clampPane(pane, next, container));
  };

  return (
    // A separator that can be focused and moved is a control; the lint rules only know the static kind.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <div
      ref={ref} className="divider" role="separator" aria-orientation="vertical" aria-label={label} title="Drag to resize, double-click to reset"
      aria-valuenow={size.now} aria-valuemin={size.min} aria-valuemax={size.max} aria-valuetext={`${size.now} pixels`}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      onPointerDown={start} onPointerMove={move} onPointerUp={() => finish(true)} onPointerCancel={() => finish(false)} onLostPointerCapture={() => finish(true)}
      onDoubleClick={() => save(null)} onKeyDown={onKeyDown}
    />
  );
}
