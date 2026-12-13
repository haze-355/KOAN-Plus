import { afterEach, describe, expect, it, vi } from "vitest";
import { backgroundHarness, memoryArea } from "./helpers/background.mjs";
import "../public/response-policy.js";

const policy = globalThis.KoanPlusResponsePolicy;
const portal = "https://koan.osaka-u.ac.jp/campusweb/campusportal.do?page=main";
const idp = { url: "https://ou-idp.auth.osaka-u.ac.jp/idp/synthetic", tab: { id: 1 } };
afterEach(() => vi.useRealTimers());

describe("response evidence", () => {
  it("skips HTML work for JSON while preserving authentication redirects", () => {
    const normalize = vi.spyOn(String.prototype, "normalize");
    try {
      for (const text of ['  {"html":"<h1>Maintenance</h1>"}', '\n ["<input type=password>"]']) {
        expect(policy.pageFailure(text, portal)).toBeNull();
        expect(policy.pageFailure(text, idp.url)).toMatchObject({ kind: "authentication" });
      }
      expect(normalize).not.toHaveBeenCalled();
    } finally {
      normalize.mockRestore();
    }
    expect(policy.pageFailure("  <h1>Maintenance</h1>", portal)).toMatchObject({ kind: "maintenance" });
  });
  it.each([[401, "authentication"], [403, "permission"], [404, "unavailable"], [429, "limited"], [503, "maintenance"], [500, "network"]])("classifies HTTP %i as %s", (status, kind) => {
    expect(policy.httpFailure(status)).toMatchObject({ kind, status });
  });
  it.each([
    ['<form><input name="USER_PASSWORD"></form>', "authentication"],
    ['<h1>メンテナンス中</h1>', "maintenance"],
    ['<h1>Access denied</h1>', "permission"],
    ['<form><p>パスワードが正しくありません</p><input type="password"></form>', "credentials"],
  ])("classifies an actual failure page (%s)", (html, kind) => {
    expect(policy.pageFailure(html, portal)).toMatchObject({ kind });
  });
  it("ignores scripts, comments and ordinary maintenance notices inside a working portal", () => {
    expect(policy.pageFailure('<div id="portal-body">メンテナンス中のお知らせ</div><script>"<input type=\'password\'>"</script><!-- <h1>Access denied</h1> -->', portal)).toBeNull();
    expect(policy.pageFailure('<script>"<input type=\'password\'>"</script><p>Fixture</p>', portal)).toBeNull();
  });
  it("parses long Retry-After seconds and HTTP dates without shortening them", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    expect(policy.retryAt("10800", now)).toBe(now + 10_800_000);
    expect(policy.retryAt("Thu, 01 Jan 2026 04:00:00 GMT", now)).toBe(now + 14_400_000);
    for (const value of ["", "-1", "invalid", "0"]) expect(policy.retryAt(value, now)).toBe(0);
  });
});

describe("durable waits and authentication submission", () => {
  it("bypasses unrelated queued work and invalidates waits on external local changes", async () => {
    const key = "koan-plus-server-waits-v1", saved = {}, area = memoryArea(saved);
    let changed, unblock;
    vi.stubGlobal("chrome", { storage: { local: area, onChanged: { addListener(fn) { changed = fn; } } } });
    try {
      const state = policy.createRequestState(area);
      await state.check("cle");
      changed({ [key]: {} }, "session");
      area.get.mockImplementationOnce(() => new Promise(resolve => { unblock = resolve; }));
      const pending = state.pending();
      await state.observe("cle", 0);
      await state.check("koan");
      expect(area.get).toHaveBeenCalledTimes(2);
      unblock({});
      await pending;
      saved[key] = { cle: Date.now() + 60000, koan: 0 };
      changed({ [key]: { newValue: saved[key] } }, "local");
      await expect(state.check("cle")).rejects.toMatchObject({ kind: "limited" });
      saved[key] = "invalid";
      changed({ [key]: {} }, "local");
      await expect(state.check("cle")).rejects.toMatchObject({ kind: "storage" });
    } finally { vi.unstubAllGlobals(); }
  });

  it("discards an in-flight snapshot when a newer wait arrives", async () => {
    const key = "koan-plus-server-waits-v1", area = memoryArea();
    let changed;
    vi.stubGlobal("chrome", { storage: { local: area, onChanged: { addListener(fn) { changed = fn; } } } });
    try {
      const state = policy.createRequestState(area);
      const latest = { cle: Date.now() + 60000, koan: 0 };
      area.get.mockImplementationOnce(async () => {
        changed({ [key]: { newValue: latest } }, "local");
        return {};
      }).mockResolvedValueOnce({ [key]: latest });
      await expect(state.check("cle")).rejects.toMatchObject({ kind: "limited", retryAt: latest.cle });
      expect(area.get).toHaveBeenCalledTimes(2);
    } finally { vi.unstubAllGlobals(); }
  });

  it("does not bypass a newly queued wait or a failed write after warming the cache", async () => {
    const area = memoryArea(), state = policy.createRequestState(area);
    await state.check("cle");
    const until = Date.now() + 60000;
    const write = state.observe("cle", until);
    await expect(state.check("cle")).rejects.toMatchObject({ kind: "limited", retryAt: until });
    await write;
    area.set.mockRejectedValueOnce(new Error("synthetic failure"));
    await expect(state.observe("cle", until + 1)).rejects.toMatchObject({ kind: "storage" });
    await expect(state.check("koan")).rejects.toMatchObject({ kind: "storage" });
  });

  it("keeps the longest service wait after reconstruction and isolates the other service", async () => {
    const saved = {}, area = memoryArea(saved);
    let state = policy.createRequestState(area);
    const until = Date.now() + 3 * 60 * 60_000;
    await Promise.all([state.observe("cle", until), state.observe("cle", Date.now() + 60_000)]);
    state = policy.createRequestState(area);
    await expect(state.check("cle")).rejects.toMatchObject({ kind: "limited", retryAt: until });
    await expect(state.check("koan")).resolves.toBeUndefined();
    vi.useFakeTimers(); vi.setSystemTime(until + 1);
    await expect(state.check("cle")).resolves.toBeUndefined();
  });
  it("does not continue university I/O when durable wait state cannot be read", async () => {
    const h = backgroundHarness();
    h.chrome.storage.local.get.mockRejectedValue(new Error("synthetic disk error"));
    await expect(h.context.probeKoanLogin()).rejects.toMatchObject({ kind: "storage" });
    expect(h.fetch).not.toHaveBeenCalled();
  });
  it.each(["koan-plus-server-waits-v1", "koan-plus-auth-send-wait-v1"])("does not discard corrupt protection state (%s)", async key => {
    const state = policy.createRequestState(memoryArea({ [key]: "damaged" }));
    await expect(key.includes("server") ? state.check("cle") : state.reserve("fixture", 1, "password", "token")).rejects.toMatchObject({ kind: "storage" });
  });
  it.each([403, 404, 429, 503])("does not open a login tab after CLE probe HTTP %i", async status => {
    const h = backgroundHarness({ tabs: [{ id: 1, url: "https://www.cle.osaka-u.ac.jp/ultra" }],
      execute: async () => [{ result: { ok: false, status, text: '<input name="USER_PASSWORD">' } }] });
    await expect(h.context.ensureCleLogin({})).rejects.toMatchObject({ status });
    expect(h.chrome.tabs.create).not.toHaveBeenCalled();
  });
  it("uses a confirmed CLE tab even when another tab cannot be probed", async () => {
    const h = backgroundHarness({ tabs: [1, 2].map(id => ({ id, url: "https://www.cle.osaka-u.ac.jp/ultra" })),
      execute: async ({ target }) => {
        if (target.tabId === 1) throw new Error("synthetic navigation race");
        return [{ result: { ok: true, contentType: "application/json", text: '{"results":[]}' } }];
      } });
    expect(await h.context.findReadyCleTab()).toMatchObject({ id: 2 });
  });
  it.each([403, 404, 429, 503])("does not open a login tab after portal HTTP %i", async status => {
    const h = backgroundHarness({ fetch: async () => ({ status, ok: false, url: portal, text: async () => "" }) });
    await expect(h.context.ensureKoanLogin({})).rejects.toMatchObject({ status });
    expect(h.chrome.tabs.create).not.toHaveBeenCalled();
  });
  it("does not turn a portal network failure into an unauthenticated result", async () => {
    const h = backgroundHarness();
    await expect(h.context.ensureKoanLogin({})).rejects.toMatchObject({ kind: "network" });
    expect(h.chrome.tabs.create).not.toHaveBeenCalled();
  });
  it("preserves a server wait through worker restart and blocks forced login and tab requests", async () => {
    const saved = {};
    let h = backgroundHarness({ saved, execute: async () => [{ result: { ok: false, status: 429, retryAfter: "10800", url: portal, text: "" } }] });
    const response = await h.message({ type: "koan-fetch", request: { url: portal } });
    expect(response).toMatchObject({ ok: false, kind: "limited", status: 429 });
    h = backgroundHarness({ saved });
    expect(await h.message({ type: "koan-fetch", request: { url: portal } })).toMatchObject({ ok: false, retryAt: response.retryAt });
    await expect(h.context.ensureKoanLogin({})).rejects.toMatchObject({ kind: "limited" });
    expect(h.executeScript).not.toHaveBeenCalled(); expect(h.fetch).not.toHaveBeenCalled();
  });
  it.each(["koan", "cle"])("persists %s response headers without waiting for an error body", async service => {
    const url = service === "koan" ? portal : "https://www.cle.osaka-u.ac.jp/ultra";
    const text = vi.fn(async () => { throw new Error("synthetic stalled error body"); });
    const h = backgroundHarness({ tabs: [{ id: 1, url, status: "complete" }],
      fetch: async () => ({ ok: false, status: 503, url, headers: { get: key => key === "retry-after" ? "10800" : "" }, text }),
      execute: async ({ func, args }) => [{ result: await func(...args) }],
    });
    h.context.location = new URL(url);
    if (service === "koan") {
      expect(await h.message({ type: "koan-fetch", request: { url } })).toMatchObject({ kind: "maintenance", status: 503 });
    } else {
      await expect(h.context.cleApiReady(1)).rejects.toMatchObject({ kind: "maintenance", status: 503 });
    }
    expect(text).not.toHaveBeenCalled();
    expect(h.saved["koan-plus-server-waits-v1"][service]).toBeGreaterThan(Date.now() + 10_700_000);
  });
  it.each([undefined, "throws"])("never resends an unknown password result after worker restart (%s)", async result => {
    const saved = {};
    let h = backgroundHarness({ saved, execute: async () => {
      if (result === "throws") throw new Error("synthetic lost acknowledgement");
      return [];
    } });
    await expect(h.context.authResponse({ type: "auth-submit-idp" }, idp)).rejects.toBeDefined();
    expect(h.executeScript).toHaveBeenCalledTimes(1);
    h = backgroundHarness({ saved });
    await expect(h.context.authResponse({ type: "auth-submit-idp" }, idp)).rejects.toMatchObject({ kind: "submission" });
    expect(h.executeScript).not.toHaveBeenCalled();
  });
  it("reserves before sending, permits same-tab OTP progression, and accepts only explicit non-send acknowledgement", async () => {
    const saved = {}, state = policy.createRequestState(memoryArea(saved));
    await state.reserve("synthetic-generation", 1, "password", "first");
    await expect(state.reserve("synthetic-generation", 2, "otp", "other-tab")).rejects.toMatchObject({ kind: "submission" });
    await state.reserve("synthetic-generation", 1, "otp", "second");
    await state.release("first");
    await expect(state.reserve("synthetic-generation", 1, "otp", "duplicate")).rejects.toMatchObject({ kind: "submission" });
    await state.confirm("other-generation", 1, "second");
    await expect(state.reserve("synthetic-generation", 1, "password", "duplicate")).rejects.toBeDefined();
    await state.confirm("synthetic-generation", 1, "first");
    await expect(state.reserve("synthetic-generation", 1, "password", "stale-confirmation")).rejects.toBeDefined();
    await state.confirm("synthetic-generation", 1, "second");
    await expect(state.reserve("synthetic-generation", 1, "password", "next-login")).resolves.toBeUndefined();
  });
  it("fails closed before password submission if its reservation cannot be saved", async () => {
    const h = backgroundHarness();
    h.chrome.storage.local.set.mockRejectedValue(new Error("synthetic disk full"));
    await expect(h.context.authResponse({ type: "auth-submit-idp" }, idp)).rejects.toMatchObject({ kind: "storage" });
    expect(h.executeScript).not.toHaveBeenCalled();
  });
  it("keeps further I/O stopped after a server-wait write fails", async () => {
    const h = backgroundHarness({ execute: async () => [{ result: { ok: false, status: 503, retryAfter: "10800", url: portal, text: "" } }] });
    h.chrome.storage.local.set.mockRejectedValue(new Error("synthetic full storage"));
    expect(await h.message({ type: "koan-fetch", request: { url: portal } })).toMatchObject({ kind: "storage" });
    h.chrome.storage.local.set.mockResolvedValue();
    expect(await h.message({ type: "koan-fetch", request: { url: portal } })).toMatchObject({ kind: "storage" });
    expect(h.executeScript).toHaveBeenCalledTimes(1);
  });
  it("does not resend OTP after an acknowledgement is lost or the worker restarts", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(40_000);
    const saved = {};
    const send = async h => {
      h.context.fixtureRecord.mfaEnabled = true;
      h.context.decryptCredentials = async () => ({ mfaConsent: true, totpSecret: "synthetic" });
      h.context.generateTotp = vi.fn(async () => "123456");
      return h.context.authResponse({ type: "auth-totp", documentToken: "fixture-document" }, idp);
    };
    let h = backgroundHarness({ saved });
    expect(await send(h)).toMatchObject({ code: "123456", autoSubmit: true });
    h = backgroundHarness({ saved });
    await expect(send(h)).rejects.toMatchObject({ kind: "submission" });
    expect(h.context.generateTotp).not.toHaveBeenCalled();
  });
  it("clears an acknowledged login only after its owned tab reaches a confirmed service page", async () => {
    const h = backgroundHarness({ session: { "authLoginTab:koan": 1 },
      fetch: async () => ({ status: 200, ok: true, url: portal, text: async () => '<div id="portal-body"></div>' }) });
    await h.context.authResponse({ type: "auth-submit-idp" }, idp);
    await h.context.ensureKoanLogin(h.context.fixtureRecord, {});
    await h.context.authResponse({ type: "auth-submit-idp" }, idp);
    expect(h.executeScript).toHaveBeenCalledTimes(2);
  });
  it("does not let a late portal confirmation clear a newer OTP reservation", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(40_000);
    let finish;
    const h = backgroundHarness({ fetch: () => new Promise(resolve => { finish = resolve; }) });
    await h.context.authResponse({ type: "auth-submit-idp" }, idp);
    const probe = h.context.probeKoanLogin();
    await vi.waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(1));
    h.context.fixtureRecord.mfaEnabled = true;
    h.context.decryptCredentials = async () => ({ mfaConsent: true, totpSecret: "synthetic" });
    h.context.generateTotp = async () => "123456";
    await h.context.authResponse({ type: "auth-totp", documentToken: "fixture-document" }, idp);
    finish({ status: 200, ok: true, url: portal, text: async () => '<div id="portal-body"></div>' });
    await probe;
    await expect(h.context.authResponse({ type: "auth-totp", documentToken: "fixture-document" }, idp)).rejects.toMatchObject({ kind: "submission" });
  });
  it("reports an unknown previous submission before opening another login flow", async () => {
    const h = backgroundHarness({ fetch: async () => ({ status: 401, ok: false, url: portal }) });
    await h.context.authResponse({ type: "auth-submit-idp" }, idp);
    await expect(h.context.ensureKoanLogin(h.context.fixtureRecord, {})).rejects.toMatchObject({ kind: "submission" });
    expect(h.chrome.tabs.create).not.toHaveBeenCalled();
  });
  it("does not treat a manually recovered session as proof that rejected saved credentials became valid", async () => {
    const state = policy.createRequestState(memoryArea());
    await state.reject("fixture-generation", 1, "rejection");
    await state.confirm("fixture-generation", 1, "rejection");
    await expect(state.reserve("fixture-generation", 1, "password", "next")).rejects.toMatchObject({ kind: "submission" });
    await expect(state.reserve("new-explicit-settings", 1, "password", "next")).resolves.toBeUndefined();
  });
});

it.each([["ID", "正しくありません"], ["パスワード", "間違って"], ["認証コード", "無効"], ["アカウント", "ロック"]])(
  "requires nearby rejection evidence for %s", (field, rejection) => {
    expect(policy.pageFailure("<p>" + field + "が" + rejection + "</p>", idp.url)).toMatchObject({ kind: "credentials" });
    expect(policy.pageFailure("<p>" + field + "ご利用にあたっての注意事項。".repeat(5) + rejection + "</p>", idp.url))
      .toMatchObject({ kind: "authentication" });
  },
);
