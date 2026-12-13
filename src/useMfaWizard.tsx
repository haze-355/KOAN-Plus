import QRCode from "qrcode";
import { useEffect, useRef, useState } from "react";
import { useLocale, type Message } from "./i18n";
import { reconnectAfterMfa, requestAuthenticationInfoPermission } from "./auth";
import { Modal } from "./Modal";
import { DialogPresence } from "./motion";
import "./settings.css";

export type WizardStatus = string | { key: Message; detail: string; localOnly?: boolean };
export type RegistrationSecrets = { totpSecret: string; temporaryCancelCode: string };

function RegistrationHelp() {
  const { t } = useLocale();
  return <div className="registration-help">
    <p>{t("登録前に大学のログイン画面でMFAを求められたら、今の認証アプリのコードを入力してください。")}</p>
    <p>{t("今のコードが使えない場合は、学内ネットワークから再登録するか、学外では「一時解除」を選びます。一時解除コードも不明な場合は大学のリセット手続きを確認してください。")}</p>
    <a className="pokehan-link" href="https://web.auth.osaka-u.ac.jp/mfa/ja/newdevice.html" target="_blank" rel="noopener noreferrer">{t("大阪大学の再登録手順")}</a>
  </div>;
}

function SetupQrCode({ secret }: { secret: string }) {
  const { t } = useLocale();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || failed) return;
    let active = true;
    const uri = `otpauth://totp/osaka-u?secret=${secret}&issuer=osaka-u`;
    void QRCode.toCanvas(canvas, uri, { width: 200, margin: 2 }).catch(() => {
      // Renderer errors can contain the setup URI. Keep failures inside the dialog.
      if (active) setFailed(true);
    });
    return () => { active = false; };
  }, [secret, failed]);

  if (failed) return <div className="qr-recovery">
    <p role="alert">{t("QRコードを表示できませんでした。再試行するか、手動入力用キーを使用してください。")}</p>
    <button type="button" className="desktop-outline-button" onClick={() => setFailed(false)}>{t("再試行")}</button>
  </div>;

  return <div className="qr-box">
    <canvas ref={canvasRef} role="img"
      aria-label={t("二段階認証登録用QRコード。読み取れない場合は手動入力用キーを使用してください。")} />
  </div>;
}


export function useMfaWizard({ savedSecrets, reloadSettings, setSaving, setStatus, onRegistered }: {
  savedSecrets: RegistrationSecrets | null;
  reloadSettings: () => Promise<RegistrationSecrets | null>;
  setSaving: (saving: boolean) => void;
  setStatus: (message: WizardStatus) => void;
  onRegistered?: () => void;
}) {
  const { t } = useLocale();
  const [showCancelCode, setShowCancelCode] = useState(false);
  const [showMfaSecret, setShowMfaSecret] = useState(false);
  const [mfaCopyStatus, setMfaCopyStatus] = useState<Message | "">("");
  const [showMfaWizardModal, setShowMfaWizardModal] = useState(false);
  const [mfaWizardStep, setMfaWizardStep] = useState<"consent" | "registering" | "qr">("consent");
  const [mfaConsentChecked1, setMfaConsentChecked1] = useState(false);
  const [mfaConsentChecked2, setMfaConsentChecked2] = useState(false);
  const [mfaRegistrationTimedOut, setMfaRegistrationTimedOut] = useState(false);
  const mfaRegistrationTimeoutRef = useRef<number | null>(null);
  const mfaRegistrationTabIdRef = useRef<number | null>(null);
  const mfaRegistrationCleanupRef = useRef<(() => void) | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    if (!showMfaWizardModal) return;
    const titleId = `mfa-wizard-title-${mfaWizardStep}`;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(titleId)?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [mfaWizardStep, showMfaWizardModal]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      mfaRegistrationCleanupRef.current?.();
      if (mfaRegistrationTimeoutRef.current !== null) {
        window.clearTimeout(mfaRegistrationTimeoutRef.current);
        mfaRegistrationTimeoutRef.current = null;
      }
    };
  }, []);

  const maskedTotpSecret = savedSecrets?.totpSecret ? "••••••••" : "";
  const maskedCancelCode = savedSecrets?.temporaryCancelCode ? "••••••••" : "";
  const startAutoCollect = async () => {
    const chromeObj = typeof window !== "undefined" ? (window as any).chrome : undefined;
    if (chromeObj && chromeObj.tabs?.create) {
      setSaving(true);
      try {
        const pending = await chromeObj.runtime.sendMessage({ type: "auth-focus-pending-mfa" });
        if (!mountedRef.current) return;
        if (pending?.found) {
          setSaving(false);
          setStatus("先に前面へ移動した二段階認証を完了してください。完了後にMFA登録を開始できます。");
          setShowMfaWizardModal(false);
          return;
        }
      } catch (error) {
        setSaving(false);
        setStatus(error instanceof Error ? error.message : "認証待ちタブを確認できませんでした。");
        setShowMfaWizardModal(false);
        return;
      }

      chromeObj.tabs.create({
        url: "about:blank",
        active: false
      }, (tab: any) => {
        if (!tab || !tab.id) {
          setSaving(false);
          setStatus("バックグラウンドタブの作成に失敗しました。");
          setShowMfaWizardModal(false);
          return;
        }
        if (!mountedRef.current) {
          void Promise.resolve(chromeObj.tabs.remove(tab.id)).catch(() => {});
          return;
        }

        mfaRegistrationTabIdRef.current = tab.id;
        setMfaRegistrationTimedOut(false);
        // 12秒のセーフティタイマー（ログイン要求やエラー等で進まない場合に前面に出す）
        const timeoutId = window.setTimeout(() => {
          setMfaRegistrationTimedOut(true);
          if (chromeObj.tabs?.update) {
            chromeObj.tabs.update(tab.id, { active: true });
            setStatus("自動ログインが長引いているため、タブを前面に表示しました。完了しない場合は登録を閉じて再試行できます。");
          }
        }, 12000);
        mfaRegistrationTimeoutRef.current = timeoutId;

        let listener: (tabId: number) => void = () => {};
        const cleanupRegistration = () => {
          if (chromeObj.tabs?.onRemoved?.removeListener) {
            chromeObj.tabs.onRemoved.removeListener(listener);
          }
          if (mfaRegistrationTimeoutRef.current === timeoutId) {
            window.clearTimeout(timeoutId);
            mfaRegistrationTimeoutRef.current = null;
          }
          if (mfaRegistrationTabIdRef.current === tab.id) {
            mfaRegistrationTabIdRef.current = null;
          }
          if (mfaRegistrationCleanupRef.current === cleanupRegistration) {
            mfaRegistrationCleanupRef.current = null;
          }
        };

        // タブが閉じられたことを検知してリロード
        listener = (tabId: number) => {
          if (tabId === tab.id) {
            cleanupRegistration();

            void chromeObj.runtime.sendMessage({
              type: "auth-mfa-registration-result",
              tabId,
            }).then(async (result: any) => {
              const secrets = await reloadSettings();
              setSaving(false);
              if (result?.status === "saved" && secrets?.totpSecret) {
                setStatus("二段階認証の登録を保存しました。今後はこの端末で6桁コードを生成できます。");
                setMfaWizardStep("qr");
                void reconnectAfterMfa().catch((e: Error) => {
                  setStatus({ key: "二段階認証の登録は保存しました。ログイン状態の確認を完了できませんでした。", detail: e.message, localOnly: true });
                });
                return;
              }
              setMfaWizardStep("consent");
              setShowMfaWizardModal(false);
              setStatus(result?.error || "MFA登録を完了できませんでした。登録画面を閉じずに、もう一度実行してください。");
            }).catch((e: Error) => {
              setSaving(false);
              setMfaWizardStep("consent");
              setShowMfaWizardModal(false);
              setStatus({ key: "MFA登録の完了状態を確認できませんでした。", detail: e.message, localOnly: true });
            });
          }
        };
        chromeObj.tabs.onRemoved.addListener(listener);
        mfaRegistrationCleanupRef.current = cleanupRegistration;

        // バックグラウンドに自動取得対象タブとして登録
        chromeObj.runtime.sendMessage({
          type: "auth-mfa-register-auto-tab",
          tabId: tab.id
        }, (response: any) => {
          if (!response?.ok) {
            cleanupRegistration();
            void Promise.resolve(chromeObj.tabs.remove(tab.id)).catch(() => {});
            setSaving(false);
            setMfaWizardStep("consent");
            setStatus(response?.error || "自動取得タブの登録に失敗しました。");
            setShowMfaWizardModal(false);
            return;
          }
          chromeObj.tabs.update(tab.id, {
            url: "https://auth-mfa.auth.osaka-u.ac.jp/AttributeRegistSite/MfaInfoServlet#auto-collect"
          });
        });
      });
    } else {
      setStatus("自動取得は拡張機能のポップアップまたはオプション画面から実行してください。");
      setShowMfaWizardModal(false);
    }
  };

  const cancelMfaRegistration = () => {
    const tabId = mfaRegistrationTabIdRef.current;
    const chromeObj = typeof window !== "undefined" ? (window as any).chrome : undefined;
    mfaRegistrationCleanupRef.current?.();
    if (tabId === null || !chromeObj) return;
    try {
      // Newer background workers can clear their registration bookkeeping
      // before the tab is removed. Older workers simply ignore this message.
      void Promise.resolve(
        chromeObj.runtime?.sendMessage?.({ type: "auth-mfa-cancel-auto-tab", tabId }),
      ).catch(() => {});
    } catch {
      // The tab removal below is still enough to release the UI-side state.
    }
    try {
      void Promise.resolve(chromeObj.tabs?.remove?.(tabId)).catch(() => {});
    } catch {
      // The tab may already have been closed by the user.
    }
  };

  const starting = useRef(false);
  const handleStartRegister = async () => {
    if (!mfaConsentChecked1 || !mfaConsentChecked2 || starting.current) return;
    starting.current = true;
    setMfaWizardStep("registering");
    if (!await requestAuthenticationInfoPermission()) {
      setStatus("Firefoxで認証情報の利用を許可してから再確認してください。");
      setShowMfaWizardModal(false);
      return;
    }
    if (!mountedRef.current) return;
    setMfaRegistrationTimedOut(false);
    await startAutoCollect();
  };

  const closeMfaWizard = () => {
    if (mfaWizardStep === "qr") onRegistered?.();
    cancelMfaRegistration();
    setSaving(false);
    setMfaRegistrationTimedOut(false);
    setShowMfaWizardModal(false);
    setShowMfaSecret(false);
    setShowCancelCode(false);
    setMfaCopyStatus("");
    setMfaWizardStep("consent");
  };

  const copyValue = async (value: string, message: Message) => {
    try {
      await navigator.clipboard.writeText(value);
      setMfaCopyStatus(message);
    } catch {
      setMfaCopyStatus("コピーできませんでした。キーを表示して手動でコピーしてください。");
    }
  };

  const openRegistration = () => {
    starting.current = false;
    setMfaConsentChecked1(false);
    setMfaConsentChecked2(false);
    setMfaWizardStep("consent");
    setShowMfaWizardModal(true);
  };
  const openQr = () => {
    setMfaWizardStep("qr");
    setShowMfaWizardModal(true);
  };
  const dialog = <DialogPresence>{showMfaWizardModal && (mfaWizardStep !== "qr" || Boolean(savedSecrets?.totpSecret)) && (
        <Modal
          className="mfa-wizard-modal"
          labelledBy={`mfa-wizard-title-${mfaWizardStep}`}
          onDismiss={mfaWizardStep === "registering" && !mfaRegistrationTimedOut ? undefined : closeMfaWizard}
          overlayClassName="preferences-overlay"
        >
            <div className="mfa-wizard-viewport">
              <div className="mfa-wizard-track">
                {mfaWizardStep === "consent" && (
                  <div className="mfa-wizard-slide mfa-consent-slide">
                    <header className="mfa-consent-header">
                      <h3 className="modal-heading modal-title" id="mfa-wizard-title-consent" tabIndex={-1}>{t("二段階認証を自動登録します")}</h3>
                      <p>{t("開始前に2点ご確認ください。")}</p>
                    </header>

                    <div className="mfa-consent-body">
                      <div className="consent-notice">
                        <span className="consent-notice-number">1</span>
                        <div>
                          <h4>{t("現在の認証コードは使えなくなります")}</h4>
                          <p>{t("阪大に登録したMFAの設定が新しいものに切り替わります。登録後に表示されるQRコードを、今後使う認証アプリで読み取ってください。")}</p>
                        </div>
                      </div>

                      <div className="consent-notice">
                        <span className="consent-notice-number">2</span>
                        <div>
                          <h4>{t("認証情報をこの端末に保存します")}</h4>
                          <p>{t("外部には送信せずこの端末内のみに保存します。共用PCでは登録しないでください。")}</p>
                        </div>
                      </div>

                      <RegistrationHelp />
                      <div className="consent-checkboxes">
                        <label className="consent-checkbox-label">
                          <input
                            type="checkbox"
                            checked={mfaConsentChecked1}
                            onChange={(e) => setMfaConsentChecked1(e.target.checked)}
                          />
                          <span>{t("認証アプリの再登録が必要であることを理解しました")}</span>
                        </label>
                        <label className="consent-checkbox-label">
                          <input
                            type="checkbox"
                            checked={mfaConsentChecked2}
                            onChange={(e) => setMfaConsentChecked2(e.target.checked)}
                          />
                          <span>{t("端末内保存のリスクを理解しました")}</span>
                        </label>
                      </div>
                    </div>

                    <footer className="modal-actions mfa-consent-footer">
                      <button className="modal-btn cancel" onClick={closeMfaWizard} type="button">
                        {t("キャンセル")}
                      </button>
                      <button
                        className="modal-btn primary"
                        disabled={!mfaConsentChecked1 || !mfaConsentChecked2}
                        onClick={handleStartRegister}
                        type="button"
                      >
                        {t("登録を開始")}
                      </button>
                    </footer>
                  </div>
                )}
                {mfaWizardStep === "registering" && (
                  <div className="mfa-wizard-slide">
                    <div className="mfa-wizard-loading-content" role="status" aria-live="polite">
                      <div className="spinner-wrapper">
                        <svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide-icon spinner">
                          <path d="M21 12a9 9 0 1 1-6.219-8.56"/>
                        </svg>
                      </div>
                      <h3 className="modal-title loading-title" id="mfa-wizard-title-registering" tabIndex={-1}>{t("二段階認証を登録中…")}</h3>
                      <p className="modal-text loading-text">
                        {mfaRegistrationTimedOut
                          ? t("処理が長引いています。前面のタブを確認するか、閉じて再試行してください。")
                          : t("自動で登録を進めています。完了まで数秒お待ちください。")}
                      </p>
                      <RegistrationHelp />
                      {mfaRegistrationTimedOut && (
                        <button className="modal-btn cancel" onClick={closeMfaWizard} type="button">
                          {t("閉じて再試行")}
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {mfaWizardStep === "qr" && (
                  <div className="mfa-wizard-slide step-qr-slide">
                    <h3 className="modal-heading modal-title" id="mfa-wizard-title-qr" tabIndex={-1}>{t("登録情報・QRコード")}</h3>
                    <p className="modal-text qr-instruction-text">
                      {t("認証アプリでQRコードを読み込んでください（手動登録は右のキーを使用）。")}
                    </p>
                    <div className="mfa-qr-layout-container">
                      <div className="mfa-qr-left-col">
                        {savedSecrets?.totpSecret && <SetupQrCode secret={savedSecrets.totpSecret} />}
                      </div>
                      <div className="mfa-qr-right-col">
                        <div className="mfa-secret-panel modal-secret-panel">
                          <div className="secret-row">
                            <span className="secret-label">{t("手動入力用キー")}</span>
                            <code className="secret-code">{showMfaSecret ? savedSecrets?.totpSecret : maskedTotpSecret}</code>
                            <div className="secret-actions">
                              <button
                                aria-label={showMfaSecret ? t("手動入力用キーを隠す") : t("手動入力用キーを表示")}
                                className="icon-action"
                                onClick={() => setShowMfaSecret(!showMfaSecret)}
                                title={showMfaSecret ? t("隠す") : t("表示")}
                                type="button"
                              >
                                {showMfaSecret ? (
                                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide-icon">
                                    <path d="m15 18-.722-3.25"/>
                                    <path d="M2 8a10.645 10.645 0 0 0 20 0"/>
                                    <path d="m20 15-1.726-2.05"/>
                                    <path d="m4 15 1.726-2.05"/>
                                    <path d="m9 18 .722-3.25"/>
                                  </svg>
                                ) : (
                                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide-icon">
                                    <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/>
                                    <circle cx="12" cy="12" r="3"/>
                                  </svg>
                                )}
                              </button>
                              <button aria-label={t("手動入力用キーをコピー")} className="subtle-action" disabled={!savedSecrets?.totpSecret} onClick={() => savedSecrets?.totpSecret && void copyValue(savedSecrets.totpSecret, "手動入力用キーをコピーしました。")} type="button">
                                {t("コピー")}
                              </button>
                            </div>
                          </div>

                          {savedSecrets?.temporaryCancelCode && (
                            <div className="secret-row">
                              <span className="secret-label">{t("一時解除コード")}</span>
                              <code className="secret-code">{showCancelCode ? savedSecrets.temporaryCancelCode : maskedCancelCode}</code>
                              <div className="secret-actions">
                                <button
                                  aria-label={showCancelCode ? t("一時解除コードを隠す") : t("一時解除コードを表示")}
                                  className="icon-action"
                                  onClick={() => setShowCancelCode(!showCancelCode)}
                                  title={showCancelCode ? t("隠す") : t("表示")}
                                  type="button"
                                >
                                  {showCancelCode ? (
                                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide-icon">
                                      <path d="m15 18-.722-3.25"/>
                                      <path d="M2 8a10.645 10.645 0 0 0 20 0"/>
                                      <path d="m20 15-1.726-2.05"/>
                                      <path d="m4 15 1.726-2.05"/>
                                      <path d="m9 18 .722-3.25"/>
                                    </svg>
                                  ) : (
                                    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide-icon">
                                      <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/>
                                      <circle cx="12" cy="12" r="3"/>
                                    </svg>
                                  )}
                                </button>
                                <button aria-label={t("一時解除コードをコピー")} className="subtle-action" onClick={() => void copyValue(savedSecrets.temporaryCancelCode, "一時解除コードをコピーしました。")} type="button">
                                  {t("コピー")}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="modal-actions qr-actions">
                      <p className="modal-note mfa-copy-status" role="status" aria-live="polite">{mfaCopyStatus && t(mfaCopyStatus)}</p>
                      <button
                        className="modal-btn cancel"
                        onClick={closeMfaWizard}
                        type="button"
                      >
                        {t("閉じる")}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
        </Modal>
      )}</DialogPresence>;
  return { dialog, openRegistration, openQr };
}
