import { backgroundHarness, memoryArea as policyArea } from "./helpers/background.mjs";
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

  it("replaces a saved MFA key only after checking the same account and record", async () => {
    const { context, request } = harness();
    let stored;
    context.readAuthRecord = async () => stored;
    context.writeAuthRecord = async record => { stored = record; };
    const account = "fixture", secret = "A".repeat(16);
    await request({ type: "auth-save", values: { enabled: true, id: account, password: "fixture",
      totpSecret: secret, mfaConsent: true, mfaEnabled: true } });
    const before = stored;
    const check = { type: "auth-check-transfer", account, replace: true };
    expect((await request({ ...check, account: "other" })).ok).toBe(false);
    const { replaceGeneration } = await request(check);
    expect(replaceGeneration).toBeTypeOf("string");
    const save = { type: "auth-import-transfer", account, replaceGeneration, consent: true, secret };
    expect((await request(save)).ok).toBe(true);
    expect(stored).toBe(before);
    const changed = { ...save, secret: "B".repeat(16) };
    expect((await request({ ...changed, consent: false })).ok).toBe(false);
    expect((await request({ ...changed, replaceGeneration: "expired" })).ok).toBe(false);
    expect(stored).toBe(before);
    expect(await request(changed)).toMatchObject({ ok: true, enabled: true, mfaEnabled: true });
    expect((await request(save)).ok).toBe(false);
    expect((await context.decryptCredentials(stored)).totpSecret).toBe(changed.secret);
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
  it("ignores unrelated updates without probing or changing stored ownership", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn();
    const { chrome, stored, session } = harness({ globals: { fetch } });
    stored["authLoginTab:koan"] = 5;
    const portal = "https://koan.osaka-u.ac.jp/campusweb/campusportal.do";
    for (const [id, url, status] of [[6, portal, "complete"], [5, cleUrl, "complete"],
      [5, portal + ".other", "complete"], [5, portal, "loading"]]) {
      chrome.tabs.onUpdated.emit(id, { status }, { id, url, status });
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(chrome.tabs.get).not.toHaveBeenCalled();
    expect(session.set).not.toHaveBeenCalled();
    expect(session.remove).not.toHaveBeenCalled();
  });

  it("resolves a matching navigation event and removes its listeners on tab close", async () => {
    vi.useFakeTimers();
    const { chrome, context } = harness();
    chrome.tabs.get.mockResolvedValue({ id: 1, status: "loading", url: cleUrl });
    const navigation = context.waitForTabUrlIncludes(1, "/document/_2_1");
    chrome.tabs.onUpdated.emit(1, { status: "complete" }, { id: 1, status: "complete", url: cleUrl });
    expect(await navigation).toMatchObject({ id: 1, url: cleUrl });
    expect(chrome.tabs.get).toHaveBeenCalledOnce();
    expect(chrome.tabs.onUpdated.listeners.size).toBe(1);

    const closed = context.waitForTabUrlIncludes(1, "/document/_2_1");
    chrome.tabs.onRemoved.emit(1);
    await expect(closed).rejects.toThrow("閉じられた");
    expect(chrome.tabs.onUpdated.listeners.size).toBe(1);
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

  it.each(["interactive", "loading"])("fills immediately but waits for the task after load (%s)", async readyState => {
    vi.useFakeTimers();
    class Input {
      get value() { return this.text ?? ""; }
      set value(value) { this.text = value; }
      dispatchEvent() {}
      closest() { return null; }
    }
    const user = new Input(), password = new Input(), button = new Input();
    const window = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
    window.top = window;
    const actions = [];
    const sendMessage = async ({ type }) => {
      actions.push(type);
      return { ok: true, credentials: { id: "fixture", password: "synthetic" }, autoSubmit: true };
    };
    const document = {
      readyState, getElementById: key => ({ USER_ID: user, USER_PASSWORD: password })[key],
      querySelector: () => button,
    };
    vm.runInNewContext(contentSource, {
      window, document, URL, Event, HTMLInputElement: Input,
      chrome: { runtime: { sendMessage } }, location: { origin: "https://ou-idp.auth.osaka-u.ac.jp" },
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(user.value).toBe("fixture");
    expect(password.value).toBe("synthetic");
    expect(actions).toEqual(["auth-credentials"]);
    user.value = " fixture ";
    document.readyState = "complete";
    window.dispatchEvent(new Event("load"));
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(actions).toEqual(["auth-credentials"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(actions).toEqual(["auth-credentials", "auth-submit-idp"]);
    await vi.advanceTimersByTimeAsync(8000);
    expect(actions).toEqual(["auth-credentials", "auth-submit-idp"]);
  });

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

describe("IdP page initialization and password reservations", () => {
  async function start(outcome) {
    vi.useFakeTimers();
    const location = new URL("https://ou-idp.auth.osaka-u.ac.jp/idp/fixture");
    const events = new EventTarget();
    class Form { get action() { return location.href; } get method() { return "post"; } }
    const page = vm.createContext({
      URL, location, document: { readyState: "interactive", querySelector: () => null, forms: { namedItem: () => new Form() } },
      Date, setTimeout, clearTimeout, HTMLFormElement: Form,
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      _submitCtrl: outcome !== "waiting",
      LoginSubmit: vi.fn(() => {
        if (outcome === "throw") throw new Error("synthetic failure");
        if (outcome !== "noop") page._submitCtrl = false;
      }),
    });
    let injected;
    const ready = new Promise(resolve => { injected = resolve; });
    const { context } = backgroundHarness({ execute: async ({ func, args, world }) => {
      expect(world).toBe("MAIN");
      const action = vm.runInContext(`(${func})`, page)(...args);
      injected();
      return [{ result: await action }];
    } });
    const state = vm.runInContext("requestState", context);
    const result = context.authResponse({ type: "auth-submit-idp" }, { ...sender, url: location.href, tab: { id: 17 }, frameId: 0 });
    await Promise.race([ready, result]);
    return { page, events, state, result, context };
  }

  it.each([
    ["the CLE form", "https://www.cle.osaka-u.ac.jp/webapps/login/", "post", true],
    ["another origin", "https://example.invalid/", "post", false],
    ["GET", "https://www.cle.osaka-u.ac.jp/webapps/login/", "get", false],
    ["missing form", null, "post", false],
    ["button GET", "https://www.cle.osaka-u.ac.jp/webapps/login/", "post", false, "get"],
  ])("checks the destination before submitting saved CLE credentials: %s", async (_, action, method, started, override) => {
    class Form { get action() { return action; } get method() { return method; } }
    class Button {
      form = action ? new Form() : null;
      click = vi.fn();
      formMethod = override;
      hasAttribute(name) { return name === "formmethod" && !!override; }
    }
    const button = new Button();
    const url = "https://www.cle.osaka-u.ac.jp/webapps/login/";
    const page = vm.createContext({ URL, HTMLElement: Button, HTMLFormElement: Form, location: new URL(url),
      document: { getElementById: () => button, querySelector: () => null } });
    const { context } = backgroundHarness({ execute: async ({ func, args }) =>
      [{ result: vm.runInContext(`(${func})`, page)(...args) }] });
    const state = vm.runInContext("requestState", context);
    const result = await context.authResponse({ type: "auth-submit-cle" }, { ...sender, url, tab: { id: 17 }, frameId: 0 });
    expect(result).toMatchObject({ ok: true, started });
    expect(button.click).toHaveBeenCalledTimes(started ? 1 : 0);
    expect(Boolean(await state.pending())).toBe(started);
  });

  it("leaves a new manual sign-in form untouched during an unresolved submission", async () => {
    const { context, result, state } = await start("submitted");
    await result;
    const pending = await state.pending();
    await expect(context.authResponse({ type: "auth-credentials" }, {
      ...sender, url: "https://ou-idp.auth.osaka-u.ac.jp/idp/fixture", tab: { id: 18 }, frameId: 0,
    })).rejects.toMatchObject({ kind: "submission" });
    expect(await state.pending()).toEqual(pending);
  });

  it("waits for the initializer and retains the reservation only after true changes to false", async () => {
    const { page, events, state, result } = await start("waiting");
    await vi.advanceTimersByTimeAsync(100);
    const pending = await state.pending();
    expect(pending).toMatchObject({ tabId: 17 });
    expect(page.LoginSubmit).not.toHaveBeenCalled();
    page.document.readyState = "complete";
    events.dispatchEvent(new Event("load"));
    await vi.advanceTimersByTimeAsync(0);
    expect(page.LoginSubmit).not.toHaveBeenCalled();
    page._submitCtrl = true;
    await vi.advanceTimersByTimeAsync(50);
    expect(await result).toEqual({ ok: true, started: true, method: "LoginSubmit" });
    expect(page.LoginSubmit).toHaveBeenCalledExactlyOnceWith("ログイン");
    expect(page._submitCtrl).toBe(false);
    expect(await state.pending()).toEqual(pending);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("releases a timed out reservation without calling LoginSubmit", async () => {
    const { page, events, state, result } = await start("waiting");
    await vi.advanceTimersByTimeAsync(4999);
    expect(await state.pending()).toMatchObject({ tabId: 17 });
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({ ok: true, started: false, method: "submit-ctrl-not-ready" });
    expect(await state.pending()).toBeFalsy();
    page._submitCtrl = true;
    events.dispatchEvent(new Event("load"));
    await vi.advanceTimersByTimeAsync(100);
    expect(page.LoginSubmit).not.toHaveBeenCalled();
  });

  it.each(["noop", "throw"])("releases the reservation on LoginSubmit %s without fallback", async outcome => {
    const { page, state, result } = await start(outcome);
    expect(await result).toEqual({ ok: true, started: false, method: "LoginSubmit-noop" });
    expect(page.LoginSubmit).toHaveBeenCalledOnce();
    expect(await state.pending()).toBeFalsy();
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
    expect(chrome.tabs.onUpdated.listeners.size).toBe(1);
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
    expect(await context.submitIdp(origin, "detached")).toEqual({ started: true, method: "LoginSubmit" });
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

  it("blocks a credential check when the complete page never enables submission", async () => {
    vi.useFakeTimers();
    const { context, origin, LoginSubmit, prepare } = makeForm();
    expect(await prepare()).toBe(true);
    context.document.readyState = "complete";
    context._submitCtrl = false;
    const action = context.submitIdp(origin, "check");
    await vi.advanceTimersByTimeAsync(5000);
    expect(await action).toEqual({ started: false, method: "submit-ctrl-not-ready" });
    expect(LoginSubmit).not.toHaveBeenCalled();
  });

  it("uses the same official action but never falls back from a check to saved mode", async () => {
    const { context, origin, LoginSubmit, action } = makeForm();
    action.form = null;
    expect((await context.submitIdp(origin, "check")).started).toBe(false);
    expect((await context.submitIdp(origin, undefined)).started).toBe(false);
    expect((await context.submitIdp("https://example.invalid", "saved")).started).toBe(false);
    expect(LoginSubmit).not.toHaveBeenCalled();
    expect((await context.submitIdp(origin, "saved")).started).toBe(false);
    context.document.forms.namedItem = () => context.document.forms[0];
    expect(await context.submitIdp(origin, "saved")).toEqual({ started: true, method: "LoginSubmit" });
    expect(LoginSubmit).toHaveBeenCalledOnce();
  });

  it.each([
    ["another origin", f => { f.form.actualAction = "https://example.invalid/"; }],
    ["GET", f => { f.form.actualMethod = "get"; }],
    ["a button override", f => { f.action.formAction = "https://example.invalid/"; f.action.hasAttribute = key => key === "formaction"; }],
    ["a method override", f => { f.action.formMethod = "get"; f.action.hasAttribute = key => key === "formmethod"; }],
  ])("does not send saved credentials to an unexpected destination (%s)", async (_, mutate) => {
    const fixture = makeForm();
    mutate(fixture);
    expect((await fixture.context.submitIdp(fixture.origin, "saved")).started).toBe(false);
    expect(fixture.LoginSubmit).not.toHaveBeenCalled();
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
    expect(await context.submitIdp(origin, "check")).toEqual({ started: true, method: "LoginSubmit" });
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

describe("late authentication controls", () => {
  afterEach(() => vi.useRealTimers());
  function delayed(flow) {
    vi.useFakeTimers();
    const observers = new Set();
    class MutationObserver {
      constructor(callback) { this.callback = callback; }
      observe() { observers.add(this); }
      disconnect() { observers.delete(this); }
    }
    class Element {
      click = vi.fn();
      classList = { contains: () => false };
      closest() { return null; }
    }
    class Input extends Element {
      get value() { return this.text || ""; }
      set value(value) { this.text = value; }
      dispatchEvent() {}
    }
    const elements = {};
    const submit = Object.assign(new Input(), { disabled: flow === "idp", textContent: "大阪大学個人IDを持っている方" });
    const sendMessage = vi.fn(async ({ type }) => {
      if (type === "auth-totp" || type.startsWith("auth-submit")) throw new Error("lost acknowledgement");
      if (sendMessage.mock.calls.length <= 2) throw new Error("transient read");
      return { ok: true, enabled: true, autoSubmit: true, credentials: { id: "fixture", password: "synthetic" } };
    });
    const window = { addEventListener() {}, setTimeout, clearTimeout };
    window.top = window;
    vm.runInNewContext(readFileSync("public/auth-content.js", "utf8"), {
      window, Event, Date, MutationObserver, HTMLElement: Element, HTMLInputElement: Input, crypto: webcrypto,
      chrome: { runtime: { sendMessage } },
      location: { origin: ["cle", "saml"].includes(flow) ? "https://www.cle.osaka-u.ac.jp" : "https://ou-idp.auth.osaka-u.ac.jp" },
      document: {
        documentElement: {}, title: "", body: { textContent: "認証コード" }, contains: () => true,
        getElementById: key => elements[key], querySelector: key => elements[key], querySelectorAll: () => [],
      },
    });
    const mutate = () => [...observers].forEach(observer => observer.callback());
    const show = () => {
      Object.assign(elements, {
        idp: { USER_ID: new Input(), USER_PASSWORD: new Input(), 'input[name="cmdForm.Submit"]': submit },
        cle: { user_id: new Input(), password: new Input(), "entry-login": submit },
        saml: { loginsaml: submit },
        otp: { OTP_CODE: new Input() },
      }[flow]);
      mutate();
      mutate();
    };
    return { show, mutate, submit, observers, actions: () => sendMessage.mock.calls.map(([m]) => m.type) };
  }

  it.each(["saml", "cle", "idp", "otp"])("starts delayed %s once and retries only failed reads", async flow => {
    const f = delayed(flow);
    await vi.advanceTimersByTimeAsync(4900);
    f.show();
    await vi.advanceTimersByTimeAsync(400);
    const read = flow === "saml" ? "auth-auto-login-state" : "auth-credentials";
    const reads = [read, read, read];
    if (flow === "idp") {
      expect(f.actions()).toEqual(reads);
      f.submit.disabled = false;
      f.mutate();
    }
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.actions()).toEqual(flow === "otp" ? ["auth-totp"] : flow === "saml" ? reads : [...reads, "auth-submit-" + flow]);
    if (flow === "saml") expect(f.submit.click).toHaveBeenCalledOnce();
    expect(f.observers.size).toBe(0);
  });

  it("stops waiting after five seconds or 2.5 seconds of disabled submit", async () => {
    const missing = delayed("cle");
    await vi.advanceTimersByTimeAsync(5000);
    missing.show();
    expect(missing.actions()).toEqual([]);
    const disabled = delayed("idp");
    disabled.show();
    await vi.advanceTimersByTimeAsync(2800);
    disabled.submit.disabled = false;
    disabled.mutate();
    expect(disabled.observers.size).toBe(0);
    expect(disabled.actions()).not.toContain("auth-submit-idp");
  });
});

describe("tab navigation contracts", () => {
  it.each(["initial", "update"])("rejects an exception during the %s tab check and unsubscribes", async phase => {
    vi.useFakeTimers();
    const { chrome, context } = harness();
    chrome.tabs.get.mockResolvedValue({ id: 5, phase: "initial" });
    const result = context.waitForTab(5, tab => {
      if (tab.phase === phase) throw new Error("synthetic predicate failure");
      return false;
    }, 5000, "closed", "timeout");
    if (phase === "update") {
      await vi.advanceTimersByTimeAsync(0);
      chrome.tabs.onUpdated.emit(5, {}, { id: 5, phase });
    }
    await expect(result).rejects.toThrow("synthetic predicate failure");
    expect(chrome.tabs.onUpdated.listeners.size).toBe(1);
    expect(chrome.tabs.onRemoved.listeners.size).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits through blank and pending complete states before accepting a committed tab", async () => {
    vi.useFakeTimers();
    const { chrome, context } = harness();
    const tab = { id: 4, status: "complete" };
    chrome.tabs.get.mockResolvedValue({ ...tab, url: "about:blank" });
    const result = context.waitForTabComplete(4);
    await vi.advanceTimersByTimeAsync(0);
    chrome.tabs.onUpdated.emit(4, {}, { ...tab, url: cleUrl, pendingUrl: cleUrl });
    await vi.advanceTimersByTimeAsync(0);
    expect(chrome.tabs.onUpdated.listeners.size).toBe(2);
    chrome.tabs.onUpdated.emit(4, {}, tab);
    expect(await result).toEqual(tab);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("scans a CLE document without any existing source tab and closes the scan tab", async () => {
    const executeScript = vi.fn(async () => [{ result: [{ name: "fixture.pdf" }] }]);
    const { chrome, request } = harness({ executeScript });
    chrome.tabs.query = vi.fn(async () => []);
    chrome.tabs.create = vi.fn(async () => ({ id: 8 }));
    chrome.tabs.get.mockResolvedValue({ id: 8, url: cleUrl, status: "complete" });
    chrome.tabs.remove = vi.fn(async () => {});
    expect(await request({ type: "cle-document-files", courseId: "_1_1", contentIds: ["_2_1"] }))
      .toEqual({ ok: true, files: [{ name: "fixture.pdf", contentId: "_2_1" }] });
    expect(chrome.tabs.query).not.toHaveBeenCalled();
    expect(chrome.tabs.create).toHaveBeenCalledWith({ active: false, url: expect.stringContaining(cleUrl) });
    expect(executeScript.mock.calls[0][0].target.tabId).toBe(8);
    expect(chrome.tabs.remove).toHaveBeenCalledExactlyOnceWith(8);
  });

  it("opens a new active tab when the CLE login tab closes before update", async () => {
    const { chrome, context } = harness();
    context.ensureCleLogin = async () => ({ ok: true, loginStarted: true, tabId: 7 });
    chrome.tabs.update = vi.fn().mockRejectedValue(new Error("synthetic closed tab"));
    chrome.tabs.create = vi.fn(async () => ({ id: 8 }));
    expect(await context.openAuthenticatedUrl(cleUrl, sender)).toEqual({ ok: true, tabId: 8 });
    expect(chrome.tabs.update).toHaveBeenCalledWith(7, { url: cleUrl, active: true });
    expect(chrome.tabs.create).toHaveBeenCalledExactlyOnceWith({ url: cleUrl, active: true });
  });
});

describe("shared KOAN portal creation", () => {
  const portal = "https://koan.osaka-u.ac.jp/campusweb/campusportal.do";
  const owner = id => ({ ...sender, tab: { id } });
  function portalHarness() {
    vi.useFakeTimers();
    const executeScript = vi.fn(async () => [{ result: { ok: true, status: 200, url: portal, text: "fixture" } }]);
    const h = harness({ executeScript });
    const tab = { id: 31, active: false, status: "complete", url: "about:blank", pendingUrl: portal + "?page=main" };
    const { tabs } = h.chrome;
    tabs.query = vi.fn(async () => []);
    tabs.create = vi.fn(async () => ({ ...tab }));
    tabs.get.mockImplementation(async id => id === tab.id ? { ...tab } : null);
    tabs.remove = vi.fn(async () => {});
    const fetch = id => new Promise(resolve => h.chrome.runtime.onMessage.emit(
      { type: "koan-fetch", request: { url: portal } }, owner(id), resolve));
    return { ...h, tabs, tab, fetch, executeScript };
  }

  it("shares a single loading portal across fetches and dashboards until the final release", async () => {
    const { tabs, tab, context, fetch, executeScript } = portalHarness();
    const requests = [fetch(1), fetch(2), context.ensureKoanTab(owner(3))];
    await vi.advanceTimersByTimeAsync(0);
    requests.push(context.ensureKoanTab(owner(4)));
    await vi.advanceTimersByTimeAsync(0);
    expect(tabs.create).toHaveBeenCalledOnce();
    expect(executeScript).not.toHaveBeenCalled();
    tab.url = portal + ";fixture=synthetic?page=main";
    delete tab.pendingUrl;
    tabs.onUpdated.emit(tab.id, { status: "complete" }, { ...tab });
    const results = await Promise.all(requests);
    expect(results.map(item => item.tabId ?? item.id)).toEqual([31, 31, 31, 31]);
    expect(executeScript).toHaveBeenCalledTimes(2);
    for (const id of [1, 2, 3]) await context.releaseGradeTabs(id);
    expect(tabs.remove).not.toHaveBeenCalled();
    await context.releaseGradeTabs(4);
    expect(tabs.remove).toHaveBeenCalledExactlyOnceWith(31);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cleans up a timed-out background fetch and permits a new creation", async () => {
    const { tabs, tab, context, fetch } = portalHarness();
    const requests = [fetch(1), fetch(2)];
    await vi.advanceTimersByTimeAsync(7000);
    expect((await Promise.all(requests)).every(result => !result.ok)).toBe(true);
    expect(tabs.remove).toHaveBeenCalledExactlyOnceWith(31);
    tab.url = portal;
    delete tab.pendingUrl;
    expect(await context.ensureKoanTab(owner(3))).toMatchObject({ id: 31 });
    expect(tabs.create).toHaveBeenCalledTimes(2);
    await context.releaseGradeTabs(3);
    expect(tabs.remove).toHaveBeenCalledTimes(2);
  });

  it.each([{ active: true }, { pinned: true }, { pendingUrl: "https://example.invalid/fixture" },
    { url: "https://koan.osaka-u.ac.jp/other", pendingUrl: undefined }])(
    "keeps a portal taken over during a timeout %o", async changes => {
      const { tabs, tab, context } = portalHarness();
      const result = context.ensureKoanTab(owner(1)).catch(error => error);
      await vi.advanceTimersByTimeAsync(0);
      Object.assign(tab, { status: "loading" }, changes);
      await vi.advanceTimersByTimeAsync(15000);
      expect((await result).message).toContain("読み込み");
      expect(tabs.remove).not.toHaveBeenCalled();
    });

  it.each(["idle", "reserved", "active", "pinned", "leaving", "mfa"])(
    "cleans up a failed temporary portal redirected to the IdP (%s)", async mode => {
      const { tabs, tab, context } = portalHarness();
      const result = context.ensureKoanTab(owner(1)).catch(error => error);
      await vi.advanceTimersByTimeAsync(0);
      tab.url = "https://ou-idp.auth.osaka-u.ac.jp/fixture";
      delete tab.pendingUrl;
      if (mode === "reserved") await vm.runInContext('requestState.reserve("fixture", 31, "password", "token")', context);
      if (mode === "active") tab.active = true;
      if (mode === "pinned") tab.pinned = true;
      if (mode === "leaving") tab.pendingUrl = "https://example.invalid/fixture";
      if (mode === "mfa") tab.pendingUrl = "https://auth-mfa.auth.osaka-u.ac.jp/fixture";
      await vi.advanceTimersByTimeAsync(15000);
      expect(await result).toHaveProperty("message");
      if (["idle", "mfa"].includes(mode)) expect(tabs.remove).toHaveBeenCalledExactlyOnceWith(31);
      else expect(tabs.remove).not.toHaveBeenCalled();
    });

  it("leaves a timed-out portal with another borrower and preserves unrelated loans", async () => {
    const { tabs, tab, context, stored } = portalHarness();
    await context.borrowGradeTab(32, owner(1), true);
    const result = context.ensureKoanTab(owner(1)).catch(error => error);
    await vi.advanceTimersByTimeAsync(0);
    await context.borrowGradeTab(tab.id, owner(2));
    await vi.advanceTimersByTimeAsync(15000);
    expect((await result).message).toContain("読み込み");
    expect(stored.gradeTabBorrowers).toEqual({ 31: [2], 32: [1] });
    expect(tabs.remove).not.toHaveBeenCalled();
  });
});

describe("dashboard refresh and onboarding", () => {
  it("allows repeated compatibility claims and restricts resets to extension pages", async () => {
    vi.useFakeTimers();
    const { context, request, stored } = harness();
    const claim = () => request({ type: "auth-claim-dashboard-refresh" });
    const clear = { type: "auth-clear-dashboard-refresh" };
    stored.dashboardRefreshAttempt = Date.now() + 90_000;
    expect(await claim()).toEqual({ ok: true, allowed: true, retryAfterMs: 0 });
    await expect(context.authResponse(clear, { ...sender, url: cleUrl })).rejects.toThrow();
    vi.advanceTimersByTime(1000);
    expect(await claim()).toMatchObject({ allowed: true, retryAfterMs: 0 });
    expect(await Promise.all([request(clear), claim(), claim()])).toEqual([
      { ok: true }, { ok: true, allowed: true, retryAfterMs: 0 }, { ok: true, allowed: true, retryAfterMs: 0 },
    ]);
    await request(clear);
    expect(stored).not.toHaveProperty("dashboardRefreshAttempt");
  });

  it("replaces an MFA-only record once and preserves its encrypted fields", async () => {
    const { context, request } = harness();
    let record;
    context.readAuthRecord = async () => record;
    context.writeAuthRecord = vi.fn(async value => { record = value; });
    const mfa = { totpSecret: "A".repeat(16), temporaryCancelCode: "fixture", mfaConsent: true };
    await context.saveCredentials({ ...mfa, id: "", password: "" }, { enabled: false, mfaEnabled: false });
    context.writeAuthRecord.mockClear();
    const save = () => request({ type: "auth-save", values: {
      enabled: true, id: "synthetic", password: "fixture", createOnly: true,
    } });
    const results = await Promise.all([save(), save()]);
    expect(results.map(r => r.ok)).toEqual([true, false]);
    expect(context.writeAuthRecord).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ configured: true }), false);
    expect(await context.decryptCredentials(record)).toMatchObject({ ...mfa, id: "synthetic", password: "fixture" });
  });
});

describe("tab transport recovery", () => {
  const portal = "https://koan.osaka-u.ac.jp/campusweb/campusportal.do";
  const auth = "https://ou-idp.auth.osaka-u.ac.jp/fixture";
  const mfa = "https://auth-mfa.auth.osaka-u.ac.jp/fixture";
  const tab = { id: 7, status: "complete", url: cleUrl };

  it("treats a SAML navigation during a CLE probe as not ready", async () => {
    const fetch = vi.fn();
    const { context } = harness({ globals: { location: { origin: new URL(auth).origin }, fetch } });
    const result = await context.fetchCleProbe(cleUrl, new URL(cleUrl).origin);
    expect(result).toEqual({ wrongOrigin: true, contentType: "", ok: false });
    expect(await context.validateCleProbe(result)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("probes directly after the tab injection fails", async () => {
    const executeScript = vi.fn().mockRejectedValue(new Error("fixture"));
    const { context, chrome } = harness({ executeScript });
    chrome.tabs.query = async () => [tab];
    context.probeCleDirect = vi.fn(async () => true);
    expect(await context.checkCleSession()).toEqual({ loggedIn: true });
    expect(executeScript.mock.calls[0][0].injectImmediately).toBe(true);
    expect(context.probeCleDirect).toHaveBeenCalledOnce();
  });

  it.each([["network", 500], ["limited", 429], ["maintenance", 503], ["permission", 403],
    ["credentials", 0], ["submission", 0], ["storage", 0], ["structure", 0]])(
    "preserves %s failures over another tab's network error", async (kind, status) => {
      const { context, chrome } = harness();
      chrome.tabs.query = async () => [tab, { ...tab, id: 8 }];
      context.cleApiReady = async id => { throw id === 7 ? { kind: "network" } : { kind, status }; };
      context.probeCleDirect = vi.fn();
      await expect(context.checkCleSession()).rejects.toMatchObject({ kind, status });
      expect(context.probeCleDirect).not.toHaveBeenCalled();
    },
  );

  it.each([auth, mfa, "https://example.invalid/"])("never injects into a portal redirected to %s", async url => {
    const { chrome, request } = harness();
    chrome.tabs.query = async () => [];
    chrome.tabs.create = async () => ({ id: tab.id });
    chrome.tabs.get.mockResolvedValue({ ...tab, url });
    chrome.tabs.remove = vi.fn();
    const result = await request({ type: "koan-fetch", request: { url: portal } });
    expect(result).toMatchObject({ ok: false, kind: url === auth || url === mfa ? "authentication" : "network" });
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(chrome.tabs.remove).not.toHaveBeenCalled();
  });

  it.each([auth, mfa, "closed"])("aborts a document scan on %s", async url => {
    const { chrome, request } = harness();
    chrome.tabs.create = async () => tab;
    chrome.tabs.update = vi.fn();
    chrome.tabs.remove = vi.fn(async () => {});
    if (url === "closed") chrome.tabs.get.mockRejectedValue(new Error("fixture"));
    else chrome.tabs.get.mockResolvedValue({ ...tab, pendingUrl: url, status: "loading" });
    const result = await request({ type: "cle-document-files", courseId: "_1_1", contentIds: ["_2_1", "_3_1"] });
    expect(result).toMatchObject(url === "closed" ? { ok: false, error: expect.stringContaining("閉じ") }
      : { ok: false, kind: "authentication" });
    expect(chrome.tabs.update).not.toHaveBeenCalled();
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(chrome.tabs.remove).toHaveBeenCalledExactlyOnceWith(tab.id);
  });

  it.each(["redirect", "closed"])("interrupts stalled attachment extraction on %s", async reason => {
    vi.useFakeTimers();
    const executeScript = vi.fn(() => new Promise(() => {}));
    const { chrome, request } = harness({ executeScript });
    chrome.tabs.get.mockResolvedValue(tab);
    chrome.tabs.create = async () => tab;
    chrome.tabs.update = vi.fn();
    chrome.tabs.remove = vi.fn(async () => {});
    const scan = request({ type: "cle-document-files", courseId: "_1_1", contentIds: ["_2_1", "_3_1"] });
    await vi.advanceTimersByTimeAsync(0);
    expect(executeScript).toHaveBeenCalledOnce();
    if (reason === "redirect") chrome.tabs.onUpdated.emit(tab.id, {}, { ...tab, url: auth });
    else chrome.tabs.onRemoved.emit(tab.id);
    expect(await scan).toMatchObject(reason === "redirect" ? { ok: false, kind: "authentication" }
      : { ok: false, error: expect.stringContaining("閉じ") });
    expect(chrome.tabs.update).not.toHaveBeenCalled();
    expect(chrome.tabs.onUpdated.listeners.size).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([["koan-fetch", portal], ["cle-fetch", cleUrl]])("flags only renderer failures for %s", async (type, url) => {
    vi.useFakeTimers();
    const executeScript = vi.fn().mockRejectedValueOnce(new Error("fixture")).mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ result: { status: 500 } }]).mockImplementation(() => new Promise(() => {}));
    const { chrome, request } = harness({ executeScript });
    chrome.tabs.get.mockResolvedValue({ ...tab, url });
    const start = () => request({ type, tabId: tab.id, request: { url } });
    const failed = { ok: false, kind: "network", tabUnresponsive: true, error: expect.stringContaining("応答しませんでした") };
    expect(await start()).toMatchObject(failed);
    expect(await start()).toMatchObject(failed);
    const server = await start();
    expect(server).toMatchObject({ ok: false, status: 500 });
    expect(server).not.toHaveProperty("tabUnresponsive");
    const stalled = start();
    await vi.advanceTimersByTimeAsync(21_000);
    expect(await stalled).toMatchObject(failed);
  });

  it.each(["cle-visible-files", "cle-head-batch"])("injects %s immediately with a 15s limit", async type => {
    vi.useFakeTimers();
    const executeScript = vi.fn(() => new Promise(() => {}));
    const { chrome, request } = harness({ executeScript });
    chrome.tabs.get.mockResolvedValue(tab);
    chrome.tabs.query = async () => [tab];
    const done = vi.fn();
    const task = request({ type, tabId: tab.id, urls: [cleUrl] }).then(done);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(executeScript.mock.calls[0][0].injectImmediately).toBe(true);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await task;
    expect(done).toHaveBeenCalledOnce();
  });
});
