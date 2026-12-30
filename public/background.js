if (typeof importScripts === "function") importScripts("response-policy.js");
const responsePolicy = globalThis.KoanPlusResponsePolicy;
const requestState = responsePolicy.createRequestState(chrome.storage?.local);

chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL("index.html") });
});

const AUTH_DB_NAME = "koan-plus-secrets-v1";
const AUTH_STORE_NAME = "vault";
const AUTH_RECORD_KEY = "primary";
const AUTH_ORIGIN = "https://ou-idp.auth.osaka-u.ac.jp";
const MFA_ORIGIN = "https://auth-mfa.auth.osaka-u.ac.jp";
const KOAN_ORIGIN = "https://koan.osaka-u.ac.jp";
const KOAN_PORTAL_URL = `${KOAN_ORIGIN}/campusweb/campusportal.do?page=main`;
const CLE_ORIGIN = "https://www.cle.osaka-u.ac.jp";
const CLE_HOME_URL = `${CLE_ORIGIN}/ultra`;
// Readiness only needs the results envelope. Keep message details out of the probe.
const CLE_PROBE_URL = `${CLE_ORIGIN}/learn/api/v1/messages/summary?offset=0&limit=1&fields=courseId`;
const MAX_CLE_RESPONSE_TEXT_LENGTH = 10 * 1024 * 1024;
const MFA_REGISTRATION_PATH = "/AttributeRegistSite/MfaInfoServlet";
const MFA_PENDING_TTL_MS = 10 * 60 * 1000;
const MFA_AUTO_FLOW_TTL_MS = 2 * 60 * 1000;
const EXTENSION_ONLY_AUTH_TYPES = new Set([
  "auth-check-login",
  "auth-release-grade-tabs",
  "auth-claim-startup-refresh",
  "auth-claim-dashboard-refresh",
  "auth-clear-dashboard-refresh",
  "auth-settings",
  "auth-check-transfer",
  "auth-import-transfer",
  "auth-get-secrets",
  "auth-focus-pending-mfa",
  "auth-mfa-registration-result",
  "auth-mfa-reconnect",
  "auth-mfa-cancel-auto-tab",
  "auth-delete",
  "auth-delete-mfa",
  "auth-save",
  "auth-ensure-koan",
  "auth-ensure-cle",
  "auth-refresh-cle",
  "auth-open-url",
]);
const encoder = new TextEncoder();
const decoder = new TextDecoder();
let koanLoginTask;
let cleLoginTask;
const loginTabs = new Map();
const loginFailureHandlers = new Map();
const totpWakeTimers = new Map();
const LOGIN_TAB_KEY_PREFIX = "authLoginTab:";
const manualFlows = new Map();
let pendingMfa = null;
const PENDING_MFA_KEY = "authPendingMfa";
const AUTO_COLLECT_TAB_IDS_KEY = "authAutoCollectTabIds";
const MFA_AUTO_FLOW_KEY_PREFIX = "authMfaAutoFlow:";
const MANUAL_FLOW_KEY_PREFIX = "authManualFlow:";
const MANUAL_FLOW_TTL_MS = 5 * 60 * 1000;
const STARTUP_REFRESH_CLAIMED_KEY = "startupRefreshClaimed";
const DASHBOARD_REFRESH_ATTEMPT_KEY = "dashboardRefreshAttempt";
const autoCollectTabIds = new Set();
let autoCollectTabIdsLoaded;
let autoCollectWriteTask = Promise.resolve();
let startupRefreshClaimTask = Promise.resolve();
let authUpdateTask = Promise.resolve();

chrome.tabs.onRemoved.addListener((tabId) => {
  cancelTotpWake(tabId);
  void releaseGradeTabs(tabId, true).catch(() => {});
  // Reload the session-backed set first. The worker may have restarted since
  // the tab was registered, so deleting from an empty in-memory Set would
  // otherwise erase registrations for every other tab.
  void removeAutoCollectTabId(tabId).catch(() => {});
  void forgetClosedLoginTabs(tabId).catch(() => {});
  void readManualFlow(tabId).then((flow) => {
    if (flow) return clearManualFlow(tabId);
  }).catch(() => {});
  void readMfaAutoFlow(tabId).then((flow) => {
    if (flow?.status === "pending") {
      return writeMfaAutoFlow(tabId, {
        status: "cancelled",
        error: "MFA登録が完了する前に画面が閉じられました。",
        completedAt: Date.now(),
      });
    }
  }).catch(() => {});
  void readPendingMfa().then((value) => {
    if (value?.tabId === tabId) return clearPendingMfa();
  }).catch(() => {});
});

const toBase64 = (bytes) => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const fromBase64 = (value) => {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
};

function senderUrl(sender) {
  try {
    return new URL(sender.url || sender.origin || "");
  } catch {
    return null;
  }
}

const AUTHENTICATION_PERMISSION_ERROR = "Firefoxで自動ログインまたはMFAを使用するには認証情報の利用許可が必要です。設定画面から再許可してください。";

const extensionLocation = (() => {
  try {
    return new URL(chrome.runtime.getURL(""));
  } catch {
    return null;
  }
})();
const EXTENSION_HOST = extensionLocation?.host;
const IS_FIREFOX_CONSENT_ENV = extensionLocation?.protocol === "moz-extension:";

async function hasDataCollectionPermission(type) {
  const firefox = IS_FIREFOX_CONSENT_ENV;
  if (typeof chrome.permissions?.getAll !== "function") return !firefox;
  try {
    const permissions = await chrome.permissions.getAll();
    if (!Object.prototype.hasOwnProperty.call(permissions, "data_collection")) return !firefox;
    return Array.isArray(permissions.data_collection) && permissions.data_collection.includes(type);
  } catch {
    return !firefox;
  }
}

async function requireAuthenticationInfoPermission() {
  if (!await hasDataCollectionPermission("authenticationInfo")) {
    const error = new Error(AUTHENTICATION_PERMISSION_ERROR);
    error.permissionRequired = true;
    throw error;
  }
}

// ---- ブラウザ互換 helper ----

/** 拡張ページ由来の sender かどうか (Chrome/Firefox 両対応) */
function isExtensionPageSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  // Firefox では runtime.id (gecko.id) と拡張ページ URL の host (内部 UUID) が
  // 一致しないため、chrome.runtime.getURL("") から実際の host を取得して比較する
  const url = senderUrl(sender);
  if (!url?.host || url.host !== EXTENSION_HOST) return false;
  return url.protocol === "chrome-extension:" || url.protocol === "moz-extension:";
}

function isIdpSender(sender) {
  const url = senderUrl(sender);
  return url?.origin === AUTH_ORIGIN && url.pathname.startsWith("/idp/");
}

function isMfaSender(sender) {
  return senderUrl(sender)?.origin === MFA_ORIGIN;
}

function isMfaRegistrationSender(sender) {
  const url = senderUrl(sender);
  return url?.origin === MFA_ORIGIN && url.pathname === MFA_REGISTRATION_PATH;
}

function isCleLoginSender(sender) {
  const url = senderUrl(sender);
  if (url?.origin !== CLE_ORIGIN) return false;
  return url.pathname === "/" ||
    url.pathname === "/ultra" ||
    url.pathname === "/ultra/" ||
    url.pathname === "/webapps/login" ||
    url.pathname.startsWith("/webapps/login/");
}

function requireExtensionPageSender(sender) {
  if (!isExtensionPageSender(sender)) {
    throw new Error("この操作はKOAN Plusの画面からのみ実行できます。");
  }
}

let authDbPromise;

function openAuthDb() {
  if (authDbPromise) return authDbPromise;
  const reset = () => {
    if (authDbPromise === opening) authDbPromise = undefined;
  };
  const opening = new Promise((resolve, reject) => {
    const request = indexedDB.open(AUTH_DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(AUTH_STORE_NAME)) {
        request.result.createObjectStore(AUTH_STORE_NAME);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onclose = reset;
      db.onversionchange = db.onerror = () => {
        reset();
        db.close();
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });
  authDbPromise = opening;
  opening.catch(reset);
  return opening;
}

const existingAuthMessage = "保存済みの設定があります。画面を再読み込みしてください。";

async function authTransaction(mode, operation) {
  const opening = openAuthDb();
  const db = await opening;
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(AUTH_STORE_NAME, mode);
      const request = operation(transaction.objectStore(AUTH_STORE_NAME));
      transaction.onabort = transaction.onerror = event => {
        const error = transaction.error || event?.target?.error || request?.error;
        reject(error?.name === "ConstraintError" ? new Error(existingAuthMessage) : error);
      };
      if (mode === "readonly") {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      } else {
        transaction.oncomplete = () => resolve();
      }
    });
  } catch (error) {
    if (authDbPromise === opening) {
      authDbPromise = undefined;
      db.close();
    }
    throw error;
  }
}

function readAuthRecord() {
  return authTransaction("readonly", store => store.get(AUTH_RECORD_KEY));
}

function writeAuthRecord(record, createOnly = false) {
  // Another onboarding tab may have saved after the initial settings read.
  return authTransaction("readwrite", store => createOnly
    ? store.add(record, AUTH_RECORD_KEY) : store.put(record, AUTH_RECORD_KEY));
}

function clearAuthRecord() {
  return authTransaction("readwrite", store => store.delete(AUTH_RECORD_KEY));
}

async function encryptCredentials(credentials, key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(JSON.stringify(credentials)),
  );
  return { iv: toBase64(iv), encrypted: toBase64(new Uint8Array(encrypted)) };
}

async function decryptCredentials(record) {
  if (!record?.key || !record?.payload) throw new Error("認証情報が設定されていません。");
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(record.payload.iv) },
    record.key,
    fromBase64(record.payload.encrypted),
  );
  return JSON.parse(decoder.decode(decrypted));
}

function normalizeTotpSecret(secret) {
  return String(secret || "").toUpperCase().replace(/[\s=-]/g, "");
}

function decodeBase32(secret) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const normalized = normalizeTotpSecret(secret);
  if (!normalized || [...normalized].some((character) => !alphabet.includes(character))) {
    throw new Error("TOTP シークレットは Base32 形式で入力してください。");
  }
  let bits = "";
  for (const character of normalized) bits += alphabet.indexOf(character).toString(2).padStart(5, "0");
  const bytes = [];
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    bytes.push(Number.parseInt(bits.slice(index, index + 8), 2));
  }
  return new Uint8Array(bytes);
}

async function generateTotp(secret, now = Date.now()) {
  const counter = Math.floor(now / 30000);
  const counterBytes = new Uint8Array(8);
  new DataView(counterBytes.buffer).setBigUint64(0, BigInt(counter));
  const key = await crypto.subtle.importKey(
    "raw",
    decodeBase32(secret),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, counterBytes));
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 1000000).padStart(6, "0");
}

function credentialSummary({ id, password }) {
  if (!id || !password) return { configured: false, idHint: "" };
  const idHint = id.length <= 4
    ? "*".repeat(id.length)
    : `${id.slice(0, 2)}${"*".repeat(id.length - 4)}${id.slice(-2)}`;
  return { configured: true, idHint };
}

const AUTH_READ_FAILED_HINT = "読み込み失敗";
let legacySummary;

async function authSummary(record) {
  if (!record?.payload) {
    legacySummary = undefined;
    return { configured: false, idHint: "" };
  }
  if (typeof record.configured === "boolean" && typeof record.idHint === "string" &&
      record.idHint !== AUTH_READ_FAILED_HINT) {
    legacySummary = undefined;
    return { configured: record.configured, idHint: record.idHint };
  }
  const { iv, encrypted } = record.payload;
  if (legacySummary && legacySummary.iv === iv && legacySummary.encrypted === encrypted) {
    return legacySummary.result;
  }
  // IndexedDB clones records on every read. Cache only the legacy summary for
  // the current ciphertext, and write it to disk with the next settings change.
  const result = decryptCredentials(record).then(credentialSummary).catch(() => {
    if (legacySummary?.result === result) legacySummary = undefined;
    return null;
  });
  if (typeof iv === "string" && typeof encrypted === "string") legacySummary = { iv, encrypted, result };
  return result;
}

function authSettings(record, summary = { configured: false, idHint: "" }) {
  return {
    ...(summary ?? { configured: false, idHint: AUTH_READ_FAILED_HINT }),
    enabled: Boolean(record?.enabled),
    autoSubmit: record?.autoSubmit !== false,
    mfaEnabled: Boolean(record?.mfaEnabled),
  };
}

async function readAuthSettings() {
  const record = await readAuthRecord();
  return authSettings(record, await authSummary(record));
}

async function saveCredentials(credentials, flags, createOnly = false, beforeSave) {
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const payload = await encryptCredentials(credentials, key);
  const summary = credentialSummary(credentials);
  const record = { ...flags, ...summary, key, payload };
  await beforeSave?.(record);
  await writeAuthRecord(record, createOnly);
  return authSettings(record, summary);
}

let koanProbeTask;

async function authGeneration(record) {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(record?.payload || null)));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

function totpDocument(message, sender) {
  if (!Number.isInteger(sender.tab?.id) || typeof message.documentToken !== "string" || !message.documentToken || message.documentToken.length > 100) {
    throw responsePolicy.failure("submission");
  }
  return sender.documentId || message.documentToken;
}

async function totpScope(message, sender, record) {
  if (message.transactionId) {
    if (!isMfaRegistrationSender(sender)) throw responsePolicy.failure("permission", 403);
    const pending = await readPendingMfa();
    if (!pending || pending.transactionId !== message.transactionId || pending.tabId !== sender.tab?.id) throw responsePolicy.failure("submission");
    return { secret: (await decryptPendingMfa(pending)).secret, generation: `registration:${pending.transactionId}`, registration: true, sourceGeneration: await authGeneration(record) };
  }
  if (!isMfaSender(sender) && !isIdpSender(sender)) throw responsePolicy.failure("permission", 403);
  if (!record?.enabled || !record.mfaEnabled) throw responsePolicy.failure("submission");
  const credentials = await decryptCredentials(record);
  if (!credentials.mfaConsent || !credentials.totpSecret) throw responsePolicy.failure("submission");
  return { secret: credentials.totpSecret, generation: await authGeneration(record), registration: false };
}

function cancelTotpWake(tabId) {
  if (!totpWakeTimers.has(tabId)) return;
  clearTimeout(totpWakeTimers.get(tabId));
  totpWakeTimers.delete(tabId);
}

function scheduleTotpWake(tabId, retryAt) {
  cancelTotpWake(tabId);
  if (!Number.isFinite(retryAt) || !chrome.tabs.sendMessage) return;
  const timer = setTimeout(() => {
    if (totpWakeTimers.get(tabId) !== timer) return;
    totpWakeTimers.delete(tabId);
    if (Date.now() < retryAt) return scheduleTotpWake(tabId, retryAt);
    chrome.tabs.sendMessage(tabId, { type: "auth-totp-wake" }).catch(() => {});
  }, Math.min(2_147_483_647, Math.max(0, retryAt - Date.now())));
  totpWakeTimers.set(tabId, timer);
}

async function issueTotp(scope, message, sender) {
  // A new MFA page can continue a password step after its original tab closed.
  // Never transfer a code reservation or an explicit rejection between tabs.
  const pending = !scope.registration && await requestState.pending();
  const orphanToken = pending?.field === "password" && pending.generation === scope.generation
    && pending.tabId !== sender.tab?.id && await loginTabGone(pending.tabId, sender.tab?.id)
    ? pending.token : undefined;
  const reservation = await requestState.reserveTotp(scope.generation, sender.tab?.id, totpDocument(message, sender),
    crypto.randomUUID(), scope.registration, message.retryOf, scope.sourceGeneration, orphanToken);
  scheduleTotpWake(sender.tab.id, reservation.retryAt);
  if (!reservation.attemptId) return { ok: true, ...reservation };
  const { issuedAt, ...validity } = reservation;
  return { ok: true, ...validity, code: await generateTotp(scope.secret, issuedAt), autoSubmit: true };
}

async function reconnectAfterMfa(record, sender) {
  if (!record?.enabled || !record.mfaEnabled) return { ok: true };
  await requireAuthenticationInfoPermission();
  const credentials = await decryptCredentials(record);
  if (!credentials.id || !credentials.password) return { ok: true };
  const generation = await authGeneration(record);
  // Inspect both existing sessions before starting either missing login.
  const [koan, cle] = await Promise.all([probeKoanLogin(), findReadyCleTab()]);
  for (const [ready, login] of [[Boolean(cle?.id), ensureCleLogin], [koan.ok, ensureKoanLogin]]) {
    if (ready) continue;
    if (await authGeneration(await readAuthRecord()) !== generation) return { ok: true };
    await login(sender);
  }
  return { ok: true };
}

async function reserveAuthentication(record, sender, field) {
  if (!Number.isInteger(sender.tab?.id)) throw responsePolicy.failure("submission");
  await requestState.check("koan");
  await requestState.check("cle");
  const token = crypto.randomUUID();
  await requestState.reserve(await authGeneration(record), sender.tab.id, field, token);
  return token;
}

async function canConfirmFromService(tabId, service) {
  if (!Number.isInteger(tabId)) return false;
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    // A lookup error alone is not evidence that the original tab closed.
    const tabs = await chrome.tabs.query({}).catch(() => null);
    if (!tabs) return false;
    tab = tabs.find(candidate => candidate.id === tabId);
  }
  if (!tab) return true;
  if (!tab.url || tab.pendingUrl) return false;
  const otherService = service === "koan" ? CLE_ORIGIN : KOAN_ORIGIN;
  return !isLoginPage(tab, otherService);
}

async function confirmAuthentication(record, tabId, service, token, requireOwnership = false) {
  if (!Number.isInteger(tabId)) return;
  const target = service === "koan" ? KOAN_ORIGIN : CLE_ORIGIN;
  if (requireOwnership) {
    // A reservation created during the fetch still needs a completed, owned redirect.
    const tab = await findLoginTab(service);
    if (tab?.id !== tabId || tab.pendingUrl || tab.status !== "complete" || !isAtOrigin(tab.url, target)) return;
  } else if (!await canConfirmFromService(tabId, service)) return;
  // The durable store checks generation, tab, token and rejection atomically.
  await requestState.confirm(await authGeneration(record), tabId, token);
}

async function checkAuthenticationOutcome(record, rejectionOnly = false) {
  if (!record?.enabled) return;
  const pending = await requestState.pending();
  if (!pending || pending.generation !== await authGeneration(record)) return;
  if (pending.field === "rejected") throw responsePolicy.failure("credentials");
  if (!rejectionOnly) throw responsePolicy.failure("submission");
}

// Share only an active request. A later check must still observe session expiry
// immediately instead of reusing a cached authentication decision.
function probeKoanLogin() {
  if (koanProbeTask) return koanProbeTask;
  const task = probeKoanLoginOnce().finally(() => {
    if (koanProbeTask === task) koanProbeTask = undefined;
  });
  koanProbeTask = task;
  return task;
}

async function probeKoanLoginOnce() {
  await requestState.check("koan");
  const submission = await requestState.pending();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(KOAN_PORTAL_URL, {
      credentials: "include",
      redirect: "follow",
      signal: controller.signal,
    });
    const until = responsePolicy.retryAt(response.headers?.get("retry-after"));
    await requestState.observe("koan", until);
    const httpError = responsePolicy.httpFailure(response.status, until);
    if (httpError?.kind === "authentication") return { ok: false, text: "", url: KOAN_PORTAL_URL };
    if (httpError) throw httpError;
    const text = await response.text();
    const pageError = responsePolicy.pageFailure(text, response.url);
    if (pageError?.kind === "authentication") return { ok: false, text: "", url: KOAN_PORTAL_URL };
    if (pageError) throw pageError;
    const ok = response.ok &&
      new URL(response.url).origin === KOAN_ORIGIN &&
      /id=["']portal-body["']/.test(text);
    if (!ok) throw responsePolicy.failure("structure");
    // A password reservation may have advanced to OTP while the request was in flight.
    const latest = await requestState.pending();
    if (submission || latest) {
      const record = await readAuthRecord();
      if (submission) await confirmAuthentication(record, submission.tabId, "koan", submission.token);
      if (latest && latest.token !== submission?.token) {
        await confirmAuthentication(record, latest.tabId, "koan", latest.token, true);
      }
    }
    return { ok: true, text, url: response.url };
  } catch (error) {
    throw error?.kind ? error : responsePolicy.failure("network");
  } finally {
    clearTimeout(timeout);
  }
}

function restoreAutoCollectTabIds() {
  if (!chrome.storage?.session) return;
  autoCollectTabIdsLoaded ??= chrome.storage.session.get(AUTO_COLLECT_TAB_IDS_KEY).then((stored) => {
    const tabIds = stored[AUTO_COLLECT_TAB_IDS_KEY];
    if (Array.isArray(tabIds)) {
      for (const tabId of tabIds) {
        if (Number.isInteger(tabId)) autoCollectTabIds.add(tabId);
      }
    }
  }).catch((error) => {
    autoCollectTabIdsLoaded = undefined;
    throw error;
  });
  return autoCollectTabIdsLoaded;
}

function setAutoCollectTabId(tabId, registered) {
  const write = autoCollectWriteTask.then(async () => {
    await restoreAutoCollectTabIds();
    if (registered === autoCollectTabIds.has(tabId)) return;
    const tabIds = [...autoCollectTabIds];
    if (registered) tabIds.push(tabId);
    else tabIds.splice(tabIds.indexOf(tabId), 1);
    if (chrome.storage?.session) {
      await chrome.storage.session.set({ [AUTO_COLLECT_TAB_IDS_KEY]: tabIds });
    }
    if (registered) autoCollectTabIds.add(tabId);
    else autoCollectTabIds.delete(tabId);
  });
  autoCollectWriteTask = write.catch(() => {});
  return write;
}

function removeAutoCollectTabId(tabId) {
  return setAutoCollectTabId(tabId, false);
}

async function isAutoCollectTabId(tabId) {
  await restoreAutoCollectTabIds();
  await autoCollectWriteTask;
  return autoCollectTabIds.has(tabId);
}

function mfaAutoFlowKey(tabId) {
  return `${MFA_AUTO_FLOW_KEY_PREFIX}${tabId}`;
}

async function readMfaAutoFlow(tabId) {
  if (!chrome.storage?.session) return null;
  const key = mfaAutoFlowKey(tabId);
  const stored = await chrome.storage.session.get(key);
  const flow = stored[key] || null;
  const completedAt = Number(flow?.completedAt || 0);
  if (
    flow &&
    (flow.status === "saved" || flow.status === "cancelled") &&
    completedAt > 0 &&
    Date.now() - completedAt > MFA_AUTO_FLOW_TTL_MS
  ) {
    await chrome.storage.session.remove(key);
    return null;
  }
  return flow;
}

async function writeMfaAutoFlow(tabId, value) {
  if (!chrome.storage?.session) return;
  await chrome.storage.session.set({ [mfaAutoFlowKey(tabId)]: value });
}

async function cleanupExpiredSessionFlows() {
  if (!chrome.storage?.session) return;
  const stored = await chrome.storage.session.get();
  const now = Date.now();
  const expiredKeys = [];
  for (const [key, flow] of Object.entries(stored)) {
    if (key.startsWith(MFA_AUTO_FLOW_KEY_PREFIX) &&
        (flow?.status === "saved" || flow?.status === "cancelled") &&
        flow.completedAt > 0 && now - flow.completedAt > MFA_AUTO_FLOW_TTL_MS) {
      expiredKeys.push(key);
    } else if (key.startsWith(MANUAL_FLOW_KEY_PREFIX) &&
               flow?.createdAt > 0 && now - flow.createdAt > MANUAL_FLOW_TTL_MS) {
      expiredKeys.push(key);
    }
  }
  if (expiredKeys.length) await chrome.storage.session.remove(expiredKeys);
}

chrome.runtime.onStartup?.addListener(() => {
  void cleanupExpiredSessionFlows().catch(() => {});
});

function manualFlowKey(tabId) {
  return `${MANUAL_FLOW_KEY_PREFIX}${tabId}`;
}

async function readManualFlow(tabId) {
  const cached = manualFlows.get(tabId);
  if (cached) {
    const createdAt = Number(cached.createdAt || 0);
    if (createdAt <= 0 || Date.now() - createdAt <= MANUAL_FLOW_TTL_MS) return cached;
    manualFlows.delete(tabId);
    if (chrome.storage?.session) {
      await chrome.storage.session.remove(manualFlowKey(tabId)).catch(() => {});
    }
    return null;
  }
  if (!chrome.storage?.session) return null;
  const key = manualFlowKey(tabId);
  let stored;
  try {
    stored = await chrome.storage.session.get(key);
  } catch {
    return null;
  }
  const flow = stored[key] || null;
  const createdAt = Number(flow?.createdAt || 0);
  if (flow && createdAt > 0 && Date.now() - createdAt > MANUAL_FLOW_TTL_MS) {
    await chrome.storage.session.remove(key).catch(() => {});
    return null;
  }
  if (flow) manualFlows.set(tabId, flow);
  return flow;
}

async function writeManualFlow(tabId, value) {
  const flow = {
    returnTabId: Number.isInteger(value?.returnTabId) ? value.returnTabId : null,
    createdAt: Number.isFinite(value?.createdAt) ? value.createdAt : Date.now(),
  };
  manualFlows.set(tabId, flow);
  if (chrome.storage?.session) {
    try {
      await chrome.storage.session.set({ [manualFlowKey(tabId)]: flow });
    } catch {
      // Keep the in-memory fallback; storage.session may be unavailable in a
      // restricted profile or while the worker is shutting down.
    }
  }
  return flow;
}

async function clearManualFlow(tabId) {
  manualFlows.delete(tabId);
  if (chrome.storage?.session) {
    try {
      await chrome.storage.session.remove(manualFlowKey(tabId));
    } catch {
      // The tab is already gone; an unavailable session store needs no retry.
    }
  }
}

async function beginMfaAutoFlow(tabId) {
  const current = await readMfaAutoFlow(tabId);
  if (current?.status === "saved") return;
  await writeMfaAutoFlow(tabId, {
    status: "pending",
    startedAt: current?.startedAt || Date.now(),
  });
}

async function consumeMfaAutoFlow(tabId) {
  const key = mfaAutoFlowKey(tabId);
  let flow = await readMfaAutoFlow(tabId);
  if (flow?.status === "pending" && !await tabExists(tabId)) {
    flow = {
      ...flow,
      status: "cancelled",
      error: "MFA登録が完了する前に画面が閉じられました。",
      completedAt: Date.now(),
    };
  }
  if (flow?.status === "saved" || flow?.status === "cancelled") {
    await chrome.storage.session.remove(key);
  }
  return flow;
}

async function importPendingMfaKey(wrappingKey) {
  return crypto.subtle.importKey("raw", wrappingKey, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function savePendingMfa({ secret, temporaryCancelCode, tabId, transactionId, createdAt }) {
  const wrappingKey = crypto.getRandomValues(new Uint8Array(32));
  const key = await importPendingMfaKey(wrappingKey);
  const payload = await encryptCredentials({ secret, temporaryCancelCode }, key);
  // Session storage serializes values as JSON. Keep the temporary wrapping key
  // within this session so a new worker can still confirm the registration.
  pendingMfa = { tabId, transactionId, createdAt, wrappingKey: toBase64(wrappingKey), payload };
  if (chrome.storage?.session) {
    await chrome.storage.session.set({ [PENDING_MFA_KEY]: pendingMfa });
  }
}

async function readPendingMfa() {
  if (!pendingMfa && chrome.storage?.session) {
    const stored = await chrome.storage.session.get(PENDING_MFA_KEY);
    pendingMfa = stored[PENDING_MFA_KEY] || null;
  }
  if (pendingMfa && Date.now() - Number(pendingMfa.createdAt || 0) > MFA_PENDING_TTL_MS) {
    pendingMfa = null;
    if (chrome.storage?.session) await chrome.storage.session.remove(PENDING_MFA_KEY);
  }
  return pendingMfa;
}

async function clearPendingMfa() {
  pendingMfa = null;
  if (chrome.storage?.session) {
    await chrome.storage.session.remove(PENDING_MFA_KEY);
  }
}

async function decryptPendingMfa(record) {
  if (!record.payload) return record; // Read an in-progress registration from the previous format.
  const key = await importPendingMfaKey(fromBase64(record.wrappingKey));
  return decryptCredentials({ key, payload: record.payload });
}

async function cancelMfaAutoTab(tabId) {
  await removeAutoCollectTabId(tabId);

  // Keep the cancellation result in session storage until the extension page
  // asks for auth-mfa-registration-result. This survives a service-worker
  // restart and prevents a user-initiated close from being reported as an
  // ambiguous registration failure.
  const currentFlow = await readMfaAutoFlow(tabId);
  if (currentFlow?.status !== "saved") {
    await writeMfaAutoFlow(tabId, {
      status: "cancelled",
      error: "MFA登録をキャンセルしました。",
      completedAt: Date.now(),
    });
  }

  const currentPendingMfa = await readPendingMfa();
  if (currentPendingMfa?.tabId === tabId) await clearPendingMfa();

  return {
    ok: true,
    status: currentFlow?.status === "saved" ? "saved" : "cancelled",
  };
}

async function handleAuthenticationPermissionRemoved(permissions) {
  if (!IS_FIREFOX_CONSENT_ENV || !permissions.data_collection?.includes("authenticationInfo")) return;
  await restoreAutoCollectTabIds();
  await autoCollectWriteTask;
  for (const tabId of [...autoCollectTabIds]) await cancelMfaAutoTab(tabId);
  // Discard only an unfinished registration; keep the encrypted saved settings.
  await clearPendingMfa();
}

chrome.permissions?.onRemoved?.addListener((permissions) => {
  void handleAuthenticationPermissionRemoved(permissions).catch(() => {
    console.warn("KOAN Plus: MFA登録の取消状態を保存できませんでした。権限確認により自動操作は停止します。");
  });
});

async function withTimeout(task, milliseconds, message = "timeout") {
  let timeoutId;
  try {
    return await Promise.race([
      task,
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(message)), milliseconds);
      }),
    ]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

async function tabExists(tabId) {
  if (!tabId) return false;
  try {
    await chrome.tabs.get(tabId);
    return true;
  } catch {
    return false;
  }
}

function usableTab(tab) {
  return Number.isInteger(tab?.id) && !tab.discarded && !tab.frozen;
}

function isAtOrigin(url, origin) {
  return url === origin || url?.startsWith(`${origin}/`) === true;
}

function tabAtOrigin(tab, origin) {
  return usableTab(tab) && isAtOrigin(tab.url, origin) &&
    (!tab.pendingUrl || isAtOrigin(tab.pendingUrl, origin));
}

function recentTabFirst(left, right) {
  return (right.lastAccessed || 0) - (left.lastAccessed || 0);
}

async function queryServiceTabs(origin) {
  const tabs = await chrome.tabs.query({ url: `${origin}/*` });
  return tabs.filter((tab) => tabAtOrigin(tab, origin));
}

async function getServiceTab(tabId, origin) {
  if (!Number.isInteger(tabId)) return null;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  return tabAtOrigin(tab, origin) ? tab : null;
}

function watchTab(tabId, onChange, onClose) {
  const onUpdated = (id, changes, tab) => {
    if (id === tabId) onChange(tab, changes);
  };
  const onRemoved = (id) => {
    if (id === tabId) onClose();
  };
  chrome.tabs.onUpdated?.addListener(onUpdated);
  chrome.tabs.onRemoved.addListener(onRemoved);
  return () => {
    chrome.tabs.onUpdated?.removeListener?.(onUpdated);
    chrome.tabs.onRemoved.removeListener?.(onRemoved);
  };
}

async function waitForTab(tabId, matches, milliseconds, closedMessage, timeoutMessage) {
  let stopWatching;
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      const check = (tab) => {
        try {
          if (matches(tab)) resolve(tab);
        } catch (error) {
          reject(error);
        }
      };
      const onClose = () => reject(Object.assign(new Error(closedMessage), { tabClosed: true }));
      stopWatching = watchTab(tabId, check, onClose);
      timer = setTimeout(() => reject(new Error(timeoutMessage)), milliseconds);
      // Subscribe first so even a very fast navigation cannot slip between the check and listener.
      chrome.tabs.get(tabId).then(check, onClose);
    });
  } finally {
    stopWatching?.();
    clearTimeout(timer);
  }
}

function waitForTabComplete(tabId, milliseconds = 15000) {
  return waitForTab(tabId, (tab) => usableTab(tab) && !tab.pendingUrl && tab.status === "complete" && tab.url !== "about:blank",
    milliseconds, "KOANタブが閉じられたため、取得を中止しました。",
    "KOANタブの読み込みが完了しませんでした。再読み込みして再試行してください。");
}

function checkAuthRedirect(tab) {
  if ([tab?.url, tab?.pendingUrl].some(url => isAtOrigin(url, AUTH_ORIGIN) || isAtOrigin(url, MFA_ORIGIN))) {
    throw responsePolicy.failure("authentication");
  }
}

function requireKoanTab(tab) {
  checkAuthRedirect(tab);
  if (!tabAtOrigin(tab, KOAN_ORIGIN)) throw responsePolicy.failure("network");
  return tab;
}

const CLE_SCAN_CLOSED = "CLEタブが閉じられたため、資料取得を中止しました。";

function waitForTabUrlIncludes(tabId, fragment, milliseconds = 15000) {
  return waitForTab(tabId, (tab) => {
    checkAuthRedirect(tab);
    return tabAtOrigin(tab, CLE_ORIGIN) && tab.status === "complete" && new URL(tab.url).pathname.endsWith(fragment);
  },
    milliseconds, CLE_SCAN_CLOSED,
    "CLE資料ページの読み込みが完了しませんでした。");
}

function sanitizeDownloadPath(value) {
  return String(value || "")
    .split("/")
    .map((part) => part.replace(/[<>:"\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/g, "").trim())
    .filter((part) => part && part !== "." && part !== "..")
    .join("/");
}

async function startCleDownload(rawUrl, rawFileName) {
  await requestState.check("cle");
  const url = new URL(rawUrl);
  if (url.origin !== CLE_ORIGIN) {
    throw new Error("CLE以外からのダウンロードは許可されていません。");
  }
  const fileName = sanitizeDownloadPath(rawFileName);
  if (!fileName) throw new Error("ダウンロードするファイル名が不正です。");
  return chrome.downloads.download({
    url: url.toString(),
    filename: fileName,
    // Never replace an existing user file; Chrome will append a suffix instead.
    conflictAction: "uniquify",
    saveAs: false,
  });
}

const BATCH_DOWNLOADS_KEY = "cleBatchDownloads";
const BATCH_DOWNLOAD_TTL_MS = 10 * 60_000;
const CAN_TRACK_DOWNLOAD_UI = typeof chrome.downloads?.setUiOptions === "function" &&
  Boolean(chrome.downloads.onChanged && chrome.storage?.session);
let downloadUiTask = Promise.resolve();
let batchDownloadState;
let batchDownloadTimer;
let launchingDownloadBatches = 0;
const earlyCompletedDownloads = new Set();

function updateDownloadUi(update) {
  const task = downloadUiTask.then(update);
  downloadUiTask = task.catch(() => {});
  return task;
}

async function persistBatchDownloads() {
  const { ids, expiresAt } = batchDownloadState;
  await chrome.storage.session.set({ [BATCH_DOWNLOADS_KEY]: { ids: [...ids], expiresAt } });
}

async function restoreDownloadUi() {
  await chrome.downloads.setUiOptions({ enabled: true });
  clearTimeout(batchDownloadTimer);
  batchDownloadTimer = undefined;
  batchDownloadState = undefined;
  await chrome.storage.session.remove(BATCH_DOWNLOADS_KEY);
}

function scheduleBatchDownloadExpiry() {
  clearTimeout(batchDownloadTimer);
  const delay = Math.max(0, batchDownloadState.expiresAt - Date.now());
  batchDownloadTimer = setTimeout(() => {
    batchDownloadTimer = undefined;
    // Check the current deadline inside the queue in case a new batch extended it.
    void updateDownloadUi(updateBatchDownloadState).catch(() => {});
  }, delay);
}

async function updateBatchDownloadState() {
  if (!batchDownloadState) return;
  const expired = !(Date.now() < batchDownloadState.expiresAt);
  if (expired || (!launchingDownloadBatches && !batchDownloadState.ids.size)) {
    await restoreDownloadUi();
  } else {
    scheduleBatchDownloadExpiry();
    if (!launchingDownloadBatches) await persistBatchDownloads().catch(restoreDownloadUi);
  }
}

function markDownloadFinished(id) {
  void updateDownloadUi(async () => {
    if (batchDownloadState?.ids.delete(id)) {
      await updateBatchDownloadState();
    } else if (launchingDownloadBatches) {
      // A tiny file can finish before downloads.download() returns its ID.
      earlyCompletedDownloads.add(id);
    }
  }).catch(() => {});
}

if (CAN_TRACK_DOWNLOAD_UI) {
  chrome.downloads.onChanged.addListener(({ id, state }) => {
    if (state?.current === "complete" || state?.current === "interrupted") markDownloadFinished(id);
  });
  chrome.downloads.onErased?.addListener(markDownloadFinished);

  // Reconcile once per worker lifetime, including after an idle shutdown.
  // The normal completion path is woken by downloads.onChanged.
  void updateDownloadUi(async () => {
    const stored = await chrome.storage.session.get(BATCH_DOWNLOADS_KEY);
    const saved = stored[BATCH_DOWNLOADS_KEY];
    if (!saved) return;
    const ids = Date.now() < saved.expiresAt && Array.isArray(saved.ids) ? saved.ids : [];
    const inProgress = await Promise.all(ids.map(async (id) => {
      const items = await chrome.downloads.search({ id }).catch(() => null);
      return items === null || items[0]?.state === "in_progress" ? id : null;
    }));
    batchDownloadState = {
      ids: new Set(inProgress.filter((id) => id !== null)),
      expiresAt: saved.expiresAt,
    };
    await updateBatchDownloadState();
  }).catch(() => {});

  chrome.runtime.onStartup?.addListener(() => {
    // Browser restarts clear storage.session. Reset our UI preference even if a
    // shutdown interrupted the batch before its final onChanged event.
    void updateDownloadUi(async () => {
      if (!batchDownloadState) await chrome.downloads.setUiOptions({ enabled: true });
    }).catch(() => {});
  });
}

async function extractCleDocumentFiles(tabId, milliseconds = 0) {
  const [execution] = await chrome.scripting.executeScript({
    target: { tabId },
    injectImmediately: true,
    world: "ISOLATED",
    args: [milliseconds, CLE_ORIGIN],
    func: (waitMs, origin) => {
      if (location.origin !== origin) return [];
      const readFiles = () => {
        const files = [];
        const seen = new Set();
        const addFile = (url, fileName) => {
          const normalizedUrl = String(url || "").trim();
          const normalizedName = String(fileName || "").trim();
          const key = `${normalizedUrl}\n${normalizedName}`;
          if (!normalizedUrl || !normalizedName || seen.has(key)) return;
          seen.add(key);
          files.push({ url: normalizedUrl, fileName: normalizedName });
        };

        document.querySelectorAll('[role="region"]').forEach((region) => {
          const labelAttr = region.getAttribute("aria-label") || "";
          if (!/^(ファイル|file|attachment)s?$/i.test(labelAttr.trim())) return;

          const url = region.querySelector("[data-ally-file-preview-url]")
            ?.getAttribute("data-ally-file-preview-url") ||
            region.querySelector("a[href]")?.getAttribute("href") || "";
          const preview = [...region.querySelectorAll("[aria-label][aria-controls]")]
            .map((element) => {
              const label = element.getAttribute("aria-label") || "";
              const match = label.match(/^ファイル\s+(.+?)\s+をプレビュー$/) ||
                label.match(/^Preview\s+(?:file\s+)?(.+?)$/i);
              return match?.[1]?.trim() || "";
            })
            .find(Boolean);
          const menu = [...region.querySelectorAll("[aria-label]")]
            .map((element) => {
              const label = element.getAttribute("aria-label") || "";
              const match = label.match(/^(.+?)\s+のその他のオプション$/) ||
                label.match(/^More\s+options\s+for\s+(.+?)$/i);
              return match?.[1]?.trim() || "";
            })
            .find(Boolean);
          const visibleText = region.querySelector(".js-file-viewer-attachment-meta")?.textContent?.trim() ||
            region.querySelector("a")?.textContent?.trim() || "";
          addFile(url, preview || menu || visibleText);
        });

        document.querySelectorAll("[aria-label][aria-controls]").forEach((element) => {
          const label = element.getAttribute("aria-label") || "";
          const controls = element.getAttribute("aria-controls") || "";
          const match = label.match(/^ファイル\s+(.+?)\s+をプレビュー$/) ||
            label.match(/^Preview\s+(?:file\s+)?(.+?)$/i);
          if (match && controls) addFile(controls.replace(/^file-preview-/, ""), match[1]);
        });

        // Label wording varies by locale/version, so also pair the file-viewer
        // preview targets with the visible file name text next to them.
        document.querySelectorAll('[aria-controls^="file-preview-"]').forEach((element) => {
          const url = (element.getAttribute("aria-controls") || "").replace(/^file-preview-/, "");
          const scope = element.closest(".js-file-viewer-attachment-meta") || element;
          const name = scope.querySelector('[class*="fileText"]')?.textContent?.trim() ||
            scope.textContent?.trim() || "";
          if (url && /\.[a-z0-9]{1,8}$/i.test(name)) addFile(url, name);
        });
        return files;
      };

      const initial = readFiles();
      if (!waitMs || initial.length) return initial;
      return new Promise((resolve) => {
        let scheduled;
        let settleTimer;
        let readyRegion;
        const finish = (files) => {
          observer.disconnect();
          clearTimeout(scheduled);
          clearTimeout(settleTimer);
          clearTimeout(timeout);
          window.removeEventListener("pagehide", onLeave);
          resolve(files);
        };
        const onLeave = () => finish([]);
        const observer = new MutationObserver((changes) => {
          scheduled ??= setTimeout(() => {
            scheduled = undefined;
            const files = readFiles();
            if (files.length) finish(files);
          }, 50);
          for (const change of changes) {
            if (change.attributeName === "aria-busy" && change.oldValue === "true" &&
                change.target.matches("main, [role=main]") && change.target.getAttribute("aria-busy") === "false") {
              readyRegion = change.target;
            }
          }
          if (readyRegion) {
            clearTimeout(settleTimer);
            if (readyRegion.isConnected && readyRegion.getAttribute("aria-busy") === "false") {
              settleTimer = setTimeout(() => finish(readFiles()), 500);
            } else {
              readyRegion = undefined;
            }
          }
        });
        const timeout = setTimeout(() => finish(readFiles()), waitMs);
        window.addEventListener("pagehide", onLeave, { once: true });
        // The shell can load before attachments. Wait for an explicit
        // busy-to-ready transition or keep the existing retrieval deadline.
        observer.observe(document, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeOldValue: true,
          attributeFilter: ["role", "aria-label", "aria-controls", "aria-busy", "data-ally-file-preview-url", "href", "class"],
        });
      });
    },
  });
  return Array.isArray(execution?.result) ? execution.result : [];
}

async function waitForCleDocumentFiles(tabId, milliseconds = 8000) {
  let stopWatching;
  const interrupted = new Promise((_, reject) => {
    stopWatching = watchTab(tabId, tab => {
      try { checkAuthRedirect(tab); } catch (error) { reject(error); }
    }, () => reject(Object.assign(new Error(CLE_SCAN_CLOSED), { tabClosed: true })));
  });
  try {
    return await withTimeout(Promise.race([interrupted, extractCleDocumentFiles(tabId, milliseconds)]), milliseconds + 1000);
  } finally {
    stopWatching?.();
  }
}

function cleDocumentUrl(courseId, contentId) {
  return `${CLE_ORIGIN}/ultra/courses/${encodeURIComponent(courseId)}/outline/edit/document/${encodeURIComponent(contentId)}?courseId=${encodeURIComponent(courseId)}&view=content&state=view`;
}

async function openCleDocument(tabId, courseId, contentId) {
  await chrome.tabs.update(tabId, { url: cleDocumentUrl(courseId, contentId) });
  await waitForTabUrlIncludes(tabId, `/document/${contentId}`);
}

// Only tabs created by this extension enter the registry. Keep borrowers
// across MV3 worker restarts, including replacement tabs used on retry.
const GRADE_TABS_KEY = "gradeTabBorrowers";
let gradeTabs;
let gradeTabTask = Promise.resolve();

function editGradeTabs(edit) {
  const task = gradeTabTask.then(async () => {
    const session = chrome.storage?.session;
    if (!gradeTabs) {
      const saved = await session?.get(GRADE_TABS_KEY).catch(() => null);
      gradeTabs = saved?.[GRADE_TABS_KEY] || {};
    }
    if (await edit(gradeTabs)) {
      await session?.set({ [GRADE_TABS_KEY]: gradeTabs }).catch(() => {});
    }
  });
  gradeTabTask = task.catch(() => {});
  return task;
}

function borrowGradeTab(tabId, sender, created = false) {
  const borrower = sender.tab?.id;
  if (!Number.isInteger(borrower) || !Number.isInteger(tabId)) return;
  return editGradeTabs(tabs => {
    if (created) tabs[tabId] ??= [];
    if (!tabs[tabId] || tabs[tabId].includes(borrower)) return false;
    tabs[tabId].push(borrower);
    return true;
  });
}

const KOAN_PORTAL_PATTERN = /^https:\/\/koan\.osaka-u\.ac\.jp\/campusweb\/campusportal\.do(?:[;?]|$)/;

async function closeTemporaryPortal(id, { loadingFailed = false, manual = false } = {}) {
  const tab = await chrome.tabs.get(id).catch(() => null);
  if (!tab || (tab.active && !manual) || tab.pinned) return;
  if (loadingFailed && isAuthenticationTab(tab)) {
    if (tab.active !== false || (tab.pendingUrl && !KOAN_PORTAL_PATTERN.test(tab.pendingUrl) &&
        !isAtOrigin(tab.pendingUrl, AUTH_ORIGIN) && !isAtOrigin(tab.pendingUrl, MFA_ORIGIN))) return;
    if ((await requestState.pending())?.tabId !== id) await chrome.tabs.remove(id).catch(() => {});
    return;
  }
  // A pending navigation away from the portal always belongs to the user.
  if (tab.pendingUrl && (!loadingFailed || !KOAN_PORTAL_PATTERN.test(tab.pendingUrl))) return;
  const uncommitted = loadingFailed && (!tab.url || tab.url === "about:blank" || loginNetworkError(tab));
  if (uncommitted || KOAN_PORTAL_PATTERN.test(tab.url)) await chrome.tabs.remove(id).catch(() => {});
}

function releaseGradeTabs(borrower, closed = false, failedTabId) {
  return editGradeTabs(async tabs => {
    let changed = false;
    for (const [key, users] of Object.entries(tabs)) {
      const id = Number(key);
      if (failedTabId !== undefined && id !== failedTabId) continue;
      if (closed && id === borrower) {
        delete tabs[key];
        changed = true;
      } else if (users.includes(borrower)) {
        changed = true;
        tabs[key] = users.filter(user => user !== borrower);
        if (tabs[key].length) continue;
        delete tabs[key];
        await closeTemporaryPortal(id, { loadingFailed: failedTabId === id });
      }
    }
    return changed;
  });
}

async function releaseFailedPortal(id, sender, created) {
  if (Number.isInteger(sender.tab?.id)) return releaseGradeTabs(sender.tab.id, false, id);
  if (!created) return;
  // Extension pages without a tab ID cannot be recorded as borrowers.
  await editGradeTabs(async tabs => {
    if (!tabs[id]?.length) await closeTemporaryPortal(id, { loadingFailed: true });
    return false;
  });
}

let koanTabTask;

async function selectKoanTab(forFetch) {
  const tabs = await queryServiceTabs(KOAN_ORIGIN);
  const existing = tabs.sort(forFetch ? preferredFetchTab : recentTabFirst)[0];
  if (existing) return { tab: existing, created: false };
  const tab = await chrome.tabs.create({ url: KOAN_PORTAL_URL, active: false });
  if (!tab?.id) throw new Error("KOANタブを作成できませんでした。");
  return { tab, created: true };
}

function preferredFetchTab(left, right) {
  return Number(right.status === "complete") - Number(left.status === "complete") ||
    Number(Boolean(right.active)) - Number(Boolean(left.active)) ||
    recentTabFirst(left, right);
}

async function ensureKoanTab(sender, forFetch = false) {
  // Share discovery and creation, but register every dashboard as a borrower.
  const task = koanTabTask ??= selectKoanTab(forFetch);
  let selection;
  try {
    selection = await task;
    const { tab, created } = selection;
    if (!created && koanTabTask === task) koanTabTask = undefined;
    await borrowGradeTab(tab.id, sender, created);
    if (created || !forFetch) {
      selection.ready ??= waitForTabComplete(tab.id, forFetch ? 7000 : 15000);
      return requireKoanTab(await selection.ready);
    }
    return tab;
  } catch (error) {
    if (selection) await releaseFailedPortal(selection.tab.id, sender, selection.created);
    throw error;
  } finally {
    if (koanTabTask === task) koanTabTask = undefined;
  }
}

async function focusTab(tabId) {
  if (!tabId) return;
  const tab = await chrome.tabs.update(tabId, { active: true }).catch(() => null);
  if (Number.isInteger(tab?.windowId)) {
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  }
}

async function returnToDashboard(flowTabId, flow) {
  await clearManualFlow(flowTabId);
  await focusTab(flow.returnTabId);
  await closeTemporaryPortal(flowTabId, { manual: true });
}

async function rememberLoginTab(service, tabId) {
  // Keep an explicit cleared value so a failed session.remove cannot revive
  // an old tab on the next attempt in this worker.
  loginTabs.set(service, Number.isInteger(tabId) ? tabId : null);
  if (!chrome.storage?.session) return;
  const key = `${LOGIN_TAB_KEY_PREFIX}${service}`;
  try {
    if (Number.isInteger(tabId)) await chrome.storage.session.set({ [key]: tabId });
    else await chrome.storage.session.remove(key);
  } catch {
    // Keep the in-memory fallback if session storage is unavailable.
  }
}

async function forgetClosedLoginTabs(tabId) {
  const services = ["koan", "cle"];
  const unknownKeys = services.filter((service) => !loginTabs.has(service))
    .map((service) => `${LOGIN_TAB_KEY_PREFIX}${service}`);
  const stored = unknownKeys.length && chrome.storage?.session
    ? await chrome.storage.session.get(unknownKeys).catch(() => ({}))
    : {};
  for (const service of services) {
    const ownedId = loginTabs.has(service) ? loginTabs.get(service) : stored[`${LOGIN_TAB_KEY_PREFIX}${service}`];
    if (ownedId === tabId) await rememberLoginTab(service, null);
  }
}

function loginNetworkError(tab) {
  return /^(?:chrome-error:|about:neterror)/i.test(tab?.pendingUrl || tab?.url);
}

function isLoginPage(tab, serviceOrigin) {
  const url = tab.pendingUrl || tab.url;
  return loginNetworkError(tab) || [serviceOrigin, AUTH_ORIGIN, MFA_ORIGIN].some(origin => isAtOrigin(url, origin));
}

async function loginTabId(service) {
  if (loginTabs.has(service) || !chrome.storage?.session) return loginTabs.get(service);
  const key = `${LOGIN_TAB_KEY_PREFIX}${service}`;
  const stored = await chrome.storage.session.get(key).catch(() => ({}));
  return loginTabs.has(service) ? loginTabs.get(service) : stored[key];
}

async function findLoginTab(service) {
  const tabId = await loginTabId(service);
  if (!Number.isInteger(tabId)) return null;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab?.id === tabId && isLoginPage(tab, service === "koan" ? KOAN_ORIGIN : CLE_ORIGIN)) {
    loginTabs.set(service, tabId);
    return tab;
  }
  await rememberLoginTab(service, null);
  return null;
}

function idleCleTab(tab) {
  return tabAtOrigin(tab, CLE_ORIGIN) && !tab.active && !tab.pinned && !tab.pendingUrl;
}

async function openLoginTab(url, record, sender, activeWhenManual = true, existingTab = null) {
  if (checkingCredentials) throw new Error("ログイン情報の確認中です。完了後にもう一度お試しください。");
  const manual = !record?.enabled || !record.payload;
  const guideMfa = Boolean(record?.enabled && record.payload && !record.mfaEnabled);
  const service = url === KOAN_PORTAL_URL ? "koan" : "cle";
  let tab = await findLoginTab(service);
  const automatic = !manual && !guideMfa;
  if (automatic && service === "cle" && isAtOrigin(tab?.url, CLE_ORIGIN) && !idleCleTab(tab) &&
      !tab.discarded && !tab.frozen) {
    // The user may have taken over an old automatic login tab.
    if ((await requestState.pending())?.tabId === tab.id) throw responsePolicy.failure("submission");
    tab = null;
  }
  if (tab) {
    if (manual && activeWhenManual) await focusTab(tab.id);
    // Preserve an in-progress manual form and any unconfirmed submission.
    if ((automatic || loginNetworkError(tab) || tab.discarded || tab.frozen) &&
        (await requestState.pending())?.tabId !== tab.id) {
      tab = await chrome.tabs.update(tab.id, { url });
    }
  } else {
    if (existingTab?.id && (await requestState.pending())?.tabId === existingTab.id) {
      throw responsePolicy.failure("submission");
    }
    if (existingTab?.id && service === "cle") {
      const current = await getServiceTab(existingTab.id, CLE_ORIGIN);
      if (!idleCleTab(current) || current.url !== existingTab.url) existingTab = null;
    }
    const options = { url, active: manual ? activeWhenManual : false };
    tab = existingTab?.id
      ? await chrome.tabs.update(existingTab.id, options)
      : await chrome.tabs.create(options);
    await rememberLoginTab(service, tab.id);
  }
  if ((manual || guideMfa) && tab.id) {
    await writeManualFlow(tab.id, { returnTabId: sender?.tab?.id });
  }
  return { manual, tab, automatic };
}

const LOGIN_STALL_MS = 8000;
const KOAN_LOGIN_POLL_INTERVAL_MS = 5 * 1000;
const CLE_LOGIN_POLL_INTERVAL_MS = 4 * 1000;

// Runs in the isolated world. Never return page text or interact with a credential form.
function inspectStalledLoginPage(origin, koan, idp, cle, expiredPattern) {
  if (location.origin !== origin) return false;
  if (origin === cle) {
    const button = document.getElementById("loginsaml");
    if (button instanceof HTMLElement && !button.disabled && !button.form && !button.closest("form") &&
        /大阪大学個人IDを持っている方/.test(button.textContent || button.value || "")) button.click();
    return false;
  }
  if (document.querySelector(
    '#portal-body, input[type="password"], #USER_PASSWORD, #OTP_CODE, input[autocomplete="one-time-code"], input[name="secondaryAuthToken"], #totp-verification-input'
  )) return false;
  const text = (document.title + " " + (document.body?.innerText || "")).normalize("NFKC").replace(/\s+/g, " ");
  if (origin === koan) return new RegExp(expiredPattern, "i").test(text);
  return origin === idp && /stale request|(?:SAML|リクエスト|request).{0,60}(?:期限切れ|無効|エラー|expired|invalid|error)|invalid SAML/i.test(text);
}

async function waitForLoginProbe(tabId, origin, probe, milliseconds, timeoutMessage, automatic) {
  const koan = origin === KOAN_ORIGIN;
  const interval = koan ? KOAN_LOGIN_POLL_INTERVAL_MS : CLE_LOGIN_POLL_INTERVAL_MS;
  const deadline = Date.now() + milliseconds;
  let nextProbeAt = Date.now() + interval;
  let timer;
  let stopWatching;
  let stopped = false;
  let readyTab = false;
  let navigation = 0;
  let probing = false;
  let pendingNavigationProbe = false;
  let completedAt;
  let inspected = false;
  let recovered = false;
  let samlChecked = false;
  const recover = async (tab, revision) => {
    const network = loginNetworkError(tab);
    if (!network) {
      if (!automatic || inspected || completedAt == null || Date.now() - completedAt < LOGIN_STALL_MS) return;
      inspected = true;
      if (!usableTab(tab) || tab.pendingUrl) return;
      if (stopped || revision !== navigation) return;
      const pageOrigin = [origin, AUTH_ORIGIN].find(candidate => isAtOrigin(tab.url, candidate));
      if (!pageOrigin || (pageOrigin === CLE_ORIGIN && !isCleLoginSender({ url: tab.url }))) return;
      await requestState.check(koan ? "koan" : "cle");
      if (pageOrigin === CLE_ORIGIN) {
        if (samlChecked) return;
        const record = await readAuthRecord();
        if (!record?.enabled || !record.mfaEnabled || record.autoSubmit === false) return;
        await requireAuthenticationInfoPermission();
        await requestState.check("koan");
      }
      if (await requestState.pending() || stopped || revision !== navigation) return;
      if (pageOrigin === CLE_ORIGIN) samlChecked = true;
      const [page] = await chrome.scripting.executeScript({
        target: { tabId }, func: inspectStalledLoginPage,
        args: [pageOrigin, KOAN_ORIGIN, AUTH_ORIGIN, CLE_ORIGIN, responsePolicy.koanExpired.source],
      }).catch(() => []);
      if (page?.result !== true) return;
    }
    await requestState.check(koan ? "koan" : "cle");
    const pending = await requestState.pending();
    if (stopped || revision !== navigation) return;
    if (pending || recovered) throw responsePolicy.failure(network ? "network" : "authentication");
    recovered = true;
    completedAt = undefined;
    inspected = false;
    await chrome.tabs.update(tabId, { url: koan ? KOAN_PORTAL_URL : CLE_HOME_URL });
    return true;
  };
  try {
    return await new Promise((resolve, reject) => {
      loginFailureHandlers.set(tabId, reject);
      const onClose = () => reject(new Error(koan
        ? "認証画面が閉じられたため、更新を中止しました。"
        : "CLE認証画面が閉じられたため、更新を中止しました。"));
      const leftLogin = tab => {
        if (!(tab.pendingUrl || tab.url) || isLoginPage(tab, origin) || tab.url === "about:blank" && !tab.pendingUrl) return false;
        reject(responsePolicy.failure("authentication"));
        return true;
      };
      const runProbe = async () => {
        if (stopped || probing || (!koan && !readyTab)) return;
        probing = true;
        try {
          do {
            pendingNavigationProbe = false;
            const currentNavigation = navigation;
            const result = await probe();
            if (stopped) return;
            nextProbeAt = Date.now() + interval;
            if (result && (koan || (readyTab && currentNavigation === navigation))) {
              resolve(result);
              return;
            }
          } while (pendingNavigationProbe && (koan || readyTab) && Date.now() < deadline);
        } catch (error) {
          reject(error);
        } finally {
          probing = false;
          if (!koan && readyTab) schedule();
        }
      };
      const schedule = () => {
        if (stopped) return;
        clearTimeout(timer);
        // Chrome may suspend a worker after 30s without an extension API call.
        // Off CLE, check the local tab occasionally without probing its API.
        let delay = koan ? 1000 : 20_000;
        if (!koan && readyTab) delay = probing ? interval : Math.max(0, nextProbeAt - Date.now());
        if (automatic && !inspected && completedAt != null) {
          delay = Math.min(delay, Math.max(0, completedAt + LOGIN_STALL_MS - Date.now()));
        }
        timer = setTimeout(() => check().catch(reject), Math.min(delay, Math.max(0, deadline - Date.now())));
      };
      const check = async () => {
        const currentNavigation = navigation;
        const tab = await chrome.tabs.get(tabId).catch(() => null);
        if (stopped) return;
        if (!tab) {
          onClose();
          return;
        }
        if (currentNavigation === navigation) {
          if (leftLogin(tab)) return;
          if (tab.status === "complete") completedAt ??= Date.now();
          else completedAt = undefined;
          if (await recover(tab, currentNavigation)) {
            readyTab = false;
            schedule();
            return;
          }
          if (stopped || currentNavigation !== navigation) return;
          const wasReady = readyTab;
          readyTab = tabAtOrigin(tab, origin) && tab.status === "complete";
          if (readyTab && !wasReady) nextProbeAt = Date.now();
        }
        if (Date.now() >= nextProbeAt) await runProbe();
        if (stopped) return;
        if (Date.now() >= deadline) reject(new Error(timeoutMessage));
        else schedule();
      };
      stopWatching = watchTab(tabId, (tab, changes) => {
        if (!changes.status && !changes.url && changes.discarded === undefined && changes.frozen === undefined) return;
        if (leftLogin(tab)) return;
        navigation += 1;
        completedAt = (changes.status || tab.status) === "complete" ? Date.now() : undefined;
        inspected = false;
        if (loginNetworkError(tab)) {
          readyTab = false;
          void recover(tab, navigation).catch(reject);
          schedule();
          return;
        }
        readyTab = tabAtOrigin(tab, origin) && (changes.status || tab.status) === "complete";
        if (readyTab) {
          if (probing) pendingNavigationProbe = true;
          else void runProbe();
        }
        schedule();
      }, onClose);
      void check().catch(reject);
    });
  } finally {
    stopped = true;
    loginFailureHandlers.delete(tabId);
    clearTimeout(timer);
    stopWatching?.();
  }
}

function isAuthenticationTab(tab) {
  return [tab.url, tab.pendingUrl].some(url => url && (isAtOrigin(url, AUTH_ORIGIN) || isAtOrigin(url, MFA_ORIGIN)));
}

// A failed query is not proof that the previous tab closed.
async function loginTabGone(tabId, continuingTabId) {
  const tabs = await chrome.tabs.query({}).catch(() => null);
  return Array.isArray(tabs) && !tabs.some(tab => tab.id === tabId || (tab.id !== continuingTabId && isAuthenticationTab(tab)));
}

async function restartEmptyLogin(service, owner, pending) {
  const id = pending.tabId;
  if (checkingCredentials || await loginTabId(owner) !== id || await readManualFlow(id)) return false;
  const current = await readAuthRecord();
  if (!current?.enabled || !current.mfaEnabled || current.autoSubmit === false ||
      await authGeneration(current) !== pending.generation) return false;
  const tabs = await chrome.tabs.query({}).catch(() => null);
  const tab = tabs?.find(candidate => candidate.id === id);
  if (!usableTab(tab) || tab.active !== false || tab.pinned || tab.pendingUrl || tab.status !== "complete" ||
      !isIdpSender(tab) || tabs.some(other => other.id !== id && isAuthenticationTab(other))) return false;

  // Recheck and navigate in the same isolated-world turn. Never use tabs.update
  // after inspecting the form: the user could have taken over in between.
  const [execution] = await withTimeout(chrome.scripting.executeScript({
    target: { tabId: id },
    func: (reservedAt, destination) => globalThis.__koanPlusRestartEmptyLogin?.(reservedAt, destination) === true,
    args: [pending.reservedAt, service === "koan" ? KOAN_PORTAL_URL : CLE_HOME_URL],
  }), 3000).catch(() => []);
  if (execution?.result !== true) return false;
  if (owner !== service) {
    await rememberLoginTab(owner, null);
    await rememberLoginTab(service, id);
  }
  return true;
}

async function reconcileStaleSubmissionWithPeer(record, service, checkedSession) {
  if (!record?.enabled) return;
  const pending = await requestState.pending();
  if (!pending || pending.field === "rejected" || pending.generation !== await authGeneration(record)) return;
  const peerService = service === "koan" ? "cle" : "koan";
  const canConfirm = await canConfirmFromService(pending.tabId, peerService);
  let owner = null;
  if (!canConfirm) {
    if (!checkedSession || !record.mfaEnabled || record.autoSubmit === false ||
        !responsePolicy.oldEnoughToRestart(pending)) return;
    if (await loginTabId(service) === pending.tabId) owner = service;
    else if (await loginTabId(peerService) === pending.tabId) owner = peerService;
    if (!owner) return;
  }
  // The peer's initial probe can be running before its login task exists.
  // A successful probe confirms the reservation. A restart requires two explicit sign-outs.
  const peer = await (peerService === "cle" ? checkCleSession() : probeKoanLogin()).catch(() => null);
  if (!checkedSession || !peer || (peerService === "cle" ? peer.loggedIn !== false : peer.ok !== false)) return;
  if (owner) {
    if (await requestState.recoverAbandoned(pending, () => restartEmptyLogin(service, owner, pending))) {
      return { tab: { id: pending.tabId }, manual: false, automatic: true };
    }
  } else if (await loginTabGone(pending.tabId)) await requestState.recoverAbandoned(pending);
}

async function prepareServiceLogin(service, checkedSession = true) {
  const record = await readAuthRecord();
  if (record?.enabled && record.payload) await requireAuthenticationInfoPermission();
  const restarted = await reconcileStaleSubmissionWithPeer(record, service, checkedSession);
  if (!restarted) await checkAuthenticationOutcome(record);
  return { record, restarted };
}

// A late redirect and a dashboard request can share the same probe. Only one
// may dispose of the login tab or transfer it to the grade borrowers.
let koanCleanup = Promise.resolve();

async function finishKoanLogin(sender, requireTab, lateTabId) {
  const task = koanCleanup.then(async () => {
    if (lateTabId != null && koanLoginTask) return;
    const tab = await findLoginTab("koan");
    if (!tab || (lateTabId != null && tab.id !== lateTabId)) return;
    // A cookie can arrive while the tab still shows the IdP or MFA form.
    if (tab.pendingUrl || !KOAN_PORTAL_PATTERN.test(tab.url)) return;
    if ((await requestState.pending())?.tabId === tab.id) return;
    const flow = await readManualFlow(tab.id);
    if (loginTabs.get("koan") !== tab.id || (lateTabId != null && koanLoginTask)) return;
    if (requireTab) {
      await borrowGradeTab(tab.id, sender, true);
      await rememberLoginTab("koan", null);
      try {
        if (flow) {
          await clearManualFlow(tab.id);
          await focusTab(flow.returnTabId);
        }
        return requireKoanTab(await waitForTabComplete(tab.id));
      } catch (error) {
        await releaseFailedPortal(tab.id, sender, true);
        throw error;
      }
    }
    if (flow && !tab.pinned) await returnToDashboard(tab.id, flow);
    else await closeTemporaryPortal(tab.id);
    if (loginTabs.get("koan") === tab.id) await rememberLoginTab("koan", null);
  });
  koanCleanup = task.catch(() => {});
  const owned = await task;
  return requireTab && !owned ? ensureKoanTab(sender) : owned;
}

async function finishLateKoanLogin(tabId) {
  if (await loginTabId("koan") !== tabId || koanLoginTask) return;
  const probe = await probeKoanLogin();
  if (probe.ok && !koanLoginTask) await finishKoanLogin(null, false, tabId);
}

chrome.tabs.onUpdated?.addListener((tabId, change, tab) => {
  if (change.status !== "complete" || tab?.pendingUrl || !KOAN_PORTAL_PATTERN.test(tab?.url)) return;
  // The cookie probe can finish before the owned IdP tab commits its redirect.
  const settle = () => finishLateKoanLogin(tabId);
  void (koanLoginTask ? koanLoginTask.then(settle, settle) : settle()).catch(() => {});
});

async function ensureKoanLogin(sender, requireTab = false) {
  await requestState.check("koan");
  const initialProbe = await probeKoanLogin();
  if (initialProbe.ok) {
    const tab = koanLoginTask
      ? (requireTab ? await ensureKoanTab(sender) : null)
      : await finishKoanLogin(sender, requireTab);
    return {
      ok: true,
      loginStarted: false,
      portalHtml: initialProbe.text,
      portalUrl: initialProbe.url,
      tabId: tab?.id,
    };
  }
  if (koanLoginTask) {
    const result = await koanLoginTask;
    if (requireTab && result.tabId) await borrowGradeTab(result.tabId, sender);
    if (!requireTab || result.tabId) return result;
    const tab = await ensureKoanTab(sender);
    return { ...result, tabId: tab.id };
  }
  koanLoginTask = (async () => {
    let tab;
    try {
      const peer = cleLoginTask;
      if (peer) {
        await peer.catch(() => {});
        const probe = await probeKoanLogin();
        if (probe.ok) {
          await checkAuthenticationOutcome(await readAuthRecord());
          const readyTab = await finishKoanLogin(sender, requireTab);
          return { ok: true, loginStarted: false, portalHtml: probe.text, portalUrl: probe.url, tabId: readyTab?.id };
        }
      }
      const { record, restarted } = await prepareServiceLogin("koan");
      const opened = restarted ?? await openLoginTab(KOAN_PORTAL_URL, record, sender);
      const manual = opened.manual;
      tab = opened.tab;
      const ready = await waitForLoginProbe(tab.id, KOAN_ORIGIN, async () => {
        const probe = await probeKoanLogin();
        if (!probe.ok) return null;
        // The session cookie can arrive before the IdP tab commits its redirect.
        // Keep the tab alive until the matching submission has been confirmed.
        if (!manual && (await requestState.pending())?.tabId === tab.id) return null;
        return probe;
      }, 90_000, manual
        ? "認証が完了していません。開いた認証画面でログインしてください。"
        : "KOANの自動ログインが完了しませんでした。開いた認証画面を確認してから、もう一度更新してください。", opened.automatic);
      const readyTab = await finishKoanLogin(sender, requireTab);
      return {
        ok: true,
        loginStarted: true,
        portalHtml: ready.text,
        portalUrl: ready.url,
        tabId: readyTab?.id,
      };
    } finally {
      if (tab?.id) await clearManualFlow(tab.id);
      koanLoginTask = undefined;
    }
  })();
  return koanLoginTask;
}

const cleProbeTasks = new Map();

function cleApiReady(tabId) {
  const existing = cleProbeTasks.get(tabId);
  if (existing) return existing;
  const task = cleApiReadyOnce(tabId).finally(() => {
    if (cleProbeTasks.get(tabId) === task) cleProbeTasks.delete(tabId);
  });
  cleProbeTasks.set(tabId, task);
  return task;
}

// Also injected into MAIN, so this function must be self-contained.
async function fetchCleProbe(url, origin) {
  if (origin && location.origin !== origin) return { wrongOrigin: true, contentType: "", ok: false };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(url, {
      credentials: "include",
      redirect: "follow",
      signal: controller.signal,
    });
    if (!response || typeof response.headers?.get !== "function" || typeof response.text !== "function" ||
        typeof response.status !== "number" || typeof response.ok !== "boolean") return null;
    const retryAfter = response.headers.get("retry-after") || "";
    const waitUntil = /^\d+$/.test(retryAfter.trim()) ? Date.now() + Number(retryAfter) * 1000 : Date.parse(retryAfter);
    if (!response.ok || waitUntil > Date.now()) {
      controller.abort();
      return { ok: response.ok, status: response.status, url: response.url, retryAfter, text: "" };
    }
    return {
      contentType: response.headers.get("content-type") || "",
      ok: response.ok,
      status: response.status,
      url: response.url,
      retryAfter,
      text: (await response.text()).slice(0, 100_000),
    };
  } catch {
    return { kind: "network" };
  } finally {
    clearTimeout(timeout);
  }
}

async function validateCleProbe(result) {
  if (result?.wrongOrigin) return false;
  if (!result || result.kind) throw responsePolicy.failure("network");
  const until = responsePolicy.retryAt(result.retryAfter);
  await requestState.observe("cle", until);
  const error = responsePolicy.httpFailure(result.status, until) || responsePolicy.pageFailure(result.text || "", result.url);
  if (error?.kind === "authentication") return false;
  if (error) throw error;
  if (!result.ok || !result.contentType?.toLowerCase().includes("application/json")) throw responsePolicy.failure("structure");
  if (result.text !== undefined) {
    try { if (!Array.isArray(JSON.parse(result.text).results)) throw new Error(); }
    catch { throw responsePolicy.failure("structure"); }
  }
  return true;
}

let cleDirectProbeTask;
function probeCleDirect() {
  return cleDirectProbeTask ??= (async () => {
    await requestState.check("cle");
    if (typeof fetch !== "function") return null;
    const submission = await requestState.pending();
    const result = await fetchCleProbe(CLE_PROBE_URL);
    if (result === null) return null;
    if (!await validateCleProbe(result)) return false;
    if (submission) await confirmAuthentication(await readAuthRecord(), submission.tabId, "cle", submission.token);
    return true;
  })().finally(() => { cleDirectProbeTask = undefined; });
}

async function cleApiReadyOnce(tabId) {
  await requestState.check("cle");
  const submission = await requestState.pending();
  try {
    const [execution] = await withTimeout(chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      injectImmediately: true,
      func: fetchCleProbe,
      args: [CLE_PROBE_URL, CLE_ORIGIN],
    }), 7000);
    if (!await validateCleProbe(execution?.result)) return false;
    const latest = await requestState.pending();
    if (submission || latest) {
      const record = await readAuthRecord();
      if (submission) await confirmAuthentication(record, submission.tabId, "cle", submission.token);
      if (latest && latest.token !== submission?.token) {
        await confirmAuthentication(record, latest.tabId, "cle", latest.token, true);
      }
    }
    return true;
  } catch (error) {
    throw error?.kind ? error : responsePolicy.failure("network");
  }
}

async function findCleTab(predicate = () => true) {
  return (await queryServiceTabs(CLE_ORIGIN)).filter(predicate).sort(recentTabFirst)[0];
}

async function findReadyCleTab() {
  const tabs = (await queryServiceTabs(CLE_ORIGIN)).sort(recentTabFirst);
  try {
    return await Promise.any(tabs.map(async tab => {
      if (await cleApiReady(tab.id)) return tab;
      throw null; // An unauthenticated tab is neither ready nor a transport failure.
    }));
  } catch ({ errors }) {
    const failure = errors.find(error => error && (error.kind !== "network" || error.status)) || errors.find(Boolean);
    if (failure) throw failure;
    return null;
  }
}

async function focusPendingMfaTab() {
  const tabs = await chrome.tabs.query({ url: [
    `${AUTH_ORIGIN}/*`,
    `${MFA_ORIGIN}/*`,
    `${CLE_ORIGIN}/*`,
  ] });
  for (const tab of tabs) {
    if (!usableTab(tab)) continue;
    try {
      const [execution] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          const text = `${document.title} ${document.body?.innerText || ""}`;
          const hasOtpInput = [...document.querySelectorAll("input")].some((input) => {
            const hint = [input.id, input.name, input.autocomplete, input.placeholder].join(" ");
            return input instanceof HTMLInputElement &&
              !["hidden", "checkbox", "submit", "button"].includes(input.type) &&
              (/otp|one-time|auth.?code|certification|secondaryAuthToken/i.test(hint) || input.maxLength === 6);
          });
          return hasOtpInput && /認証コード|ワンタイムパスワード|OTP|MFA認証|Type the Code/i.test(text);
        },
      });
      if (execution?.result === true) {
        await chrome.tabs.update(tab.id, { active: true });
        if (Number.isInteger(tab.windowId)) {
          await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
        }
        return { found: true, tabId: tab.id };
      }
    } catch {
      // Ignore tabs that are navigating or cannot be inspected.
    }
  }
  return { found: false };
}

async function checkCleSession() {
  const tab = await findReadyCleTab().catch(error => {
    // HTTP failures (including 500) must not trigger a second probe.
    if (error?.kind !== "network" || error.status) throw error;
    return null;
  });
  if (tab?.id) return { loggedIn: true, tabId: tab.id };
  return { loggedIn: await probeCleDirect() };
}

async function ensureCleLogin(sender, force = false) {
  await requestState.check("cle");
  if (cleLoginTask) return cleLoginTask;
  let checkedSession = false;
  if (!force) {
    const session = await checkCleSession();
    checkedSession = session.loggedIn === false;
    if (session.loggedIn) {
      if (session.tabId && !cleLoginTask) await rememberLoginTab("cle", null);
      return { ok: true, loginStarted: false, ...(session.tabId ? { tabId: session.tabId } : {}) };
    }
  }
  if (cleLoginTask) return cleLoginTask;
  cleLoginTask = (async () => {
    let tab;
    try {
      const peer = koanLoginTask;
      if (peer) await peer.catch(() => {});
      if (peer && !force) {
        const session = await checkCleSession();
        checkedSession = session.loggedIn === false;
        if (session.loggedIn) {
          await checkAuthenticationOutcome(await readAuthRecord());
          if (session.tabId) await rememberLoginTab("cle", null);
          return { ok: true, loginStarted: false, ...(session.tabId ? { tabId: session.tabId } : {}) };
        }
      }
      const { record, restarted } = await prepareServiceLogin("cle", checkedSession);
      const opened = restarted ?? await openLoginTab(CLE_HOME_URL, record, sender, false, await findCleTab(idleCleTab));
      tab = opened.tab;
      await waitForLoginProbe(tab.id, CLE_ORIGIN, async () => {
        if (!await cleApiReady(tab.id)) return false;
        if (!opened.manual && (await requestState.pending())?.tabId === tab.id) return false;
        return true;
      }, 45_000, opened.manual
        ? "CLEの認証が完了していません。開いた認証画面でログインしてください。"
        : "CLEの自動再認証が完了しませんでした。CLEタブを確認してください。", opened.automatic);
      await rememberLoginTab("cle", null);
      const flow = await readManualFlow(tab.id);
      if (flow) await focusTab(flow.returnTabId);
      return { ok: true, loginStarted: true, tabId: tab.id };
    } finally {
      if (tab?.id) await clearManualFlow(tab.id);
      cleLoginTask = undefined;
    }
  })();
  return cleLoginTask;
}

function requireAuthenticatedTarget(rawUrl) {
  const url = new URL(String(rawUrl || ""));
  const isKoan = url.origin === "https://koan.osaka-u.ac.jp" &&
    url.pathname.startsWith("/campusweb/");
  const isCle = url.origin === CLE_ORIGIN;
  if (!isKoan && !isCle) {
    throw new Error("KOANまたはCLE以外のページは認証付きで開けません。");
  }
  return { isKoan, url };
}

async function openAuthenticatedUrl(rawUrl, sender) {
  const target = requireAuthenticatedTarget(rawUrl);
  if (target.isKoan) {
    await ensureKoanLogin(sender);
    const tab = await chrome.tabs.create({
      url: target.url.toString(),
      active: true,
    });
    if (Number.isInteger(tab?.windowId)) {
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    }
    return { ok: true, tabId: tab.id };
  }

  const auth = await ensureCleLogin(sender);
  const options = { url: target.url.toString(), active: true };
  const tab = auth.loginStarted && Number.isInteger(auth.tabId)
    ? await chrome.tabs.update(auth.tabId, options).catch(() => chrome.tabs.create(options))
    : await chrome.tabs.create(options);
  if (Number.isInteger(tab?.windowId)) {
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  }
  return { ok: true, tabId: tab.id };
}

async function deleteSavedAuth(removeMfa) {
  const record = await readAuthRecord();
  const credentials = record?.payload ? await decryptCredentials(record).catch(() => null) : null;
  if (removeMfa && credentials?.id && credentials?.password) {
    return saveCredentials({
      id: credentials.id,
      password: credentials.password,
      totpSecret: "",
      temporaryCancelCode: "",
      mfaConsent: false,
    }, { enabled: record.enabled, autoSubmit: record.autoSubmit, mfaEnabled: false });
  }
  if (!removeMfa && credentials?.totpSecret) {
    return saveCredentials({
      id: "",
      password: "",
      totpSecret: credentials.totpSecret,
      temporaryCancelCode: credentials.temporaryCancelCode || "",
      mfaConsent: credentials.mfaConsent,
    }, { enabled: false, autoSubmit: true, mfaEnabled: false });
  }
  if (record) await clearAuthRecord();
  return authSettings(null);
}

// The port belongs to one settings form. Only a tab marker may survive a worker
// restart, so the ordinary content script cannot retry with saved credentials.
let checkingCredentials = false;
const checkTabKey = id => "credential-check:" + id;

function inspectLoginPage(auth, mfa, koan) {
  if (location.origin === koan) return document.getElementById("portal-body") ? "portal" : null;
  if (location.origin !== mfa && !(location.origin === auth && location.pathname.startsWith("/idp/"))) return null;
  const text = document.body?.innerText || "";
  if (location.origin === auth &&
      /(?:ID|パスワード|ユーザー名|password|username)[」"']?.{0,40}(?:正しくありません|間違って|誤って|誤り|一致しません|違います|incorrect|invalid)|(?:invalid|incorrect)\s+(?:user(?:name)?|id|password)|認証エラー|(?:認証|ログイン)(?:に失敗しました|できません)|(?:authentication|login)\s+failed/i.test(text)) {
    return "rejected";
  }
  if (document.querySelector("#USER_PASSWORD")) {
    const user = document.getElementById("USER_ID");
    const pass = document.getElementById("USER_PASSWORD");
    const button = document.querySelector('input[name="cmdForm.Submit"]');
    if (!(user instanceof HTMLInputElement && pass instanceof HTMLInputElement)) return "CC-04-B";
    if (!(button instanceof HTMLInputElement)) return "CC-04-C";
    if (document.querySelectorAll("#USER_ID").length !== 1 ||
        document.querySelectorAll("#USER_PASSWORD").length !== 1 ||
        document.querySelectorAll('[name="cmdForm.Submit"]').length !== 1) return "CC-04-D4";
    const isSafeFormAction = (form) => {
      const raw = form.getAttribute?.("action");
      if (raw !== null && raw !== undefined) {
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith("#") || /^javascript:/i.test(trimmed)) return true;
      }
      try {
        return new URL(Reflect.get(HTMLFormElement.prototype, "action", form)).origin === auth;
      } catch {
        return false;
      }
    };
    try {
      for (const owner of new Set([user.form, pass.form, button.form])) {
        if (owner && !isSafeFormAction(owner)) return "CC-04-G";
      }
      if (button.hasAttribute("formaction") && new URL(button.formAction).origin !== auth) return "CC-04-G";
    } catch {
      return "CC-04-G";
    }
    if (!user.form || !pass.form) return "CC-04-D1";
    if (user.form !== pass.form) {
      // Osaka University IdP places USER_ID and USER_PASSWORD in separate forms
      // and submits via cmdForm with a detached button (LoginSubmit).
      const cmdForms = document.querySelectorAll('form#cmdForm, form[name="cmdForm"]');
      if (!button.form && cmdForms.length === 1 &&
          Reflect.get(HTMLFormElement.prototype, "method", cmdForms[0]) === "post" &&
          isSafeFormAction(cmdForms[0])) {
        return "login-detached";
      }
      return document.forms.length === 3 && !button.form ? "CC-04-D6" : "CC-04-D2";
    }
    if (!button.form) return "CC-04-D5";
    if (button.form !== user.form) return "CC-04-D3";
    if (document.forms.length > 1) {
      const candidates = document.querySelectorAll('form#cmdForm, form[name="cmdForm"]');
      if (candidates.length !== 1 || candidates[0] !== user.form) return "CC-04-D7";
    }
    return "login";
  }
  const otp = document.querySelector('#OTP_CODE, input[name="OTP_CODE"], #totp-verification-input, input[name="secondaryAuthToken"], input[autocomplete="one-time-code"]') ||
    [...document.querySelectorAll("input")].find(el =>
      el instanceof HTMLInputElement && !["hidden", "checkbox", "submit", "button"].includes(el.type) &&
      el.maxLength === 6 && el.getClientRects().length > 0);
  const hasOtpInput = otp instanceof HTMLInputElement && otp.type !== "hidden" && otp.getClientRects().length > 0;
  const hasMfaText = /認証コード|ワンタイムパスワード|OTP|MFA認証|二段階認証|多要素認証|Type the Code|パスキー|生体認証/i.test(text);
  if (hasMfaText && (hasOtpInput || location.origin === mfa || /二段階認証|多要素認証|MFA認証|ワンタイムパスワード|認証コード|Type the Code/i.test(text))) {
    return "mfa";
  }
  return null;
}

// Injected only into the dedicated IdP tab. No fallback click or second POST.
async function prepareCheck(auth, id, password, token, detached = false) {
  try {
    if (location.origin !== auth || !location.pathname.startsWith("/idp/")) return "CC-04-A";
    const user = document.getElementById("USER_ID");
    const pass = document.getElementById("USER_PASSWORD");
    const button = document.querySelector('input[name="cmdForm.Submit"]');
    // Recheck the binding in case the document changed after inspection.
    if (!(user instanceof HTMLInputElement && pass instanceof HTMLInputElement)) return "CC-04-B";
    if (!(button instanceof HTMLInputElement)) return "CC-04-C";

    const cmdForms = document.querySelectorAll('form#cmdForm, form[name="cmdForm"]');
    const form = detached ? (cmdForms.length === 1 ? cmdForms[0] : null) : button.form;
    if (!(form instanceof HTMLFormElement)) return "CC-04-D8";
    if (!detached && (user.form !== form || pass.form !== form)) return "CC-04-D8";
    if (detached && (!user.form || !pass.form || user.form === pass.form || button.form)) return "CC-04-D8";

    const validate = () => {
      const candidates = document.querySelectorAll('form#cmdForm, form[name="cmdForm"]');
      if (document.querySelectorAll("#USER_ID").length !== 1 ||
          document.querySelectorAll("#USER_PASSWORD").length !== 1 ||
          document.querySelectorAll('[name="cmdForm.Submit"]').length !== 1) return "CC-04-J";
      if (!detached && document.forms.length > 1 && (candidates.length !== 1 || candidates[0] !== form)) return "CC-04-J";
      if (detached && (candidates.length !== 1 || candidates[0] !== form)) return "CC-04-J";
      if (document.getElementById("USER_ID") !== user || document.getElementById("USER_PASSWORD") !== pass ||
          document.querySelector('input[name="cmdForm.Submit"]') !== button) return "CC-04-J";
      if (!detached && (user.form !== form || pass.form !== form || button.form !== form)) return "CC-04-J";
      if (detached && (!user.form || !pass.form || user.form === pass.form || button.form)) return "CC-04-J";
      // Named controls can shadow form.method and form.action. Read the browser's
      // reflected properties, and check the form itself as well as overrides.
      if (Reflect.get(HTMLFormElement.prototype, "method", form) !== "post" ||
          (button.hasAttribute("formmethod") && button.formMethod !== "post")) return "CC-04-F";
      try {
        const destination = new URL(Reflect.get(HTMLFormElement.prototype, "action", form));
        if (destination.origin !== auth ||
            (button.hasAttribute("formaction") && new URL(button.formAction).href !== destination.href)) return "CC-04-G";
      } catch {
        return "CC-04-G";
      }
      if (user.matches(":disabled") || pass.matches(":disabled")) return "CC-04-N";
      if (!detached && (!user.name || !pass.name)) return "CC-04-N";
      if (user.value && user.value !== id) return "CC-04-H";
      if (pass.value && pass.value !== password) return "CC-04-I";
      return null;
    };

    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    for (const [input, value] of [[user, id], [pass, password]]) {
      // An input handler or password manager can populate the other field.
      const failure = validate();
      if (failure) return failure;
      if (input.value) continue;
      if (input.readOnly) return "CC-04-N";
      if (valueSetter) valueSetter.call(input, value);
      else input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      if (input.value !== value) return "CC-04-J";
    }

    // Some forms enable the button only after processing both input events.
    // Wait without filling again. Never click a disabled button.
    const deadline = Date.now() + 2500;
    while (button.matches(":disabled") && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    const failure = validate();
    if (failure) return failure;
    if (user.value !== id || pass.value !== password) return "CC-04-J";
    if (button.matches(":disabled")) return "CC-04-E";
    if (detached) return true;
    // The official handler may submit asynchronously or unload this document
    // before executeScript resolves. Report only the attempt token, never fields.
    const report = event => {
      if (!event.isTrusted || !event.formData || user.value !== id || pass.value !== password) return;
      if (!user.name || !pass.name || event.formData.get(user.name) !== id ||
          event.formData.get(pass.name) !== password) return;
      chrome.runtime.sendMessage({ type: "credential-check-post", token }).catch(() => {});
    };
    // Constructing FormData in a cancelled submit also emits formdata. Prefer
    // the browser's POST navigation, which excludes that case and GET redirects.
    if (window.navigation && typeof NavigateEvent !== "undefined" && "formData" in NavigateEvent.prototype) {
      window.navigation.addEventListener("navigate", event => {
        if (!event.defaultPrevented && new URL(event.destination.url).origin === auth) report(event);
      }, { once: true });
    } else {
      // Without Navigation API require both an uncancelled submit and the
      // browser's subsequent formdata event. Never guess on submit() alone.
      let submission;
      form.addEventListener("submit", event => { submission = event; }, true);
      form.addEventListener("formdata", event => {
        if (submission?.isTrusted && !submission.defaultPrevented && submission.eventPhase === Event.NONE) {
          report(event);
        }
      });
    }
    return true;
  } catch {
    // Browsers differ in whether injected exceptions are returned to the worker.
    return "CC-04-K";
  }
}

// Shared page-world action. The caller selects the mode, never the page.
// A started action says nothing about which credentials were accepted.
async function submitIdp(auth, mode) {
  const stopped = { started: false, method: "no-target" };
  if (location.origin !== auth || !location.pathname.startsWith("/idp/")) return stopped;
  // The IdP enables LoginSubmit in its load handler. Revalidate the form after waiting.
  if (mode !== "available" && typeof globalThis.LoginSubmit === "function" && globalThis._submitCtrl === false) {
    const deadline = Date.now() + 5000;
    await new Promise(resolve => {
      let timer;
      const poll = () => {
        clearTimeout(timer);
        const remaining = deadline - Date.now();
        if (globalThis._submitCtrl !== false || remaining <= 0) {
          globalThis.removeEventListener?.("load", poll);
          resolve();
          return;
        }
        timer = setTimeout(poll, Math.min(50, remaining));
      };
      globalThis.addEventListener?.("load", poll, { once: true });
      poll();
    });
    if (globalThis._submitCtrl !== true) return { started: false, method: "submit-ctrl-not-ready" };
    if (location.origin !== auth || !location.pathname.startsWith("/idp/")) return stopped;
  }
  let savedForm;
  const button = document.querySelector('input[name="cmdForm.Submit"]');
  if (mode === "check") {
    const form = button?.form;
    const user = document.getElementById("USER_ID");
    const pass = document.getElementById("USER_PASSWORD");
    const candidates = document.querySelectorAll('form#cmdForm, form[name="cmdForm"]');
    if (document.querySelectorAll("#USER_ID").length !== 1 ||
        document.querySelectorAll("#USER_PASSWORD").length !== 1 ||
        document.querySelectorAll('[name="cmdForm.Submit"]').length !== 1 ||
        (document.forms.length > 1 && (candidates.length !== 1 || candidates[0] !== form))) return stopped;
    if (!(form instanceof HTMLFormElement) || button.matches(":disabled") || user?.form !== form || pass?.form !== form ||
        !user.value || !pass.value || user.matches(":disabled") || pass.matches(":disabled") ||
        Reflect.get(HTMLFormElement.prototype, "method", form) !== "post" ||
        (button.hasAttribute("formmethod") && button.formMethod !== "post")) return stopped;
    try {
      const destination = new URL(Reflect.get(HTMLFormElement.prototype, "action", form));
      if (destination.origin !== auth ||
          (button.hasAttribute("formaction") && new URL(button.formAction).href !== destination.href)) return stopped;
    } catch {
      return stopped;
    }
  } else if (mode === "detached" || mode === "available" || mode === "once") {
    const user = document.getElementById("USER_ID");
    const pass = document.getElementById("USER_PASSWORD");
    const forms = document.querySelectorAll('form#cmdForm, form[name="cmdForm"]');
    if (!user?.form || !pass?.form || user.form === pass.form ||
        user.matches(":disabled") || pass.matches(":disabled") || user.readOnly || pass.readOnly ||
        !button || button.form || button.matches(":disabled") ||
        document.querySelectorAll("#USER_ID").length !== 1 || document.querySelectorAll("#USER_PASSWORD").length !== 1 ||
        document.querySelectorAll('[name="cmdForm.Submit"]').length !== 1 ||
        forms.length !== 1 ||
        Reflect.get(HTMLFormElement.prototype, "method", forms[0]) !== "post") return stopped;
    try {
      const destination = new URL(Reflect.get(HTMLFormElement.prototype, "action", forms[0]));
      if (destination.origin !== auth ||
          (button.hasAttribute("formaction") && new URL(button.formAction).href !== destination.href)) return stopped;
    } catch {
      return stopped;
    }
    if (mode === "available") return { available: typeof globalThis.LoginSubmit === "function" || button instanceof HTMLInputElement };
    if (!user.value || !pass.value) return stopped;
  } else if (mode === "saved") {
    // Never send saved credentials when the page posts them somewhere unexpected.
    const form = document.forms?.namedItem?.("cmdForm") || button?.form;
    if (!(form instanceof HTMLFormElement) || (button?.form && button.form !== form)) return stopped;
    try {
      if ((button?.hasAttribute("formmethod") && button.formMethod !== "post") ||
          Reflect.get(HTMLFormElement.prototype, "method", form) !== "post" ||
          new URL(Reflect.get(HTMLFormElement.prototype, "action", form)).origin !== auth ||
          (button?.hasAttribute("formaction") && new URL(button.formAction).origin !== auth)) return stopped;
    } catch {
      return stopped;
    }
    savedForm = form;
  } else return stopped;

  if (typeof globalThis.LoginSubmit === "function") {
    const before = globalThis._submitCtrl;
    if (before === false) return { started: false, method: "submit-ctrl-not-ready" };
    const noop = { started: false, method: "LoginSubmit-noop" };
    try {
      globalThis.LoginSubmit("ログイン");
    } catch {
      return noop;
    }
    if (before === true && globalThis._submitCtrl !== false) return noop;
    return { started: true, method: "LoginSubmit" };
  }
  if (mode !== "once" && button instanceof HTMLInputElement) {
    button.click();
    return { started: true, method: "button-click" };
  }
  // Only the existing saved-credential flow permits a form fallback.
  if (savedForm) {
    if (typeof savedForm.requestSubmit === "function") savedForm.requestSubmit();
    else HTMLFormElement.prototype.submit.call(savedForm);
    return { started: true, method: "form-submit" };
  }
  return stopped;
}

const checkFailure = (code, phase = "unknown") => ({ phase, code });

async function checkCredentials(port, values, cancelled, stopRequested = () => false) {
  await requireAuthenticationInfoPermission();
  if (cancelled()) return "cancelled";
  if (values.savedGeneration) {
    const record = await readAuthRecord();
    if (values.onboarding || values.id || !record?.payload || values.savedGeneration !== await authGeneration(record)) return checkFailure("CC-01");
    const { id } = await decryptCredentials(record);
    if (!id || cancelled()) return "cancelled";
    values = { ...values, id };
  }
  const originTabId = port?.sender?.tab?.id;
  const token = crypto.randomUUID();
  const { id: tabId } = await chrome.tabs.create({ active: false, url: "about:blank" });
  if (!Number.isInteger(tabId)) return checkFailure("CC-01");
  const key = checkTabKey(tabId);
  let started = false;
  let submitted = false;
  let waiting = false;
  let activatedTab = false;
  let submissionDeadline = 0;
  let manualCode = "";
  const activateCheckTab = async () => {
    if (activatedTab) return;
    activatedTab = true;
    await chrome.tabs.update(tabId, { active: true }).catch(() => {});
  };
  const observe = (message, sender) => {
    if (started && message?.type === "credential-check-post" && message.token === token &&
        sender.id === chrome.runtime.id && sender.tab?.id === tabId && sender.frameId === 0 && isIdpSender(sender)) {
      submitted = true;
    }
  };
  // Retain updates delivered during navigation or an in-flight inspection.
  let changed = false, wake;
  const onUpdated = (id, change) => {
    if (id !== tabId || (change.status !== "complete" && !change.url)) return;
    changed = true;
    wake?.();
  };
  chrome.tabs.onUpdated?.addListener(onUpdated);
  chrome.runtime.onMessage.addListener(observe);
  try {
    await chrome.storage.session.set({ [key]: true });
    if (cancelled()) return "cancelled";
    await chrome.tabs.update(tabId, { url: KOAN_PORTAL_URL });
    let deadline = Date.now() + 25000;
    let inspectionErrors = 0;
    let renderDeadline = 0;
    while (!cancelled() && Date.now() < deadline) {
      if (!changed) await new Promise(resolve => {
        const timer = setTimeout(resolve, 500);
        wake = () => { clearTimeout(timer); resolve(); };
      });
      wake = undefined;
      changed = false;
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab || cancelled()) return "cancelled";
      if (manualCode && stopRequested()) return "stopped";
      if (started && !submitted) {
        if (Date.now() >= submissionDeadline) return checkFailure("CC-06");
        continue;
      }
      if (tab.status !== "complete" || tab.pendingUrl || tab.url === "about:blank") continue;
      if (/^(chrome-error:|about:neterror)/.test(tab.url)) return "network";
      if (!tab.url || ![KOAN_ORIGIN, AUTH_ORIGIN, MFA_ORIGIN].includes(new URL(tab.url).origin)) {
        return checkFailure("CC-02");
      }
      const target = { tabId };
      // Once handed over, leave the university login and MFA pages entirely
      // to the user. Only inspect the return to KOAN, never re-enter a form.
      if (manualCode && new URL(tab.url).origin !== KOAN_ORIGIN) continue;
      // A read may race a redirect. Only repeat the read, never the action.
      let inspectErr = "";
      const [page] = await chrome.scripting.executeScript({
        target, func: inspectLoginPage, args: [AUTH_ORIGIN, MFA_ORIGIN, KOAN_ORIGIN],
      }).catch((error) => {
        inspectErr = error instanceof Error ? error.message : String(error || "");
        return [];
      });
      if (cancelled()) return "cancelled";
      if (!page || page.error) {
        const detail = inspectErr || String(page?.error?.message || page?.error || "no-result");
        if (/Cannot access contents of url|Missing host permission/i.test(detail)) {
          return "permission";
        }
        if (/Frame with ID .* was removed|The frame was removed|No frame with id|back\/forward cache/i.test(detail)) {
          continue;
        }
        if (++inspectionErrors >= 3) return checkFailure("CC-03");
        continue;
      }
      inspectionErrors = 0;
      if (page.result === "portal") {
        if (manualCode) return "manualReturn";
        return submitted ? "complete" : "sso";
      }
      if (manualCode) continue;
      if (!started && isIdpSender({ url: tab.url }) && typeof page.result === "string" &&
          /^CC-04-(B|C|D[1-7]|G)$/.test(page.result)) {
        if (page.result === "CC-04-G") return checkFailure(page.result);
        if (!renderDeadline) renderDeadline = Math.min(deadline, Date.now() + 3000);
        if (Date.now() < renderDeadline) continue;
        if (!page.result.startsWith("CC-04-D")) return checkFailure(page.result);
        manualCode = page.result;
        deadline = Date.now() + 120000;
        await activateCheckTab();
        port.postMessage({ phase: "manual", code: manualCode });
        continue;
      }
      if (page.result === "rejected") return submitted && !waiting ? "rejected" : checkFailure("CC-07");
      if ((page.result === "login" || page.result === "login-detached") && !started && isIdpSender({ url: tab.url })) {
        const detached = page.result === "login-detached";
        await requireAuthenticationInfoPermission();
        if (cancelled()) return "cancelled";
        let prepared;
        try {
          [prepared] = await chrome.scripting.executeScript({
            target, func: prepareCheck, args: [AUTH_ORIGIN, values.id, values.password, token, detached],
          });
        } catch {
          return checkFailure("CC-04-M");
        }
        if (prepared?.error) return checkFailure("CC-04-K");
        const code = prepared?.result;
        if (code !== true) {
          if (typeof code !== "string" || !/^CC-04-([A-N]|D8)$/.test(code)) return checkFailure("CC-04-L");
          if (["CC-04-B", "CC-04-C"].includes(code)) {
            if (!renderDeadline) renderDeadline = Math.min(deadline, Date.now() + 3000);
            if (Date.now() < renderDeadline) continue;
          }
          return checkFailure(code);
        }
        if (cancelled()) return "cancelled";
        started = true;
        deadline = Date.now() + 25000;
        submissionDeadline = Date.now() + 5000;
        // Pin the action to the prepared document where supported.
        const actionTarget = prepared.documentId && !IS_FIREFOX_CONSENT_ENV
          ? { tabId, documentIds: [prepared.documentId] } : target;
        const [action] = await chrome.scripting.executeScript({
          target: actionTarget, world: "MAIN", func: submitIdp, args: [AUTH_ORIGIN, detached ? "detached" : "check"],
        }).catch(() => []);
        if (action?.result?.started === false) return checkFailure("CC-05");
        // Detached forms submit via LoginSubmit -> cmdForm.submit(), which does not
        // fire DOM submit/formdata events in all browsers.
        if (detached) submitted = true;
      }
      if (page.result === "mfa" && !waiting) {
        if (!submitted) return checkFailure("CC-07");
        waiting = true;
        deadline = Date.now() + 120000;
        await activateCheckTab();
        port.postMessage("mfa");
      }
    }
    if (cancelled()) return "cancelled";
    if (manualCode) return checkFailure(manualCode, "timeout");
    return checkFailure(waiting ? "CC-10" : submitted ? "CC-09" : "CC-08", "timeout");
  } finally {
    chrome.tabs.onUpdated?.removeListener(onUpdated);
    chrome.runtime.onMessage.removeListener(observe);
    const removed = await chrome.tabs.remove(tabId).then(() => true, () => false);
    if (activatedTab && Number.isInteger(originTabId)) {
      await chrome.tabs.update(originTabId, { active: true }).catch(() => {});
    }
    if (manualCode && stopRequested() && !removed) throw new Error("確認タブを閉じられませんでした。");
    if (removed || !await tabExists(tabId)) await chrome.storage.session.remove(key).catch(() => {});
  }
}

chrome.runtime.onConnect?.addListener(port => {
  if (port.name !== "credential-check") return;
  if (!isExtensionPageSender(port.sender)) return port.disconnect();
  let closed = false;
  port.onDisconnect.addListener(() => { closed = true; });
  const start = async values => {
    port.onMessage.removeListener(start);
    if (checkingCredentials || koanLoginTask || cleLoginTask) return port.postMessage("busy");
    if (typeof values?.id !== "string" || (!values.id.trim() && !values.savedGeneration) ||
        typeof values.password !== "string" || !values.password) return port.postMessage(checkFailure("CC-01"));
    checkingCredentials = true;
    let stop = false;
    const stopManual = message => { if (message === "stop-manual") stop = true; };
    port.onMessage.addListener(stopManual);
    let result;
    try {
      result = await checkCredentials(port, values, () => closed, () => stop);
    } catch (error) {
      result = error?.permissionRequired ? "permission" : checkFailure("CC-01");
    } finally {
      port.onMessage.removeListener(stopManual);
      checkingCredentials = false;
    }
    if (!closed) port.postMessage(result);
  };
  port.onMessage.addListener(start);
});

async function authResponse(message, sender) {
  if (!["auth-mfa-pending-save", "auth-mfa-confirm-save", "auth-import-transfer", "auth-save", "auth-delete", "auth-delete-mfa"].includes(message.type)) {
    return handleAuthResponse(message, sender);
  }
  const task = authUpdateTask.then(() => handleAuthResponse(message, sender));
  authUpdateTask = task.catch(() => {});
  return task;
}

async function handleAuthResponse(message, sender) {
  if (EXTENSION_ONLY_AUTH_TYPES.has(message.type)) {
    requireExtensionPageSender(sender);
  }

  if (["auth-credentials", "auth-submit-idp", "auth-totp", "auth-auto-login-state", "auth-report-failure"].includes(message.type) &&
      Number.isInteger(sender.tab?.id) && chrome.storage?.session) {
    const key = checkTabKey(sender.tab.id);
    if ((await chrome.storage.session.get(key))[key]) return { ok: true };
  }

  if (message.type === "auth-release-grade-tabs") {
    await releaseGradeTabs(sender.tab?.id);
    return { ok: true };
  }

  if (message.type === "auth-check-login") {
    const [koanProbe, cleSession] = await Promise.all([
      message.koan === false ? null : probeKoanLogin(),
      message.cle === false ? null : checkCleSession(),
    ]);
    const koanTab = koanProbe?.ok && message.requireKoanTab === true
      ? await (koanLoginTask ? ensureKoanTab(sender) : finishKoanLogin(sender, true))
      : null;
    return {
      ok: true,
      koanLoggedIn: koanProbe?.ok === true,
      cleLoggedIn: cleSession?.loggedIn === true,
      ...(koanProbe?.ok && message.includePortalHtml !== false
        ? { portalHtml: koanProbe.text, portalUrl: koanProbe.url } : {}),
      ...(cleSession?.tabId ? { cleTabId: cleSession.tabId } : {}),
      ...(koanTab ? { koanTabId: koanTab.id } : {}),
    };
  }

  if (message.type === "auth-claim-startup-refresh") {
    const claim = startupRefreshClaimTask.then(async () => {
      if (!chrome.storage?.session) return true;
      const stored = await chrome.storage.session.get(STARTUP_REFRESH_CLAIMED_KEY);
      if (stored[STARTUP_REFRESH_CLAIMED_KEY]) return false;
      await chrome.storage.session.set({ [STARTUP_REFRESH_CLAIMED_KEY]: true });
      return true;
    });
    startupRefreshClaimTask = claim.then(() => undefined, () => undefined);
    return { ok: true, shouldRefresh: await claim };
  }

  if (message.type === "auth-claim-dashboard-refresh" || message.type === "auth-clear-dashboard-refresh") {
    // Older extension pages still send these messages.
    if (message.type === "auth-clear-dashboard-refresh") {
      await chrome.storage?.session?.remove(DASHBOARD_REFRESH_ATTEMPT_KEY);
      return { ok: true };
    }
    return { ok: true, allowed: true, retryAfterMs: 0 };
  }

  const record = ["auth-mfa-reconnect", "auth-mfa-totp", "auth-totp-check", "auth-totp-unused", "auth-report-failure",
    "auth-mfa-pending-save", "auth-auto-login-state", "auth-credentials", "auth-submit-idp", "auth-submit-cle"].includes(message.type)
    ? await readAuthRecord() : null;
  if (message.type === "auth-mfa-reconnect") return reconnectAfterMfa(record, sender);

  if (["auth-mfa-totp", "auth-totp-check", "auth-totp-unused"].includes(message.type)) {
    await requireAuthenticationInfoPermission();
    if (message.type === "auth-mfa-totp" && !message.transactionId) throw responsePolicy.failure("submission");
    const scope = await totpScope(message, sender, record);
    if (message.type === "auth-mfa-totp") return issueTotp(scope, message, sender);
    const operation = message.type === "auth-totp-check" ? requestState.checkTotp : requestState.unusedTotp;
    return { ok: true, attemptId: message.attemptId, ...await operation(scope.generation, sender.tab?.id, totpDocument(message, sender),
      message.attemptId, scope.registration, scope.sourceGeneration) };
  }
  if (message.type === "auth-report-failure") {
    if (!isIdpSender(sender) && !isMfaSender(sender) && !isCleLoginSender(sender)) throw responsePolicy.failure("permission", 403);
    if (!Number.isInteger(sender.tab?.id)) throw responsePolicy.failure("structure");
    if (["credentials", "maintenance", "permission"].includes(message.kind)) {
      loginFailureHandlers.get(sender.tab.id)?.(responsePolicy.failure(message.kind));
    }
    if (message.kind === "credentials" && record?.enabled) {
      await requestState.reject(await authGeneration(record), sender.tab.id, crypto.randomUUID());
    }
    return { ok: true };
  }
  if (message.type === "auth-check-transfer" || message.type === "auth-import-transfer") {
    await requireAuthenticationInfoPermission();
    const current = await readAuthRecord();
    if (!current?.payload) throw new Error("先にログイン情報を保存してください。");
    const credentials = await decryptCredentials(current);
    if (!credentials.password || !credentials.id || credentials.id !== message.account) {
      throw new Error("保存した個人IDと一致しません。ぽけはんのアカウントを確認してください。");
    }
    const replacing = Boolean(credentials.totpSecret);
    if (message.type === "auth-check-transfer" && replacing && message.replace === true) {
      return { ok: true, matches: true, replaceGeneration: await authGeneration(current) };
    }
    if (replacing ? message.replaceGeneration !== await authGeneration(current) : message.replaceGeneration !== undefined) {
      throw new Error("保存情報が変更されました。再確認してください。");
    }
    if (message.type === "auth-check-transfer") return { ok: true, matches: true };
    if (message.consent !== true || typeof message.secret !== "string" || !/^[A-Z2-7]{16,512}$/.test(message.secret)) {
      throw new Error("登録内容を確認できません。もう一度読み取ってください。");
    }
    decodeBase32(message.secret);
    if (credentials.totpSecret === message.secret && credentials.mfaConsent && current.mfaEnabled) {
      return { ok: true, ...authSettings(current, await authSummary(current)) };
    }
    const next = await saveCredentials({
      ...credentials, totpSecret: message.secret, mfaConsent: true,
      temporaryCancelCode: credentials.totpSecret === message.secret ? credentials.temporaryCancelCode : "",
    }, { enabled: current.enabled, autoSubmit: true, mfaEnabled: true });
    return { ok: true, ...next };
  }
  if (message.type === "auth-settings" && message.edit === true) {
    const record = await readAuthRecord();
    if (!record?.payload) throw new Error("保存情報が変更されました。再確認してください。");
    return { ok: true, ...authSettings(record, await authSummary(record)), editGeneration: await authGeneration(record) };
  }
  if (message.type === "auth-settings") return { ok: true, ...await readAuthSettings() };

  if (message.type === "auth-mfa-pending-save") {
    if (!isMfaRegistrationSender(sender) || !Number.isInteger(sender.tab?.id)) {
      throw new Error("MFA登録画面以外からは登録情報を仮保存できません。");
    }
    await requireAuthenticationInfoPermission();
    const { secret, temporaryCancelCode } = message;
    if (!secret || !temporaryCancelCode) {
      throw new Error("シークレットまたは一時解除コードが指定されていません。");
    }
    decodeBase32(secret); // Validate base32 secret
    totpDocument(message, sender);
    if (await readPendingMfa()) throw responsePolicy.failure("submission");
    const transactionId = crypto.randomUUID();
    await requestState.prepareTotp(`registration:${transactionId}`, await authGeneration(record));
    await savePendingMfa({
      secret,
      temporaryCancelCode,
      tabId: sender.tab.id,
      transactionId,
      createdAt: Date.now(),
    });
    return { ...await issueTotp({ secret, generation: `registration:${transactionId}`, registration: true,
      sourceGeneration: await authGeneration(record) }, message, sender), transactionId };
  }

  if (message.type === "auth-mfa-click-proceed") {
    if (!isMfaRegistrationSender(sender)) {
      throw new Error("MFA情報画面以外では遷移操作を実行しません。");
    }
    await requireAuthenticationInfoPermission();
    if (!sender.tab?.id) throw new Error("MFA情報画面のタブを特定できませんでした。");
    const [execution] = await chrome.scripting.executeScript({
      target: { tabId: sender.tab.id },
      world: "MAIN",
      func: (forceFallback) => {
        const viewIdInput = document.querySelector('input[name="viewId"]');
        const isDisplayPage = viewIdInput?.value === "MfaInfoDisplay.jsp" ||
          document.body.innerText.includes("MFA情報表示");
        if (!isDisplayPage) {
          return { started: false, method: "not-display-page" };
        }

        if (!forceFallback && typeof globalThis.execSrvStatus === "function") {
          globalThis.execSrvStatus("register");
          return { started: true, method: "execSrvStatus" };
        }

        const button = [...document.querySelectorAll('input[type="button"], input[type="submit"], button')].find((candidate) =>
          (candidate.value || "").includes("MFA登録に進む") ||
          (candidate.textContent || "").includes("MFA登録に進む")
        );
        if (button instanceof HTMLElement) {
          button.click();
          return { started: true, method: "button-click-main" };
        }

        const form = document.forms.namedItem("cmdForm") || document.querySelector("form");
        const methodName = document.querySelector('input[name="methodName"]');
        if (form instanceof HTMLFormElement && methodName instanceof HTMLInputElement) {
          methodName.value = "register";
          HTMLFormElement.prototype.submit.call(form);
          return { started: true, method: "form-submit-fallback" };
        }

        return { started: false, method: "no-target" };
      },
      args: [message.forceFallback === true],
    });
    return { ok: true, ...(execution?.result || { started: false }) };
  }

  if (message.type === "auth-mfa-confirm-save") {
    if (!isMfaRegistrationSender(sender) || !Number.isInteger(sender.tab?.id)) {
      throw new Error("MFA登録画面以外からは登録を確定できません。");
    }
    await requireAuthenticationInfoPermission();
    const savedPendingMfa = await readPendingMfa();
    if (!savedPendingMfa) {
      return { ok: false, error: "仮保存されたMFA情報がありません。" };
    }
    if (
      savedPendingMfa.tabId !== sender.tab.id ||
      !message.transactionId ||
      message.transactionId !== savedPendingMfa.transactionId
    ) {
      throw new Error("MFA登録を開始したタブと確認要求が一致しません。");
    }
    const [execution] = await chrome.scripting.executeScript({
      target: { tabId: sender.tab.id },
      func: () => {
        const text = document.body?.innerText || "";
        return text.includes("MFA登録\t：\t登録済") ||
          text.includes("MFA登録 ： 登録済");
      },
    });
    if (execution?.result !== true) {
      throw new Error("MFA登録の完了画面を確認できませんでした。");
    }
    const { secret, temporaryCancelCode } = await decryptPendingMfa(savedPendingMfa);
    const current = await readAuthRecord();
    const previous = current?.payload ? await decryptCredentials(current) : {};
    const hasSavedCredentials = Boolean(previous.id && previous.password);
    await saveCredentials({
      id: previous.id || "",
      password: previous.password || "",
      totpSecret: secret,
      temporaryCancelCode,
      mfaConsent: true,
    }, {
      enabled: hasSavedCredentials ? Boolean(current?.enabled) : true,
      autoSubmit: true,
      mfaEnabled: true,
    }, false, async updated => requestState.inheritTotp(`registration:${savedPendingMfa.transactionId}`, await authGeneration(updated), await authGeneration(current)));
    await clearPendingMfa();
    await writeMfaAutoFlow(sender.tab.id, {
      status: "saved",
      completedAt: Date.now(),
    });
    return { ok: true };
  }

  if (message.type === "auth-get-secrets") {
    const record = await readAuthRecord();
    if (!record?.payload) {
      return { ok: true, configured: false };
    }
    try {
      const credentials = await decryptCredentials(record);
      return {
        ok: true,
        configured: Boolean(credentials.totpSecret),
        totpSecret: credentials.totpSecret || "",
        temporaryCancelCode: credentials.temporaryCancelCode || "",
      };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  if (message.type === "auth-mfa-register-auto-tab") {
    const requestedTabId = Number.isInteger(message.tabId) ? message.tabId : null;
    if (requestedTabId) {
      requireExtensionPageSender(sender);
    } else if (!isMfaRegistrationSender(sender)) {
      throw new Error("MFA登録画面以外からは自動取得タブを登録できません。");
    }
    await requireAuthenticationInfoPermission();
    const tabId = requestedTabId || sender.tab?.id;
    if (tabId) {
      await setAutoCollectTabId(tabId, true);
      await beginMfaAutoFlow(tabId);
    }
    return { ok: true, isAutoCollect: Boolean(tabId) };
  }

  if (message.type === "auth-mfa-cancel-auto-tab") {
    if (!Number.isInteger(message.tabId)) {
      throw new Error("MFA登録タブを特定できませんでした。");
    }
    return cancelMfaAutoTab(message.tabId);
  }

  if (message.type === "auth-mfa-check-auto-tab") {
    if (!isMfaRegistrationSender(sender)) {
      throw new Error("MFA登録画面以外からは自動取得状態を確認できません。");
    }
    await requireAuthenticationInfoPermission();
    const isAuto = Boolean(sender.tab && await isAutoCollectTabId(sender.tab.id));
    return { ok: true, isAutoCollect: isAuto };
  }

  if (message.type === "auth-focus-pending-mfa") {
    return { ok: true, ...await focusPendingMfaTab() };
  }

  if (message.type === "auth-mfa-registration-result") {
    const tabId = Number(message.tabId);
    if (!Number.isInteger(tabId)) {
      throw new Error("MFA登録タブを特定できませんでした。");
    }
    const flow = await consumeMfaAutoFlow(tabId);
    return {
      ok: true,
      status: flow?.status || "cancelled",
      error: flow?.error || "",
    };
  }

  if (message.type === "auth-close-tab") {
    if (isMfaRegistrationSender(sender) &&
        sender.tab?.id &&
        await isAutoCollectTabId(sender.tab.id)) {
      await removeAutoCollectTabId(sender.tab.id);
      await chrome.tabs.remove(sender.tab.id);
      return { ok: true };
    }
    return { ok: false, error: "タブが特定できませんでした。" };
  }

  if (message.type === "auth-delete" || message.type === "auth-delete-mfa") {
    return { ok: true, ...await deleteSavedAuth(message.type === "auth-delete-mfa") };
  }

  if (message.type === "auth-save") {
    const values = message.values || {};
    const record = await readAuthRecord();
    const createOnly = values.createOnly === true;
    if (createOnly && record?.configured) throw new Error(existingAuthMessage);
    const editing = values.editGeneration !== undefined;
    if (editing && (!record?.payload || !values.password || values.mfaOnly || values.totpSecret ||
        values.editGeneration !== await authGeneration(record))) {
      throw new Error("保存情報が変更されました。再確認してください。");
    }
    const mfaOnly = values.mfaOnly === true;
    if (mfaOnly && (!record?.payload || values.id || values.password)) throw new Error("ログイン情報を確認してください。");
    if (!values.enabled && !mfaOnly && !editing) {
      if (!record?.payload) return { ok: true, ...authSettings(null) };
      const summary = await authSummary(record);
      const { configured, idHint, ...savedFields } = record;
      const next = { ...savedFields, ...summary, enabled: false, autoSubmit: true };
      await writeAuthRecord(next);
      return { ok: true, ...authSettings(next, summary) };
    }
    // permissionなしでも無効化できるよう、新規有効化またはsecret更新時だけ許可を要求する。
    const enablingAutoLogin = !mfaOnly && record?.enabled !== true;
    const updatingSecrets = Boolean(values.id || values.password || values.totpSecret);
    const enablingMfa = values.mfaEnabled === true && record?.mfaEnabled !== true;
    if (enablingAutoLogin || updatingSecrets || enablingMfa) {
      await requireAuthenticationInfoPermission();
    }
    if (!values.id || !values.password) {
      if (!record?.payload) throw new Error("ID とパスワードを入力してください。");
    }
    const previous = record?.payload ? await decryptCredentials(record) : {};
    // Legacy records may predate the configured summary.
    if (createOnly && previous.id && previous.password) throw new Error(existingAuthMessage);
    const nextId = values.id || previous.id || "";
    const nextPassword = values.password || previous.password || "";
    if (!nextId || !nextPassword) {
      throw new Error("ID とパスワードを入力してください。");
    }
    const totpSecret = normalizeTotpSecret(values.totpSecret) || previous.totpSecret || "";
    const mfaConsent = Boolean(totpSecret && (values.mfaConsent || previous.mfaConsent));
    if (values.mfaEnabled && !mfaConsent) {
      throw new Error("MFA 自動化のリスクを確認し、同意してください。");
    }
    if (values.mfaEnabled && !totpSecret) {
      throw new Error("TOTP シークレットを入力してください。");
    }
    if (totpSecret) decodeBase32(totpSecret);
    const settings = await saveCredentials({
      id: nextId,
      password: nextPassword,
      totpSecret,
      temporaryCancelCode: previous.temporaryCancelCode || "",
      mfaConsent,
    }, {
      enabled: mfaOnly || editing ? record.enabled : true,
      autoSubmit: true,
      mfaEnabled: editing ? record.mfaEnabled : Boolean((values.mfaEnabled ?? (createOnly && record?.mfaEnabled)) && totpSecret && mfaConsent),
    }, createOnly && !record);
    return { ok: true, ...settings };
  }

  if (message.type === "auth-ensure-koan") {
    const result = await ensureKoanLogin(sender, Boolean(message.requireTab));
    if (message.includePortalHtml !== false) return result;
    const { portalHtml, ...settings } = result;
    return settings;
  }

  if (message.type === "auth-ensure-cle") {
    return ensureCleLogin(sender);
  }

  if (message.type === "auth-refresh-cle") {
    return ensureCleLogin(sender, true);
  }

  if (message.type === "auth-open-url") {
    return openAuthenticatedUrl(message.url, sender);
  }

  if (message.type === "auth-auto-login-state") {
    if (!isIdpSender(sender) && !isCleLoginSender(sender)) {
      throw new Error("認証画面以外には自動ログイン状態を渡しません。");
    }
    await requireAuthenticationInfoPermission();
    await requestState.check("koan");
    await requestState.check("cle");
    if (record?.enabled) await checkAuthenticationOutcome(record);
    const settings = authSettings(record, await authSummary(record));
    return {
      ok: true,
      enabled: Boolean(settings.enabled && settings.configured),
      autoSubmit: settings.autoSubmit,
    };
  }

  if (message.type === "auth-credentials") {
    if (!isIdpSender(sender) && !isCleLoginSender(sender)) {
      throw new Error("認証画面以外には認証情報を渡しません。");
    }
    await requireAuthenticationInfoPermission();
    await requestState.check("koan");
    await requestState.check("cle");
    if (!record?.enabled) return { ok: true };
    // Leave a manual sign-in form alone while a previous submission is unresolved.
    await checkAuthenticationOutcome(record);
    const credentials = await decryptCredentials(record);
    if (!credentials.id || !credentials.password) {
      throw new Error("保存済みのIDまたはパスワードが不完全です。");
    }
    return { ok: true, credentials: { id: credentials.id, password: credentials.password }, autoSubmit: true };
  }

  if (message.type === "auth-submit-idp" || message.type === "auth-submit-cle") {
    const cle = message.type === "auth-submit-cle";
    if (!(cle ? isCleLoginSender(sender) : isIdpSender(sender))) throw responsePolicy.failure("permission", 403);
    await requireAuthenticationInfoPermission();
    if (!record?.enabled) return { ok: true, started: false };
    if (!sender.tab?.id) throw new Error("認証基盤のタブを特定できませんでした。");
    const token = await reserveAuthentication(record, sender, "password");
    const [execution] = await chrome.scripting.executeScript({
      target: { tabId: sender.tab.id },
      world: "MAIN",
      func: cle ? (origin) => {
        if (location.origin !== origin) return { started: false, method: "wrong-origin" };
        const submit = document.getElementById("entry-login") || document.querySelector('button[name="login"], input[name="login"]');
        if (!(submit instanceof HTMLElement)) return { started: false, method: "no-target" };
        const form = submit.form;
        if (!(form instanceof HTMLFormElement)) return { started: false, method: "no-target" };
        try {
          if ((submit.hasAttribute("formmethod") && submit.formMethod !== "post") ||
              Reflect.get(HTMLFormElement.prototype, "method", form) !== "post" ||
              new URL(Reflect.get(HTMLFormElement.prototype, "action", form)).origin !== origin ||
              (submit.hasAttribute("formaction") && new URL(submit.formAction).origin !== origin)) {
            return { started: false, method: "wrong-destination" };
          }
        } catch {
          return { started: false, method: "wrong-destination" };
        }
        submit.click();
        return { started: true, method: "button-click" };
      } : submitIdp,
      args: cle ? [CLE_ORIGIN] : [AUTH_ORIGIN, "saved"],
    });
    // Only an explicit pre-submission result may release the durable reservation.
    if (execution?.result?.started === false) await requestState.release(token);
    if (!execution?.result) throw responsePolicy.failure("submission");
    return { ok: true, ...execution.result };
  }

  if (message.type === "auth-totp") {
    if (!isMfaSender(sender) && !isIdpSender(sender)) {
      throw new Error("MFA認証画面以外には認証コードを渡しません。");
    }
    await requireAuthenticationInfoPermission();
    const record = await readAuthRecord();
    if (!record?.enabled) return { ok: true };
    if (!record.mfaEnabled) {
      if (sender.tab?.id) {
        await chrome.tabs.update(sender.tab.id, { active: true }).catch(() => {});
        if (Number.isInteger(sender.tab.windowId)) {
          await chrome.windows.update(sender.tab.windowId, { focused: true }).catch(() => {});
        }
      }
      return { ok: true, mfaRequired: true };
    }
    const credentials = await decryptCredentials(record);
    if (!credentials.mfaConsent || !credentials.totpSecret) return { ok: true };
    return issueTotp({ secret: credentials.totpSecret, generation: await authGeneration(record), registration: false }, message, sender);
  }
}

// Both transports run the same self-contained workers in the tab or background.
async function fetchCleHeads(targetUrls) {
  const heads = [];
  let index = 0, halted = false;
  const worker = async () => {
    while (index < targetUrls.length && !halted) {
      const url = targetUrls[index++];
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      try {
        const options = {
          method: "GET",
          credentials: "include",
          redirect: "follow",
          signal: controller.signal,
        };
        let response = await fetch(url, { ...options, headers: { Range: "bytes=0-0" } });
        if (response.status === 416 && !response.headers?.get("retry-after")) {
          await response.body?.cancel().catch(() => {});
          if (halted) return;
          response = await fetch(url, options);
        }
        const contentDisposition = response.headers.get("content-disposition") || "";
        const contentType = response.headers.get("content-type") || "";
        const retryAfter = response.headers.get("retry-after") || "";
        if ([429, 503].includes(response.status) || retryAfter) halted = true;
        heads.push({
          url,
          ok: response.ok,
          contentDisposition,
          contentType,
          status: response.status,
          retryAfter,
        });
        if (response.body) {
          try {
            await response.body.getReader().cancel();
          } catch {}
        }
      } catch {
        if (!heads.some((h) => h.url === url)) {
          heads.push({ url, ok: false, contentDisposition: "", contentType: "" });
        }
      } finally {
        clearTimeout(timeout);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, targetUrls.length) }, worker));
  return heads;
}

// Each request owns its deadline, abort signal and byte budget.
async function fetchTabResponse(request, label, maxResponseTextLength, deadline) {
  // Navigation may commit between tab selection and script execution.
  if (label === "KOAN" && typeof location !== "undefined" && location.origin !== new URL(request.url).origin) {
    return { ok: false, status: 401, url: location.origin };
  }
  // Frozen tabs may execute only after the caller has already given up.
  if (Date.now() >= deadline) throw new Error(`${label}の取得開始期限を過ぎました。`);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.min(15000, deadline - Date.now()));
  try {
    const response = await fetch(request.url, {
      credentials: "include",
      redirect: "follow",
      ...request.options,
      signal: controller.signal,
    });

    if (!response || typeof response.headers?.get !== "function" || typeof response.status !== "number") return null;
    const retryAfter = response.headers.get("retry-after") || "";
    const waitUntil = /^\d+$/.test(retryAfter.trim()) ? Date.now() + Number(retryAfter) * 1000 : Date.parse(retryAfter);
    if (!response.ok || waitUntil > Date.now()) {
      controller.abort();
      return { ok: response.ok, status: response.status, retryAfter, text: "", url: response.url };
    }

    const declaredLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > maxResponseTextLength) {
      controller.abort();
      throw new Error(`${label}の応答が大きすぎるため、取得を中止しました。`);
    }

    const chunks = [];
    if (response.body) {
      const reader = response.body.getReader?.();
      if (!reader) {
        controller.abort();
        throw new Error(`${label}の応答ストリームを利用できません。`);
      }
      const decoder = new TextDecoder();
      let totalBytes = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          const chunk = part.value instanceof Uint8Array
            ? part.value
            : new Uint8Array(part.value || 0);
          totalBytes += chunk.byteLength;
          if (totalBytes > maxResponseTextLength) {
            await reader.cancel().catch(() => {});
            controller.abort();
            throw new Error(`${label}の応答が大きすぎるため、取得を中止しました。`);
          }
          chunks.push(decoder.decode(chunk, { stream: true }));
        }
        chunks.push(decoder.decode());
      } finally {
        reader.releaseLock?.();
      }
    }
    return {
      ok: response.ok,
      status: response.status,
      text: chunks.join(""),
      retryAfter,
      contentDisposition: response.headers.get("content-disposition") || "",
      contentType: response.headers.get("content-type") || "",
      url: response.url,
    };
  } catch (error) {
    throw new Error(
      error?.name === "AbortError"
        ? `${label}の応答が15秒以内に返りませんでした。${label}タブを再読み込みして再試行してください。`
        : `${label}タブ内の取得に失敗しました: ${error?.message || String(error)}`,
    );
  } finally {
    clearTimeout(timeout);
  }
}

const fetchTargets = new Map([
  ["koan-fetch", { label: "KOAN", origin: KOAN_ORIGIN, methods: ["GET", "POST"] }],
  ["cle-fetch", { label: "CLE", origin: CLE_ORIGIN, methods: ["GET"] }],
]);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "request-wait") {
    (async () => {
      requireExtensionPageSender(sender);
      if (!["koan", "cle"].includes(message.service)) throw responsePolicy.failure("structure");
      if (Number.isFinite(message.retryAt) && message.retryAt > Date.now()) {
        await requestState.observe(message.service, message.retryAt);
      } else await requestState.check(message.service);
      return { ok: true };
    })().then(sendResponse).catch(error => sendResponse({ ok: false, ...responsePolicy.serialize(error) }));
    return true;
  }
  if (String(message?.type || "").startsWith("auth-")) {
    authResponse(message, sender)
      .then(sendResponse)
      .catch((error) => sendResponse({
        ok: false,
        permissionRequired: error?.permissionRequired === true,
        error: error instanceof Error ? error.message : String(error),
        ...(error?.kind ? responsePolicy.serialize(error) : {}),
      }));
    return true;
  }

  if (message?.type === "cle-download") {
    (async () => {
      requireExtensionPageSender(sender);
      const downloadId = await startCleDownload(message.url, message.fileName);
      return { ok: true, downloadId };
    })()
      .then(sendResponse)
      .catch((error) => sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }));
    return true;
  }

  if (message?.type === "cle-download-batch") {
    (async () => {
      requireExtensionPageSender(sender);
      const prepared = (Array.isArray(message.files) ? message.files : [])
        .slice(0, 500)
        .map((file) => ({
          url: String(file?.url || ""),
          fileName: String(file?.fileName || ""),
        }));
      if (!prepared.length) return { ok: true, started: 0, failed: [] };
      // Hide the download bubble while the batch runs so it doesn't pop up
      // once per file. Restore it when downloads settle or the deadline expires.
      let trackUi = CAN_TRACK_DOWNLOAD_UI;
      let started = 0;
      const failed = [];
      if (trackUi) {
        launchingDownloadBatches += 1;
        await updateDownloadUi(async () => {
          const alreadyTracking = Boolean(batchDownloadState);
          const expiresAt = Date.now() + BATCH_DOWNLOAD_TTL_MS;
          batchDownloadState ??= { ids: new Set(), expiresAt };
          batchDownloadState.expiresAt = expiresAt;
          scheduleBatchDownloadExpiry();
          // Persist the marker before hiding UI so worker interruption is recoverable.
          await persistBatchDownloads();
          if (!alreadyTracking) await chrome.downloads.setUiOptions({ enabled: false });
        }).catch(() => { trackUi = false; });
      }
      try {
        for (const file of prepared) {
          let downloadId;
          try {
            downloadId = await startCleDownload(file.url, file.fileName);
            started += 1;
          } catch (error) {
            failed.push({
              fileName: file.fileName,
              error: error instanceof Error ? error.message : String(error),
            });
            continue;
          }
          if (trackUi) {
            await updateDownloadUi(async () => {
              if (earlyCompletedDownloads.delete(downloadId) || !batchDownloadState) return;
              // The finally block persists all IDs after launch.
              batchDownloadState.ids.add(downloadId);
            }).catch(() => {});
          }
        }
      } finally {
        if (CAN_TRACK_DOWNLOAD_UI) {
          await updateDownloadUi(async () => {
            launchingDownloadBatches -= 1;
            if (!launchingDownloadBatches) earlyCompletedDownloads.clear();
            await updateBatchDownloadState();
          }).catch(() => {});
        }
      }
      return { ok: true, started, failed };
    })()
      .then(sendResponse)
      .catch((error) => sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }));
    return true;
  }

  if (message?.type === "cle-visible-files") {
    (async () => {
      requireExtensionPageSender(sender);
      const candidates = await queryServiceTabs(CLE_ORIGIN);
      const preferredIndex = candidates.findIndex((tab) => tab.id === message.tabId);
      if (preferredIndex > 0) candidates.unshift(candidates.splice(preferredIndex, 1)[0]);
      const files = [];
      for (const tab of candidates) {
        files.push(...await withTimeout(extractCleDocumentFiles(tab.id), 15000).catch(() => []));
      }
      return { ok: true, files };
    })()
      .then(sendResponse)
      .catch((error) => sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }));
    return true;
  }

  if (message?.type === "cle-head-batch") {
    (async () => {
      requireExtensionPageSender(sender);
      await requestState.check("cle");
      const urls = [...new Set(
        (Array.isArray(message.urls) ? message.urls : [])
          .map((value) => String(value || ""))
          .filter((value) => {
            try {
              return new URL(value).origin === CLE_ORIGIN;
            } catch {
              return false;
            }
          }),
      )].slice(0, 200);
      if (!urls.length) return { ok: true, heads: [] };

      let heads;
      if (message.tabId == null) {
        heads = await fetchCleHeads(urls);
      } else {
        const tab = await getServiceTab(message.tabId, CLE_ORIGIN) || await findCleTab();
        if (!tab?.id) throw new Error("CLEをログイン済みのタブで開いてから取得してください。");
        const [execution] = await withTimeout(chrome.scripting.executeScript({
          target: { tabId: tab.id },
          injectImmediately: true,
          world: "MAIN",
          func: fetchCleHeads,
          args: [urls],
        }), 15000);
        heads = Array.isArray(execution?.result) ? execution.result : [];
      }
      for (const head of heads) await requestState.observe("cle", responsePolicy.retryAt(head.retryAfter));
      return { ok: true, heads };
    })()
      .then(sendResponse)
      .catch((error) => sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }));
    return true;
  }

  if (message?.type === "cle-document-files") {
    (async () => {
      requireExtensionPageSender(sender);
      await requestState.check("cle");
      const courseId = String(message.courseId || "");
      const contentIds = [...new Set(
        (Array.isArray(message.contentIds) ? message.contentIds : [])
          .map((value) => String(value || ""))
          .filter((value) => /^_\d+_\d+$/.test(value)),
      )].slice(0, 30);
      if (!/^_\d+_\d+$/.test(courseId) || !contentIds.length) {
        return { ok: true, files: [] };
      }

      const scanTab = await chrome.tabs.create({
        active: false,
        url: cleDocumentUrl(courseId, contentIds[0]),
      });
      if (!scanTab.id) throw new Error("資料確認用のCLEタブを開けませんでした。");
      const files = [];
      try {
        for (const [index, contentId] of contentIds.entries()) {
          try {
            if (index === 0) {
              await waitForTabUrlIncludes(scanTab.id, `/document/${contentId}`);
            } else {
              await openCleDocument(scanTab.id, courseId, contentId);
            }
            const documentFiles = await waitForCleDocumentFiles(scanTab.id);
            files.push(...documentFiles.map((file) => ({ ...file, contentId })));
          } catch (error) {
            if (error?.kind === "authentication" || error?.tabClosed) throw error;
            const current = await chrome.tabs.get(scanTab.id).catch(() => null);
            if (!current) throw new Error(CLE_SCAN_CLOSED);
            checkAuthRedirect(current);
            // Continue with the remaining documents; unresolved files keep their fallback names.
          }
        }
      } finally {
        await chrome.tabs.remove(scanTab.id).catch(() => {});
      }
      return { ok: true, files };
    })()
      .then(sendResponse)
      .catch((error) => sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        ...(error?.kind ? responsePolicy.serialize(error) : {}),
      }));
    return true;
  }

  const target = fetchTargets.get(message?.type);
  if (!target) return;

  (async () => {
    requireExtensionPageSender(sender);
    const requestUrl = new URL(message.request?.url);
    const method = message.request?.options?.method || "GET";
    if (requestUrl.origin !== target.origin) {
      throw new Error(`${target.label}以外への通信は許可されていません。`);
    }
    if (!target.methods.includes(method)) {
      throw new Error("許可されていない通信方式です。");
    }
    const service = target.label.toLowerCase();
    await requestState.check(service);

    const direct = target.label === "CLE" && message.tabId == null;
    let tab = direct ? null : await getServiceTab(message.tabId, target.origin);
    // A closed/frozen pinned tab must not permanently strand a read-only Web Flow.
    if (target.label === "KOAN") {
      if (tab) await borrowGradeTab(tab.id, sender);
      else tab = await ensureKoanTab(sender, true);
    } else if (!direct && !tab) {
      tab = (await queryServiceTabs(target.origin)).sort(preferredFetchTab)[0];
    }
    const deadline = Date.now() + 20000;
    let execution;
    if (tab?.id) {
      if (target.label === "KOAN") requireKoanTab(tab);
      try {
        [execution] = await withTimeout(chrome.scripting.executeScript({
          target: { tabId: tab.id },
          injectImmediately: true,
          world: target.label === "KOAN" ? "ISOLATED" : "MAIN",
          func: fetchTabResponse,
          args: [message.request, target.label, MAX_CLE_RESPONSE_TEXT_LENGTH, deadline],
        }), 21000);
        if (!execution?.result) throw responsePolicy.failure("network");
      } catch (error) {
        if (error?.kind && (error.kind !== "network" || error.status)) throw error;
        sendResponse({ ok: false, ...responsePolicy.serialize(error), tabUnresponsive: true,
          error: `${target.label}タブが応答しませんでした。` });
        return;
      }
    } else {
      const result = target.label === "CLE" && typeof fetch === "function"
        ? await fetchTabResponse(message.request, "CLE", MAX_CLE_RESPONSE_TEXT_LENGTH, deadline) : null;
      if (!result) throw new Error(`${target.label}をログイン済みのタブで開いてから取得してください。`);
      execution = { result };
    }
    const until = responsePolicy.retryAt(execution.result.retryAfter);
    await requestState.observe(service, until);
    const failure = responsePolicy.httpFailure(execution.result.status, until)
      || responsePolicy.pageFailure(execution.result.text || "", execution.result.url);
    if (failure) throw failure;
    const responseUrl = new URL(execution.result.url || requestUrl.href);
    if (responseUrl.protocol !== "https:" || responseUrl.origin !== target.origin) {
      throw new Error(`${target.label}以外へリダイレクトされたため、取得を中止しました。`);
    }
    execution.result.url = responseUrl.href;
    sendResponse({ ok: true, response: execution.result, ...(tab?.id ? { tabId: tab.id } : {}) });
  })().catch((error) => {
    sendResponse({
      ok: false,
      ...responsePolicy.serialize(error),
    });
  });

  return true;
});
