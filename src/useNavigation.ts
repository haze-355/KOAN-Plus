import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

const panes = [
  "#main-content", ".home-schedule", ".daily-schedule", ".home-content",
  ".weekly-grid-pane", ".weekly-side", ".outside-courses", ".desktop-course-detail",
  ".course-scroll-panel", ".materials-list", ".task-courses", ".task-list-scroll", ".notice-genres",
  ".notice-list-section", ".grade-group-list", ".grade-group-detail", ".grades-secondary-panel",
  ".settings-page",
].join(",");

function captureScroll() {
  return Array.from(document.querySelectorAll(panes), el => [el.scrollLeft, el.scrollTop] as const);
}

type Entry<T> = { state: T; scroll?: ReturnType<typeof captureScroll> };

// Only an opaque document ID and index enter browser history. Filters and selections
// stay in this mounted app and cannot be replayed after a reload or account reset.
export function useNavigation<T extends object>(initial: T) {
  const [id] = useState(() => crypto.randomUUID());
  const entries = useRef<Entry<T>[]>([{ state: initial }]);
  const index = useRef(0);
  const [state, setState] = useState(initial);
  const pending = useRef<number | undefined>(undefined);
  const [restoration, setRestoration] = useState(0);

  useLayoutEffect(() => {
    const previous = history.scrollRestoration;
    history.scrollRestoration = "manual";
    history.replaceState({ koanPlus: id, index: 0 }, "");
    function restore(event: PopStateEvent) {
      const target = event.state;
      if (target?.koanPlus !== id || !entries.current[target.index]) return;
      window.clearTimeout(pending.current);
      entries.current[index.current].scroll = captureScroll();
      index.current = target.index;
      setState(entries.current[target.index].state);
      setRestoration(n => n + 1);
    }
    window.addEventListener("popstate", restore);
    return () => {
      window.clearTimeout(pending.current);
      window.removeEventListener("popstate", restore);
      history.scrollRestoration = previous;
    };
  }, [id]);

  // Restore the rendered panes before paint, including independently scrolling lists.
  useLayoutEffect(() => {
    const positions = entries.current[index.current].scroll;
    if (!positions) return;
    document.querySelectorAll(panes).forEach((el, i) => {
      if (positions[i]) el.scrollTo(...positions[i]);
    });
  }, [restoration]);

  // Back visits each selection. Explicit Close exits the whole detail or list,
  // including any tabs and filters visited since it opened.
  const close = useCallback((isOpen: (value: T) => boolean) => {
    const current = index.current;
    let target = current;
    while (target > 0 && isOpen(entries.current[target].state)) target--;
    if (target < current) history.go(target - current);
  }, []);

  const navigate = useCallback((patch: Partial<T>, mode: "push" | "replace" = "push", delay = 0) => {
    const stack = entries.current;
    const i = index.current;
    const current = stack[i];
    const matches = (value: T) => (Object.keys(patch) as (keyof T)[]).every(key => value[key] === patch[key]);
    if (matches(current.state)) return;
    window.clearTimeout(pending.current);
    const next = { ...current.state, ...patch };
    if (mode === "push") {
      current.scroll = captureScroll();
      history.pushState({ koanPlus: id, index: i + 1 }, "");
      stack.length = i + 1;
      stack.push({ state: next });
      index.current++;
    } else {
      // Keep the history entry current even if Back or a filter click beats the debounce.
      current.state = next;
      if (delay) {
        pending.current = window.setTimeout(() => setState(next), delay);
        return;
      }
    }
    setState(next);
  }, [id]);

  return useMemo(() => ({ state, navigate, close, restoration }), [state, navigate, close, restoration]);
}
