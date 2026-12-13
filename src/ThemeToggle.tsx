import { useCallback, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useLocale } from "./i18n";
import { recordStorageDiagnostic, THEME_KEY } from "./storage";

export type Theme = "light" | "dark";

export function loadTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    return stored === "dark" ? "dark" : "light";
  } catch (error) {
    recordStorageDiagnostic(THEME_KEY, "read", error);
    return "light";
  }
}

function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  // Match controls to the new canvas before paint, without interrupting motion.
  for (const animation of document.getAnimations()) {
    if (animation instanceof CSSTransition && animation.transitionProperty.endsWith("color")) {
      animation.finish();
    }
  }
}

export function useTheme(onChange?: (theme: Theme) => void) {
  const [theme, setTheme] = useState(loadTheme);
  const requested = useRef(theme);
  const toggle = useCallback(() => {
    // Snapshot capture is asynchronous. Count even clicks before the next paint.
    const next = requested.current === "light" ? "dark" : "light";
    requested.current = next;
    onChange?.(next);
    const update = () => {
      if (requested.current !== next) return;
      applyTheme(next);
      flushSync(() => setTheme(next));
    };
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (!document.startViewTransition || reduced.matches) {
      update();
      return;
    }
    const transition = document.startViewTransition(update);
    const skip = () => transition.skipTransition();
    reduced.addEventListener("change", skip);
    const cleanup = () => reduced.removeEventListener("change", skip);
    void transition.finished.then(cleanup, cleanup);
    // A second toggle can skip the snapshot before it is ready.
    void transition.ready.catch(() => {});
  }, [onChange]);
  return [theme, toggle] as const;
}

export function saveTheme(theme: Theme) {
  try {
    localStorage.setItem(THEME_KEY, theme);
    return true;
  } catch (error) {
    recordStorageDiagnostic(THEME_KEY, "write", error);
    return false;
  }
}

export default function ThemeToggle({
  onToggle,
  theme,
}: {
  onToggle: () => void;
  theme: Theme;
}) {
  const { t } = useLocale();
  return (
    <div className="theme-toggle-container">
      <button
        type="button"
        className="header-action theme-toggle-btn"
        aria-label={theme === "light" ? t("ダークモードに切り替え") : t("ライトモードに切り替え")}
        onClick={onToggle}
      >
        {theme === "light" ? (
          <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide-icon moon">
            <path className="moon-crescent" d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>
            <g fill="currentColor" stroke="none">
              {["translate(16 5.5)", "translate(22.5 2.5) scale(.7)", "translate(10.5 .5) scale(.55)"].map(position => (
                <g key={position} transform={position}>
                  <path className="moon-star" d="M0-4Q.6-.6 4 0Q.6.6 0 4Q-.6.6-4 0Q-.6-.6 0-4Z" />
                </g>
              ))}
            </g>
          </svg>
        ) : (
          <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide-icon sun">
            <circle cx="12" cy="12" r="4"/>
            {Array.from({ length: 8 }, (_, i) => (
              <g key={i} transform={`rotate(${i * 45} 12 12)`}>
                <path d="M12 2v2" style={{ animationDelay: `${i * 32}ms` }} />
              </g>
            ))}
          </svg>
        )}
      </button>
    </div>
  );
}
