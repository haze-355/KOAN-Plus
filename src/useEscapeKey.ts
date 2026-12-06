import { useEffect, useLayoutEffect, useRef } from "react";

/**
 * Close-on-Escape for dialogs. Pass `undefined` to opt a dialog out - used for
 * steps that must not be abandoned halfway.
 */
export function useEscapeKey(onEscape: (() => void) | undefined) {
  const callback = useRef(onEscape);
  const enabled = Boolean(onEscape);
  useLayoutEffect(() => {
    callback.current = onEscape;
  }, [onEscape]);

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      callback.current?.();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}
