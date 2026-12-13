import { LanguageProvider, useLocale } from "./i18n";
import { Startup } from "./AppBrand";
import { Component, lazy, StrictMode, Suspense, useEffect, useState, type ErrorInfo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { loadOnboardingRecord, saveOnboardingRecordResult } from "./storage";
import { loadTheme } from "./ThemeToggle";
import "./styles.css";
import "./desktop.css";

const initialOnboardingComplete = Boolean(loadOnboardingRecord());
const preloadedApp = initialOnboardingComplete ? import("./App") : undefined;
// The effect below reports failures once language initialization finishes.
void preloadedApp?.catch(() => {});

const Onboarding = lazy(() => import("./Onboarding"));

const root = document.getElementById("root");
if (!root) throw new Error("Root element not found.");
document.documentElement.setAttribute("data-theme", loadTheme());

function Root() {
  const [onboardingComplete, setOnboardingComplete] = useState(initialOnboardingComplete);
  const [unverifiedStart, setUnverifiedStart] = useState(false);
  const [openSettings, setOpenSettings] = useState(false);

  const [app, setApp] = useState<typeof import("./App")>();
  const [loadError, setLoadError] = useState<Error>();

  useEffect(() => {
    if (!onboardingComplete) return;
    let active = true;
    (preloadedApp ?? import("./App")).then(
      module => { if (active) setApp(module); },
      error => { if (active) setLoadError(error instanceof Error ? error : new Error(String(error))); },
    );
    return () => { active = false; };
  }, [onboardingComplete]);

  if (!onboardingComplete) {
    return (
      <Suspense fallback={<Startup />}>
        <Onboarding onComplete={(shouldOpenSettings, unverified) => {
          const saved = saveOnboardingRecordResult();
          if (!saved.ok) return false;
          setUnverifiedStart(unverified);
          setOpenSettings(shouldOpenSettings);
          setOnboardingComplete(true);
          return true;
        }} />
      </Suspense>
    );
  }

  if (loadError) throw loadError;
  if (!app) return <Startup />;
  const App = app.default;
  return <App unverifiedStart={unverifiedStart} initialView={openSettings ? "settings" : "dashboard"} />;
}

type ErrorBoundaryProps = { children: ReactNode };
type ErrorBoundaryState = { error: Error | null };

/**
 * Rendering failures should be recoverable in a long-running extension. A
 * malformed cache or an unexpected API shape must not leave a blank tab with
 * no way back to the dashboard.
 */
class AppErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("KOAN Plus UI crashed", error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return <ErrorScreen error={this.state.error} />;
    }
    return this.props.children;
  }
}

function ErrorScreen({ error }: { error: Error }) {
  const { t } = useLocale();
  return (
    <main className="app-error-boundary" role="alert" aria-labelledby="app-error-title">
      <section className="app-error-card">
        <p className="app-error-kicker">KOAN Plus</p>
        <h1 id="app-error-title">{t("画面を表示できませんでした")}</h1>
        <p>
          {t("一時的なエラーが発生しました。保存済みの認証情報は削除せず、まず画面を再読み込みしてください。")}
        </p>
        <div className="app-error-actions">
          <button type="button" onClick={() => window.location.reload()}>
            {t("再読み込み")}
          </button>
        </div>
        <details>
          <summary>{t("エラーの詳細")}</summary>
          <code>{error.message || t("不明")}</code>
        </details>
      </section>
    </main>
  );
}

createRoot(root).render(<StrictMode><LanguageProvider><AppErrorBoundary><Root /></AppErrorBoundary></LanguageProvider></StrictMode>);
