import { DialogPresence } from "./motion";
import { useLocale } from "./i18n";
import { OnboardingHeader } from "./OnboardingLayout";
import { MfaTransfer } from "./LazyMfaTransfer";
import { Startup } from "./AppBrand";
import { useCredentialCheck } from "./useCredentialCheck";
import { type MouseEvent, useEffect, useEffectEvent, useRef, useState } from "react";
import { extractLegalSections, selectLegalText } from "./i18n/legal";
import privacyDocument from "../PRIVACY.md?raw";
import termsDocument from "../TERMS.md?raw";
import { loadAuthSettings, saveAuthSettings } from "./auth";
import { loadTheme, saveTheme, useTheme } from "./ThemeToggle";
import { Modal, ModalIcon } from "./Modal";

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

const documents = {
  terms: extractLegalSections(termsDocument),
  privacy: extractLegalSections(privacyDocument),
};


export default function Onboarding({ onComplete }: OnboardingProps) {
  const { t, language, msg, diagnostic } = useLocale();
  const [transfer, setTransfer] = useState<{ manual: boolean; sso: boolean } | null>(null);
  const [theme, toggleTheme] = useTheme();
  const [accepted, setAccepted] = useState(false);
  const [legalDocument, setLegalDocument] = useState<LegalDocument | null>(null);
  const [id, setId] = useState("");
  const check = useCredentialCheck("保存して利用開始");
  const [password, setPassword] = useState("");
  const [existingCredentials, setExistingCredentials] = useState<boolean | "unknown" | null>(null);
  const saveLock = useRef(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");

  useEffect(() => {
    void loadAuthSettings()
      .then((settings) => setExistingCredentials(settings.configured))
      .catch(() => {
        setExistingCredentials("unknown");
        setStatus("保存済みの設定を確認できません。自動ログインを設定するには画面を再読み込みしてください。");
      });
  }, []);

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
      setTransfer({ manual: fromManual, sso: check.phase === "sso" });
    } catch (error) {
      check.reset();
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  };

  // A manual return only proves the other tab opened, so keep its explicit save.
  const autoSave = useEffectEvent(() => { void saveCredentials(); });
  const autoReady = check.phase === "complete" || check.phase === "sso";
  useEffect(() => {
    if (autoReady && !legalDocument) autoSave();
  }, [autoReady, legalDocument]);

  const finish = (unverifiedStart = false) => {
    if (!accepted) return false;
    if (theme !== loadTheme()) saveTheme(theme);
    if (!onComplete(false, unverifiedStart)) {
      setStatus("この端末に同意状態を保存できませんでした。ストレージを確認して再試行してください。");
      return false;
    }
    return true;
  };

  const openLegalDocument = (event: MouseEvent<HTMLButtonElement>, value: LegalDocument) => {
    event.preventDefault();
    event.currentTarget.focus();
    setLegalDocument(value);
  };

  if (existingCredentials === null) return <Startup />;

  const header = <OnboardingHeader theme={theme} toggle={toggleTheme} />;
  if (transfer) {
    const complete = () => {
      setTransfer(null);
      finish(transfer.manual);
    };
    return <main className="onboarding-shell">
      {header}
      <MfaTransfer onboarding alreadySignedIn={transfer.sso} onRegistered={complete} onSaved={complete} onCancel={complete} />
    </main>;
  }

  const legal = legalDocument && selectLegalText(documents[legalDocument], language, legalDocument);
  const legalTitleId = `legal-${legalDocument}-title`;
  const closeLegalDocument = () => setLegalDocument(null);
  const blocked = !accepted || saving || check.active || Boolean(legalDocument);
  const hasCredentials = existingCredentials === true;

  return (
    <main className="onboarding-shell">
      {header}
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
        <h1 id="onboarding-title">{hasCredentials ? t("利用規約の確認") : t("自動ログインを設定")}</h1>

        {hasCredentials ? (
          <p>{t("保存済みのログイン情報はそのまま利用できます。")}</p>
        ) : (
          <>
            <label className="onboarding-field">
              {t("大阪大学個人ID")}
              <input autoComplete="username" disabled={saving || check.active}
                onChange={event => { check.reset(); setId(event.target.value); }} value={id} />
            </label>
            <label className="onboarding-field">
              {t("パスワード")}
              <input autoComplete="current-password" disabled={saving || check.active}
                onChange={event => { check.reset(); setPassword(event.target.value); }} type="password" value={password} />
            </label>
            <div className="onboarding-notes">
              <div role="status" className="credential-check">
                {check.phase === "manual" ? t("入力したIDとパスワードは未確認です。大学には送信していません。") : autoReady ? "" : check.message}
                {check.diagnostic && <code> {check.diagnostic}</code>}
              </div>
              {check.phase === "manual" && <p>{t("別タブで手動ログインするか、下のボタンで確認タブを閉じて自動ログインを試せます。失敗した場合は設定で修正できます。")}</p>}
            </div>
          </>
        )}

        <label className="onboarding-consent">
          <input checked={accepted} disabled={saving} onChange={event => {
            if (!event.target.checked) check.reset();
            setAccepted(event.target.checked);
          }} type="checkbox" />
          <span>
            {msg.consent.before}
            <button type="button" aria-haspopup="dialog" onClick={event => openLegalDocument(event, "terms")}>{t("利用規約")}</button>{msg.consent.between}
            <button type="button" aria-haspopup="dialog" onClick={event => openLegalDocument(event, "privacy")}>{t("プライバシーポリシー")}</button>{msg.consent.after}
          </span>
        </label>

        {status && <p className="onboarding-status" role="alert">{diagnostic(status, "保存できませんでした。")}</p>}
        <div className="onboarding-actions">
          {check.phase === "manual" ? (
            <button className="primary-action credential-submit" type="button"
              disabled={!accepted || saving || Boolean(legalDocument)}
              onClick={() => void saveCredentials(true)}>
              {saving ? t("確認を終了中…") : t("未確認のまま保存して自動ログイン")}
            </button>
          ) : (
            <button className="primary-action credential-submit"
              disabled={blocked || (!hasCredentials && (!id.trim() || !password || existingCredentials === "unknown"))}
              type="submit">
              {hasCredentials ? t("同意して利用開始") : saving || autoReady ? t("保存中…") : check.phase === "idle" ? t("ログインを確認して保存") : check.confirmLabel}
            </button>
          )}
          {!hasCredentials && (
            <button className="onboarding-skip" type="button" disabled={!accepted || saving || Boolean(legalDocument)} onClick={() => {
              check.reset();
              finish();
            }}>{t("保存せずにはじめる")}</button>
          )}
        </div>
        <footer className="setup-about">
          <p>{t("大阪大学非公式の拡張機能です。データはこのPC内でのみ管理します。")}</p>
          <p>{t("認証情報は暗号化して保存します。共有PCでの利用はおすすめしません。")}</p>
        </footer>
      </form>

      <DialogPresence>{legalDocument && legal && (
        <Modal className="onboarding-legal-modal" labelledBy={legalTitleId} onDismiss={closeLegalDocument}>
          <div className="modal-heading">
            <ModalIcon>
              {legalDocument === "terms" ? (
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6Zm0 0v6h6M8 12h8m-8 4h6" />
              ) : (
                <path d="M12 2 3 6v5c0 5 4 9 9 11 5-2 9-6 9-11V6l-9-4Zm-4 10 3 3 5-6" />
              )}
            </ModalIcon>
            <h2 className="modal-title" id={legalTitleId}>
              {legalDocument === "terms" ? t("利用規約") : t("プライバシーポリシー")}
            </h2>
          </div>
          <pre lang={legal.language} role="region" aria-labelledby={legalTitleId} tabIndex={0}>
            {plainLegalText(legal.body)}
          </pre>
          <div className="modal-actions">
            <button className="modal-btn cancel" onClick={closeLegalDocument} type="button">{t("閉じる")}</button>
          </div>
        </Modal>
      )}</DialogPresence>
    </main>
  );
}
