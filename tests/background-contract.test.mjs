import { memoryArea as policyArea } from "./helpers/background.mjs";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import vm from "node:vm";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const backgroundSource = readFileSync(
  resolve(process.cwd(), "public/background.js"),
  "utf8",
);

describe("background service-worker contracts", () => {
  it("keeps MFA cancellation extension-only and session-backed", () => {
    expect(backgroundSource).toContain('"auth-mfa-cancel-auto-tab",');
    expect(backgroundSource).toMatch(
      /if \(message\.type === "auth-mfa-cancel-auto-tab"\) \{[\s\S]*?Number\.isInteger\(message\.tabId\)/,
    );
    expect(backgroundSource).toMatch(
      /status: "cancelled"[\s\S]*?currentPendingMfa\?\.tabId === tabId\) await clearPendingMfa\(\)/,
    );
    expect(backgroundSource).toMatch(/flow\?\.status === "pending"/);
  });

  it("caps CLE response bytes before returning response.text", () => {
    expect(backgroundSource).toContain("MAX_CLE_RESPONSE_TEXT_LENGTH");
    expect(backgroundSource).toContain('headers.get("content-length")');
    expect(backgroundSource).toContain("response.body.getReader?.()");
    expect(backgroundSource).toContain("totalBytes > maxResponseTextLength");
    expect(backgroundSource).toContain("await reader.cancel()");
    expect(backgroundSource).toMatch(
      /if \(totalBytes > maxResponseTextLength\) \{\s*await reader\.cancel\(\)\.catch\(\(\) => \{\}\);\s*controller\.abort\(\);/,
    );
  });
});

const sender = { id: "synthetic", url: "chrome-extension://synthetic/index.html" };
const cleUrl = "https://www.cle.osaka-u.ac.jp/ultra/courses/_1_1/outline/edit/document/_2_1";
const batchMessage = { type: "cle-download-batch", files: [{ url: cleUrl, fileName: "fixture.pdf" }] };

function mockEvent() {
  const listeners = new Set();
  return {
    listeners,
    addListener: listener => listeners.add(listener),
    removeListener: listener => listeners.delete(listener),
    emit: (...args) => { for (const listener of listeners) listener(...args); },
  };
}

function harness({ downloads = {}, globals = {}, executeScript = vi.fn() } = {}) {
  const stored = {};
  const session = {
    get: vi.fn(async keys => keys ? Object.fromEntries([keys].flat().map(key => [key, stored[key]])) : { ...stored }),
    set: vi.fn(async data => Object.assign(stored, data)),
    remove: vi.fn(async keys => { for (const key of [keys].flat()) delete stored[key]; }),
  };
  const chrome = {
    action: { onClicked: mockEvent() },
    runtime: { id: sender.id, getURL: () => "chrome-extension://synthetic/", onConnect: mockEvent(), onMessage: mockEvent(), onStartup: mockEvent() },
    tabs: { onRemoved: mockEvent(), onUpdated: mockEvent(), get: vi.fn() },
    storage: { session },
    downloads,
    scripting: { executeScript },
  };
  const restart = () => {
    for (const event of [chrome.action.onClicked, chrome.runtime.onConnect, chrome.runtime.onMessage, chrome.runtime.onStartup,
      chrome.tabs.onRemoved, chrome.tabs.onUpdated, chrome.downloads.onChanged]) {
      event?.listeners.clear();
    }
    const context = vm.createContext({
      URL, TextEncoder, TextDecoder, Uint8Array, Date, crypto: webcrypto, btoa, atob,
      setTimeout, clearTimeout, chrome, ...globals,
    });
    context.chrome.storage ??= {};
    context.chrome.storage.local ??= policyArea();
    vm.runInContext(readFileSync("public/response-policy.js", "utf8"), context);
    vm.runInContext(backgroundSource, context);
    return context;
  };
  const request = (message) => new Promise(resolve => chrome.runtime.onMessage.emit(message, sender, resolve));
  return { chrome, stored, session, restart, context: restart(), request };
}

afterEach(() => vi.useRealTimers());

describe("worker fast paths", () => {
  it("checks without observing expired or missing waits", async () => {
    const { context, request } = harness();
    const state = vm.runInContext("requestState", context);
    const check = vi.spyOn(state, "check"), observe = vi.spyOn(state, "observe");
    const message = { type: "request-wait", service: "cle" };
    await request(message);
    await request({ ...message, retryAt: Date.now() - 1 });
    expect(check).toHaveBeenCalledTimes(2);
    expect(observe).not.toHaveBeenCalled();
    await request({ ...message, retryAt: Date.now() + 60000 });
    expect(observe).toHaveBeenCalledOnce();
    expect(await request(message)).toMatchObject({ ok: false, kind: "limited" });
  });

  it("allows a fresh open after a failed vault open", async () => {
    const open = vi.fn(() => {
      const request = { error: new Error("synthetic open failure") };
      queueMicrotask(() => request.onerror());
      return request;
    });
    const { context } = harness({ globals: { indexedDB: { open } } });
    await expect(context.readAuthRecord()).rejects.toThrow("synthetic open failure");
    await expect(context.readAuthRecord()).rejects.toThrow("synthetic open failure");
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("shares an opening vault and reopens after close, version change and transaction failure", async () => {
    const dbs = [];
    const open = vi.fn(() => {
      const db = {
        close: vi.fn(),
        transaction: vi.fn(() => {
          const request = { result: "synthetic" };
          const tx = { objectStore: () => ({ get: () => request, put() {}, delete() {} }) };
          queueMicrotask(() => { request.onsuccess?.(); tx.oncomplete?.(); });
          return tx;
        }),
      };
      dbs.push(db);
      const request = { result: db };
      queueMicrotask(() => request.onsuccess());
      return request;
    });
    const { context } = harness({ globals: { indexedDB: { open } } });
    expect(await Promise.all([context.readAuthRecord(), context.readAuthRecord()])).toEqual(["synthetic", "synthetic"]);
    await context.writeAuthRecord({});
    await context.clearAuthRecord();
    expect(open).toHaveBeenCalledOnce();
    expect(dbs[0].close).not.toHaveBeenCalled();
    dbs[0].onversionchange();
    expect(dbs[0].close).toHaveBeenCalledOnce();
    await context.readAuthRecord();
    dbs[1].onclose();
    await context.readAuthRecord();
    dbs[2].transaction.mockImplementationOnce(() => { throw new Error("synthetic invalid handle"); });
    await expect(context.readAuthRecord()).rejects.toThrow("synthetic invalid handle");
    await context.readAuthRecord();
    expect(open).toHaveBeenCalledTimes(4);
  });

  it("uses the verified CLE tab and rejects off-origin responses", async () => {
    const executeScript = vi.fn(async () => [{ result: { ok: true, status: 200, text: "{}", url: "https://example.org/" } }]);
    const { request, chrome } = harness({ executeScript });
    chrome.tabs.get.mockResolvedValue({ id: 9, url: cleUrl, status: "complete" });
    expect(await request({ type: "cle-fetch", tabId: 9, request: { url: cleUrl } })).toMatchObject({ ok: false });
    expect(executeScript.mock.calls[0][0]).toMatchObject({ target: { tabId: 9 }, world: "MAIN" });
  });
});

describe("auth vault summaries", () => {
  it("never replaces existing credentials when a second onboarding tab saves", async () => {
    const { request, context } = harness();
    let record;
    context.readAuthRecord = async () => record;
    context.writeAuthRecord = vi.fn(async (value, createOnly) => {
      expect(createOnly).toBe(true);
      record = value;
    });
    const message = { type: "auth-save", values: { enabled: true, id: "test", password: "fixture", createOnly: true } };
    expect(await request(message)).toMatchObject({ ok: true, configured: true });
    expect(await request(message)).toMatchObject({ ok: false });
    expect(context.writeAuthRecord).toHaveBeenCalledOnce();
  });

  it("checks transfer ownership again under the write lock and never replaces a saved key", async () => {
    const { context, request } = harness();
    let stored;
    context.readAuthRecord = async () => stored;
    context.writeAuthRecord = async record => { stored = record; };
    const account = "synthetic-id";
    await request({ type: "auth-save", values: { enabled: true, id: account, password: "fixture" } });
    await request({ type: "auth-save", values: { enabled: false } });
    const original = stored;
    expect(await request({ type: "auth-check-transfer", account })).toEqual({ ok: true, matches: true });
    const message = { type: "auth-import-transfer", account, secret: "JBSWY3DPEHPK3PXP", consent: true };
    expect((await request({ ...message, consent: false })).ok).toBe(false);
    expect((await request({ ...message, account: "other" })).ok).toBe(false);
    expect(stored).toBe(original);
    const results = await Promise.all([request(message), request(message)]);
    expect(results.map(r => r.ok)).toEqual([true, false]);
    expect(results[0]).toMatchObject({ enabled: false, mfaEnabled: true });
    expect(JSON.stringify([stored, results])).not.toContain(message.secret);
    expect((await context.decryptCredentials(stored)).totpSecret).toBe(message.secret);
    for (const mfaEnabled of [false, true]) {
      const result = await request({ type: "auth-save", values: { mfaOnly: true, enabled: false, mfaEnabled, mfaConsent: true } });
      expect(result).toMatchObject({ enabled: false, mfaEnabled });
    }
  });

  it("edits a password without exposing the saved ID or re-enabling auto-login", async () => {
    const { context, request } = harness();
    let stored;
    context.readAuthRecord = async () => stored;
    context.writeAuthRecord = async record => { stored = record; };
    await request({ type: "auth-save", values: { enabled: true, id: "synthetic", password: "fixture" } });
    await request({ type: "auth-save", values: { enabled: false } });
    const edit = await request({ type: "auth-settings", edit: true });
    expect(JSON.stringify(edit)).not.toContain("synthetic");
    expect(edit.editGeneration).toMatch(/^[a-f0-9]{64}$/);
    const values = { editGeneration: edit.editGeneration, enabled: true, id: "", password: "replacement" };
    expect(await request({ type: "auth-save", values })).toMatchObject({ ok: true, enabled: false });
    expect(await context.decryptCredentials(stored)).toMatchObject({ id: "synthetic", password: "replacement" });
    expect((await request({ type: "auth-save", values })).ok).toBe(false);
  });

  it("reads settings without decryption after saving and keeps ciphertext out of the response", async () => {
    const { context, request } = harness();
    let storedRecord;
    const read = vi.fn(async () => storedRecord);
    const write = vi.fn(async value => { storedRecord = value; });
    context.readAuthRecord = read;
    context.writeAuthRecord = write;
    const decrypt = vi.fn(context.decryptCredentials);
    context.decryptCredentials = decrypt;
    const values = { enabled: true, id: "synthetic-id", password: "synthetic-password", totpSecret: "", mfaEnabled: false };
    const response = await request({ type: "auth-save", values });
    expect(response).toEqual({ ok: true, enabled: true, configured: true, autoSubmit: true, mfaEnabled: false, idHint: "sy********id" });
    expect(read).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledOnce();
    expect(decrypt).not.toHaveBeenCalled();
    expect(storedRecord).toMatchObject({ idHint: response.idHint, configured: true });
    expect(JSON.stringify(storedRecord)).not.toContain(values.id);
    expect(JSON.stringify(storedRecord)).not.toContain(values.password);
    expect((await context.authResponse({ type: "auth-auto-login-state" }, {
      url: "https://ou-idp.auth.osaka-u.ac.jp/idp/synthetic",
    })).enabled).toBe(true);
    expect(await request({ type: "auth-settings" })).toEqual(response);
    expect(decrypt).not.toHaveBeenCalled();
  });

  it("decrypts a legacy record once while disabling, persists its summary and reads once on deletion", async () => {
    const { context, request } = harness();
    let record = { payload: { iv: "synthetic-iv", encrypted: "synthetic-ciphertext" }, enabled: true, mfaEnabled: true };
    const read = vi.fn(async () => record);
    const write = vi.fn(async value => { record = value; });
    const decrypt = vi.fn(async () => ({ id: "demo", password: "synthetic-password", totpSecret: "AABBCCDDEEFFGGHH" }));
    context.readAuthRecord = read;
    context.writeAuthRecord = write;
    context.decryptCredentials = decrypt;
    expect(await request({ type: "auth-settings" })).toMatchObject({ idHint: "****" });
    expect(await request({ type: "auth-settings" })).toMatchObject({ idHint: "****" });
    expect(await request({ type: "auth-save", values: { enabled: false } }))
      .toMatchObject({ ok: true, enabled: false, idHint: "****", configured: true });
    expect(await request({ type: "auth-settings" })).toMatchObject({ idHint: "****" });
    expect(decrypt).toHaveBeenCalledOnce();
    read.mockClear();
    decrypt.mockClear();

    expect(await request({ type: "auth-delete" }))
      .toEqual({ ok: true, configured: false, idHint: "", enabled: false, autoSubmit: true, mfaEnabled: false });
    expect(read).toHaveBeenCalledOnce();
    expect(decrypt).toHaveBeenCalledOnce();
    expect(record).toMatchObject({ configured: false, idHint: "", payload: { encrypted: expect.any(String) } });
  });

  it.each([{}, { configured: false, idHint: "読み込み失敗" }])(
    "keeps a legacy record retryable when disabling it after a decryption failure (%j)",
    async summary => {
      const { context, request } = harness();
      const payload = { iv: "synthetic-iv", encrypted: "synthetic-ciphertext" };
      let record = { ...summary, payload, enabled: true };
      context.readAuthRecord = vi.fn(async () => record);
      context.writeAuthRecord = vi.fn(async value => { record = value; });
      const decrypt = vi.fn()
        .mockRejectedValueOnce(new Error("synthetic temporary decryption failure"))
        .mockResolvedValue({ id: "demo", password: "synthetic-password" });
      context.decryptCredentials = decrypt;
      const disable = () => request({ type: "auth-save", values: { enabled: false } });

      expect(await disable()).toMatchObject({ ok: true, enabled: false, configured: false, idHint: "読み込み失敗" });
      expect(record).toMatchObject({ enabled: false, payload });
      expect(record).not.toHaveProperty("configured");
      expect(record).not.toHaveProperty("idHint");
      expect(await request({ type: "auth-settings" }))
        .toMatchObject({ enabled: false, configured: true, idHint: "****" });
      expect(await disable()).toMatchObject({ enabled: false, configured: true, idHint: "****" });
      expect(record).toMatchObject({ enabled: false, configured: true, idHint: "****", payload });
      expect(decrypt).toHaveBeenCalledTimes(2);
    },
  );

  it("round-trips pending MFA after a worker restart without storing plaintext", async () => {
    const { context, stored, restart } = harness();
    const pending = {
      tabId: 1, transactionId: "synthetic-registration", createdAt: Date.now(),
      secret: "AACCEEGGIIKKMMOO", temporaryCancelCode: "12345678",
    };
    await context.savePendingMfa(pending);
    expect(JSON.stringify(stored.authPendingMfa)).not.toContain(pending.secret);
    expect(stored.authPendingMfa).not.toHaveProperty("temporaryCancelCode");
    const restarted = restart();
    const record = await restarted.readPendingMfa();
    expect(record).toMatchObject({ tabId: 1, transactionId: pending.transactionId });
    expect(await restarted.decryptPendingMfa(record)).toEqual({
      secret: pending.secret, temporaryCancelCode: pending.temporaryCancelCode,
    });
    await restarted.clearPendingMfa();
    expect(stored.authPendingMfa).toBeUndefined();
  });
});

describe("worker restart and downloads", () => {
  it("restores the UI after terminal events across an idle worker restart", async () => {
    vi.useFakeTimers();
    const states = new Map([[1, "in_progress"], [2, "in_progress"]]);
    const ui = vi.fn(async () => {});
    const onChanged = mockEvent();
    const download = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    const search = vi.fn(async ({ id }) => [{ state: states.get(id) }]);
    const { stored, restart, request, session } = harness({ downloads: { onChanged, download, search, setUiOptions: ui } });
    const batch = { ...batchMessage, files: [...batchMessage.files, ...batchMessage.files] };

    expect(await request(batch)).toMatchObject({ ok: true, started: 2 });
    expect(ui.mock.calls.map(([options]) => options.enabled)).toEqual([false]);
    expect(stored.cleBatchDownloads.ids).toEqual([1, 2]);
    expect(session.set.mock.calls.filter(([value]) => value.cleBatchDownloads)).toHaveLength(2);
    expect(search).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);

    vi.clearAllTimers(); // Restart discards in-memory timers along with the old worker.
    restart();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    expect(search.mock.calls.map(([query]) => query.id)).toEqual([1, 2]);
    states.set(1, "complete");
    onChanged.emit({ id: 1, state: { current: "complete" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(stored.cleBatchDownloads.ids).toEqual([2]);
    expect(ui).toHaveBeenCalledOnce();

    onChanged.emit({ id: 2, state: { current: "interrupted" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(ui.mock.calls.map(([options]) => options.enabled)).toEqual([false, true]);
    expect(stored.cleBatchDownloads).toBeUndefined();
    expect(search).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("restores download UI at the ten-minute deadline even when a download stalls", async () => {
    vi.useFakeTimers();
    const ui = vi.fn(async () => {});
    const download = vi.fn(async () => 1);
    const search = vi.fn(async () => [{ state: "in_progress", paused: true }]);
    const { stored, request } = harness({ downloads: { onChanged: mockEvent(), download, search, setUiOptions: ui } });
    await request(batchMessage);
    await vi.advanceTimersByTimeAsync(599_999);
    expect(stored.cleBatchDownloads.ids).toEqual([1]);
    expect(ui.mock.calls.map(([options]) => options.enabled)).toEqual([false]);
    await vi.advanceTimersByTimeAsync(1);
    expect(stored.cleBatchDownloads).toBeUndefined();
    expect(ui.mock.calls.map(([options]) => options.enabled)).toEqual([false, true]);
    expect(search).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("moves the safety deadline when a new batch starts", async () => {
    vi.useFakeTimers();
    const ui = vi.fn(async () => {});
    const download = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    const { stored, request } = harness({ downloads: { onChanged: mockEvent(), download, setUiOptions: ui } });
    await request(batchMessage);
    await vi.advanceTimersByTimeAsync(60_000);
    await request(batchMessage);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(540_000);
    expect(stored.cleBatchDownloads.ids).toEqual([1, 2]);
    expect(ui).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(stored.cleBatchDownloads).toBeUndefined();
    expect(ui.mock.calls.map(([options]) => options.enabled)).toEqual([false, true]);
  });

  it("handles downloads that complete before their ID returns and reconciles a missed terminal event", async () => {
    vi.useFakeTimers();
    const onChanged = mockEvent();
    const ui = vi.fn(async () => {});
    const search = vi.fn(async () => [{ state: "complete" }]);
    const download = vi.fn()
      .mockImplementationOnce(async () => {
        onChanged.emit({ id: 1, state: { current: "complete" } });
        return 1;
      })
      .mockResolvedValueOnce(2);
    const { stored, restart, request } = harness({ downloads: { onChanged, download, search, setUiOptions: ui } });
    await request(batchMessage);
    expect(stored.cleBatchDownloads).toBeUndefined();
    expect(ui.mock.calls.map(([options]) => options.enabled)).toEqual([false, true]);

    await request(batchMessage);
    expect(stored.cleBatchDownloads.ids).toEqual([2]);
    vi.clearAllTimers();
    restart();
    await vi.advanceTimersByTimeAsync(0);
    expect(stored.cleBatchDownloads).toBeUndefined();
    expect(ui.mock.calls.map(([options]) => options.enabled)).toEqual([false, true, false, true]);
  });

  it("coalesces startup flow cleanup into one session read and removal", async () => {
    vi.useFakeTimers();
    const { chrome, stored, session } = harness();
    stored["authMfaAutoFlow:7"] = { status: "cancelled", completedAt: Date.now() - 180_000 };
    stored["authManualFlow:8"] = { createdAt: Date.now() - 360_000 };
    stored["authManualFlow:9"] = { createdAt: Date.now() };
    chrome.runtime.onStartup.emit();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.get.mock.calls).toEqual([[]]);
    expect(session.remove.mock.calls).toEqual([[["authMfaAutoFlow:7", "authManualFlow:8"]]]);
    expect(Object.keys(stored)).toEqual(["authManualFlow:9"]);
  });
});

describe("CLE document waiting", () => {
  it("resolves a matching navigation event and removes its listeners on tab close", async () => {
    vi.useFakeTimers();
    const { chrome, context } = harness();
    chrome.tabs.get.mockResolvedValue({ id: 1, status: "loading", url: cleUrl });
    const navigation = context.waitForTabUrlIncludes(1, "/document/_2_1");
    chrome.tabs.onUpdated.emit(1, { status: "complete" }, { id: 1, status: "complete", url: cleUrl });
    expect(await navigation).toMatchObject({ id: 1, url: cleUrl });
    expect(chrome.tabs.get).toHaveBeenCalledOnce();
    expect(chrome.tabs.onUpdated.listeners.size).toBe(0);

    const closed = context.waitForTabUrlIncludes(1, "/document/_2_1");
    chrome.tabs.onRemoved.emit(1);
    await expect(closed).rejects.toThrow("閉じられた");
    expect(chrome.tabs.onUpdated.listeners.size).toBe(0);
    expect(chrome.tabs.onRemoved.listeners.size).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("finds a late attachment with one injection and disconnects its observer", async () => {
    vi.useFakeTimers();
    let mutate;
    let file;
    const disconnect = vi.fn();
    class MutationObserver {
      constructor(callback) { mutate = callback; }
      observe() {}
      disconnect() { disconnect(); }
    }
    const globals = {
      MutationObserver,
      location: { origin: new URL(cleUrl).origin },
      window: { addEventListener: vi.fn(), removeEventListener: vi.fn() },
      document: {
        querySelectorAll: selector => file && selector === "[aria-label][aria-controls]" ? [file] : [],
      },
    };
    const executeScript = vi.fn(async ({ func, args }) => [{ result: await func(...args) }]);
    const { context } = harness({ executeScript, globals });
    const files = context.waitForCleDocumentFiles(1);
    await vi.advanceTimersByTimeAsync(1000);
    file = { getAttribute: attr => attr === "aria-label" ? "Preview file fixture.pdf" : "file-preview-fixture" };
    mutate([]);
    await vi.advanceTimersByTimeAsync(50);
    expect(await files).toEqual([{ url: "fixture", fileName: "fixture.pdf" }]);
    expect(executeScript).toHaveBeenCalledOnce();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("settles an explicitly ready document with no attachments", async () => {
    vi.useFakeTimers();
    let mutate;
    const disconnect = vi.fn();
    class MutationObserver {
      constructor(callback) { mutate = callback; }
      observe() {}
      disconnect() { disconnect(); }
    }
    const executeScript = vi.fn(async ({ func, args }) => [{ result: await func(...args) }]);
    const { context } = harness({ executeScript, globals: {
      MutationObserver,
      location: { origin: new URL(cleUrl).origin },
      window: { addEventListener() {}, removeEventListener() {} },
      document: { querySelectorAll: () => [] },
    } });
    const files = context.waitForCleDocumentFiles(1);
    mutate([{
      attributeName: "aria-busy", oldValue: "true",
      target: { matches: () => true, isConnected: true, getAttribute: () => "false" },
    }]);
    await vi.advanceTimersByTimeAsync(500);
    expect(await files).toEqual([]);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("authentication content script load", () => {
  const contentSource = readFileSync("public/auth-content.js", "utf8");

  it.each(["empty", "temporary", "conflicting"])("uses only the supplied credential response (%s)", async source => {
    vi.useFakeTimers();
    const values = { id: "fixture", password: "synthetic" };
    class Input {
      get value() { return this.text ?? ""; }
      set value(value) { this.text = value; }
      dispatchEvent() {}
      closest() { return null; }
    }
    const user = Object.assign(new Input(), { form: {} });
    const password = Object.assign(new Input(), { form: {} });
    const button = Object.assign(new Input(), { form: null, click: vi.fn() });
    if (source === "conflicting") password.value = "other";
    const window = { addEventListener() {}, setTimeout };
    window.top = window;
    const actions = [];
    // No browser, network, vault or page script. Stop before retry timers fire.
    const sendMessage = async message => {
      actions.push(message.type);
      if (message.type === "auth-credentials" && source !== "empty") {
        return { ok: true, credentials: values, autoSubmit: true };
      }
      return { ok: true, started: true };
    };
    vm.runInNewContext(contentSource, {
      window, URL, Event, HTMLInputElement: Input,
      chrome: { runtime: { sendMessage, getURL: () => "chrome-extension://synthetic/" } },
      location: { origin: "https://ou-idp.auth.osaka-u.ac.jp" },
      document: {
        getElementById: key => ({ USER_ID: user, USER_PASSWORD: password })[key],
        querySelector: () => button,
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    const supplied = source === "temporary";
    expect(actions).toEqual(supplied ? ["auth-credentials", "auth-submit-idp"] : ["auth-credentials"]);
    expect(user.value === (supplied ? values.id : "")).toBe(true);
    expect(password.value === (supplied ? values.password : source === "conflicting" ? "other" : "")).toBe(true);
    expect(button.click).not.toHaveBeenCalled();
    vi.clearAllTimers();
  });

  it.each([
    ["Synthetic course", null, "x".repeat(2000)],
    ["Maintenance", "maintenance", "x".repeat(2000)],
    ["Access denied", "permission", "synthetic"],
    ["Synthetic error", "maintenance", "システム保守"],
    ["Synthetic login", "credentials", 'Invalid password<input type="password">'],
  ])("inspects only suspected CLE error pages (%s)", (title, kind, body) => {
    const window = { addEventListener() {} };
    window.top = window;
    const html = vi.fn(() => `<title>${title}</title><main>${body}</main>`);
    const sendMessage = vi.fn(async () => ({}));
    const context = vm.createContext({
      window, URL, location: new URL(cleUrl), NodeFilter: { SHOW_TEXT: 4 },
      chrome: { runtime: { sendMessage } }, HTMLElement: class {}, HTMLInputElement: class {},
      document: {
        title, body: {}, documentElement: { get outerHTML() { return html(); } },
        getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
        createTreeWalker: () => ({ nextNode: vi.fn().mockReturnValueOnce({ data: body }) }),
      },
    });
    vm.runInContext(readFileSync("public/response-policy.js", "utf8"), context);
    vm.runInContext(contentSource, context);
    expect(html).toHaveBeenCalledTimes(kind ? 1 : 0);
    if (kind) expect(sendMessage).toHaveBeenCalledWith({ type: "auth-report-failure", kind });
    else expect(sendMessage).not.toHaveBeenCalled();
  });

  it("does not scan CLE course text for one-time passwords", () => {
    const readText = vi.fn();
    const window = { addEventListener() {} };
    window.top = window;
    vm.runInNewContext(contentSource, {
      window,
      location: { origin: new URL(cleUrl).origin },
      document: {
        body: { get textContent() { return readText(); } },
        getElementById: () => null,
        querySelector: () => null,
      },
      HTMLElement: class {},
      HTMLInputElement: class {},
    });
    expect(readText).not.toHaveBeenCalled();
  });

  it("uses successful auto-tab registration for the first page and reads MFA layout text once", async () => {
    vi.useFakeTimers();
    const readText = vi.fn(() => "合成ページ");
    const sendMessage = vi.fn(async () => ({ ok: true, isAutoCollect: true }));
    const window = { addEventListener() {} };
    window.top = window;
    vm.runInNewContext(contentSource, {
      window, URL,
      chrome: { runtime: { sendMessage, getURL: () => "moz-extension://synthetic/" } },
      location: { origin: "https://auth-mfa.auth.osaka-u.ac.jp", hash: "#auto-collect", pathname: "/synthetic", search: "" },
      history: { replaceState() {} },
      sessionStorage: { setItem() {}, getItem: () => null },
      document: {
        title: "合成ページ",
        body: { textContent: "合成ページ", get innerText() { return readText(); } },
        getElementById: () => null,
        querySelector: () => null,
      },
      HTMLInputElement: class {},
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(sendMessage.mock.calls.map(([message]) => message.type)).toEqual(["auth-mfa-register-auto-tab"]);
    expect(readText).toHaveBeenCalledOnce();
  });
});

describe("one-shot credential check", () => {
  const values = { id: "fixture", password: "synthetic" };
  const idp = "https://ou-idp.auth.osaka-u.ac.jp/idp/fixture";
  function setup(pages) {
    vi.useFakeTimers();
    const results = [];
    const submit = vi.fn(() => true);
    let token;
    const notify = (overrides = {}, attempt = token) => chrome.runtime.onMessage.emit(
      { type: "credential-check-post", token: attempt },
      { ...sender, tab: { id: 17 }, frameId: 0, url: idp, ...overrides },
    );
    submit.mockImplementation(() => { notify(); return true; });
    const executeScript = vi.fn(async ({ func, args }) => {
      if (func.name === "prepareCheck") {
        token = args[3];
        return [{ result: true }];
      }
      if (func.name === "submitIdp") {
        expect(args).toEqual([new URL(idp).origin, "check"]);
        return [{ result: { started: submit() } }];
      }
      return [{ result: pages.shift() }];
    });
    const { chrome, context, stored } = harness({ executeScript });
    chrome.tabs.create = vi.fn(async () => ({ id: 17 }));
    chrome.tabs.update = vi.fn(async () => {});
    chrome.tabs.remove = vi.fn(async () => {});
    chrome.tabs.get.mockResolvedValue({ url: idp, status: "complete" });
    const check = (cancelled = () => false) =>
      context.checkCredentials({ postMessage: value => results.push(value) }, values, cancelled);
    return { check, submit, chrome, context, stored, results, executeScript, notify };
  }

  it("classifies permission errors without logging the inspection URL", async () => {
    const { check, context, executeScript } = setup([]);
    const warn = vi.fn();
    context.console = { warn, error: warn, log: warn };
    executeScript.mockRejectedValueOnce(new Error("Cannot access contents of url https://example.invalid/?token=synthetic"));
    const result = check();
    await vi.advanceTimersByTimeAsync(1500);
    expect(await result).toBe("permission");
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(["portal", "rejected", "cancelled", "mfa"])("verifies detached IdP login forms across all flows (%s)", async end => {
    const { context, executeScript, chrome, results, stored } = setup([]);
    const pages = ["login-detached", end, "portal"];
    let actions = 0;
    let prepares = 0;
    executeScript.mockImplementation(async ({ func, world, args, target }) => {
      if (func.name === "inspectLoginPage") return [{ documentId: "current", result: pages.shift() }];
      if (func.name === "prepareCheck") {
        expect(args[1]).toBe(values.id);
        expect(args[2]).toBe(values.password);
        expect(args[4]).toBe(true);
        prepares++;
        return [{ documentId: "current", result: true }];
      }
      if (world === "MAIN") {
        expect(target).toEqual({ tabId: 17, documentIds: ["current"] });
        expect(args).toEqual([new URL(idp).origin, "detached"]);
        actions++;
        return [{ result: { started: true } }];
      }
      return [{ result: true }];
    });
    context.readAuthRecord = vi.fn();
    context.writeAuthRecord = vi.fn();
    let cancelled = false;
    const result = context.checkCredentials(
      { sender: { tab: { id: 99 } }, postMessage: r => results.push(r) },
      values,
      () => cancelled,
    );
    await vi.advanceTimersByTimeAsync(500);
    cancelled = end === "cancelled";
    await vi.advanceTimersByTimeAsync(1500);
    expect(await result).toEqual(["portal", "mfa"].includes(end) ? "complete" : end);
    expect(results).toEqual(end === "mfa" ? ["mfa"] : []);
    expect([prepares, actions]).toEqual([1, 1]);
    if (end === "mfa") {
      expect(chrome.tabs.update).toHaveBeenCalledWith(17, { active: true });
      expect(chrome.tabs.update).toHaveBeenCalledWith(99, { active: true });
    }
    expect(context.readAuthRecord).not.toHaveBeenCalled();
    expect(context.writeAuthRecord).not.toHaveBeenCalled();
    expect(stored).toEqual({});
    expect(chrome.tabs.remove).toHaveBeenCalledOnce();
  });

  it.each(["portal", "rejected", "cancelled"])("checks the current input without accessing stored credentials (%s)", async end => {
    const { context, check, executeScript, submit, stored } = setup(["login", end]);
    context.readAuthRecord = vi.fn(async () => ({ enabled: true, payload: {} }));
    context.writeAuthRecord = vi.fn();
    let cancelled = false;
    const result = check(() => cancelled);
    await vi.advanceTimersByTimeAsync(500);
    cancelled = end === "cancelled";
    await vi.advanceTimersByTimeAsync(600);
    expect(await result).toEqual(end === "portal" ? "complete" : end);
    expect(submit).toHaveBeenCalledOnce();
    expect(executeScript.mock.calls.some(([{ args }]) => args[1] === values.id && args[2] === values.password)).toBe(true);
    expect(context.readAuthRecord).not.toHaveBeenCalled();
    expect(context.writeAuthRecord).not.toHaveBeenCalled();
    expect(stored).toEqual({});
  });

  it.each([
    [["portal"], "sso", 0],
    [["mfa"], { phase: "unknown", code: "CC-07" }, 0],
    [["login", "login", "rejected"], "rejected", 1],
    [["login", "portal"], "complete", 1],
    [["login", "login"], { phase: "timeout", code: "CC-09" }, 1],
  ])("classifies %j without resubmitting", async (pages, expected, count) => {
    const { check, submit, chrome } = setup(pages);
    const result = check();
    await vi.advanceTimersByTimeAsync(26000);
    expect(await result).toEqual(expected);
    expect(submit).toHaveBeenCalledTimes(count);
    expect(chrome.tabs.remove).toHaveBeenCalledWith(17);
  });

  it.each([{ status: "complete" }, { url: idp }])("wakes on target tab updates and removes the listener (%j)", async change => {
    const { check, chrome } = setup(["portal"]);
    const result = check();
    await vi.advanceTimersByTimeAsync(0);
    chrome.tabs.onUpdated.emit(18, change);
    await vi.advanceTimersByTimeAsync(1);
    expect(chrome.tabs.get).not.toHaveBeenCalled();
    chrome.tabs.onUpdated.emit(17, change);
    expect(await result).toBe("sso");
    expect(chrome.tabs.onUpdated.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("isolates the check tab with a session marker and reports only one MFA transition", async () => {
    const { check, results, stored, context, submit } = setup(["login", "mfa", "mfa", "portal"]);
    const result = check();
    await vi.advanceTimersByTimeAsync(1500);
    expect(stored).toEqual({ "credential-check:17": true });
    for (const type of ["auth-credentials", "auth-totp", "auth-submit-idp"]) {
      expect(await context.authResponse({ type }, { ...sender, url: idp, tab: { id: 17 } })).toEqual({ ok: true });
    }
    expect(results).toEqual(["mfa"]);
    await vi.advanceTimersByTimeAsync(500);
    expect(await result).toBe("complete");
    expect(stored).toEqual({});
    expect(submit).toHaveBeenCalledOnce();
  });

  it.each([true, false])("acknowledges manual stop only after tab removal succeeds (%s)", async removed => {
    const { chrome, submit, stored } = setup(Array(7).fill("CC-04-D6"));
    const port = { name: "credential-check", sender, onMessage: mockEvent(), onDisconnect: mockEvent(), postMessage: vi.fn() };
    let release;
    chrome.tabs.remove.mockImplementation(() => new Promise((resolve, reject) => {
      release = () => removed ? resolve() : reject(new Error("fixture"));
    }));
    chrome.runtime.onConnect.emit(port);
    port.onMessage.emit(values);
    await vi.advanceTimersByTimeAsync(3600);
    expect(port.postMessage).toHaveBeenCalledWith({ phase: "manual", code: "CC-04-D6" });
    port.onMessage.emit("stop-manual");
    await vi.advanceTimersByTimeAsync(600);
    expect(port.postMessage).toHaveBeenCalledOnce();
    expect(stored).toEqual({ "credential-check:17": true });
    release();
    await vi.advanceTimersByTimeAsync(1);
    expect(port.postMessage).toHaveBeenLastCalledWith(removed ? "stopped" : { phase: "unknown", code: "CC-01" });
    expect(stored).toEqual(removed ? {} : { "credential-check:17": true });
    expect(submit).not.toHaveBeenCalled();
  });

  it.each(["portal", "timeout", "cancelled"])("hands split forms to the user until %s without sending inputs", async outcome => {
    const code = "CC-04-D6";
    const { check, results, stored, chrome, executeScript } = setup([null, ...Array(7).fill(code), "portal"]);
    let cancelled = false;
    const result = check(() => cancelled);
    await vi.advanceTimersByTimeAsync(5000);
    expect(results).toEqual([{ phase: "manual", code }]);
    expect(stored).toEqual({ "credential-check:17": true });
    expect(executeScript).toHaveBeenCalledTimes(8);
    if (outcome === "portal") chrome.tabs.get.mockResolvedValue({ url: "https://koan.osaka-u.ac.jp/campusweb/fixture", status: "complete" });
    cancelled = outcome === "cancelled";
    await vi.advanceTimersByTimeAsync(121000);
    expect(await result).toEqual(outcome === "portal" ? "manualReturn" : cancelled ? "cancelled" : { phase: "timeout", code });
    expect(executeScript.mock.calls.every(([call]) => call.func.name === "inspectLoginPage")).toBe(true);
    expect(stored).toEqual({});
  });

  it("detects separate owners and a detached button after the three forms render", async () => {
    const { context, origin, form, fields, action, LoginSubmit } = makeForm();
    const inspect = () => context.inspectLoginPage(origin);
    const other = new context.HTMLFormElement();
    const third = new context.HTMLFormElement();
    context.document.forms.push(other, third);
    fields.USER_PASSWORD.form = other;
    action.form = null;
    expect(inspect()).toBe("login-detached");
    expect(await context.prepareCheck(origin, values.id, values.password, "attempt", true)).toBe(true);
    expect(fields.USER_ID.value).toBe(values.id);
    expect(fields.USER_PASSWORD.value).toBe(values.password);
    expect(context.submitIdp(origin, "detached")).toEqual({ started: true, method: "LoginSubmit" });
    expect(LoginSubmit).toHaveBeenCalledOnce();
    fields.USER_ID.value = "";
    fields.USER_PASSWORD.value = "";
    // Without a valid cmdForm, detached 3-form layouts still report CC-04-D6.
    const originalQsa = context.document.querySelectorAll;
    context.document.querySelectorAll = selector => selector.startsWith("form") ? [] : originalQsa(selector);
    expect(inspect()).toBe("CC-04-D6");
    context.document.querySelectorAll = originalQsa;
    action.form = form;
    expect(inspect()).toBe("CC-04-D2");
    fields.USER_PASSWORD.form = form;
    action.form = other;
    expect(inspect()).toBe("CC-04-D3");
    action.form = null;
    expect(inspect()).toBe("CC-04-D5");
    expect(fields.USER_ID.value).toBe("");
    expect(fields.USER_PASSWORD.value).toBe("");
  });

  it("detects dedicated IdP error pages even without a password input", () => {
    const { context, origin } = makeForm();
    context.document.querySelector = () => null;
    context.document.body = {
      innerText: "認証エラー\nログインできません。「大阪大学個人ID」または「パスワード」が誤っている可能性があります。",
    };
    expect(context.inspectLoginPage(origin, "https://auth-mfa.auth.osaka-u.ac.jp", "https://koan.osaka-u.ac.jp")).toBe("rejected");
  });

  function makeForm(withNavigation = true) {
    const { chrome, context } = harness();
    const listeners = {};
    const addEventListener = (name, callback) => { listeners[name] = callback; };
    class Form {
      actualMethod = "post";
      actualAction = idp;
      get method() { return this.actualMethod; }
      get action() { return this.actualAction; }
    }
    const form = Object.assign(new Form(), { addEventListener });
    class Input {
      constructor(name) { this.name = name; this.form = form; this.value = ""; }
      dispatchEvent() {}
      matches(selector) { return selector === ":disabled" && this.disabled; }
      hasAttribute() { return false; }
    }
    const fields = { USER_ID: new Input("id"), USER_PASSWORD: new Input("password") };
    const action = new Input("submit");
    const LoginSubmit = vi.fn();
    chrome.runtime.sendMessage = vi.fn(async () => {});
    Object.assign(context, {
      location: new URL(idp), Event, HTMLInputElement: Input, HTMLFormElement: Form, LoginSubmit,
      window: { navigation: withNavigation ? { addEventListener } : undefined },
      NavigateEvent: { prototype: { formData: null } },
      document: {
        forms: [form], getElementById: name => fields[name], querySelector: () => action,
        querySelectorAll: selector => selector.startsWith("#") ? [fields[selector.slice(1)]] :
          selector.startsWith("form") ? [form] : [action],
      },
    });
    const origin = new URL(idp).origin;
    const prepare = () => context.prepareCheck(origin, values.id, values.password, "attempt");
    return { chrome, context, fields, form, action, listeners, LoginSubmit, origin, prepare };
  }

  it.each([
    ["CC-04-A", f => { f.context.location = new URL("https://example.invalid/"); }],
    ["CC-04-B", f => { delete f.fields.USER_ID; }],
    ["CC-04-C", f => { f.context.document.querySelector = () => null; }],
    ["CC-04-D8", f => { f.action.form = null; }],
    ["CC-04-E", f => { f.action.disabled = true; }],
    ["CC-04-F", f => { f.form.actualMethod = "get"; }],
    ["CC-04-G", f => { f.form.actualAction = "https://example.invalid/"; }],
    ["CC-04-G", f => { f.action.formAction = "https://example.invalid/"; f.action.hasAttribute = key => key === "formaction"; }],
    ["CC-04-H", f => { f.fields.USER_ID.value = "other"; }],
    ["CC-04-I", f => { f.fields.USER_PASSWORD.value = "other"; }],
    ["CC-04-J", f => { f.fields.USER_ID.dispatchEvent = () => { f.fields.USER_ID.value = ""; }; }],
    ["CC-04-K", f => { f.context.document.querySelector = () => { throw new Error("private"); }; }],
    ["CC-04-N", f => { f.fields.USER_PASSWORD.disabled = true; }],
  ])("stops with %s on a form mismatch", async (code, mutate) => {
    vi.useFakeTimers();
    const fixture = makeForm();
    mutate(fixture);
    const result = fixture.prepare();
    await vi.advanceTimersByTimeAsync(3000);
    expect(await result).toBe(code);
    expect(fixture.LoginSubmit).not.toHaveBeenCalled();
    if (["CC-04-F", "CC-04-G", "CC-04-I"].includes(code)) expect(fixture.fields.USER_ID.value).toBe("");
  });

  it("uses the same official action but never falls back from a check to saved mode", () => {
    const { context, origin, LoginSubmit, action } = makeForm();
    action.form = null;
    expect(context.submitIdp(origin, "check").started).toBe(false);
    expect(context.submitIdp(origin, undefined).started).toBe(false);
    expect(context.submitIdp("https://example.invalid", "saved").started).toBe(false);
    expect(LoginSubmit).not.toHaveBeenCalled();
    expect(context.submitIdp(origin, "saved")).toEqual({ started: true, method: "LoginSubmit" });
    expect(LoginSubmit).toHaveBeenCalledOnce();
  });

  it("does not overwrite autofill triggered by the ID change", async () => {
    const { fields, prepare } = makeForm();
    fields.USER_ID.dispatchEvent = () => { fields.USER_PASSWORD.value = "other"; };
    expect(await prepare()).toBe("CC-04-I");
    expect(fields.USER_PASSWORD.value).toBe("other");
  });

  it("waits for validation without modifying existing matching values or trusting named controls", async () => {
    vi.useFakeTimers();
    const { fields, action, prepare, form } = makeForm();
    Object.defineProperties(form, { action: { value: {} }, method: { value: {} } });
    fields.USER_ID.value = values.id;
    fields.USER_ID.dispatchEvent = vi.fn();
    action.disabled = true;
    fields.USER_PASSWORD.dispatchEvent = event => {
      if (event.type === "input") setTimeout(() => { action.disabled = false; }, 250);
    };
    const result = prepare();
    await vi.advanceTimersByTimeAsync(500);
    expect(await result).toBe(true);
    expect(fields.USER_ID.dispatchEvent).not.toHaveBeenCalled();
    expect(fields.USER_PASSWORD.value).toBe(values.password);
  });

  it.each([
    ["CC-04-K", () => [{ error: "not for display" }]],
    ["CC-04-L", () => []],
    ["CC-04-L", () => [{ result: "CC-04-I extra" }]],
    ["CC-04-M", async () => { throw new Error("not for display"); }],
  ])("does not expose injection errors or repeat preparation for %s", async (code, prepare) => {
    const { check, executeScript, submit } = setup([]);
    executeScript.mockResolvedValueOnce([{ result: "login" }]).mockImplementationOnce(prepare);
    const result = check();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toEqual({ phase: "unknown", code });
    expect(executeScript).toHaveBeenCalledTimes(2);
    expect(submit).not.toHaveBeenCalled();
  });

  it("polls an incomplete form only until it renders, then acts once", async () => {
    const { check, executeScript, submit } = setup(["login", "portal"]);
    executeScript.mockResolvedValueOnce([{ result: "login" }]).mockResolvedValueOnce([{ result: "CC-04-C" }]);
    const result = check();
    await vi.advanceTimersByTimeAsync(2000);
    expect(await result).toBe("complete");
    expect(submit).toHaveBeenCalledOnce();
  });

  it("bounds rendering checks even if a control never appears", async () => {
    const { check, executeScript, submit } = setup([]);
    executeScript.mockImplementation(async ({ func }) => [{ result: func.name === "prepareCheck" ? "CC-04-B" : "login" }]);
    const result = check();
    await vi.advanceTimersByTimeAsync(4000);
    expect(await result).toEqual({ phase: "unknown", code: "CC-04-B" });
    expect(executeScript).toHaveBeenCalledTimes(14);
    expect(submit).not.toHaveBeenCalled();
  });

  it.each([true, false])("only reports the matching browser submission (Navigation API %s)", async withNavigation => {
    const { chrome, context, listeners, LoginSubmit, origin, prepare } = makeForm(withNavigation);
    expect(await prepare()).toBe(true);
    expect(context.submitIdp(origin, "check")).toEqual({ started: true, method: "LoginSubmit" });
    expect(LoginSubmit).toHaveBeenCalledOnce();
    const event = { isTrusted: true, formData: new Map(Object.entries(values)), destination: { url: idp } };
    if (withNavigation) {
      listeners.navigate({ ...event, formData: null });
      listeners.navigate({ ...event, defaultPrevented: true });
      listeners.navigate({ ...event, destination: { url: "https://example.org/" } });
      listeners.navigate({ ...event, formData: new Map() });
    } else {
      listeners.formdata(event);
      listeners.submit({ isTrusted: true, defaultPrevented: true, eventPhase: Event.NONE });
      listeners.formdata(event);
      listeners.submit({ isTrusted: true, defaultPrevented: false, eventPhase: Event.NONE });
    }
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
    (listeners.navigate ?? listeners.formdata)(event);
    expect(chrome.runtime.sendMessage.mock.calls).toEqual([[{ type: "credential-check-post", token: "attempt" }]]);
  });

  it("waits for delayed form data even when the injection response was lost", async () => {
    const { check, submit, notify, executeScript, chrome } = setup(["login", "portal"]);
    submit.mockImplementation(() => {
      setTimeout(notify, 850);
      throw new Error("synthetic navigation");
    });
    const result = check();
    await vi.advanceTimersByTimeAsync(1000);
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toBe("complete");
    expect(submit).toHaveBeenCalledOnce();
    const action = executeScript.mock.calls.find(([request]) => request.world === "MAIN")[0];
    expect(action.args).toEqual([new URL(idp).origin, "check"]);
    expect(chrome.runtime.onMessage.listeners.size).toBe(1);
  });

  it("ignores unrelated notifications and never infers success from a click or a portal alone", async () => {
    const { check, submit, notify } = setup(["login", "portal"]);
    submit.mockImplementation(() => {
      notify({ tab: { id: 18 } });
      notify({ frameId: 1 });
      notify({ url: "https://example.org/" });
      notify({}, "another-attempt");
      return true;
    });
    const result = check();
    await vi.advanceTimersByTimeAsync(6000);
    expect(await result).toEqual({ phase: "unknown", code: "CC-06" });
    expect(submit).toHaveBeenCalledOnce();
  });

  it("retries a transient read failure after submission without repeating the action", async () => {
    const { check, submit, executeScript } = setup(["login", "portal"]);
    const result = check();
    await vi.advanceTimersByTimeAsync(500);
    executeScript.mockRejectedValueOnce(new Error("navigation"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toBe("complete");
    expect(submit).toHaveBeenCalledOnce();
  });

  it("returns only a fixed code after repeated read errors", async () => {
    const { check, executeScript, submit } = setup([]);
    executeScript.mockRejectedValue(new Error("must not escape the worker"));
    const result = check();
    await vi.advanceTimersByTimeAsync(1500);
    expect(await result).toEqual({ phase: "unknown", code: "CC-03" });
    expect(submit).not.toHaveBeenCalled();
  });

  it("handles cancellation before entering the form", async () => {
    const { check, submit, chrome } = setup(["login"]);
    let cancelled = false;
    const result = check(() => cancelled);
    await vi.advanceTimersByTimeAsync(100);
    cancelled = true;
    await vi.advanceTimersByTimeAsync(500);
    expect(await result).toBe("cancelled");
    expect(submit).not.toHaveBeenCalled();
    expect(chrome.tabs.remove).toHaveBeenCalledWith(17);
  });
});
