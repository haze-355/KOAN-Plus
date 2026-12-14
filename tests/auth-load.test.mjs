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

function harness({ fetch = vi.fn(), executeScript = vi.fn(), background = source } = {}) {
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
  vm.runInContext(background, context);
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
    expect(onUpdated.listeners.size).toBe(1);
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

  it("resolves the CLE readiness probe against the service even with a cross-origin document base", async () => {
    const executeScript = vi.fn(async ({ args: [url] }) => {
      const target = new URL(url, "https://synthetic-assets.invalid/ultra/");
      expect(target.origin).toBe("https://www.cle.osaka-u.ac.jp");
      expect(target.pathname).toBe("/learn/api/v1/messages/summary");
      return [{ result: { ok: true, contentType: "application/json", text: '{"results":[]}' } }];
    });
    expect(await harness({ executeScript }).context.cleApiReady(3)).toBe(true);
    expect(executeScript).toHaveBeenCalledOnce();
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
    expect(onUpdated.listeners.size).toBe(1);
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
    expect(onUpdated.listeners.size).toBe(1);
    expect(onRemoved.listeners.size).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("probes usable CLE tabs concurrently and returns before a slow tab finishes", async () => {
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
    expect(executeScript.mock.calls.map(([details]) => details.target.tabId)).toEqual([4, 5, 3]);
    expect(await result).toMatchObject({ loginStarted: false, tabId: 5 });
    request.resolve([{ result: { ok: false, status: 401, contentType: "text/html" } }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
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

it("preserves CLE readiness decisions with a courseId-only projection", async () => {
  const bodies = [
    ['{"results":[]}', true],
    ['{"results":[{"courseId":"synthetic","unused":"fixture"}]}', true],
    ['{"results":null}', "structure"],
    ['{}', "structure"],
    ['{', "structure"],
  ];
  const statuses = [[200, true], [401, false], [403, "permission"], [404, "unavailable"],
    [429, "limited"], [500, "network"], [503, "maintenance"]];
  let cases = 0;
  for (const [status, decision] of statuses) {
    for (const [body, shape] of bodies) {
      for (const contentType of ["application/json", "text/html"]) {
        for (const retryAfter of ["", "60"]) {
          const executeScript = vi.fn(async ({ args: [url, origin], func }) => {
            const parsed = new URL(url);
            const params = Object.fromEntries(parsed.searchParams);
            const projected = params.fields === "courseId";
            const execute = vm.runInNewContext('(' + func.toString() + ')', {
              location: { origin }, AbortController, setTimeout, clearTimeout,
              fetch: async () => ({
                ok: status === 200, status, url,
                headers: { get: key => key === "content-type" ? contentType : retryAfter },
                text: async () => projected ? body.replace(',"unused":"fixture"', '') : body,
              }),
            });
            return [{ result: await execute(url, origin) }];
          });
          const original = source.replace("&fields=courseId`;", "`;");
          const control = harness({ executeScript, background: original });
          const baseline = await control.context.cleApiReady(1).catch(error => error.kind);
          expect(executeScript).toHaveBeenCalledOnce();
          expect(new URL(executeScript.mock.calls[0][0].args[0]).search).toBe("?offset=0&limit=1");
          executeScript.mockClear();
          const { context } = harness({ executeScript });
          const outcome = await context.cleApiReady(1).catch(error => error.kind);
          const expected = status !== 200 ? decision : retryAfter ? "limited" :
            contentType === "application/json" ? shape : "structure";
          expect(baseline).toBe(expected);
          expect(outcome).toBe(baseline);
          const direct = harness({ fetch: async () => new Response(body, {
            status, headers: { "Content-Type": contentType, "Retry-After": retryAfter },
          }) });
          expect(await direct.context.probeCleDirect().catch(error => error.kind)).toBe(expected);
          expect(executeScript).toHaveBeenCalledOnce();
          const url = new URL(executeScript.mock.calls[0][0].args[0]);
          expect([...url.searchParams]).toEqual([["offset", "0"], ["limit", "1"], ["fields", "courseId"]]);
          cases++;
        }
      }
    }
  }
  expect(cases).toBe(140);
});

describe("direct CLE transport", () => {
  const request = (chrome, message) => new Promise(resolve => chrome.runtime.onMessage.fire(message, sender, resolve));
  const ready = () => Response.json({ results: [] });

  it("shares only concurrent probes and checks login without opening a tab", async () => {
    const fetch = vi.fn(ready);
    const { context, chrome } = harness({ fetch });
    expect(await Promise.all([context.probeCleDirect(), context.probeCleDirect()])).toEqual([true, true]);
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][1]).toMatchObject({ credentials: "include", redirect: "follow" });
    expect(await context.ensureCleLogin(sender)).toEqual({ ok: true, loginStarted: false });
    expect(await request(chrome, { type: "auth-check-login", koan: false })).toEqual({
      ok: true, koanLoggedIn: false, cleLoggedIn: true,
    });
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(chrome.tabs.create).not.toHaveBeenCalled();
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
  });

  it("aborts the direct request after five seconds and permits a fresh probe", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(ready).mockImplementationOnce((_url, { signal }) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("timeout")))));
    const { context } = harness({ fetch });
    const result = context.probeCleDirect().catch(error => error.kind);
    await vi.advanceTimersByTimeAsync(4999);
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe("network");
    expect(await context.probeCleDirect()).toBe(true);
  });

  it("honors direct probe backoff and treats login HTML and missing mocks as unverified", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce({})
      .mockResolvedValueOnce(new Response('<input type="password">'))
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "retry-after": "60" } }));
    const { context } = harness({ fetch });
    for (const expected of [null, null, false]) expect(await context.probeCleDirect()).toBe(expected);
    for (let i = 0; i < 2; i++) await expect(context.probeCleDirect()).rejects.toMatchObject({ kind: "limited" });
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it("reads directly without a pin or after tab loss and rejects foreign redirects", async () => {
    const fetch = vi.fn(ready);
    const { chrome, tabs } = harness({ fetch });
    const message = { type: "cle-fetch", request: { url: cleUrl } };
    for (const tabId of [undefined, 7]) {
      expect(await request(chrome, { ...message, tabId })).toMatchObject({ ok: true, response: { text: '{"results":[]}' } });
    }
    tabs.set(9, { id: 9, url: cleUrl });
    fetch.mockReturnValueOnce(Object.defineProperty(ready(), "url", { value: "https://fixture.invalid/" }));
    expect(await request(chrome, message)).toMatchObject({ ok: false });
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
  });

  it("retries 416 without Range and stops the six workers on a rate limit", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 416 }))
      .mockResolvedValueOnce(new Response(null, { headers: { "content-type": "application/pdf" } }))
      .mockImplementation(() => new Response(null, { status: 503, headers: { "retry-after": "60" } }));
    const { chrome } = harness({ fetch });
    const type = "cle-head-batch";
    expect(await request(chrome, { type, urls: [cleUrl] })).toMatchObject({
      ok: true, heads: [{ ok: true, contentType: "application/pdf" }],
    });
    expect(fetch.mock.calls[0][1].headers.Range).toBe("bytes=0-0");
    expect(fetch.mock.calls[1][1].headers).toBeUndefined();
    await request(chrome, { type, urls: Array.from({ length: 20 }, (_, i) => cleUrl + "/" + i) });
    expect(fetch).toHaveBeenCalledTimes(8);
    expect(chrome.scripting.executeScript).not.toHaveBeenCalled();
  });
});
