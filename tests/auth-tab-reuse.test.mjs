import { memoryArea as policyArea } from "./helpers/background.mjs";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

const source = readFileSync("public/background.js", "utf8");
const origins = {
  koan: "https://koan.osaka-u.ac.jp",
  cle: "https://www.cle.osaka-u.ac.jp",
};
const otpUrl = "https://ou-idp.auth.osaka-u.ac.jp/idp/synthetic-otp";
const record = { enabled: true, payload: "synthetic-encrypted-record", mfaEnabled: false };
const sender = { tab: { id: 1000 } };
const duration = service => service === "koan" ? 90_000 : 45_000;

afterEach(() => { vi.useRealTimers(); });

// Run the complete production background. Only browser I/O is simulated;
// authentication polling, tab ownership, session recovery and cleanup are real.
function harness({ sessionAvailable = true, sessionRemoveFails = false } = {}) {
  const stored = {};
  const tabs = new Map();
  const ready = { koan: false, cle: false };
  const updatedListeners = new Set();
  const removedListeners = new Set();
  const tabEvent = (listeners) => ({
    addListener: (listener) => listeners.add(listener),
    removeListener: (listener) => listeners.delete(listener),
  });
  let nextId = 1;
  const get = vi.fn(async id => {
    if (!tabs.has(id)) throw new Error("synthetic closed tab");
    return { ...tabs.get(id) };
  });
  const create = vi.fn(async options => {
    const service = options.url.startsWith(origins.koan) ? "koan" : "cle";
    const tab = { id: nextId++, url: ready[service] ? options.url : otpUrl, active: options.active, status: "complete", service };
    tabs.set(tab.id, tab);
    return { ...tab };
  });
  const update = vi.fn(async (id, options) => {
    const tab = await get(id);
    Object.assign(tab, options);
    tabs.set(id, tab);
    return { ...tab };
  });
  const remove = vi.fn(async id => {
    tabs.delete(id);
    for (const listener of removedListeners) listener(id);
  });
  const query = vi.fn(async ({ url }) => [...tabs.values()].filter(tab => !url ||
    (Array.isArray(url) ? url : [url]).some(pattern => tab.url.startsWith(pattern.replace(/\*$/, ""))),
  ).map(tab => ({ ...tab })));
  const storage = { session: {
    get: async key => key ? Object.fromEntries([key].flat().map(item => [item, stored[item]])) : { ...stored },
    set: vi.fn(async values => Object.assign(stored, values)),
    remove: vi.fn(async key => {
      if (sessionRemoveFails) throw new Error("synthetic session storage failure");
      for (const item of Array.isArray(key) ? key : [key]) delete stored[item];
    }),
  } };
  const fetch = vi.fn(async () => ({
    ok: true,
    url: ready.koan ? `${origins.koan}/campusweb/campusportal.do?page=main` : otpUrl,
    text: async () => ready.koan ? '<div id="portal-body">Synthetic portal</div>' : "Synthetic OTP form",
  }));
  const chrome = {
    action: { onClicked: { addListener() {} } },
    runtime: { id: "synthetic", getURL: path => `chrome-extension://synthetic/${path}`, onMessage: { addListener() {} } },
    tabs: { get, create, update, remove, query, onUpdated: tabEvent(updatedListeners), onRemoved: tabEvent(removedListeners) },
    windows: { update: vi.fn(async () => {}) },
    storage: sessionAvailable ? storage : {},
    scripting: { executeScript: vi.fn(async ({ target }) => [{ result: {
      ok: Boolean(ready.cle && tabs.get(target.tabId)?.url.startsWith(origins.cle)),
      contentType: "application/json",
    } }]) },
  };
  let context;
  const restart = () => {
    updatedListeners.clear();
    removedListeners.clear();
    context = vm.createContext({ crypto: webcrypto, URL, TextEncoder, TextDecoder, Date, AbortController, setTimeout, clearTimeout, fetch, chrome });
    context.chrome.storage ??= {};
    context.chrome.storage.local ??= policyArea();
    vm.runInContext(readFileSync("public/response-policy.js", "utf8"), context);
    vm.runInContext(source, context);
    context.readAuthRecord = async () => record;
  };
  restart();
  return {
    get context() { return context; },
    tabs, stored, create, update, remove, fetch, query, restart, storage,
    checkLogin: (options) => context.authResponse({ type: "auth-check-login", ...options }, {
      id: "synthetic", url: "chrome-extension://synthetic/index.html",
    }),
    login: (service, options = {}) => service === "koan"
      ? context.ensureKoanLogin(sender, options.requireTab || false)
      : context.ensureCleLogin(sender, options.force || false),
    finish(service, notify = true) {
      ready[service] = true;
      for (const tab of tabs.values()) {
        if (tab.service !== service) continue;
        tab.url = `${origins[service]}/${service === "koan" ? "campusweb/campusportal.do?page=main" : "ultra"}`;
        if (notify) for (const listener of updatedListeners) listener(tab.id, { status: "complete" }, { ...tab });
      }
    },
    navigate(url, id = 1) {
      const tab = tabs.get(id);
      Object.assign(tab, { url, status: "complete" });
      for (const listener of updatedListeners) listener(id, { url, status: tab.status }, { ...tab });
    },
    expire(service) { ready[service] = false; },
  };
}

it("passes only the sender after MFA so neither forced CLE login nor a required KOAN tab is requested", async () => {
  const { context } = harness();
  context.decryptCredentials = async () => ({ id: "synthetic", password: "fixture" });
  context.authGeneration = async () => "synthetic-generation";
  context.probeKoanLogin = async () => ({ ok: false });
  context.findReadyCleTab = async () => null;
  context.ensureKoanLogin = vi.fn();
  context.ensureCleLogin = vi.fn();
  await context.reconnectAfterMfa({ ...record, mfaEnabled: true }, sender);
  expect(context.ensureCleLogin.mock.calls).toEqual([[sender]]);
  expect(context.ensureKoanLogin.mock.calls).toEqual([[sender]]);
});

it("checks grades in a ready KOAN tab without probing CLE or returning portal HTML", async () => {
  const h = harness();
  h.tabs.set(1, { id: 1, url: origins.koan, status: "complete", service: "koan" });
  h.tabs.set(2, { id: 2, url: origins.cle, status: "complete", service: "cle" });
  h.finish("koan");
  h.finish("cle");

  const result = await h.checkLogin({ koan: true, cle: false, includePortalHtml: false, requireKoanTab: true });
  expect(result).toEqual({ ok: true, koanLoggedIn: true, cleLoggedIn: false, koanTabId: 1 });
  expect(h.query.mock.calls).toEqual([[{ url: `${origins.koan}/*` }]]);
  expect(h.fetch).toHaveBeenCalledTimes(1);
  expect(h.create).not.toHaveBeenCalled();
});

async function timeOut(h, service) {
  const attempt = h.login(service).catch(error => error);
  await vi.advanceTimersByTimeAsync(duration(service));
  expect((await attempt).message).toMatch(/完了していません|完了しませんでした/);
  expect(vi.getTimerCount()).toBe(0);
}

describe("pending authentication tab reuse", () => {
  it.each(["koan", "cle"])("waits for %s submission confirmation before starting the other login", async first => {
    vi.useFakeTimers();
    const h = harness();
    h.context.authGeneration = async () => "synthetic-generation";
    const second = first === "koan" ? "cle" : "koan";
    const a = h.login(first);
    await vi.advanceTimersByTimeAsync(0);
    await vm.runInContext('requestState.reserve("synthetic-generation", 1, "otp", "synthetic-token")', h.context);
    const b = h.login(second).catch(error => error);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.create).toHaveBeenCalledTimes(1);
    h.finish(first);
    await vi.advanceTimersByTimeAsync(0);
    expect(await a).toMatchObject({ ok: true });
    expect(h.create).toHaveBeenCalledTimes(2);
    h.finish(second);
    await vi.advanceTimersByTimeAsync(0);
    expect(await b).toMatchObject({ ok: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the KOAN tab until its redirect confirms the pending submission", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.context.authGeneration = async () => "synthetic-generation";
    const login = h.login("koan");
    await vi.advanceTimersByTimeAsync(0);
    await vm.runInContext('requestState.reserve("synthetic-generation", 1, "otp", "synthetic-token")', h.context);
    h.fetch.mockResolvedValueOnce({
      ok: true, url: origins.koan, text: async () => '<div id="portal-body"></div>',
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.remove).not.toHaveBeenCalled();
    h.finish("koan");
    await vi.advanceTimersByTimeAsync(0);
    expect(await login).toMatchObject({ ok: true });
    expect(await vm.runInContext("requestState.pending()", h.context)).toBeNull();
    expect(h.remove).toHaveBeenCalledOnce();
  });

  it("does not open a second login after an unconfirmed submission times out", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.context.authGeneration = async () => "synthetic-generation";
    const cle = h.login("cle").catch(error => error);
    await vi.advanceTimersByTimeAsync(0);
    await vm.runInContext('requestState.reserve("synthetic-generation", 1, "otp", "synthetic-token")', h.context);
    const koan = h.login("koan").catch(error => error);
    await vi.advanceTimersByTimeAsync(duration("cle"));
    expect((await cle).message).toContain("完了しませんでした");
    expect(await koan).toMatchObject({ kind: "submission" });
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it.each(["koan", "cle"])("%s keeps the OTP form through repeated polling timeouts and completes in the same tab", async service => {
    vi.useFakeTimers();
    const h = harness();
    // A user's unrelated login tab must never be claimed or navigated.
    h.tabs.set(99, { id: 99, url: otpUrl, status: "complete" });
    await timeOut(h, service);
    h.tabs.get(1).draft = "synthetic-unsubmitted-otp";
    await timeOut(h, service);
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.tabs.get(1)).toMatchObject({ url: otpUrl, draft: "synthetic-unsubmitted-otp" });
    expect(h.update.mock.calls.filter(([, options]) => options.url)).toEqual([]);
    const completion = h.login(service);
    await vi.advanceTimersByTimeAsync(0);
    h.finish(service);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await completion).toMatchObject({ ok: true, loginStarted: true });
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.stored[`authLoginTab:${service}`]).toBeUndefined();
    expect(h.tabs.get(99).url).toBe(otpUrl);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("handles a portal completion between the IdP cookie probe and login task settlement", async () => {
    vi.useFakeTimers();
    const h = harness();
    const login = h.login("koan");
    await vi.advanceTimersByTimeAsync(0);
    const clear = h.context.clearManualFlow;
    h.context.clearManualFlow = async id => {
      expect(h.tabs.get(id).url).toBe(otpUrl);
      h.finish("koan");
      await clear(id);
    };
    h.fetch.mockResolvedValueOnce({ ok: true, url: origins.koan, text: async () => '<div id="portal-body"></div>' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await login).toMatchObject({ ok: true, loginStarted: true });
    expect(h.remove).toHaveBeenCalledExactlyOnceWith(1);
    expect(h.stored["authLoginTab:koan"]).toBeUndefined();
  });

  it.each(["429", "offline"])("reclaims a late portal on the next login after %s", async failure => {
    vi.useFakeTimers();
    const h = harness();
    await timeOut(h, "koan");
    h.fetch.mockClear();
    if (failure === "429") h.fetch.mockResolvedValueOnce(new Response("", { status: 429, headers: { "Retry-After": "60" } }));
    else h.fetch.mockRejectedValueOnce(new TypeError("synthetic offline"));
    h.finish("koan");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.stored["authLoginTab:koan"]).toBe(1);
    expect(h.remove).not.toHaveBeenCalled();
    if (failure === "429") await expect(h.login("koan")).rejects.toThrow();
    expect(h.fetch).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(await h.login("koan")).toMatchObject({ ok: true, loginStarted: false });
    expect(h.remove).toHaveBeenCalledExactlyOnceWith(1);
    expect(h.stored["authLoginTab:koan"]).toBeUndefined();
  });

  it.each(["event", "restart", "next login"])("closes only the late KOAN portal via %s", async path => {
    vi.useFakeTimers();
    const h = harness();
    await timeOut(h, "koan");
    await timeOut(h, "cle");
    h.tabs.set(99, { id: 99, service: "koan", status: "complete", active: false });
    if (path === "restart") h.restart();
    h.fetch.mockClear();
    h.finish("cle");
    h.finish("koan", path !== "next login");
    if (path === "next login") expect(await h.login("koan")).toMatchObject({ loginStarted: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.fetch).toHaveBeenCalledOnce();
    expect(h.remove).toHaveBeenCalledExactlyOnceWith(1);
    expect([...h.tabs.keys()]).toEqual([2, 99]);
    expect(h.stored["authLoginTab:koan"]).toBeUndefined();
    expect(h.stored["authLoginTab:cle"]).toBe(2);
  });

  it.each([true, false])("requires confirmation before late disposal (matching generation=%s)", async matches => {
    vi.useFakeTimers();
    const h = harness();
    await timeOut(h, "koan");
    const state = vm.runInContext("requestState", h.context);
    h.context.authGeneration = async () => matches ? "fixture" : "changed";
    await state.reserve("fixture", 1, "otp", "late");
    let pendingAtRemoval;
    const remove = h.remove.getMockImplementation();
    h.remove.mockImplementation(async id => {
      pendingAtRemoval = await state.pending();
      return remove(id);
    });
    h.finish("koan");
    await vi.advanceTimersByTimeAsync(0);
    if (matches) {
      expect(pendingAtRemoval).toBeNull();
      expect(h.remove).toHaveBeenCalledExactlyOnceWith(1);
    } else {
      expect(await state.pending()).toMatchObject({ token: "late" });
      expect(h.remove).not.toHaveBeenCalled();
      expect(h.stored["authLoginTab:koan"]).toBe(1);
    }
  });

  it.each([{ active: true }, { pinned: true }, { pendingUrl: "https://example.invalid/fixture" },
    { url: origins.koan + "/other" }])("rechecks a late portal after the user takes it over %o", async changes => {
    vi.useFakeTimers();
    const h = harness();
    await timeOut(h, "koan");
    h.fetch.mockImplementationOnce(async () => {
      Object.assign(h.tabs.get(1), changes);
      return { ok: true, url: origins.koan, text: async () => '<div id="portal-body"></div>' };
    });
    h.finish("koan");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.tabs.get(1)).toMatchObject(changes);
    expect(h.remove).not.toHaveBeenCalled();
  });

  it.each([true, false])("returns from active manual sign-in without removing pinned tabs (pinned=%s)", async pinned => {
    vi.useFakeTimers();
    const h = harness();
    h.context.readAuthRecord = async () => null;
    h.tabs.set(sender.tab.id, { id: sender.tab.id, url: "chrome-extension://synthetic/index.html" });
    const login = h.login("koan");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.tabs.get(1).active).toBe(true);
    h.tabs.get(1).pinned = pinned;
    h.finish("koan");
    await vi.advanceTimersByTimeAsync(0);
    expect(await login).toMatchObject({ ok: true });
    expect(h.tabs.has(1)).toBe(pinned);
    if (!pinned) expect(h.update).toHaveBeenCalledWith(sender.tab.id, { active: true });
  });

  it("keeps a timed-out OTP form when a session cookie arrives before the redirect", async () => {
    vi.useFakeTimers();
    const h = harness();
    await timeOut(h, "koan");
    h.fetch.mockResolvedValueOnce({ ok: true, url: origins.koan, text: async () => '<div id="portal-body"></div>' });
    expect(await h.login("koan")).toMatchObject({ loginStarted: false });
    expect(h.stored["authLoginTab:koan"]).toBe(1);
    expect(h.tabs.get(1).url).toBe(otpUrl);
    await timeOut(h, "koan");
    expect(h.create).toHaveBeenCalledOnce();
  });

  it.each([{ active: true }, { pinned: true }, { url: origins.koan + "/other" },
    { pendingUrl: "https://example.invalid/fixture" }])("protects a portal taken over during the login probe %o", async changes => {
    vi.useFakeTimers();
    const h = harness();
    h.context.readAuthRecord = async () => ({ ...record, mfaEnabled: true });
    const login = h.login("koan");
    await vi.advanceTimersByTimeAsync(0);
    h.finish("koan");
    Object.assign(h.tabs.get(1), changes);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await login).toMatchObject({ ok: true });
    expect(h.remove).not.toHaveBeenCalled();
  });

  it.each(["koan", "cle"])("%s restores its pending tab after the background restarts", async service => {
    vi.useFakeTimers();
    const h = harness();
    await timeOut(h, service);
    // A long wait must not turn into a new tab when the five-minute UI flow expires.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    h.restart();
    await timeOut(h, service);
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.tabs.size).toBe(1);
  });

  it.each(["closed", "navigated"])("creates a replacement when the owned tab was %s, without modifying unrelated tabs", async state => {
    vi.useFakeTimers();
    const h = harness();
    await timeOut(h, "koan");
    if (state === "closed") h.tabs.delete(1);
    else h.tabs.get(1).url = "https://example.invalid/user-navigation";
    await timeOut(h, "koan");
    expect(h.create).toHaveBeenCalledTimes(2);
    expect(h.stored["authLoginTab:koan"]).toBe(2);
    if (state === "navigated") expect(h.tabs.get(1).url).toBe("https://example.invalid/user-navigation");
  });

  it.each(["koan", "cle"])("shares concurrent %s attempts and recovers when initial tab creation fails", async service => {
    vi.useFakeTimers();
    const h = harness();
    h.create.mockRejectedValueOnce(new Error("synthetic tab creation failure"));
    await expect(h.login(service)).rejects.toThrow("synthetic tab creation failure");
    const requests = Array.from({ length: 10 }, () => h.login(service).catch(error => error));
    await vi.advanceTimersByTimeAsync(duration(service));
    expect((await Promise.all(requests)).every(result => /完了/.test(result.message))).toBe(true);
    expect(h.create).toHaveBeenCalledTimes(2); // One failed creation, one shared replacement.
    expect(h.tabs.size).toBe(1);
  });

  it("keeps KOAN and CLE ownership separate even when both tabs show the same identity provider", async () => {
    vi.useFakeTimers();
    const h = harness();
    await timeOut(h, "koan");
    await timeOut(h, "cle");
    await timeOut(h, "koan");
    expect(h.create).toHaveBeenCalledTimes(2);
    expect(h.stored["authLoginTab:koan"]).not.toBe(h.stored["authLoginTab:cle"]);
  });

  it("does not restart a pending CLE form on forced refresh when another CLE tab exists", async () => {
    vi.useFakeTimers();
    const h = harness();
    await timeOut(h, "cle");
    h.tabs.set(99, { id: 99, url: `${origins.cle}/ultra`, status: "complete", service: "cle" });
    const attempt = h.login("cle", { force: true }).catch(error => error);
    await vi.advanceTimersByTimeAsync(duration("cle"));
    expect((await attempt).message).toContain("完了しませんでした");
    expect(h.update.mock.calls.filter(([, options]) => options.url)).toEqual([]);
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it.each(["koan", "cle"])("releases %s ownership when authentication finishes after the polling timeout", async service => {
    vi.useFakeTimers();
    const h = harness();
    await timeOut(h, service);
    h.finish(service);
    expect(await h.login(service)).toMatchObject({ ok: true, loginStarted: false });
    expect(h.stored[`authLoginTab:${service}`]).toBeUndefined();
    h.tabs.delete(1);
    h.expire(service);
    await timeOut(h, service);
    expect(h.create).toHaveBeenCalledTimes(2);
  });

  it("retains in-memory ownership when session storage is unavailable", async () => {
    vi.useFakeTimers();
    const h = harness({ sessionAvailable: false });
    await timeOut(h, "koan");
    await timeOut(h, "koan");
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it("does not revive completed ownership when clearing session storage fails", async () => {
    vi.useFakeTimers();
    const h = harness({ sessionRemoveFails: true });
    const completion = h.login("koan", { requireTab: true });
    await vi.advanceTimersByTimeAsync(0);
    h.finish("koan");
    await vi.advanceTimersByTimeAsync(5000);
    expect(await completion).toMatchObject({ ok: true, tabId: 1 });
    h.expire("koan");
    await timeOut(h, "koan");
    expect(h.create).toHaveBeenCalledTimes(2);
  });
});

it("cleans up matching persisted tab ownership after restart and avoids writes on unrelated closes", async () => {
  vi.useFakeTimers();
  const h = harness();
  await timeOut(h, "cle");
  h.stored.authAutoCollectTabIds = [1, 2];
  h.stored["authMfaAutoFlow:1"] = { status: "pending", startedAt: Date.now() };
  h.restart();
  h.storage.session.set.mockClear();
  h.storage.session.remove.mockClear();
  await h.remove(99);
  await vi.advanceTimersByTimeAsync(0);
  expect(h.storage.session.set).not.toHaveBeenCalled();
  expect(h.storage.session.remove).not.toHaveBeenCalled();

  await h.remove(1);
  await vi.advanceTimersByTimeAsync(0);
  expect(h.stored["authLoginTab:cle"]).toBeUndefined();
  expect(h.stored.authAutoCollectTabIds).toEqual([2]);
  expect(h.stored["authMfaAutoFlow:1"].status).toBe("cancelled");
});

describe("grade tab cleanup", () => {
  const release = (h, id = 1000) => h.context.authResponse(
    { type: "auth-release-grade-tabs" },
    { id: "synthetic", url: "chrome-extension://synthetic/index.html", tab: { id } },
  );

  it("closes a shared temporary portal only after both dashboards finish, even after restart", async () => {
    const h = harness();
    h.finish("koan");
    await h.login("koan", { requireTab: true });
    h.finish("koan");
    await h.context.ensureKoanLogin({ tab: { id: 1001 } }, true);
    h.restart();
    await release(h);
    expect(h.remove).not.toHaveBeenCalled();
    await release(h, 1001);
    expect(h.remove).toHaveBeenCalledWith(1);
    expect(h.tabs.size).toBe(0);
  });

  it("releases the login portal if the dashboard closes during sync", async () => {
    vi.useFakeTimers();
    const h = harness();
    const login = h.login("koan", { requireTab: true });
    await vi.advanceTimersByTimeAsync(0);
    h.finish("koan");
    await vi.advanceTimersByTimeAsync(5000);
    expect(await login).toMatchObject({ tabId: 1 });
    await h.remove(1000);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.remove).toHaveBeenCalledWith(1);
  });

  it("hands the late portal to grades even when a user portal is active", async () => {
    vi.useFakeTimers();
    const h = harness();
    await timeOut(h, "koan");
    h.tabs.set(99, { id: 99, service: "koan", status: "complete", active: true, lastAccessed: 100 });
    h.finish("koan", false);
    expect(await h.login("koan", { requireTab: true })).toMatchObject({ tabId: 1 });
    expect(h.stored.gradeTabBorrowers).toEqual({ 1: [1000] });
    expect(h.stored["authLoginTab:koan"]).toBeUndefined();
    expect(h.remove).not.toHaveBeenCalled();
    await release(h);
    expect(h.remove).toHaveBeenCalledExactlyOnceWith(1);
    expect(h.tabs.has(99)).toBe(true);
  });

  it("keeps a pre-existing portal", async () => {
    const h = harness();
    h.tabs.set(5, { id: 5, service: "koan", status: "complete", active: false });
    h.finish("koan");
    await h.login("koan", { requireTab: true });
    await release(h);
    expect(h.remove).not.toHaveBeenCalled();
  });

  it.each([{ active: true }, { pinned: true }, { url: origins.koan + "/other" }])(
    "keeps a temporary tab taken over by the user %o", async changes => {
      const h = harness();
      h.finish("koan");
      await h.login("koan", { requireTab: true });
      h.finish("koan");
      Object.assign(h.tabs.get(1), changes);
      await release(h);
      expect(h.remove).not.toHaveBeenCalled();
    },
  );
});

describe("login recovery", () => {
  function automatic() {
    vi.useFakeTimers();
    const h = harness();
    h.context.readAuthRecord = async () => ({ ...record, mfaEnabled: true });
    h.context.authGeneration = async () => "fixture";
    return h;
  }

  it("keeps CLE ownership until the pending redirect commits", async () => {
    const h = automatic();
    const state = vm.runInContext("requestState", h.context);
    const done = vi.fn();
    const login = h.login("cle").then(done);
    await vi.advanceTimersByTimeAsync(0);
    await state.reserve("fixture", 1, "otp", "fixture-token");
    h.tabs.get(1).pendingUrl = origins.cle + "/ultra";
    const probe = vi.spyOn(h.context, "cleApiReady");
    h.finish("cle");
    await vi.advanceTimersByTimeAsync(0);
    expect(probe).toHaveBeenCalledOnce();
    expect(done).not.toHaveBeenCalled();
    expect(h.stored["authLoginTab:cle"]).toBe(1);
    expect(await state.pending()).toMatchObject({ tabId: 1 });
    delete h.tabs.get(1).pendingUrl;
    h.finish("cle");
    await login;
    expect(done).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
    expect(await state.pending()).toBeNull();
    expect(h.stored["authLoginTab:cle"]).toBeUndefined();
  });

  it.each([true, false])("checks ownership of an OTP created during a CLE tab probe (owned=%s)", async owned => {
    const h = automatic();
    const state = vm.runInContext("requestState", h.context);
    h.tabs.set(1, { id: 1, status: "complete", url: origins.cle + "/ultra" });
    if (owned) h.stored["authLoginTab:cle"] = 1;
    await state.reserve("fixture", 1, "password", "first");
    h.context.chrome.scripting.executeScript.mockImplementationOnce(async () => {
      await state.reserve("fixture", 1, "otp", "second");
      return [{ result: { ok: true, contentType: "application/json" } }];
    });
    expect(await h.context.cleApiReady(1)).toBe(true);
    expect((await state.pending())?.token).toBe(owned ? undefined : "second");
  });

  it.each(["koan", "cle"])("restarts only the owned automatic %s tab", async service => {
    const h = automatic();
    await timeOut(h, service);
    h.tabs.get(1).status = "loading";
    const login = h.login(service);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.update.mock.calls).toEqual([[1, { url: h.create.mock.calls[0][0].url }]]);
    h.finish(service);
    await vi.advanceTimersByTimeAsync(0);
    expect(await login).toMatchObject({ ok: true });
  });

  it.each([{ discarded: true }, { frozen: true }, { url: "chrome-error://chromewebdata/" }, { url: "about:neterror" }])(
    "reopens an unusable manual tab %o unless reserved", async flags => {
      const h = harness();
      h.stored["authLoginTab:koan"] = 1;
      h.tabs.set(1, { id: 1, url: otpUrl, ...flags });
      const open = () => vm.runInContext("openLoginTab(KOAN_PORTAL_URL, null, {})", h.context);
      await vm.runInContext('requestState.reserve("fixture", 1, "otp", "reserved")', h.context);
      await open();
      expect(h.update.mock.calls).toEqual([[1, { active: true }]]);
      h.update.mockClear();
      await vm.runInContext('requestState.release("reserved")', h.context);
      await open();
      expect(h.update.mock.calls).toEqual([[1, { active: true }], [1, { url: expect.stringContaining(origins.koan) }]]);
    });

  it.each(["credentials", "permission", "maintenance"])("stops only the reporting tab immediately for %s", async kind => {
    const h = automatic();
    const login = h.login("koan").catch(error => error);
    await vi.advanceTimersByTimeAsync(0);
    const report = id => h.context.authResponse({ type: "auth-report-failure", kind }, { tab: { id }, url: otpUrl });
    await report(99);
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await report(1);
    expect(await login).toMatchObject({ kind });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("recovers one browser error then fails on recurrence", async () => {
    const h = automatic();
    const login = h.login("koan").catch(error => error);
    await vi.advanceTimersByTimeAsync(0);
    h.navigate("chrome-error://chromewebdata/");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.update).toHaveBeenCalledOnce();
    h.navigate("about:neterror");
    expect(await login).toMatchObject({ kind: "network" });
    expect(h.update).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never restarts a submitted login on network failure", async () => {
    const h = automatic();
    const login = h.login("cle").catch(error => error);
    await vi.advanceTimersByTimeAsync(0);
    await vm.runInContext('requestState.reserve("fixture", 1, "password", "reserved")', h.context);
    h.navigate("about:neterror");
    expect(await login).toMatchObject({ kind: "network" });
    expect(h.update).not.toHaveBeenCalled();
  });

  it.each([["koan", "セッションが切れました"], ["idp", "SAML Stale Request"]])(
    "inspects a stalled %s page once before restarting", async (site, text) => {
      const h = automatic();
      const url = site === "koan" ? origins.koan + "/campusweb/fixture" : otpUrl;
      const execute = h.context.chrome.scripting.executeScript;
      execute.mockImplementation(async ({ func, args }) => [{ result: vm.runInNewContext(
        "("+func.toString()+")(...args)", { args, location: new URL(url),
          document: { title: "", body: { innerText: text }, querySelector: () => null } },
      ) }]);
      const login = h.login("koan");
      await vi.advanceTimersByTimeAsync(0);
      h.navigate(url);
      await vi.advanceTimersByTimeAsync(7999);
      expect(execute).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(h.update).toHaveBeenCalledOnce();
      h.finish("koan");
      expect(await login).toMatchObject({ ok: true });
    });

  it.each([false, true])("confirms the owned reservation created during fetch (replaced=%s)", async replaced => {
    const h = automatic();
    h.stored["authLoginTab:koan"] = 1;
    h.tabs.set(1, { id: 1, status: "complete", url: otpUrl });
    const state = vm.runInContext("requestState", h.context);
    if (replaced) await state.reserve("fixture", 1, "password", "first");
    h.fetch.mockImplementationOnce(async () => {
      await state.reserve("fixture", 1, "otp", "second");
      h.navigate(origins.koan + "/campusweb/fixture");
      return { ok: true, url: origins.koan, text: async () => '<div id="portal-body"></div>' };
    });
    expect(await h.context.probeKoanLogin()).toMatchObject({ ok: true });
    expect(await state.pending()).toBeNull();
  });

  it.each([false, true])("rechecks KOAN after CLE (requireTab=%s)", async requireTab => {
    const h = automatic();
    const cle = h.login("cle");
    await vi.advanceTimersByTimeAsync(0);
    const koan = h.login("koan", { requireTab });
    await vi.advanceTimersByTimeAsync(0);
    h.tabs.set(7, { id: 7, service: "koan", status: "complete" });
    h.finish("koan");
    h.finish("cle");
    await cle;
    expect(await koan).toMatchObject({ loginStarted: false, tabId: requireTab ? 7 : undefined });
    expect(h.fetch.mock.calls.filter(([url]) => url.startsWith(origins.koan))).toHaveLength(2);
    expect(h.create).toHaveBeenCalledOnce();
  });

  it.each([true, false])("settles an owned portal after waiting for CLE (requireTab=%s)", async requireTab => {
    const h = automatic();
    await timeOut(h, "koan");
    const cle = h.login("cle");
    await vi.advanceTimersByTimeAsync(0);
    const koan = h.login("koan", { requireTab });
    await vi.advanceTimersByTimeAsync(0);
    h.finish("koan");
    h.finish("cle");
    await cle;
    expect(await koan).toMatchObject({ loginStarted: false, tabId: requireTab ? 1 : undefined });
    expect(h.tabs.has(1)).toBe(requireTab);
    expect(h.stored["authLoginTab:koan"]).toBeUndefined();
    if (requireTab) await h.context.releaseGradeTabs(sender.tab.id);
    expect(h.remove).toHaveBeenCalledExactlyOnceWith(1);
    expect(h.tabs.has(2)).toBe(true);
  });

  it("wakes only an open tab at the next TOTP window without issuing a code", async () => {
    const h = automatic();
    vi.setSystemTime(30000);
    const send = h.context.chrome.tabs.sendMessage = vi.fn(async () => {});
    for (const id of [1, 2]) {
      expect(await h.context.issueTotp({ generation: "fixture" }, { documentToken: "fixture" }, { tab: { id } }))
        .toEqual({ ok: true, retryAt: 34000 });
    }
    await h.remove(2);
    await vi.advanceTimersByTimeAsync(3999);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(send).toHaveBeenCalledExactlyOnceWith(1, { type: "auth-totp-wake" });
    expect(vi.getTimerCount()).toBe(0);
  });
});

it("nudges only the standalone CLE SAML control and never submits a form", async () => {
  vi.useFakeTimers();
  const h = harness();
  h.context.readAuthRecord = async () => ({ ...record, mfaEnabled: true });
  h.context.cleApiReady = async () => false;
  class Element {
    textContent = "大阪大学個人IDを持っている方";
    click = vi.fn();
    closest() { return this.form; }
  }
  const button = new Element();
  const execute = h.context.chrome.scripting.executeScript;
  execute.mockImplementation(async ({ func, args }) => {
    const inspect = () => vm.runInNewContext("(" + func.toString() + ")(...args)", {
      args, location: { origin: origins.cle }, HTMLElement: Element,
      document: { getElementById: key => key === "loginsaml" ? button : null },
    });
    button.form = {};
    inspect();
    button.form = null;
    return [{ result: inspect() }];
  });
  const login = h.login("cle").catch(error => error);
  await vi.advanceTimersByTimeAsync(0);
  h.navigate(origins.cle + "/ultra");
  await vi.advanceTimersByTimeAsync(17000);
  expect(button.click).toHaveBeenCalledOnce();
  expect(h.update).not.toHaveBeenCalled();
  await h.remove(1);
  expect((await login).message).toContain("閉じられた");
});

it("leaves a login tab alone after the user takes it elsewhere", async () => {
  vi.useFakeTimers();
  const h = harness();
  const login = h.login("koan").catch(error => error);
  await vi.advanceTimersByTimeAsync(0);
  h.navigate("https://example.invalid/other");
  expect(await login).toMatchObject({ kind: "authentication" });
  expect(h.remove).not.toHaveBeenCalled();
  expect(h.update).not.toHaveBeenCalled();
});

it("recognizes KOAN session expiry without misclassifying a portal notice", async () => {
  const h = harness();
  const text = "<p>セッションが切れました。再度ログインしてください。</p>";
  for (const [html, ok] of [[text, false], ['<div id="portal-body">' + text + '</div>', true]]) {
    h.fetch.mockResolvedValueOnce({ ok: true, url: origins.koan + "/campusweb/fixture", text: async () => html });
    expect(await h.context.probeKoanLogin()).toMatchObject({ ok });
  }
});

describe("session recovery after a worker restart", () => {
  const unrelated = "https://example.invalid/other";
  const mfa = "https://auth-mfa.auth.osaka-u.ac.jp/fixture";
  const cleResponse = () => ({
    ok: true, status: 200, url: origins.cle + "/fixture",
    headers: { get: key => key === "content-type" ? "application/json" : null },
    text: async () => '{"results":[]}',
  });

  async function restartWithReservation(field, tab) {
    vi.useFakeTimers();
    const h = harness();
    const state = vm.runInContext("requestState", h.context);
    const generation = await h.context.authGeneration(record);
    if (field === "rejected") await state.reject(generation, 42, "original");
    else await state.reserve(generation, 42, field, "original");
    if (tab) h.tabs.set(42, { id: 42, status: "complete", ...tab });
    h.restart();
    return { h, state: vm.runInContext("requestState", h.context), generation };
  }

  it.each(["password", "otp", "rejected"])("blocks automatic CLE SAML navigation for %s", async field => {
    const { h } = await restartWithReservation(field);
    h.context.decryptCredentials = vi.fn();
    await expect(h.context.authResponse({ type: "auth-auto-login-state" }, {
      url: origins.cle + "/webapps/login/", tab: { id: 43 },
    })).rejects.toMatchObject({ kind: field === "rejected" ? "credentials" : "submission" });
    expect(h.context.decryptCredentials).not.toHaveBeenCalled();
  });

  // Run the real content script against a new, empty IdP document. Only the
  // browser APIs and the form are synthetic. No credentials enter the page.
  async function blockedForm(service, field = "password", flags = {}) {
    const { h, state, generation } = await restartWithReservation(field, {
      url: otpUrl, active: false, service, ...flags,
    });
    h.stored[`authLoginTab:${service}`] = 42;
    h.context.authGeneration = async () => generation;
    h.context.readAuthRecord = async () => ({ ...record, mfaEnabled: true });
    const signedOut = () => h.fetch.mockResolvedValueOnce({ ...cleResponse(), ok: false, status: 401 })
      .mockResolvedValueOnce({ ...cleResponse(), ok: false, status: 401 });
    class Input { value = ""; isConnected = true; }
    const id = new Input(), password = new Input(), submit = new Input();
    const replace = vi.fn();
    const window = new EventTarget();
    window.top = window;
    const document = {
      readyState: "complete", hidden: true, documentElement: { outerHTML: '<input type="password">' },
      getElementById: key => ({ USER_ID: id, USER_PASSWORD: password })[key],
      querySelector: key => key === 'input[name="cmdForm.Submit"]' ? submit : null,
      querySelectorAll: () => [id, password, submit],
    };
    const page = vm.createContext({ window, document, Date, HTMLInputElement: Input, HTMLElement: Input,
      location: { href: otpUrl, origin: new URL(otpUrl).origin, replace },
      KoanPlusResponsePolicy: h.context.KoanPlusResponsePolicy,
      chrome: { runtime: { sendMessage: message => h.context.authResponse(message, { url: otpUrl, tab: { id: 42 } })
        .catch(error => ({ ok: false, kind: error.kind })) } },
    });
    vm.runInContext(readFileSync("public/auth-content.js", "utf8"), page);
    await vi.advanceTimersByTimeAsync(0);
    const execute = h.context.chrome.scripting.executeScript;
    const original = execute.getMockImplementation();
    execute.mockImplementation(async options => {
      if (options.world === "MAIN") return original(options);
      page.args = options.args;
      return [{ result: vm.runInContext("(" + options.func.toString() + ")(...args)", page) }];
    });
    return { h, state, generation, signedOut, replace, document, window, id };
  }

  it.each(["koan", "cle"])("restarts an untouched %s form once in its original tab after two sign-outs", async service => {
    const { h, state, signedOut, replace, generation } = await blockedForm(service, service === "koan" ? "password" : "otp");
    await vi.advanceTimersByTimeAsync(119_999);
    h.fetch.mockResolvedValueOnce({ ...cleResponse(), ok: false, status: 401 });
    await expect(h.login(service)).rejects.toMatchObject({ kind: "submission" });
    expect(replace).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    signedOut();
    const login = h.login(service);
    await vi.advanceTimersByTimeAsync(0);
    expect(replace).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(origins[service]));
    expect(h.create).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
    expect(await state.pending()).toBeNull();
    await state.reserve(generation, 42, "password", "retry");
    await expect(state.reserve(generation, 42, "password", "duplicate")).rejects.toMatchObject({ kind: "submission" });
    h.finish(service);
    await vi.advanceTimersByTimeAsync(0);
    await expect(login).resolves.toMatchObject({ ok: true });
    expect(await state.pending()).toBeNull();
  });

  it.each(["koan", "cle"])("transfers the empty peer tab to %s and completes both logins", async service => {
    const owner = service === "koan" ? "cle" : "koan";
    const { h, state, signedOut, replace, generation } = await blockedForm(owner);
    await vi.advanceTimersByTimeAsync(120_000);
    signedOut();
    const first = h.login(service);
    await vi.advanceTimersByTimeAsync(0);
    expect(replace).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(origins[service]));
    expect(h.stored[`authLoginTab:${owner}`]).toBeUndefined();
    expect(h.stored[`authLoginTab:${service}`]).toBe(42);
    h.tabs.get(42).service = service;
    await state.reserve(generation, 42, "password", "retry");
    h.fetch.mockResolvedValueOnce({ ...cleResponse(), ok: false, status: 401 });
    const second = h.login(owner);
    await vi.advanceTimersByTimeAsync(0);
    h.finish(service);
    if (owner === "koan") h.finish(owner);
    else h.fetch.mockResolvedValueOnce({
      ok: true, url: origins.koan, text: async () => '<div id="portal-body"></div>',
    }).mockResolvedValueOnce(cleResponse());
    await vi.advanceTimersByTimeAsync(0);
    await expect(first).resolves.toMatchObject({ ok: true, loginStarted: true });
    await expect(second).resolves.toMatchObject({ ok: true, loginStarted: false });
    expect(await state.pending()).toBeNull();
    expect(h.create).not.toHaveBeenCalled();
  });

  it.each(["koan", "cle"])("rechecks sign-out after waiting for the peer before restarting %s", async service => {
    const { h, signedOut, replace } = await blockedForm(service);
    await vi.advanceTimersByTimeAsync(120_000);
    const peer = service === "koan" ? "cleLoginTask" : "koanLoginTask";
    vm.runInContext(`${peer} = new Promise(resolve => { globalThis.finishPeer = resolve; })`, h.context);
    h.fetch.mockResolvedValueOnce({ ...cleResponse(), ok: false, status: 401 });
    const login = h.login(service);
    await vi.advanceTimersByTimeAsync(0);
    expect(replace).not.toHaveBeenCalled();
    signedOut();
    vm.runInContext(`${peer} = undefined; finishPeer()`, h.context);
    await vi.advanceTimersByTimeAsync(0);
    expect(replace).toHaveBeenCalledOnce();
    h.finish(service);
    await expect(login).resolves.toMatchObject({ ok: true });
  });

  it.each(["active", "pinned", "navigating", "visible", "typed", "cleared", "otp", "error", "another tab",
    "unowned", "peer unavailable", "peer signed in", "newer attempt", "already retried", "disabled during probe"])(
    "keeps the guard when the IdP form is unsafe: %s", async reason => {
      const { h, state, generation, signedOut, replace, window, document, id } = await blockedForm("koan");
      await vi.advanceTimersByTimeAsync(36_000_000);
      const tab = h.tabs.get(42);
      if (reason === "active") tab.active = true;
      if (reason === "pinned") tab.pinned = true;
      if (reason === "navigating") tab.pendingUrl = otpUrl;
      if (reason === "visible") document.hidden = false;
      if (reason === "typed") id.value = "fixture";
      if (reason === "cleared") window.dispatchEvent(new Event("input"));
      if (reason === "otp") {
        const get = document.getElementById;
        document.getElementById = key => key === "OTP_CODE" ? id : get(key);
      }
      if (reason === "error") document.documentElement.outerHTML = "<p>Invalid credentials</p>";
      if (reason === "another tab") h.tabs.set(43, { id: 43, url: otpUrl });
      if (reason === "unowned") delete h.stored["authLoginTab:koan"];
      if (reason === "already retried") await h.context.chrome.storage.local.set({ "koan-plus-auth-recovery-v1": { generation } });
      if (["peer signed in", "newer attempt", "disabled during probe"].includes(reason)) {
        h.fetch.mockResolvedValueOnce({ ...cleResponse(), ok: false, status: 401 }).mockImplementationOnce(async () => {
          if (reason === "peer signed in") return cleResponse();
          if (reason === "disabled during probe") h.context.readAuthRecord = async () => ({ ...record, enabled: false });
          else await state.reserve(generation, 42, "otp", "new");
          return { ...cleResponse(), ok: false, status: 401 };
        });
      } else if (reason !== "peer unavailable") signedOut();
      await expect(h.login("koan")).rejects.toMatchObject({ kind: "submission" });
      expect(replace).not.toHaveBeenCalled();
      expect(h.create).not.toHaveBeenCalled();
      expect(h.update).not.toHaveBeenCalled();
      expect(await state.pending()).toMatchObject({ token: reason === "newer attempt" ? "new" : "original" });
    });

  describe.each(["koan", "cle"])("%s login during peer validation", service => {
    const peer = service === "koan" ? "cle" : "koan";

    it.each(["password", "otp"])("waits for the shared peer probe after a closed %s tab", async field => {
      const { h, state, generation } = await restartWithReservation(field);
      h.context.authGeneration = async () => generation;
      let release;
      h.fetch.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
      const peerLogin = h.login(peer);
      await vi.advanceTimersByTimeAsync(0);
      const login = h.login(service).catch(error => error);
      await vi.advanceTimersByTimeAsync(0);
      expect(h.fetch).toHaveBeenCalledTimes(2);
      expect(h.create).not.toHaveBeenCalled();
      expect(await state.pending()).toMatchObject({ field });

      release(peer === "cle" ? cleResponse() : {
        ok: true, url: origins.koan, text: async () => '<div id="portal-body"></div>',
      });
      expect(await peerLogin).toMatchObject({ ok: true, loginStarted: false });
      await vi.advanceTimersByTimeAsync(0);
      expect(await state.pending()).toBeNull();
      h.finish(service);
      expect(await login).toMatchObject({ ok: true, loginStarted: true });
      expect(h.create).toHaveBeenCalledOnce();
      expect(h.fetch.mock.calls.filter(([url]) => url.startsWith(origins[peer]))).toHaveLength(1);
    });

    it("preserves the submission without fetching a rate-limited peer", async () => {
      const { h, state } = await restartWithReservation("password");
      await state.observe(peer, Date.now() + 60_000);
      await expect(h.login(service)).rejects.toMatchObject({ kind: "submission" });
      expect(await state.pending()).toMatchObject({ token: "original" });
      expect(h.fetch).toHaveBeenCalledTimes(1);
      expect(h.create).not.toHaveBeenCalled();
    });

    it.each([
      ["IdP", "password", otpUrl, "submission"],
      ["MFA", "otp", mfa, "submission"],
      ["own service", "otp", origins[service], "submission"],
      ["rejection", "rejected", null, "credentials"],
    ])("keeps the %s guard even with a valid peer session", async (_, field, url, kind) => {
      const { h, state } = await restartWithReservation(field, url && { url });
      if (peer === "cle") h.fetch.mockResolvedValueOnce(cleResponse());
      else h.finish(peer);
      expect(await h.login(peer)).toMatchObject({ ok: true, loginStarted: false });
      await expect(h.login(service)).rejects.toMatchObject({ kind });
      expect(await state.pending()).toMatchObject({ field });
      expect(h.fetch).toHaveBeenCalledTimes(2);
      expect(h.create).not.toHaveBeenCalled();
    });
  });

  it("rechecks the original tab if it returns to MFA during the peer probe", async () => {
    const { h, state } = await restartWithReservation("otp", { url: unrelated });
    h.fetch.mockResolvedValueOnce({ ...cleResponse(), status: 401, ok: false })
      .mockImplementationOnce(async () => {
        h.navigate(mfa, 42);
        return cleResponse();
      });
    await expect(h.login("koan")).rejects.toMatchObject({ kind: "submission" });
    expect(h.fetch).toHaveBeenCalledTimes(2);
    expect(await state.pending()).toMatchObject({ token: "original" });
    expect(h.create).not.toHaveBeenCalled();
  });

  async function probe(h, method) {
    if (method === "direct") {
      h.fetch.mockResolvedValueOnce(cleResponse());
      expect(await h.context.probeCleDirect()).toBe(true);
    } else if (method === "tab") {
      h.tabs.set(7, { id: 7, service: "cle", status: "complete" });
      h.finish("cle");
      expect(await h.context.cleApiReady(7)).toBe(true);
    } else {
      h.finish("koan");
      expect(await h.context.probeKoanLogin()).toMatchObject({ ok: true });
      h.expire("koan");
    }
  }

  describe.each(["direct", "tab", "koan"])("%s probe", method => {
    it.each([["password", null], ["otp", { url: unrelated }]])(
      "clears an abandoned %s reservation and allows a fresh KOAN login", async (field, tab) => {
        const { h, state } = await restartWithReservation(field, tab);
        await probe(h, method);
        expect(await state.pending()).toBeNull();
        const login = h.login("koan", { requireTab: true });
        await vi.advanceTimersByTimeAsync(0);
        expect(h.create).toHaveBeenCalledOnce();
        h.finish("koan");
        expect(await login).toMatchObject({ ok: true, loginStarted: true, tabId: 1 });
        expect(h.update.mock.calls.some(([id]) => id === 42)).toBe(false);
        expect(h.remove).not.toHaveBeenCalled();
      });

    it.each([
      ["IdP", { url: otpUrl }], ["MFA", { url: mfa }],
      ["other service", { url: method === "koan" ? origins.cle : origins.koan }],
      ["browser error", { url: "chrome-error://chromewebdata/" }],
      ["network error", { url: "about:neterror" }],
      ["redirect to IdP", { url: unrelated, pendingUrl: otpUrl }],
    ])("keeps the reservation on %s", async (_, tab) => {
      const { h, state } = await restartWithReservation("otp", tab);
      await probe(h, method);
      expect(await state.pending()).toMatchObject({ token: "original", field: "otp" });
      await expect(h.login("koan")).rejects.toMatchObject({ kind: "submission" });
    });

    it("preserves a rejection even after the tab closes", async () => {
      const { h, state } = await restartWithReservation("rejected");
      await probe(h, method);
      expect(await state.pending()).toMatchObject({ field: "rejected" });
      await expect(h.login("koan")).rejects.toMatchObject({ kind: "credentials" });
    });
  });

  it("confirms an original tab that reached CLE via direct session validation", async () => {
    const { h, state } = await restartWithReservation("otp", { url: origins.cle + "/ultra" });
    await probe(h, "direct");
    expect(await state.pending()).toBeNull();
  });

  it("does not clear an OTP created during a direct CLE fetch", async () => {
    const { h, state, generation } = await restartWithReservation("password");
    h.fetch.mockImplementationOnce(async () => {
      await state.reserve(generation, 42, "otp", "new");
      return cleResponse();
    });
    expect(await h.context.probeCleDirect()).toBe(true);
    expect(await state.pending()).toMatchObject({ token: "new" });
  });

  it("does not infer closure from failed tab lookups", async () => {
    const { h, state } = await restartWithReservation("otp", { url: otpUrl });
    h.context.chrome.tabs.get.mockRejectedValueOnce(new Error("lookup unavailable"));
    h.query.mockRejectedValueOnce(new Error("query unavailable"));
    await probe(h, "direct");
    expect(await state.pending()).toMatchObject({ token: "original" });
  });

  it("does not confirm a new unowned OTP when its tab disappears during a KOAN fetch", async () => {
    const { h, state, generation } = await restartWithReservation("password");
    h.fetch.mockImplementationOnce(async () => {
      await state.reserve(generation, 42, "otp", "new");
      return { ok: true, url: origins.koan, text: async () => '<div id="portal-body"></div>' };
    });
    await probe(h, "koan");
    expect(await state.pending()).toMatchObject({ token: "new" });
  });

  it.each(["password", "otp"])("restarts an abandoned %s flow once after both sessions expire", async field => {
    const { h, state, generation } = await restartWithReservation(field);
    h.context.authGeneration = async () => generation;
    const signedOut = () => h.fetch.mockResolvedValueOnce({ ...cleResponse(), status: 401, ok: false })
      .mockResolvedValueOnce({ ...cleResponse(), status: 401, ok: false });
    signedOut();
    await expect(h.login("koan")).rejects.toMatchObject({ kind: "submission" });
    await vi.advanceTimersByTimeAsync(120_000);
    signedOut();
    const login = h.login("koan");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.create).toHaveBeenCalledOnce();
    expect(await state.pending()).toBeNull();
    await state.reserve(generation, 1, "password", "retry");
    const failed = login.catch(error => error);
    await h.remove(1);
    await vi.advanceTimersByTimeAsync(120_000);
    await failed;
    h.restart();
    signedOut();
    await expect(h.login("koan")).rejects.toMatchObject({ kind: "submission" });
    expect(h.create).toHaveBeenCalledOnce();
  });

  it("recovers a legacy password reservation without a timestamp after two sign-outs", async () => {
    const { h, state, generation } = await restartWithReservation("password");
    h.context.authGeneration = async () => generation;
    await h.context.chrome.storage.local.set({ "koan-plus-auth-send-wait-v1": {
      generation, tabId: 42, field: "password", token: "legacy",
    } });
    h.fetch.mockResolvedValueOnce({ ...cleResponse(), status: 401, ok: false })
      .mockResolvedValueOnce({ ...cleResponse(), status: 401, ok: false });
    const login = h.login("cle");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.create).toHaveBeenCalledOnce();
    expect(await state.pending()).toBeNull();
    h.finish("cle");
    expect(await login).toMatchObject({ ok: true, loginStarted: true });
  });

  it("keeps an old reservation if the peer probe lacks a response", async () => {
    const { h, state } = await restartWithReservation("password");
    await vi.advanceTimersByTimeAsync(180_000);
    await expect(h.login("koan")).rejects.toMatchObject({ kind: "submission" });
    expect(await state.pending()).toMatchObject({ token: "original" });
    expect(h.create).not.toHaveBeenCalled();
  });

  it("retains the reservation when CLE session validation fails", async () => {
    const { h, state } = await restartWithReservation("password");
    h.fetch.mockResolvedValueOnce({ ...cleResponse(), status: 401, ok: false });
    expect(await h.context.probeCleDirect()).toBe(false);
    expect(await state.pending()).toMatchObject({ token: "original" });
  });
});

describe("CLE login tab selection", () => {
  it("rechecks CLE after KOAN finishes and accepts a direct session without opening CLE", async () => {
    vi.useFakeTimers();
    const h = harness();
    const koan = h.login("koan");
    await vi.advanceTimersByTimeAsync(0);
    h.context.checkCleSession = vi.fn().mockResolvedValueOnce({ loggedIn: false }).mockResolvedValue({ loggedIn: true });
    const cle = h.login("cle");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.context.checkCleSession).toHaveBeenCalledOnce();
    h.finish("koan");
    await koan;
    expect(await cle).toEqual({ ok: true, loginStarted: false });
    expect(h.context.checkCleSession).toHaveBeenCalledTimes(2);
    expect(h.create).toHaveBeenCalledOnce();
  });

  it.each([{ active: true }, { pinned: true }, { pendingUrl: origins.cle + "/fixture" }])(
    "preserves a busy CLE tab %o and opens a background tab", async flags => {
      vi.useFakeTimers();
      const h = harness();
      const original = { id: 9, url: origins.cle + "/work", status: "complete", ...flags };
      h.tabs.set(9, { ...original });
      const login = h.login("cle", { force: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(h.create).toHaveBeenCalledExactlyOnceWith({ url: origins.cle + "/ultra", active: false });
      h.finish("cle");
      expect(await login).toMatchObject({ tabId: 1 });
      expect(h.tabs.get(9)).toEqual(original);
      expect(h.update.mock.calls.some(([id]) => id === 9)).toBe(false);
    });

  it("selects an idle CLE tab only after waiting for KOAN on forced login", async () => {
    vi.useFakeTimers();
    const h = harness();
    const koan = h.login("koan");
    await vi.advanceTimersByTimeAsync(0);
    h.tabs.set(8, { id: 8, url: origins.cle + "/work", lastAccessed: 100 });
    const cle = h.login("cle", { force: true });
    await vi.advanceTimersByTimeAsync(0);
    h.tabs.get(8).active = true;
    h.tabs.set(9, { id: 9, service: "cle", url: origins.cle + "/idle", status: "loading" });
    h.finish("koan");
    await koan;
    await vi.advanceTimersByTimeAsync(0);
    expect(h.update).toHaveBeenCalledWith(9, { url: origins.cle + "/ultra", active: false });
    h.finish("cle");
    expect(await cle).toMatchObject({ tabId: 9, loginStarted: true });
    expect(h.create).toHaveBeenCalledOnce();
  });
});

it.each(["selected", "remembered"])("does not navigate a %s CLE tab taken over by the user", async state => {
  vi.useFakeTimers();
  const h = harness();
  h.context.readAuthRecord = async () => ({ ...record, mfaEnabled: true });
  h.tabs.set(9, { id: 9, url: origins.cle + "/work", status: "complete", active: false });
  if (state === "remembered") h.stored["authLoginTab:cle"] = 9;
  const get = h.context.chrome.tabs.get;
  get.mockImplementationOnce(async id => {
    h.tabs.get(id).active = true;
    return { ...h.tabs.get(id) };
  });
  const login = h.login("cle", { force: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(h.create).toHaveBeenCalledExactlyOnceWith({ url: origins.cle + "/ultra", active: false });
  expect(h.update).not.toHaveBeenCalled();
  h.finish("cle");
  expect(await login).toMatchObject({ tabId: 1 });
});

describe("manual login and credential checks", () => {
  it("ignores failures from the credential check tab only", async () => {
    const h = harness();
    const state = vm.runInContext("requestState", h.context);
    const report = id => h.context.authResponse({ type: "auth-report-failure", kind: "credentials" }, { tab: { id }, url: otpUrl });
    h.stored["credential-check:17"] = true;
    await report(17);
    expect(await state.pending()).toBeFalsy();
    await report(18);
    expect(await state.pending()).toMatchObject({ tabId: 18, field: "rejected" });
  });

  it.each(["password", "rejected"])("allows manual login while retaining the %s guard for automation", async field => {
    const h = harness();
    const state = vm.runInContext("requestState", h.context);
    const generation = await h.context.authGeneration(record);
    if (field === "rejected") await state.reject(generation, 1, "fixture");
    else await state.reserve(generation, 1, field, "fixture");
    h.context.readAuthRecord = async () => ({ ...record, enabled: false });
    h.stored["authLoginTab:koan"] = 1;
    h.tabs.set(1, { id: 1, url: otpUrl, service: "koan", status: "complete" });
    vi.useFakeTimers();
    const login = h.login("koan");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.update.mock.calls).toEqual([[1, { active: true }]]);
    await expect(h.context.checkAuthenticationOutcome(record)).rejects.toMatchObject({
      kind: field === "rejected" ? "credentials" : "submission",
    });
    h.finish("koan");
    await vi.advanceTimersByTimeAsync(5000);
    expect(await login).toMatchObject({ ok: true });
  });
});
