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
    runtime: { id: sender.id, getURL: () => "chrome-extension://synthetic/", onMessage: mockEvent(), onStartup: mockEvent() },
    tabs: { onRemoved: mockEvent(), onUpdated: mockEvent(), get: vi.fn() },
    storage: { session },
    downloads,
    scripting: { executeScript },
  };
  const restart = () => {
    for (const event of [chrome.action.onClicked, chrome.runtime.onMessage, chrome.runtime.onStartup,
      chrome.tabs.onRemoved, chrome.tabs.onUpdated, chrome.downloads.onChanged]) {
      event?.listeners.clear();
    }
    const context = vm.createContext({
      URL, TextEncoder, TextDecoder, Uint8Array, Date, crypto: webcrypto, btoa, atob,
      setTimeout, clearTimeout, chrome, ...globals,
    });
    vm.runInContext(backgroundSource, context);
    return context;
  };
  const request = (message) => new Promise(resolve => chrome.runtime.onMessage.emit(message, sender, resolve));
  return { chrome, stored, session, restart, context: restart(), request };
}

afterEach(() => vi.useRealTimers());

describe("auth vault summaries", () => {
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
    const { stored, restart, request } = harness({ downloads: { onChanged, download, search, setUiOptions: ui } });
    const batch = { ...batchMessage, files: [...batchMessage.files, ...batchMessage.files] };

    expect(await request(batch)).toMatchObject({ ok: true, started: 2 });
    expect(ui.mock.calls.map(([options]) => options.enabled)).toEqual([false]);
    expect(stored.cleBatchDownloads.ids).toEqual([1, 2]);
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

  it("does not scan CLE course text for one-time passwords", () => {
    const readText = vi.fn();
    const window = {};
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
