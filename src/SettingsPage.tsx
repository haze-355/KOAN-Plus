import { useMfaWizard } from "./useMfaWizard";
import { DialogPresence } from "./motion";
import { useLocale, type Message } from "./i18n";
import { PokehanInfo } from "./PokehanInfo";
import { MfaTransfer } from "./LazyMfaTransfer";
import shieldIcon from "./settings-assets/7.svg";
import folderIcon from "./settings-assets/15.svg";
import { showTabTransition } from "./tabTransition";
import { CredentialFeedback } from "./CredentialFeedback";
import { useCredentialCheck } from "./useCredentialCheck";
import {
  useContext,
  memo,
  useCallback, useEffect, useMemo,
  useRef,
  useState, type MouseEvent
} from "react";
import { PORTAL_URL } from "./koan";
import { CLE_MESSAGES_URL } from "./cle";
import {
  cacheGroups, selectedCacheKeys, type CacheGroup, exportCacheJson,
  getStorageUsage
} from "./storage";
import {
  type AuthSettings,
  readCredentialEdit, deleteAuthSettings,
  deleteMfaSettings, isFirefoxDataConsentEnv,
  loadAuthSettings, hasDataCollectionPermission,
  requestAuthenticationInfoPermission,
  saveAuthSettings,
  getSavedMfaSecrets
} from "./auth";
import { LanguageSelect } from "./DisplayLanguageSetting";
import { version as APP_VERSION } from "../package.json";
import { AuthenticatedLink, ExternalLinkIcon, ExternalLink, Disclosure, EmptyState, PaneTabs, NavigationContext } from "./PageControls";
import { Modal } from "./Modal";
import "./settings.css";

function formatStorageBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const EMPTY_AUTH_SETTINGS: AuthSettings = {
  configured: false,
  enabled: false,
  autoSubmit: true,
  mfaEnabled: false,
  idHint: "",
};

function getContactUrl(includeUserAgent = true) {
  const baseUrl = "https://docs.google.com/forms/d/e/1FAIpQLSdo3KmL2KnbDLtqgQfjtqO2NG7W6M0rTVeEJ4I5aPyJ2HsQyA/viewform";
  const chromeObj = typeof window !== "undefined" ? (window as any).chrome : undefined;
  const version = chromeObj && chromeObj.runtime?.getManifest
    ? chromeObj.runtime.getManifest().version
    : APP_VERSION;

  const params = new URLSearchParams();
  params.append("entry.206461699", version);
  if (includeUserAgent) {
    const ua = typeof navigator !== "undefined" ? navigator.userAgent : "unknown";
    params.append("entry.673140482", ua);
  }

  return `${baseUrl}?${params.toString()}`;
}

const OfficialLinks = memo(function OfficialLinks() {
  const { t } = useLocale();
  const firefox = useMemo(isFirefoxDataConsentEnv, []);
  const contactUrl = useMemo(() => getContactUrl(!firefox), [firefox]);
  const handleContactClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!firefox) return;
    event.preventDefault();
    // permission確認後ではpopupが遮断され得るため、Firefoxのuser activation中に空タブを確保する。
    const contactWindow = window.open("about:blank", "_blank");
    if (contactWindow) {
      contactWindow.opener = null;
      showTabTransition(contactWindow, t("お問い合わせ"), t("お問い合わせフォームを開いています…"));
    }
    void hasDataCollectionPermission("technicalAndInteraction").then((includeUserAgent) => {
      const url = getContactUrl(includeUserAgent);
      if (contactWindow && !contactWindow.closed) {
        contactWindow.location.href = url;
      } else {
        window.location.href = url;
      }
    });
  };

  return (
    <section className="official-links">
      <h2>{t("外部リンク")}</h2>
      <AuthenticatedLink href={PORTAL_URL}>KOAN<ExternalLinkIcon /></AuthenticatedLink>
      <AuthenticatedLink href={CLE_MESSAGES_URL}>CLE<ExternalLinkIcon /></AuthenticatedLink>
      <ExternalLink href={contactUrl} onClick={firefox ? handleContactClick : undefined}>{t("お問い合わせ")}<ExternalLinkIcon /></ExternalLink>
    </section>
  );
});

const groupLabels = { koan: "KOAN", cle: "CLE", grades: "成績", materials: "資料" } as const;
const Settings = memo(function Settings({
  resetCaches, syncing,
  initialSettings,
  initialSettingsError,
  onAuthSettingsChange,
}: {
  resetCaches: (groups: CacheGroup[]) => boolean;
  syncing: boolean;
  initialSettings: AuthSettings | null | undefined;
  initialSettingsError: string;
  onAuthSettingsChange: (settings: AuthSettings) => void;
}) {
  const { t, language, diagnostic } = useLocale();
  const [settings, setSettings] = useState(initialSettings ?? EMPTY_AUTH_SETTINGS);
  const [id, setId] = useState("");
  const [password, setPassword] = useState("");
  const [totpSecret, setTotpSecret] = useState("");
  const [mfaConsent, setMfaConsent] = useState(initialSettings?.mfaEnabled ?? false);
  const [mfaEnabled, setMfaEnabled] = useState(initialSettings?.mfaEnabled ?? false);
  const [status, setStatus] = useState<string | { key: Message; detail: string; localOnly?: boolean }>("");
  const [saving, setSaving] = useState(false);
  const editLoginButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const [editingCredentials, setEditingCredentials] = useState(false);
  const [editRecord, setEditRecord] = useState<AuthSettings | null>(null);
  const beginCredentialEdit = async () => {
    setSaving(true);
    try {
      const record = await readCredentialEdit();
      setStatus("");
      setEditRecord(record);
      setEditingCredentials(true);
    } catch {
      setStatus("保存情報が変更されました。再確認してください。");
    } finally {
      setSaving(false);
    }
  };
  const [setupStarted, setSetupStarted] = useState(false);
  const [setupStep, setSetupStep] = useState<1 | 2 | 3>(1);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showMfaDeleteModal, setShowMfaDeleteModal] = useState(false);
  const [savedSecrets, setSavedSecrets] = useState<{
    totpSecret: string;
    temporaryCancelCode: string;
  } | null>(null);
  // Until the first read, the MFA card cannot know whether it is registered.
  const [mfaSecretsLoaded, setMfaSecretsLoaded] = useState(false);
  const { state: { dataOpen }, navigate } = useContext(NavigationContext)!;
  const setDataOpen = (value: boolean) => navigate({ dataOpen: value });
  const [transferOpen, setTransferOpen] = useState(false);
  const [mfaEditor, setMfaEditor] = useState<"methods" | "manual" | null>(null);
  const [storageUsage, setStorageUsage] = useState<ReturnType<typeof getStorageUsage> | null>(null);
  const [showCacheDeleteModal, setShowCacheDeleteModal] = useState(false);
  const [groups, setGroups] = useState<CacheGroup[]>([]);
  const [toast, setToast] = useState(false);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(false), 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const readSavedMfaSecrets = useCallback(async () => {
    try {
      const secrets = await getSavedMfaSecrets();
      if (secrets.configured && secrets.totpSecret) {
        return { totpSecret: secrets.totpSecret, temporaryCancelCode: secrets.temporaryCancelCode || "" };
      }
    } catch {
      console.error("KOAN Plus: MFA read failed");
    }
    return null;
  }, []);

  const reloadSettings = async () => {
    try {
      const next = await loadAuthSettings();
      const secrets = await readSavedMfaSecrets();
      applyAuthSettings(next);
      setSavedSecrets(secrets);
      setMfaSecretsLoaded(true);
      onAuthSettingsChange(next);
      return secrets;
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
      return null;
    }
  };

  const appliedAuthSettings = useRef<AuthSettings | null>(null);
  const applyAuthSettings = useCallback((next: AuthSettings) => {
    appliedAuthSettings.current = next;
    setSettings(next);
    setMfaEnabled(next.mfaEnabled);
    setMfaConsent(next.mfaEnabled);
    if (next.configured) setSetupStarted(false);
  }, []);

  useEffect(() => {
    if (!initialSettings) return;
    if (appliedAuthSettings.current === initialSettings) return;
    applyAuthSettings(initialSettings);
    let active = true;
    void readSavedMfaSecrets().then((secrets) => {
      if (active && appliedAuthSettings.current === initialSettings) {
        setSavedSecrets(secrets);
        setMfaSecretsLoaded(true);
      }
    });
    return () => {
      active = false;
      // StrictMode's effect replay still needs to load the secrets.
      if (appliedAuthSettings.current === initialSettings) appliedAuthSettings.current = null;
    };
  }, [initialSettings, applyAuthSettings, readSavedMfaSecrets]);

  const wizard = useMfaWizard({ savedSecrets, reloadSettings, setSaving, setStatus });
  const hasSavedMfa = Boolean(savedSecrets?.totpSecret);
  const check = useCredentialCheck(settings.configured ? "保存" : "次へ");
  const { ready, confirmLabel } = check;
  const editGeneration = editingCredentials ? editRecord?.editGeneration : undefined;
  const savedGeneration = !id.trim() ? editGeneration : undefined;
  const canConfirm = !saving && !check.active && Boolean((id.trim() || savedGeneration) && password);
  const canFinishSetup = ready && canConfirm && (!mfaEnabled || (mfaConsent && Boolean(hasSavedMfa || totpSecret.trim())));
  const credentialFields = (
    <div className="settings-grid">
      <label>
        <span>{t("大阪大学個人ID")}</span>
        <input autoComplete="username" disabled={saving || check.active}
          placeholder={editGeneration ? t("保存済みのIDを使用") + " · " + editRecord?.idHint : ""}
          onChange={event => { check.reset(); setId(event.target.value); }} value={id} />
      </label>
      <label>
        <span>{t("パスワード")}</span>
        <input autoComplete="current-password" type="password" disabled={saving || check.active}
          onChange={event => { check.reset(); setPassword(event.target.value); }} value={password} />
      </label>
    </div>
  );
  const canSaveManualTotp = !saving && Boolean(totpSecret.trim());

  const refreshStorageUsage = () => setStorageUsage(getStorageUsage());
  useEffect(() => {
    if (dataOpen && storageUsage === null) refreshStorageUsage();
  }, [dataOpen, storageUsage]);
  const exportCache = () => {
    const result = exportCacheJson();
    if (!result.ok) {
      setStatus({ key: "キャッシュを書き出せませんでした。", detail: result.error.message, localOnly: true });
      return;
    }
    try {
      const blob = new Blob([result.json], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `koan-plus-cache-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      refreshStorageUsage();
      setStatus({ key: "キャッシュを書き出しました。認証情報は含まれていません。", detail: formatStorageBytes(result.bytes) });
    } catch (error) {
      setStatus({ key: "キャッシュを書き出せませんでした。", detail: error instanceof Error ? error.message : String(error), localOnly: true });
    }
  };

  const cacheBytes = (selection: CacheGroup[]) => {
    const keys = selectedCacheKeys(selection);
    return storageUsage?.entries.reduce((sum, item) =>
      sum + (keys.includes(item.key) ? item.utf8Bytes : 0), 0) ?? 0;
  };
  const cacheSize = (selection: CacheGroup[]) => storageUsage?.ok ? formatStorageBytes(cacheBytes(selection)) : "—";
  const groupLabel = (group: CacheGroup) => group === "koan" || group === "cle" ? groupLabels[group] : t(groupLabels[group]);
  // Shared metadata removed only on a combined reset is not part of any individual category.
  const breakdown = cacheGroups.map(group => ({ group, bytes: cacheBytes([group]) }));
  const totalBytes = breakdown.reduce((sum, item) => sum + item.bytes, 0);

  const clearCache = () => {
    if (syncing || !groups.length) return;
    const ok = resetCaches(groups);
    refreshStorageUsage();
    setShowCacheDeleteModal(false);
    setToast(ok);
    setStatus(ok ? "" : "一部のデータを削除できませんでした。");
  };

  const run = async (task: () => Promise<AuthSettings>, success: Message) => {
    setSaving(true);
    try {
      const next = await task();
      applyAuthSettings(next);
      onAuthSettingsChange(next);
      check.reset();
      setId("");
      setPassword("");
      setTotpSecret("");
      setEditingCredentials(false);
      setSetupStarted(false);
      setMfaEditor(null);
      setSavedSecrets(await readSavedMfaSecrets());
      setStatus(success);
      return next;
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const save = async (scanAfterSave = false) => {
    // The check requested consent. The vault verifies it again before writing.
    if (!ready || !canConfirm) return;
    const saved = await run(
      () => saveAuthSettings({
        enabled: true,
        id: id.trim(),
        ...(editGeneration && { editGeneration }),
        password,
        totpSecret: editingCredentials ? "" : totpSecret,
        mfaConsent,
        mfaEnabled: mfaEnabled && Boolean(hasSavedMfa || totpSecret.trim()),
      }),
      "端末内に暗号化して保存しました。",
    );
    if (saved && scanAfterSave) setTransferOpen(true);
  };

  const toggleAutoLogin = async (enabled: boolean) => {
    if (!settings.configured) {
      setSetupStarted(true);
      setSettings({ ...settings, enabled: true });
      setStatus("ログイン情報を保存してから自動ログインを有効にできます。");
      return;
    }
    if (enabled && !await requestAuthenticationInfoPermission()) {
      setStatus("Firefoxで認証情報の利用を許可してから再確認してください。");
      return;
    }
    void run(
      () => saveAuthSettings({
        enabled,
        id: "",
        password: "",
        totpSecret: "",
        mfaConsent: settings.mfaEnabled,
        mfaEnabled: settings.mfaEnabled,
      }),
      enabled ? "自動ログインを有効にしました。" : "自動ログインを停止しました。",
    );
  };

  const toggleMfa = async (enabled: boolean) => {
    if (enabled && !await requestAuthenticationInfoPermission()) {
      setStatus("認証情報の利用許可を確認してください。");
      return;
    }
    await run(() => saveAuthSettings({
      enabled: settings.enabled, id: "", password: "", totpSecret: "",
      mfaConsent: true, mfaEnabled: enabled, mfaOnly: true,
    }), enabled ? "二段階認証を有効にしました。" : "二段階認証を停止しました。");
  };

  const saveManualTotp = async () => {
    if (!await requestAuthenticationInfoPermission()) {
      setStatus("Firefoxで認証情報の利用を許可してから再確認してください。");
      return;
    }
    await run(
      () => saveAuthSettings({
        enabled: settings.enabled,
        id: "",
        password: "",
        totpSecret,
        mfaOnly: true,
        mfaConsent: true,
        mfaEnabled: true,
      }),
      "TOTP シークレットを保存しました。",
    );
  };

  const cancelCredentialEdit = () => {
    check.reset();
    setSetupStarted(false);
    setSetupStep(1);
    setTotpSecret("");
    setMfaConsent(settings.mfaEnabled);
    setMfaEnabled(settings.mfaEnabled);
    setEditingCredentials(false);
    setId("");
    setPassword("");
    setStatus("");
  };

  const confirmDelete = () => {
    setShowDeleteModal(true);
  };

  const removeSavedCredentials = () => {
    setShowDeleteModal(false);
    void run(async () => {
      const next = await deleteAuthSettings();
      check.reset();
      setId("");
      setPassword("");
      setTotpSecret("");
      setMfaConsent(false);
      setMfaEnabled(false);
      setEditingCredentials(false);
      setSetupStarted(false);
      setSetupStep(1);
      return next;
    }, "保存済みの認証情報を削除しました。");
  };

  const confirmMfaDelete = () => {
    setShowMfaDeleteModal(true);
  };

  const removeSavedMfa = () => {
    setShowMfaDeleteModal(false);
    void run(async () => {
      const next = await deleteMfaSettings();
      setTotpSecret("");
      setMfaConsent(false);
      setMfaEnabled(false);
      return next;
    }, "保存済みの二段階認証情報を削除しました。");
  };

  const closeMfaEditor = () => {
    setTotpSecret("");
    setStatus("");
    setMfaEditor(null);
  };
  const feedback = (status || initialSettingsError) && (
      <p className="settings-status" aria-live="polite" role="status">
        {typeof status === "string"
          ? diagnostic(status || initialSettingsError, "操作を完了できませんでした。もう一度お試しください。")
          : <>{t(status.key)}{(!status.localOnly || language === "ja") && ` (${status.detail})`}</>}
      </p>
    );

  if (transferOpen) {
    return <div className="transfer-shell">
      <MfaTransfer replace={hasSavedMfa} onCancel={() => setTransferOpen(false)} onSaved={next => {
        setTransferOpen(false);
        void run(async () => next, "ぽけはんの二段階認証を登録しました。");
      }} />
    </div>;
  }

  return (
    <div className="settings-page">
      <div className="settings-container">
        <header className="preferences-title">
          <h1 aria-hidden="true">{t("設定")}</h1>
          <div className="preferences-language" title={t("KOAN Plusの画面と日英併記のKOAN掲示に使う言語を選べます。")}>
            <LanguageSelect />
          </div>
        </header>
        <PaneTabs prefix="settings" label={t("設定の種類")} className="preferences-nav"
          tabs={[
            { id: "auth", label: "ログインと認証", icon: shieldIcon },
            { id: "data", label: "データ管理", icon: folderIcon, className: "storage-management-summary" },
          ] as const}
          selected={dataOpen ? "data" : "auth"} onSelect={id => {
            if (id === "data") refreshStorageUsage();
            setStatus("");
            setDataOpen(id === "data");
          }} />
        <div className="settings-main" role="tabpanel" id="settings-panel-auth" aria-labelledby="settings-tab-auth" hidden={dataOpen}>
          {!status && initialSettingsError && feedback}
          {initialSettings === undefined || (initialSettings && !mfaSecretsLoaded) ? (
            <EmptyState className="auth-pending" icon="spinner" title={t("KOAN Plus を読み込んでいます…")} />
          ) : <>
          {!settings.configured ? (
            !setupStarted ? (
              <section className="section settings-card setup-intro">
                <h2>{t("自動ログインを設定")}</h2>
                <p>{t("KOAN Plus を開いている間、KOAN と CLE を自動で同期します。")}<br />
                  {t("二段階認証の自動入力は、ログイン情報の登録後に選べます。")}</p>
                <ol>
                  <li>{t("ログイン情報")}</li>
                  <li>{hasSavedMfa ? <>{t("二段階認証")}（{t("登録済み")}）</> : t("二段階認証（任意）")}</li>
                  <li>{t("確認")}</li>
                </ol>
                <button className="primary-action" onClick={() => setSetupStarted(true)} type="button">{t("ログイン情報から設定する")}</button>
              </section>
            ) : (
              <section className="section settings-card setup-card">
                  <div className="wizard-steps" aria-label={t("初回設定の進行状況")}>
                    {[t("ログイン情報"), t("二段階認証"), t("確認")].map((label, index) => (
                      <span
                        aria-current={setupStep === index + 1 ? "step" : undefined}
                        className={setupStep === index + 1 ? "active" : ""}
                        key={label}
                      >
                        {index + 1}. {label}
                      </span>
                    ))}
                  </div>

                  {setupStep === 1 && (
                    <form
                      className="settings-form-block"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (!canConfirm) return;
                        if (ready) setSetupStep(2);
                        else void check.start(id, password);
                      }}
                    >
                      <div className="section-heading compact">
                        <div>
                          <h2>{t("ログイン情報")}</h2>
                          <p>{t("大阪大学個人IDとパスワードを入力してください。")}</p>
                        </div>
                      </div>
                      {credentialFields}
                      <div className="settings-actions">
                        <button className="primary-action credential-submit" disabled={!canConfirm} type="submit">
                          {confirmLabel}
                        </button>
                        <button className="secondary-action" disabled={saving} onClick={cancelCredentialEdit} type="button">
                          {t("キャンセル")}
                        </button>
                      </div>
                      <CredentialFeedback message={check.message} diagnostic={check.diagnostic} />
                    </form>
                  )}

                  {setupStep === 2 && (
                    <div className="settings-form-block">
                      <div className="section-heading compact">
                        <div>
                          <h2>{t("二段階認証")}</h2>
                          <p>{t("6桁コードをこの端末で自動生成する場合のみ登録します。")}</p>
                          {!hasSavedMfa && !mfaEnabled && <PokehanInfo />}
                        </div>
                      </div>
                      {!hasSavedMfa && !mfaEnabled && <button className="primary-action" disabled={!canConfirm || !ready}
                        onClick={() => void save(true)}>{t("ログイン情報を保存してぽけはんのQRコードを読み取る")}</button>}
                      <label className="mfa-consent">
                        <input checked={mfaEnabled} onChange={(event) => {
                          setMfaEnabled(event.target.checked);
                          setMfaConsent(event.target.checked);
                          if (!event.target.checked) setTotpSecret("");
                        }} type="checkbox" />
                        <span>{t("この端末への保存と二段階認証の自動入力に同意する")}</span>
                      </label>
                      {mfaEnabled && (
                        <Disclosure className="setup-details-accordion" title={t("詳細オプション")}>
                          <div className="manual-totp-panel setup-manual-totp">
                            <label>
                              <span>{t("手動入力用キー")}</span>
                              <input
                                autoComplete="one-time-code"
                                onChange={(event) => setTotpSecret(event.target.value)}
                                placeholder={t("例: JBSWY3DPEHPK3PXP")}
                                type="password"
                                value={totpSecret}
                              />
                            </label>
                          </div>
                        </Disclosure>
                      )}
                      <div className="settings-actions">
                        <button className="secondary-action" disabled={!mfaConsent || saving} onClick={wizard.openRegistration} type="button">
                          {t("二段階認証を自動登録する")}
                        </button>
                        <button className="primary-action" disabled={saving} onClick={() => setSetupStep(3)} type="button">
                          {hasSavedMfa ? t("確認へ") : t("スキップして確認へ")}
                        </button>
                        <button className="secondary-action" disabled={saving} onClick={() => setSetupStep(1)} type="button">
                          {t("戻る")}
                        </button>
                      </div>
                    </div>
                  )}

                  {setupStep === 3 && (
                    <div className="settings-form-block">
                      <div className="section-heading compact">
                        <div>
                          <h2>{t("確認")}</h2>
                          <p>{t("保存すると、自動ログインが有効になります。")}</p>
                        </div>
                      </div>
                      <dl className="settings-state-list">
                        <div>
                          <dt>{t("大阪大学個人ID")}</dt>
                          <dd>{id ? `${id.slice(0, 2)}${"*".repeat(Math.max(2, id.length - 4))}${id.slice(-2)}` : t("未入力")}</dd>
                        </div>
                        <div>
                          <dt>{t("パスワード")}</dt>
                          <dd>{check.phase === "complete" ? t("確認済み") : t("未確認")}</dd>
                        </div>
                        <div>
                          <dt>{t("二段階認証")}</dt>
                          <dd>{hasSavedMfa ? t("登録済み") : t("未登録")}</dd>
                        </div>
                      </dl>
                      <div className="settings-actions">
                        <button className="primary-action" disabled={!canFinishSetup} onClick={() => void save()} type="button">
                          {saving ? t("保存中...") : t("保存して有効化")}
                        </button>
                        <button className="secondary-action" disabled={saving} onClick={() => setSetupStep(2)} type="button">
                          {t("戻る")}
                        </button>
                      </div>
                    </div>
                  )}
              </section>
            )
          ) : (
            <>
              <section className="section settings-card auth-card">
                <label className="section-heading toggle-heading">
                  <div>
                    <div className="setting-title"><h2>{t("自動ログイン")}</h2></div>
                    <p>{t("KOAN Plus を開いている間、KOAN と CLE を自動で同期します。")}</p>
                  </div>
                  <div className="switch">
                    <span className="switch-state" aria-hidden="true">{settings.enabled ? t("オン") : t("オフ")}</span>
                    <input
                      aria-label={t("自動ログインを有効にする")}
                      checked={settings.enabled}
                      disabled={saving || check.active}
                      onChange={(event) => toggleAutoLogin(event.target.checked)}
                      type="checkbox"
                    />
                    <span className="slider"></span>
                  </div>
                </label>

                <div className="saved-id-row">
                  <span>{t("個人ID・パスワード")}　<span className="setting-state">{t("保存済み")}</span></span>
                  <button ref={editLoginButton} className="secondary-action" aria-label={t("ログイン情報を変更")} disabled={saving || check.active}
                    onClick={beginCredentialEdit} type="button">{t("変更")}</button>
                </div>
              </section>
              <section className="section settings-card auth-card mfa-card">
                <label className="section-heading toggle-heading">
                  <div>
                    <div className="setting-title"><h2>{t("二段階認証")}</h2>{!hasSavedMfa && <span className="setting-state">{t("未登録")}</span>}</div>
                    <p>{hasSavedMfa ? t("ログインに使う6桁のコードをこの端末で生成します。") : t("MFAは、パスワードに加えて6桁のコードで本人確認を行う仕組みです。設定すると、このPCでコードを生成して自動ログインに使えます。")}</p>
                  </div>
                  {hasSavedMfa && <div className="switch">
                    <span className="switch-state" aria-hidden="true">{settings.mfaEnabled ? t("オン") : t("オフ")}</span>
                    <input aria-label={t("二段階認証を有効にする")} checked={settings.mfaEnabled}
                      disabled={saving || check.active} onChange={event => void toggleMfa(event.target.checked)} type="checkbox" />
                    <span className="slider" />
                  </div>}
                </label>
                <div className="saved-id-row">
                  {hasSavedMfa && <span>{t("認証アプリ")}　<span className="setting-state">{t("登録済み")}</span></span>}
                  <div className="settings-actions">
                    {hasSavedMfa && <button className="secondary-action" onClick={wizard.openQr}>{t("登録情報・QRコードを表示")}</button>}
                    <button className={hasSavedMfa ? "secondary-action" : "primary-action"} disabled={saving || check.active}
                      onClick={() => { setStatus(""); setMfaEditor("methods"); }}>
                      {hasSavedMfa ? t("再設定") : t("新しく登録する")}
                    </button>
                  </div>
                </div>
              </section>
            </>
          )}
          <section className="privacy-hint">
            <p>{t("認証情報はこのPCだけに保存されます")}</p>
            <p>{t("認証情報は阪大へのログインと6桁のコード生成にのみ使います。")}</p>
            <p>{t("共用PCでは登録せず、PCを手放す前に登録情報を削除してください。")}</p>
          </section>
          </>}
        </div>
        <div className="settings-main" role="tabpanel" id="settings-panel-data" aria-labelledby="settings-tab-data" hidden={!dataOpen}>
          <section className="section settings-card storage-management-card">
            <div className="settings-actions-row">
              <h2>{t("キャッシュの使用量")}</h2>
              <button className="secondary-action" onClick={refreshStorageUsage}>{t("使用量を再確認")}</button>
            </div>
            {storageUsage?.ok ? <>
              <strong className="storage-total">{formatStorageBytes(totalBytes)}</strong>
              <div className="storage-bar" aria-hidden="true">
                {breakdown.map(({ group, bytes }) =>
                  <span key={group} data-cache={group} style={{ flexGrow: bytes }} />)}
              </div>
              <ul className="storage-key">
                {breakdown.map(({ group, bytes }) =>
                  <li key={group} data-cache={group}>{groupLabel(group)}　{formatStorageBytes(bytes)}</li>)}
              </ul>
            </> : <p role="alert">{t("保存領域を確認できません。")}{language === "ja" && storageUsage?.error?.message}</p>}
          </section>
          <section className="section settings-card cache-actions">
            <div className="settings-actions-row">
              <div><h2>{t("キャッシュを書き出す")}</h2><p>{t("KOAN・CLE の取得データだけをファイルに保存します。")}</p></div>
              <button className="secondary-action" aria-label={t("キャッシュを書き出す")} disabled={!storageUsage?.ok} onClick={exportCache}>{t("書き出す")}</button>
            </div>
            <div className="settings-actions-row">
              <div><h2>{t("キャッシュを削除")}</h2><p>{t("削除するデータを選択できます。")}</p></div>
              <button className="secondary-action" aria-label={t("キャッシュを削除")} onClick={() => { refreshStorageUsage(); setGroups([...cacheGroups]); setShowCacheDeleteModal(true); }}>{t("削除…")}</button>
            </div>
          </section>
        </div>
        {!editingCredentials && !mfaEditor && status && feedback}
        <OfficialLinks />
      </div>

      {editingCredentials && (
        <div inert={showDeleteModal}>
          <Modal className="auth-editor" returnFocusRef={editLoginButton} labelledBy="edit-login-title"
            onDismiss={saving || showDeleteModal ? undefined : cancelCredentialEdit}>
            <h3 className="modal-title" id="edit-login-title">{t("ログイン情報を変更")}</h3>
            <form
              className="settings-form-block"
              onSubmit={(event) => {
                event.preventDefault();
                if (!canConfirm) return;
                if (ready) void save();
                else void check.start(id, password, false, savedGeneration);
              }}
            >
              {credentialFields}
              <div className="settings-actions">
                <button className="primary-action credential-submit" disabled={!canConfirm} type="submit">
                  {saving ? t("保存中…") : confirmLabel}
                </button>
                <button className="secondary-action" disabled={saving} onClick={cancelCredentialEdit} type="button">
                  {t("キャンセル")}
                </button>
              </div>
              <CredentialFeedback message={check.message} diagnostic={check.diagnostic}>
                {feedback}
              </CredentialFeedback>
              <div className="settings-actions-row">
                <button ref={deleteButton} className="danger-text-action" disabled={saving || check.active} onClick={confirmDelete} type="button">
                  {t("認証情報を削除")}
                </button>
              </div>
            </form>
          </Modal>
        </div>
      )}
      {mfaEditor && (
        <div inert={showMfaDeleteModal}>
          <Modal className="auth-editor" labelledBy="edit-mfa-title"
            onDismiss={saving || showMfaDeleteModal ? undefined : closeMfaEditor}>
            <h3 className="modal-title" id="edit-mfa-title">{t("二段階認証")}</h3>
            {mfaEditor === "methods" ? (
              <div className="auth-methods">
                <p>{t("ぽけはんで設定済みなら、今のコードを変えずに取り込めます。")}</p>
                <PokehanInfo />
                <button className="primary-action" onClick={() => { closeMfaEditor(); setTransferOpen(true); }}>
                  {t("ぽけはんのQRコードを読み取る")}
                </button>
                <button className="secondary-action" onClick={() => { closeMfaEditor(); wizard.openRegistration(); }}>
                  {t("二段階認証を自動登録する")}
                </button>
                <button className="secondary-action" onClick={() => setMfaEditor("manual")}>{t("手動入力")}</button>
              </div>
            ) : (
              <form className="manual-totp-panel" onSubmit={event => {
                event.preventDefault();
                if (canSaveManualTotp) void saveManualTotp();
              }}>
                <label>
                  <span>{t("手動入力用キー")}</span>
                  <input autoFocus autoComplete="one-time-code" disabled={saving} type="password"
                    value={totpSecret} onChange={event => setTotpSecret(event.target.value)} />
                </label>
                <button className="primary-action" disabled={!canSaveManualTotp} type="submit">
                  {saving ? t("保存中…") : t("手動入力で保存")}
                </button>
              </form>
            )}
            {feedback}
            <div className="settings-actions-row">
              <button className="secondary-action" disabled={saving} onClick={closeMfaEditor}>{t("キャンセル")}</button>
              {hasSavedMfa && <button ref={deleteButton} className="danger-text-action" disabled={saving} onClick={confirmMfaDelete}>{t("登録情報を削除")}</button>}
            </div>
          </Modal>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      <DialogPresence>{showDeleteModal && (
        <Modal returnFocusRef={deleteButton} overlayClassName="preferences-overlay" labelledBy="delete-credentials-title" onDismiss={() => setShowDeleteModal(false)}>
          <h3 className="modal-heading modal-title" id="delete-credentials-title">{t("認証情報を削除しますか")}</h3>
          <p className="modal-text">{t("次の情報をこの端末から削除します。この操作は取り消せません。")}</p>
          <ul className="modal-delete-list">
            <li>{t("大阪大学個人ID")}</li>
            <li>{t("パスワード")}</li>
          </ul>
          <p className="modal-note">{t("※登録済みの二段階認証情報は維持されます。")}</p>
          <div className="modal-actions">
            <button className="modal-btn cancel" onClick={() => setShowDeleteModal(false)} type="button">
              {t("キャンセル")}
            </button>
            <button className="modal-btn confirm" onClick={removeSavedCredentials} type="button">
              {t("削除する")}
            </button>
          </div>
        </Modal>
      )}</DialogPresence>

      {/* MFA Delete Confirmation Modal */}
      <DialogPresence>{showMfaDeleteModal && (
        <Modal returnFocusRef={deleteButton} overlayClassName="preferences-overlay" labelledBy="delete-mfa-title" onDismiss={() => setShowMfaDeleteModal(false)}>
          <h3 className="modal-heading modal-title" id="delete-mfa-title">{t("二段階認証情報を削除しますか")}</h3>
          <p className="modal-text">{t("登録されている二段階認証情報（手動入力キー、一時解除コード）をこの端末から削除します。この操作は取り消せません。")}</p>
          <div className="modal-actions">
            <button className="modal-btn cancel" onClick={() => setShowMfaDeleteModal(false)} type="button">
              {t("キャンセル")}
            </button>
            <button className="modal-btn confirm" onClick={removeSavedMfa} type="button">
              {t("削除する")}
            </button>
          </div>
        </Modal>
      )}</DialogPresence>

      {toast && <div className="cache-toast" role="status">{t("キャッシュを削除しました。")}</div>}
      <DialogPresence>{showCacheDeleteModal && (
        <Modal overlayClassName="preferences-overlay" labelledBy="delete-cache-title" onDismiss={() => setShowCacheDeleteModal(false)}>
          <h3 className="modal-heading modal-title" id="delete-cache-title">{t("削除するデータを選択")}</h3>
          <div className="cache-options">
            {cacheGroups.map(group => <label key={group}>
              <input type="checkbox" checked={groups.includes(group)} onChange={event =>
                setGroups(event.target.checked ? [...groups, group] : groups.filter(item => item !== group))} />
              <span>{groupLabel(group)}</span>
              <small aria-hidden="true">{cacheSize([group])}</small>
            </label>)}
          </div>
          <div className="cache-selection-total">
            <span>{t("合計")}</span>
            <span role="status" className="cache-sync-status">
              <span style={{ visibility: syncing ? "visible" : "hidden" }}>{t("更新が終わるまでお待ちください。")}</span>
            </span>
            <strong aria-live="polite">{cacheSize(groups)}</strong>
          </div>
          <p className="modal-note">{t("認証情報・二段階認証情報・テーマ・利用規約への同意は削除されません。")}</p>
          <div className="modal-actions">
            <button data-initial-focus className="modal-btn cancel" onClick={() => setShowCacheDeleteModal(false)} type="button">
              {t("キャンセル")}
            </button>
            <button className="modal-btn confirm" disabled={syncing || !groups.length} onClick={clearCache} type="button">
              {t("選択したデータを削除")}
            </button>
          </div>
        </Modal>
      )}</DialogPresence>

      {/* MFA Wizard Modal */}
      {wizard.dialog}
    </div>

  );
});

export default Settings;
