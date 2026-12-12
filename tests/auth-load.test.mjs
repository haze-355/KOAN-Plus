import { memoryArea as policyArea } from "./helpers/background.mjs";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const source = readFileSync("public/background.js", "utf8");
const portalUrl = "https://koan.osaka-u.ac.jp/campusweb/campusportal.do?page=main";
const cleUrl = "https://www.cle.osaka-u.ac.jp/ultra";
const otpUrl = "https://ou-idp.auth.osaka-u.ac.jp/idp/synthetic-otp";
const mfaUrl = "https://auth-mfa.auth.osaka-u.ac.jp/synthetic-otp";
const sender = { id: "synthetic", url: "chrome-extension://synthetic/index.html" };
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function tabEvent() {
  const listeners = new Set();
  return {
    addListener: (listener) => listeners.add(listener),
    removeListener: (listener) => listeners.delete(listener),
    fire: (...args) => { for (const listener of listeners) listener(...args); },
    listeners,
  };
}

function harness({ fetch = vi.fn(), executeScript = vi.fn() } = {}) {
  const tabs = new Map();
  const onUpdated = tabEvent();
  const onRemoved = tabEvent();
  const get = vi.fn(async id => {
    if (!tabs.has(id)) throw new Error("synthetic closed tab");
    return { ...tabs.get(id) };
  });
  const create = vi.fn(async () => {
    const tab = { id: 1, url: otpUrl, status: "complete" };
    tabs.set(tab.id, tab);
    return tab;
  });
  const remove = vi.fn(async (id) => {
    tabs.delete(id);
    onRemoved.fire(id);
  });
  const chrome = {
    action: { onClicked: tabEvent() },
    runtime: { id: "synthetic", getURL: () => "chrome-extension://synthetic/", onMessage: tabEvent() },
    tabs: { get, create, remove, onUpdated, onRemoved,
      query: vi.fn(async ({ url }) => [...tabs.values()].filter(tab => tab.url.startsWith(url.slice(0, -1)))),
    },
    scripting: { executeScript },
  };
  const context = vm.createContext({ URL, TextEncoder, TextDecoder, Date, AbortController, setTimeout, clearTimeout, fetch, chrome });
  context.chrome.storage ??= {};
  context.chrome.storage.local ??= policyArea();
  vm.runInContext(readFileSync("public/response-policy.js", "utf8"), context);
  vm.runInContext(source, context);
  const readRecord = vi.fn(async () => null);
  context.readAuthRecord = readRecord;
  return {
    chrome, context, readRecord, tabs, onUpdated, onRemoved,
    navigate(id, url, status = "complete") {
      const tab = { ...tabs.get(id), url, status };
      tabs.set(id, tab);
      onUpdated.fire(id, { url, status }, tab);
    },
  };
}

function loginHarness(ready = false) {
  const base = harness();
  const probe = vi.fn(async () => ({ ok: ready, text: "synthetic portal", url: portalUrl }));
  base.context.probeKoanLogin = probe;
  return { ...base, login: () => base.context.ensureKoanLogin(sender), probe, open: base.chrome.tabs.create };
}

describe("KOAN authentication polling", () => {
  it("limits a 90-second login wait to 19 portal checks", async () => {
    vi.useFakeTimers();
    const { login, probe } = loginHarness();
    const result = login().catch(error => error);
    await vi.advanceTimersByTimeAsync(4999);
    expect(probe).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(probe).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(85_000);
    expect((await result).message).toContain("完了していません");
    expect(probe).toHaveBeenCalledTimes(19);
  });

  it("returns a ready session immediately without delaying or opening a login tab", async () => {
    vi.useFakeTimers();
    const { login, probe, open } = loginHarness(true);
    expect(await login()).toMatchObject({ ok: true, loginStarted: false });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("detects completion on the next five-second probe and then stops polling", async () => {
    vi.useFakeTimers();
    const { login, probe } = loginHarness();
    probe.mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true, text: "fixture", url: portalUrl });
    const result = login();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await result).toMatchObject({ ok: true, loginStarted: true });
    await vi.advanceTimersByTimeAsync(90_000);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("still detects a closed login tab within one second without another network request", async () => {
    vi.useFakeTimers();
    const { login, probe, chrome, onUpdated, onRemoved } = loginHarness();
    const result = login().catch(error => error);
    await vi.advanceTimersByTimeAsync(0);
    await chrome.tabs.remove(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(onUpdated.listeners.size).toBe(0);
    expect(onRemoved.listeners.size).toBe(1);
    expect((await result).message).toContain("閉じられた");
    expect(probe).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("authentication request sharing without a result cache", () => {
  it("twenty simultaneous KOAN checks send one request and a later check observes logout", async () => {
    const response = deferred();
    const fetch = vi.fn().mockReturnValueOnce(response.promise).mockResolvedValue({
      ok: false, status: 401, url: portalUrl, text: async () => "<p>Login</p>",
    });
    const probe = harness({ fetch }).context.probeKoanLogin;
    const checks = Array.from({ length: 20 }, () => probe());
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    response.resolve({ ok: true, url: portalUrl, text: async () => '<div id="portal-body"></div>' });
    expect((await Promise.all(checks)).every(result => result.ok)).toBe(true);
    expect((await probe()).ok).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("clears the shared KOAN request after a network failure so recovery is immediate", async () => {
    const response = deferred();
    const fetch = vi.fn().mockReturnValueOnce(response.promise).mockResolvedValue({
      ok: true, url: portalUrl, text: async () => '<div id="portal-body"></div>',
    });
    const probe = harness({ fetch }).context.probeKoanLogin;
    const first = probe();
    const second = probe();
    response.resolve(Promise.reject(new Error("synthetic network failure")));
    await expect(first).rejects.toMatchObject({ kind: "network" });
    await expect(second).rejects.toMatchObject({ kind: "network" });
    expect((await probe()).ok).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("shares CLE checks per tab and rechecks each completed or failed request", async () => {
    const pending = new Map();
    const executeScript = vi.fn(({ target }) => {
      const request = deferred();
      pending.set(target.tabId, request);
      return request.promise;
    });
    const probe = harness({ executeScript }).context.cleApiReady;
    const checks = [probe(1), probe(1), probe(2), probe(2)];
    await vi.waitFor(() => expect(executeScript).toHaveBeenCalledTimes(2));
    pending.get(1).resolve([{ result: { ok: true, contentType: "application/json" } }]);
    pending.get(2).resolve(Promise.reject(new Error("synthetic unavailable tab")));
    const outcomes = await Promise.allSettled(checks);
    expect(outcomes.map(item => item.status)).toEqual(["fulfilled", "fulfilled", "rejected", "rejected"]);
    expect(outcomes[0]).toMatchObject({ value: true });
    expect(outcomes[2]).toMatchObject({ reason: { kind: "network" } });
    const later = probe(2);
    await vi.waitFor(() => expect(executeScript).toHaveBeenCalledTimes(3));
    pending.get(2).resolve([{ result: { ok: true, contentType: "application/json" } }]);
    expect(await later).toBe(true);
    expect(executeScript).toHaveBeenCalledTimes(3);
  });
});

describe("event-driven login and lazy auth reads", () => {
  it("checks KOAN immediately when its login tab finishes navigating", async () => {
    vi.useFakeTimers();
    const { login, probe, navigate, onUpdated } = loginHarness();
    probe.mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true, text: "fixture", url: portalUrl });
    const result = login();
    await vi.advanceTimersByTimeAsync(100);
    navigate(1, portalUrl, "loading");
    expect(probe).toHaveBeenCalledTimes(1);
    navigate(1, portalUrl);
    expect(await result).toMatchObject({ ok: true, loginStarted: true });
    expect(probe).toHaveBeenCalledTimes(2);
    expect(onUpdated.listeners.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("skips CLE API probes on IdP and MFA, probes at CLE completion and uses a four-second fallback", async () => {
    vi.useFakeTimers();
    const firstProbe = deferred();
    const executeScript = vi.fn().mockReturnValueOnce(firstProbe.promise)
      .mockResolvedValueOnce([{ result: { ok: true, contentType: "application/json" } }]);
    const { context, navigate, onUpdated, onRemoved } = harness({ executeScript });
    const result = context.ensureCleLogin(sender);
    await vi.advanceTimersByTimeAsync(3000);
    navigate(1, mfaUrl);
    await vi.advanceTimersByTimeAsync(21_000);
    expect(executeScript).not.toHaveBeenCalled();
    navigate(1, cleUrl, "loading");
    expect(executeScript).not.toHaveBeenCalled();
    navigate(1, cleUrl);
    await vi.advanceTimersByTimeAsync(0);
    expect(executeScript).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(900);
    firstProbe.resolve([{ result: { ok: false, status: 401, contentType: "text/html" } }]);
    await vi.advanceTimersByTimeAsync(3999);
    expect(executeScript).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toMatchObject({ ok: true, loginStarted: true, tabId: 1 });
    expect(onUpdated.listeners.size).toBe(0);
    expect(onRemoved.listeners.size).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("tries usable CLE tabs one at a time in access order and stops at the first ready tab", async () => {
    vi.useFakeTimers();
    const request = deferred();
    const executeScript = vi.fn().mockReturnValueOnce(request.promise)
      .mockResolvedValue([{ result: { ok: true, contentType: "application/json" } }]);
    const { context, readRecord, tabs } = harness({ executeScript });
    const addTab = (id, lastAccessed, flags) => tabs.set(id, { id, lastAccessed, url: cleUrl, ...flags });
    addTab(1, 1000, { frozen: true });
    addTab(2, 500, { discarded: true });
    addTab(3, 100);
    addTab(4, 300);
    addTab(5, 200);

    const result = context.ensureCleLogin(sender);
    await vi.advanceTimersByTimeAsync(0);
    expect(executeScript.mock.calls.map(([details]) => details.target.tabId)).toEqual([4]);
    request.resolve([{ result: { ok: false, status: 401, contentType: "text/html" } }]);
    expect(await result).toMatchObject({ loginStarted: false, tabId: 5 });
    expect(executeScript.mock.calls.map(([details]) => details.target.tabId)).toEqual([4, 5]);
    expect(readRecord).not.toHaveBeenCalled();
  });

  it("does not open the vault for already ready sessions or non-vault messages", async () => {
    const executeScript = vi.fn().mockResolvedValue([{ result: { ok: true, contentType: "application/json" } }]);
    const fetch = vi.fn().mockResolvedValue({ ok: true, url: portalUrl, text: async () => '<div id="portal-body">Synthetic</div>' });
    const { context, readRecord, tabs } = harness({ executeScript, fetch });
    tabs.set(5, { id: 5, url: cleUrl });
    const request = (type, options = {}) => context.authResponse({ type, ...options }, sender);
    const result = await request("auth-ensure-koan", { includePortalHtml: false });
    expect(result).toMatchObject({ ok: true, portalUrl });
    expect(result).not.toHaveProperty("portalHtml");
    expect(await request("auth-check-login", { koan: false })).toEqual({ ok: true, koanLoggedIn: false, cleLoggedIn: true, cleTabId: 5 });
    expect(await request("auth-check-login", { cle: false })).toMatchObject({
      ok: true, koanLoggedIn: true, cleLoggedIn: false, portalHtml: expect.stringContaining("Synthetic"), portalUrl,
    });
    await request("auth-claim-startup-refresh");
    await request("auth-mfa-register-auto-tab", { tabId: 5 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(executeScript).toHaveBeenCalledTimes(1);
    expect(readRecord).not.toHaveBeenCalled();
  });
});
