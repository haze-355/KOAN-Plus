import { createContext, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)");

// Measure only the controls. The indicator is out of flow and cannot resize them.
export function useSelectionIndicator<T extends HTMLElement>(selection: string | boolean, animateSelection = true) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const group = ref.current;
    if (!group) return;
    const button = group.querySelector<HTMLElement>(
      ':scope > button:is([aria-current="page"], [aria-selected="true"], [aria-pressed="true"])'
    );
    if (!button) {
      delete group.dataset.indicator;
      return;
    }
    const measure = (animate: boolean) => {
      const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = button;
      const style = group.style;
      if (group.dataset.indicator && style.getPropertyValue("--indicator-x") === offsetLeft + "px" &&
          style.getPropertyValue("--indicator-y") === offsetTop + "px" &&
          style.getPropertyValue("--indicator-width") === offsetWidth + "px" &&
          style.getPropertyValue("--indicator-height") === offsetHeight + "px") return;
      const instant = !animate && !!group.dataset.indicator;
      if (instant) group.dataset.indicatorInstant = "";
      group.style.setProperty("--indicator-x", offsetLeft + "px");
      group.style.setProperty("--indicator-y", offsetTop + "px");
      group.style.setProperty("--indicator-width", offsetWidth + "px");
      group.style.setProperty("--indicator-height", offsetHeight + "px");
      group.dataset.indicator = "true";
      if (instant) {
        // Commit the correction before restoring transitions for the next selection.
        void getComputedStyle(group, "::before").transform;
        delete group.dataset.indicatorInstant;
      }
    };
    // ResizeObserver also reports the initial size before paint. Reading the
    // offsets there avoids forcing layout during React's commit.
    let first = true;
    const observer = new ResizeObserver(() => {
      measure(first && animateSelection);
      first = false;
    });
    observer.observe(group);
    for (const child of group.children) observer.observe(child);
    return () => observer.disconnect();
  }, [selection, animateSelection]);
  return ref;
}

const reveals = new WeakMap<HTMLElement, Animation>();
function reveal(element: HTMLElement) {
  // Rapid filter changes share the fade already in progress.
  const current = reveals.get(element);
  if (current && current.playState !== "finished" && current.playState !== "idle") return;
  const preference = reduced();
  if (preference.matches) return;
  const animation = element.animate([{ opacity: .86 }, { opacity: 1 }], {
    duration: 160, easing: "ease-out", id: "result-reveal",
  });
  reveals.set(element, animation);
  const cancel = () => animation.cancel();
  preference.addEventListener("change", cancel);
  const cleanup = () => {
    preference.removeEventListener("change", cancel);
    if (reveals.get(element) === animation) reveals.delete(element);
  };
  animation.finished.then(cleanup, cleanup);
}

// Preserve the scroll container, focus and virtual list. Search text is not a trigger.
export function useResultReveal(ref: RefObject<HTMLElement | null>, filter: string | null, scope?: string) {
  const last = useRef({ filter, scope });
  useLayoutEffect(() => {
    if (ref.current && (last.current.filter !== filter || last.current.scope !== scope)) {
      reveal(ref.current);
    }
    last.current = { filter, scope };
  }, [ref, filter, scope]);
}

// React detaches the placeholder ref before committing its replacement. Only
// reveal a surviving pane, never a page being left or a cached background refresh.
export function loadingRef(placeholder: HTMLDivElement | null) {
  const pane = placeholder?.parentElement;
  if (!pane || !placeholder) return;
  // The eventual content owns the first reveal, not its temporary skeleton.
  if (placeholder.closest("[data-initial-check]")) {
    const container = placeholder.closest(".home-content > section, .page-layout > *");
    for (const animation of container?.getAnimations() ?? []) {
      if (animation instanceof CSSAnimation && animation.animationName === "content-reveal") animation.cancel();
    }
  }
  if (pane.id === "main-content") return;
  return () => queueMicrotask(() => {
    if (pane.isConnected && !pane.querySelector(".loading-placeholder") && !pane.closest("[hidden]")) {
      reveal(pane);
    }
  });
}

// Only retain content while its own exit is running. Reopening cancels removal.
// CSS controls timing, including the immediate reduced-motion path.
function useExit(closing: boolean, remove: () => void, overlay = false) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!closing) return;
    const element = overlay ? ref.current?.firstElementChild : ref.current;
    const animations = element?.getAnimations() ?? [];
    if (!animations.length) return remove();
    let current = true;
    void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
      if (current) remove();
    });
    return () => { current = false; };
  }, [closing, remove, overlay]);
  return ref;
}

// Until ready, the initial state is unknown: settle into it without animating.
export function Collapsible({ open, ready = true, children }: { open: boolean; ready?: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  const [settled, setSettled] = useState(ready);
  if (open && !mounted) setMounted(true);
  useLayoutEffect(() => {
    if (!ready || settled) return;
    const frame = requestAnimationFrame(() => setSettled(true));
    return () => cancelAnimationFrame(frame);
  }, [ready, settled]);
  const ref = useExit(!open && mounted && settled, () => setMounted(false));
  if (!open && mounted && !settled) setMounted(false);
  return <div ref={ref} className={settled ? "mfa-management" : "mfa-management instant"} inert={!open}>
    <div>{mounted && children}</div>
  </div>;
}

export const DialogClosing = createContext(false);

export function DialogPresence({ children }: { children: ReactNode }) {
  const [last, setLast] = useState<ReactNode>(null);
  if (children && children !== last) setLast(children);
  const closing = !children && !!last;
  const ref = useExit(closing, () => setLast(null), true);
  if (!last) return null;
  return <DialogClosing.Provider value={closing}>
    <div ref={ref} className="dialog-presence" inert={closing} aria-hidden={closing || undefined}>
      {children || last}
    </div>
  </DialogClosing.Provider>;
}
