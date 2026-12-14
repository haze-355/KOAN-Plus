import { isAuthenticationError, requestFailure, responseFailure, type FailureResponse } from "./request-error";

export type AuthSettings = {
  configured: boolean;
  enabled: boolean;
  autoSubmit: boolean;
  mfaEnabled: boolean;
  idHint: string;
  editGeneration?: string;
};

type DataCollectionPermissions = {
  data_collection?: string[];
};

let consentEnvironmentUrl: string | undefined;
let firefoxDataConsent = false;

export function isFirefoxDataConsentEnv(): boolean {
  if (typeof chrome === "undefined" || typeof chrome.runtime?.getURL !== "function") return false;
  try {
    const rawUrl = chrome.runtime.getURL("");
    if (rawUrl !== consentEnvironmentUrl) {
      firefoxDataConsent = new URL(rawUrl).protocol === "moz-extension:";
      consentEnvironmentUrl = rawUrl;
    }
    return firefoxDataConsent;
  } catch {
    return false;
  }
}

async function getDataCollectionPermissions(): Promise<string[] | null> {
  const firefox = isFirefoxDataConsentEnv();
  if (typeof chrome === "undefined" || typeof chrome.permissions?.getAll !== "function") {
    return firefox ? [] : null;
  }
  try {
    const permissions = await chrome.permissions.getAll() as DataCollectionPermissions;
    if (!Object.prototype.hasOwnProperty.call(permissions, "data_collection")) return firefox ? [] : null;
    return Array.isArray(permissions.data_collection) ? permissions.data_collection : [];
  } catch {
    return firefox ? [] : null;
  }
}

export async function hasDataCollectionPermission(type: string): Promise<boolean> {
  const permissions = await getDataCollectionPermissions();
  return permissions === null || permissions.includes(type);
}

export async function requestAuthenticationInfoPermission(): Promise<boolean> {
  if (!isFirefoxDataConsentEnv()) return true;
  if (typeof chrome.permissions?.request !== "function") return false;
  try {
    // 事前確認をawaitするとuser activationを失う可能性があるため、Firefoxではrequestを最初に呼ぶ。
    return await chrome.permissions.request({ data_collection: ["authenticationInfo"] });
  } catch {
    return false;
  }
}

type AuthResponse = AuthSettings & FailureResponse & {
  ok: boolean;
  error?: string;
  loginStarted?: boolean;
  tabId?: number;
  shouldRefresh?: boolean;
  portalHtml?: string;
  portalUrl?: string;
  allowed?: boolean;
  retryAfterMs?: number;
};

function requireRuntimeResponse<T>(response: T | null | undefined): T {
  if (response == null) {
    throw new Error(
      "拡張機能のバックグラウンドから応答がありません。KOAN Plusを再読み込みして、画面を開き直してください。",
    );
  }
  return response;
}

const longAuthMessages = new Set([
  "auth-ensure-koan", "auth-ensure-cle", "auth-refresh-cle", "auth-open-url", "auth-mfa-reconnect",
]);

async function sendAuthMessage(message: { type: string; [key: string]: unknown }): Promise<AuthResponse> {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
    throw new Error("自動ログイン設定はブラウザ拡張機能から開いてください。");
  }
  let result;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    result = await Promise.race([
      chrome.runtime.sendMessage(message) as Promise<AuthResponse | null | undefined>,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(requestFailure("network")), longAuthMessages.has(message.type) ? 130_000 : 20_000);
      }),
    ]);
  } catch { throw requestFailure("network"); }
  finally { clearTimeout(timer); }
  const response = requireRuntimeResponse(result);
  if (!response.ok) throw response.kind ? responseFailure(response) : new Error(response.error || "自動ログイン設定の更新に失敗しました。");
  return response;
}

export function readCredentialEdit() {
  return sendAuthMessage({ type: "auth-settings", edit: true });
}

export function loadAuthSettings() {
  return sendAuthMessage({ type: "auth-settings" });
}

export function saveAuthSettings(values: {
  createOnly?: boolean;
  editGeneration?: string;
  mfaOnly?: boolean;
  enabled: boolean;
  id: string;
  password: string;
  totpSecret: string;
  mfaConsent: boolean;
  mfaEnabled: boolean;
}) {
  return sendAuthMessage({ type: "auth-save", values });
}

export function deleteAuthSettings() {
  return sendAuthMessage({ type: "auth-delete" });
}

export function deleteMfaSettings() {
  return sendAuthMessage({ type: "auth-delete-mfa" });
}

export function releaseGradeTabs() {
  return sendAuthMessage({ type: "auth-release-grade-tabs" });
}

export function ensureKoanLogin(options?: { requireTab?: boolean; includePortalHtml?: boolean }) {
  return sendAuthMessage({
    type: "auth-ensure-koan",
    requireTab: Boolean(options?.requireTab),
    ...(options?.includePortalHtml === false ? { includePortalHtml: false } : {}),
  });
}

export async function retryKoanRead<T>(
  read: () => Promise<T>,
  retry: (login: Awaited<ReturnType<typeof ensureKoanLogin>>) => Promise<T>,
  options?: Parameters<typeof ensureKoanLogin>[0],
) {
  try { return await read(); }
  catch (error) {
    if (!isAuthenticationError(error)) throw error;
    return retry(await ensureKoanLogin(options));
  }
}

let pendingCleLogin: Promise<AuthResponse> | undefined;

export function ensureCleLogin() {
  if (!pendingCleLogin) {
    pendingCleLogin = sendAuthMessage({ type: "auth-ensure-cle" }).finally(() => {
      pendingCleLogin = undefined;
    });
  }
  return pendingCleLogin;
}

export function reconnectAfterMfa() {
  return sendAuthMessage({ type: "auth-mfa-reconnect" });
}

export function refreshCleLogin() {
  return sendAuthMessage({ type: "auth-refresh-cle" });
}

/** Validate navigation locally instead of waiting for a login readiness probe. */
export function academicLinkUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    if ((url.origin === "https://koan.osaka-u.ac.jp" && url.pathname.startsWith("/campusweb/")) ||
        url.origin === "https://www.cle.osaka-u.ac.jp") return url.href;
  } catch { /* An invalid destination is not navigable. */ }
  return null;
}

// Only hint the origin. Fetching a destination could mark a message as read.
export function prepareAcademicConnection(rawUrl: string) {
  if (!["chrome-extension:", "moz-extension:"].includes(location.protocol)) return;
  const href = academicLinkUrl(rawUrl);
  if (!href) return;
  const origin = new URL(href).origin;
  if (document.head.querySelector(`link[rel="preconnect"][href="${origin}"]`)) return;
  const hint = document.createElement("link");
  hint.rel = "preconnect";
  hint.setAttribute("href", origin);
  document.head.append(hint);
  // Allow a fresh hint after the browser's idle connection may have expired.
  window.setTimeout(() => hint.remove(), 30_000);
}

export function openAuthenticatedUrl(url: string) {
  return sendAuthMessage({ type: "auth-open-url", url });
}

export async function claimStartupRefresh() {
  const response = await sendAuthMessage({ type: "auth-claim-startup-refresh" });
  return Boolean(response.shouldRefresh);
}

export async function clearDashboardRefresh() {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) return;
  await sendAuthMessage({ type: "auth-clear-dashboard-refresh" });
}

export type MfaSecrets = {
  configured: boolean;
  totpSecret?: string;
  temporaryCancelCode?: string;
  error?: string;
};

export async function getSavedMfaSecrets(): Promise<MfaSecrets> {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
    throw new Error("拡張機能のコンテキスト以外から呼び出されています。");
  }
  const response = requireRuntimeResponse(
    await chrome.runtime.sendMessage({ type: "auth-get-secrets" }) as
      | (MfaSecrets & { ok: boolean })
      | null
      | undefined,
  );
  if (!response.ok) throw new Error(response.error || "シークレットの取得に失敗しました。");
  return response;
}

type LoginStatus = {
  koanLoggedIn: boolean;
  cleLoggedIn: boolean;
  portalHtml?: string;
  portalUrl?: string;
  cleTabId?: number;
  koanTabId?: number;
};

export async function checkLoginStatus(options?: {
  koan?: boolean;
  cle?: boolean;
  includePortalHtml?: boolean;
  requireKoanTab?: boolean;
}): Promise<LoginStatus> {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
    throw requestFailure("network");
  }
  const response = await sendAuthMessage({ ...options, type: "auth-check-login" }) as unknown as LoginStatus;
  if (typeof response.koanLoggedIn !== "boolean" || typeof response.cleLoggedIn !== "boolean") throw requestFailure("structure");
  const { koanLoggedIn, cleLoggedIn, portalHtml, portalUrl, cleTabId, koanTabId } = response;
  return {
    koanLoggedIn,
    cleLoggedIn,
    ...(portalHtml === undefined ? {} : { portalHtml, portalUrl }),
    ...(cleTabId === undefined ? {} : { cleTabId }),
    ...(koanTabId === undefined ? {} : { koanTabId }),
  };
}

export async function checkTransferAccount(account: string, replace = false) {
  const response = await sendAuthMessage({ type: "auth-check-transfer", account, replace });
  if (!("matches" in response) || response.matches !== true) throw new Error("個人IDを確認できませんでした。");
  if (replace) {
    if (!("replaceGeneration" in response) || typeof response.replaceGeneration !== "string") throw new Error("保存情報が変更されました。再確認してください。");
    return response.replaceGeneration;
  }
}

export function importTransfer(account: string, secret: string, replaceGeneration?: string) {
  return sendAuthMessage({ type: "auth-import-transfer", account, secret, consent: true, replaceGeneration });
}
