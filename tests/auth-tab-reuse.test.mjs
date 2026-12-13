import { memoryArea as policyArea } from "./helpers/background.mjs";
import { readFileSync } from "node:fs";
import vm from "node:vm";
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
    const tab = { id: nextId++, url: otpUrl, active: options.active, status: "complete", service };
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
  const query = vi.fn(async ({ url }) => [...tabs.values()].filter(tab =>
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
    context = vm.createContext({ URL, TextEncoder, TextDecoder, Date, AbortController, setTimeout, clearTimeout, fetch, chrome });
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
    finish(service) {
      ready[service] = true;
      for (const tab of tabs.values()) {
        if (tab.service !== service) continue;
        tab.url = `${origins[service]}/${service === "koan" ? "campusweb/campusportal.do?page=main" : "ultra"}`;
        for (const listener of updatedListeners) listener(tab.id, { status: "complete" }, { ...tab });
      }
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
