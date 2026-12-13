import { useEffect, useRef } from "react";

/** Checking local freshness costs no requests. Hidden/offline pages do no work. */
export function useAutoSync(tick: () => Promise<void>, view: string) {
  const latest = useRef(tick);
  latest.current = tick;
  const wake = useRef(() => {});
  const previousView = useRef(view);
  useEffect(() => {
    let active = true;
    let busy = false;
    let rerunPending = false;
    let interval: number | undefined;
    let pendingWake: number | undefined;
    const canRun = () => document.visibilityState !== "hidden" && navigator.onLine !== false;
    const run = async () => {
      if (!active || !canRun()) return;
      if (busy) { rerunPending = true; return; }
      busy = true;
      try { await latest.current(); } finally {
        busy = false;
        if (rerunPending) {
          rerunPending = false;
          void run();
        }
      }
    };
    const notify = () => { void run(); };
    wake.current = notify;
    const updateInterval = () => {
      if (canRun()) {
        interval ??= window.setInterval(notify, 30_000);
      } else {
        window.clearInterval(interval);
        interval = undefined;
      }
    };
    const onWake = () => {
      updateInterval();
      window.clearTimeout(pendingWake);
      pendingWake = canRun() ? window.setTimeout(notify, 100) : undefined;
    };
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("online", onWake);
    window.addEventListener("offline", onWake);
    window.addEventListener("focus", onWake);
    updateInterval();
    notify();
    return () => {
      active = false;
      window.clearInterval(interval);
      window.clearTimeout(pendingWake);
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("online", onWake);
      window.removeEventListener("offline", onWake);
      window.removeEventListener("focus", onWake);
    };
  }, []);
  useEffect(() => {
    if (previousView.current === view) return;
    previousView.current = view;
    wake.current();
  }, [view]);
}
