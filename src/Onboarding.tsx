import { useCredentialCheck } from "./useCredentialCheck";
import { type MouseEvent, memo, useCallback, useEffect, useRef, useState } from "react";
import privacyDocument from "../PRIVACY.md?raw";
import termsDocument from "../TERMS.md?raw";
import { loadAuthSettings, saveAuthSettings } from "./auth";
import ThemeToggle, { loadTheme, saveTheme } from "./ThemeToggle";
import { useEscapeKey } from "./useEscapeKey";

type OnboardingProps = {
  onComplete: (openSettings: boolean, unverifiedStart: boolean) => boolean;
};

type LegalDocument = "terms" | "privacy";

function plainLegalText(document: string) {
  return document
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/^- /gm, "• ");
}

const [, privacyJapanese] = privacyDocument.split("## 日本語");
const legalText = {
  terms: plainLegalText(termsDocument),
  privacy: plainLegalText(privacyJapanese
    ? `# プライバシーポリシー\n\n${privacyJapanese.trim()}`
    : privacyDocument),
};
const MemoThemeToggle = memo(ThemeToggle);

export default function Onboarding({ onComplete }: OnboardingProps) {
  const [theme, setTheme] = useState(loadTheme);
  const [accepted, setAccepted] = useState(false);
  const [legalDocument, setLegalDocument] = useState<LegalDocument | null>(null);
  const [id, setId] = useState("");
  const check = useCredentialCheck("保存して利用開始");
  const [password, setPassword] = useState("");
  const [existingCredentials, setExistingCredentials] = useState<boolean | "unknown" | null>(null);
  const saveLock = useRef(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const legalDialogRef = useRef<HTMLElement | null>(null);
  const legalReturnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    void loadAuthSettings()
      .then((settings) => setExistingCredentials(settings.configured))
      .catch(() => {
        setExistingCredentials("unknown");
        setStatus("保存済みの設定を確認できません。自動ログインを設定するには画面を再読み込みしてください。");
      });
  }, []);

  const toggleTheme = useCallback(() => {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    document.documentElement.setAttribute("data-theme", next);
  }, [theme]);

  const saveCredentials = async (fromManual = false) => {
    if (!accepted || legalDocument || existingCredentials !== false || saveLock.current || !id.trim() || !password) return;
    if (fromManual ? check.phase !== "manual" : check.active) return;
    if (!fromManual && !check.ready) {
      setStatus("");
      await check.start(id, password, true);
      return;
    }
    saveLock.current = true;
    setSaving(true);
    setStatus("");
    try {
      if (fromManual && !await check.stopManual()) {
        setStatus("確認を終了できなかったため保存していません。もう一度お試しください。");
        return;
      }
      await saveAuthSettings({
        createOnly: true,
        enabled: true,
        id: id.trim(),
        password,
        totpSecret: "",
        mfaConsent: false,
        mfaEnabled: false,
      });
      setExistingCredentials(true);
      setPassword("");
      finish(fromManual);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  };

  const finish = (unverifiedStart = false) => {
    if (!accepted) return false;
    if (theme !== loadTheme()) saveTheme(theme);
    if (!onComplete(false, unverifiedStart)) {
      setStatus("この端末に同意状態を保存できませんでした。ストレージを確認して再試行してください。");
      return false;
    }
    return true;
  };

  useEffect(() => {
    if (!legalDocument) return;
    const dialog = legalDialogRef.current;
    if (!dialog) return;
    const focusableElements = () => [...dialog.querySelectorAll<HTMLElement>(
      "button:not([disabled]), a[href], [tabindex]:not([tabindex=\"-1\"])"
    )].filter((element) => element.getClientRects().length > 0);
    const focusable = focusableElements();
    (focusable[0] || dialog).focus();
    const trapFocus = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const current = focusableElements();
      if (!current.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = current[0];
      const last = current[current.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    dialog.addEventListener("keydown", trapFocus);
    return () => {
      dialog.removeEventListener("keydown", trapFocus);
      if (legalReturnFocus.current?.isConnected) legalReturnFocus.current.focus();
      legalReturnFocus.current = null;
    };
  }, [legalDocument]);

  useEscapeKey(legalDocument ? () => setLegalDocument(null) : undefined);

  const openLegalDocument = (event: MouseEvent<HTMLButtonElement>, value: LegalDocument) => {
    event.preventDefault();
    legalReturnFocus.current = event.currentTarget;
    setLegalDocument(value);
  };

  if (existingCredentials === null) return <main className="page-layout onboarding-shell" aria-busy="true" />;

  const blocked = !accepted || saving || check.active || Boolean(legalDocument);
  const hasCredentials = existingCredentials === true;

  return (
    <main className="onboarding-shell">
      <header className="onboarding-header">
        <div className="app-brand">
          <img src="./icon-32.png" width="32" height="32" alt="" />
          <strong>KOAN <b>Plus</b></strong>
        </div>
        <MemoThemeToggle onToggle={toggleTheme} theme={theme} />
      </header>
      <form
        aria-labelledby="onboarding-title"
        className="onboarding-panel"
        onSubmit={event => {
          event.preventDefault();
          if (blocked) return;
          if (hasCredentials) finish();
          else void saveCredentials();
        }}
      >
        <div className="onboarding-intro">
          <p>KOAN Plus をはじめる</p>
          <h1 id="onboarding-title">{hasCredentials ? "利用規約の確認" : "自動ログインを設定"}</h1>
          <p>大阪大学非公式の拡張機能です。データはこのPC内のみで管理します。</p>
        </div>

        {hasCredentials ? (
          <p>保存済みのログイン情報はそのまま利用できます。</p>
        ) : (
          <>
            <label className="onboarding-field">
              大阪大学個人ID
              <input autoComplete="username" disabled={saving || check.active}
                onChange={event => { check.reset(); setId(event.target.value); }} value={id} />
            </label>
            <label className="onboarding-field">
              パスワード
              <input autoComplete="current-password" disabled={saving || check.active}
                onChange={event => { check.reset(); setPassword(event.target.value); }} type="password" value={password} />
            </label>
            <div className="onboarding-notes">
              <div role="status" className="credential-check">
                {check.phase === "manual" ? "入力したIDとパスワードは未確認です。大学には送信していません。" : check.message}
                {check.diagnostic && <code> {check.diagnostic}</code>}
              </div>
              {check.phase === "manual" && <p>別タブで手動ログインするか、下のボタンで確認タブを閉じて自動ログインを試せます。失敗した場合は設定で修正できます。</p>}
              <p>認証情報は暗号化してこのPCに保存されます（共有PCでは非推奨）</p>
            </div>
          </>
        )}

        <label className="onboarding-consent">
          <input checked={accepted} disabled={saving} onChange={event => {
            if (!event.target.checked) check.reset();
            setAccepted(event.target.checked);
          }} type="checkbox" />
          <span>
            <button type="button" onClick={event => openLegalDocument(event, "terms")}>利用規約</button>・
            <button type="button" onClick={event => openLegalDocument(event, "privacy")}>プライバシーポリシー</button>に同意する
          </span>
        </label>

        {status && <p className="onboarding-status" role="alert">{status}</p>}
        <div className="onboarding-actions">
          {check.phase === "manual" ? (
            <button className="primary-action credential-submit" type="button"
              disabled={!accepted || saving || Boolean(legalDocument)}
              onClick={() => void saveCredentials(true)}>
              {saving ? "確認を終了中…" : "未確認のまま保存して自動ログイン"}
            </button>
          ) : (
            <button className="primary-action credential-submit"
              disabled={blocked || (!hasCredentials && (!id.trim() || !password || existingCredentials === "unknown"))}
              type="submit">
              {hasCredentials ? "同意して利用開始" : saving ? "保存中…" : check.confirmLabel}
            </button>
          )}
          {!hasCredentials && (
            <button type="button" disabled={!accepted || saving || Boolean(legalDocument)} onClick={() => {
              check.reset();
              finish();
            }}>保存せずにはじめる</button>
          )}
        </div>
      </form>

      {legalDocument && (
        <div className="onboarding-modal-overlay" onMouseDown={() => setLegalDocument(null)}>
          <section
            aria-labelledby={`legal-${legalDocument}-title`}
            aria-modal="true"
            className="onboarding-legal-modal"
            ref={legalDialogRef}
            role="dialog"
            tabIndex={-1}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header>
              <h2 id={`legal-${legalDocument}-title`}>{legalDocument === "terms" ? "利用規約" : "プライバシーポリシー"}</h2>
              <button aria-label="閉じる" onClick={() => setLegalDocument(null)} type="button">閉じる</button>
            </header>
            <pre>{legalText[legalDocument]}</pre>
          </section>
        </div>
      )}
    </main>
  );
}
