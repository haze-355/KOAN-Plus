import { useLayoutEffect, useMemo, useRef, useState } from "react";

export const noticeRowMinHeight = 66;
const overscan = 8;
const recenterDistance = noticeRowMinHeight * overscan / 2;

function rowAt(offsets: Float64Array, y: number) {
  let low = 0, high = offsets.length - 1;
  while (low + 1 < high) {
    const middle = (low + high) >>> 1;
    if (offsets[middle] <= y) low = middle;
    else high = middle;
  }
  return low;
}

export function useNoticeWindow(items: readonly unknown[]) {
  const list = useRef<HTMLDivElement>(null);
  const rows = useRef<{ observer: ResizeObserver; observedElements: Set<Element> } | null>(null);
  const atEnd = useRef(false);
  const count = items.length;
  const enabled = count > 80;
  const [viewport, setViewport] = useState({ top: 0, height: 900 });
  const [focused, setFocused] = useState<number | null>(null);
  const [sizes, setSizes] = useState<{ items: readonly unknown[]; heights: Map<number, number> }>();
  const offsets = useMemo(() => {
    const result = new Float64Array(count + 1);
    const heights = sizes?.items === items ? sizes.heights : undefined;
    for (let i = 0; i < count; i++) result[i + 1] = result[i] + (heights?.get(i) ?? noticeRowMinHeight);
    return result;
  }, [items, count, sizes]);

  const start = enabled ? Math.max(0, rowAt(offsets, viewport.top) - overscan) : 0;
  const end = enabled ? Math.min(count, rowAt(offsets, viewport.top + viewport.height) + overscan + 1) : count;
  // Keep the focused button and both native Tab destinations mounted even after
  // a scrollbar jump. Never fill the entire gap between focus and the viewport.
  const indices = useMemo(() => {
    const rows = Array.from({ length: end - start }, (_, i) => start + i);
    if (enabled && focused !== null) {
      for (let i = focused - 1; i <= focused + 1; i++) {
        if (i >= 0 && i < count && (i < start || i >= end)) rows.push(i);
      }
      rows.sort((a, b) => a - b);
    }
    return rows;
  }, [start, end, focused, count, enabled]);

  useLayoutEffect(() => {
    const element = list.current;
    const pane = element?.parentElement;
    if (!enabled || !element || !pane) return;
    let lastTop = -Infinity, lastHeight = 0;
    const update = () => {
      const top = pane.scrollTop, height = pane.clientHeight;
      atEnd.current = top > 0 && pane.scrollHeight - top - height <= 1;
      if (lastHeight === height && Math.abs(lastTop - top) < recenterDistance) return;
      lastTop = top;
      lastHeight = height;
      setViewport(old => old.top === top && old.height === height ? old : { top, height });
    };
    const focus = () => {
      const active = document.activeElement;
      const index = active instanceof HTMLElement && element.contains(active) ? Number(active.dataset.noticeIndex) : null;
      if (index !== null && index !== count - 1) atEnd.current = false;
      setFocused(index);
    };
    update();
    focus();
    pane.addEventListener("scroll", update, { passive: true });
    document.addEventListener("focusin", focus);
    const resize = new ResizeObserver(update);
    resize.observe(pane);
    return () => {
      pane.removeEventListener("scroll", update);
      document.removeEventListener("focusin", focus);
      resize.disconnect();
    };
  }, [enabled, items, count]);

  // A jump to the end may reveal wrapped subjects taller than the estimate.
  // Stay at the bottom while the new window and its measurements settle.
  useLayoutEffect(() => {
    const pane = list.current?.parentElement;
    if (enabled && atEnd.current && pane) pane.scrollTop = pane.scrollHeight;
  }, [enabled, indices, offsets]);

  useLayoutEffect(() => {
    if (!enabled || !list.current) return;
    const observer = new ResizeObserver(entries => {
      setSizes(previous => {
        const old = previous?.items === items ? previous.heights : undefined;
        let heights: Map<number, number> | undefined;
        for (const entry of entries) {
          const index = Number((entry.target as HTMLElement).dataset.noticeIndex);
          const height = entry.borderBoxSize[0]?.blockSize ?? entry.target.getBoundingClientRect().height;
          if (!height || height === (old?.get(index) ?? noticeRowMinHeight)) continue;
          heights ??= new Map(old);
          heights.set(index, height);
        }
        return heights ? { items, heights } : previous;
      });
    });
    rows.current = { observer, observedElements: new Set() };
    return () => {
      observer.disconnect();
      rows.current = null;
    };
  }, [enabled, items]);

  useLayoutEffect(() => {
    if (!rows.current || !list.current) return;
    const { observer, observedElements } = rows.current;
    const current = new Set(list.current.querySelectorAll("[data-notice-index]"));
    for (const row of observedElements) {
      if (!current.has(row)) observer.unobserve(row);
    }
    for (const row of current) {
      if (!observedElements.has(row)) observer.observe(row);
    }
    rows.current.observedElements = current;
  }, [enabled, indices, items]);

  const bottom = enabled ? offsets[count] - offsets[indices[indices.length - 1] + 1] : 0;
  return { list, indices, offsets, bottom, enabled };
}
