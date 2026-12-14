import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backgroundHarness, memoryArea } from "./helpers/background.mjs";
import "../public/response-policy.js";

const timeKey = "koan-plus-totp-windows-v1";
const sendKey = "koan-plus-auth-send-wait-v1";
const idp = tabId => ({ url: "https://ou-idp.auth.osaka-u.ac.jp/idp/synthetic", tab: { id: tabId } });
const registration = { url: "https://auth-mfa.auth.osaka-u.ac.jp/AttributeRegistSite/MfaInfoServlet", tab: { id: 7 } };
const message = { type: "auth-totp", documentToken: "fixture-document" };
const state = h => vm.runInContext("requestState", h.context);
function harness(options = {}) {
  const h = backgroundHarness(options);
  h.context.fixtureRecord = options.record || { enabled: true, mfaEnabled: true, payload: { encrypted: "synthetic-generation" } };
  const decrypt = h.context.decryptCredentials;
  h.context.decryptCredentials = async record => record?.key ? decrypt(record) : ({ id: "synthetic-student", password: "synthetic-password", totpSecret: "A".repeat(16), mfaConsent: true });
  h.context.writeAuthRecord = vi.fn(async value => { h.context.fixtureRecord = value; });
  h.context.generateTotp = vi.fn(h.context.generateTotp);
  return h;
}
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(40_000); });
afterEach(() => vi.useRealTimers());

describe("durable TOTP windows", () => {
  it.each([[0, 4000], [3999, 4000], [4000, null], [25_999, null], [26_000, 34_000],
    [29_999, 34_000], [30_000, 34_000], [33_999, 34_000], [34_000, null]])("honors both four-second margins at %i ms", async (now, retryAt) => {
    vi.setSystemTime(now);
    const h = harness();
    const result = await h.context.authResponse(message, idp(1));
    if (retryAt !== null) {
      expect(result).toEqual({ ok: true, retryAt });
      expect(h.context.generateTotp).not.toHaveBeenCalled();
      expect(h.saved[sendKey]).toBeUndefined();
    } else {
      expect(result.code).toMatch(/^\d{6}$/);
      expect(result.validFrom).toBeLessThanOrEqual(now);
      expect(result.validUntil).toBeGreaterThan(now);
      expect(result.attemptId).toBeTypeOf("string");
    }
  });

  it("carries registration verification into CLE and KOAN across worker restarts", async () => {
    const saved = {}, session = {};
    let h = harness({ saved, session });
    const registered = await h.context.authResponse({ type: "auth-mfa-pending-save", documentToken: "registration-document",
      secret: "A".repeat(16), temporaryCancelCode: "12345678" }, registration);
    h.executeScript.mockResolvedValueOnce([{ result: true }]);
    await h.context.authResponse({ type: "auth-mfa-confirm-save", transactionId: registered.transactionId }, registration);
    const record = h.context.fixtureRecord;
    h = harness({ saved, session, record });
    expect(await h.context.authResponse(message, idp(2))).toEqual({ ok: true, retryAt: 64_000 });
    vi.setSystemTime(64_000);
    const cle = await h.context.authResponse(message, idp(2));
    await state(h).confirm(await h.context.authGeneration(record), 2, cle.attemptId);
    h = harness({ saved, session, record });
    expect(await h.context.authResponse(message, idp(3))).toEqual({ ok: true, retryAt: 94_000 });
    vi.setSystemTime(94_000);
    const koan = await h.context.authResponse(message, idp(3));
    expect([registered.validFrom, cle.validFrom, koan.validFrom]).toEqual([34_000, 64_000, 94_000]);
    expect(new Set([registered.code, cle.code, koan.code]).size).toBe(3);
  });

  it("continues MFA in another tab only after the password tab is gone", async () => {
    const tabs = [idp(1), idp(2)].map(({ tab, url }) => ({ ...tab, url }));
    const h = harness({ tabs });
    const generation = await h.context.authGeneration(h.context.fixtureRecord);
    await state(h).reserve(generation, 1, "password", "fixture");
    await expect(h.context.authResponse(message, idp(2))).rejects.toMatchObject({ kind: "submission" });
    tabs.shift();
    const next = await h.context.authResponse(message, idp(2));
    expect(next.code).toMatch(/^\d{6}$/);
    expect(await state(h).pending()).toMatchObject({ field: "otp", tabId: 2 });
    tabs.shift();
    await expect(h.context.authResponse(message, idp(3))).rejects.toMatchObject({ kind: "submission" });
  });

  it("serializes simultaneous tabs and keeps an unknown send locked after restart", async () => {
    const saved = {}, h = harness({ saved });
    const results = await Promise.allSettled([h.context.authResponse(message, idp(1)), h.context.authResponse(message, idp(2))]);
    expect(results.filter(result => result.status === "fulfilled" && result.value.code)).toHaveLength(1);
    expect(h.context.generateTotp).toHaveBeenCalledTimes(1);
    vi.setSystemTime(94_000);
    const restarted = harness({ saved });
    await expect(restarted.context.authResponse(message, idp(3))).rejects.toMatchObject({ kind: "submission" });
    expect(restarted.context.generateTotp).not.toHaveBeenCalled();
  });

  it("allows one acknowledged pre-input expiry and ignores old attempt or document notifications", async () => {
    const h = harness(), first = await h.context.authResponse(message, idp(1));
    vi.setSystemTime(56_000);
    const unused = { ...message, type: "auth-totp-unused", attemptId: first.attemptId };
    await expect(h.context.authResponse({ ...unused, documentToken: "other-document" }, idp(1))).rejects.toMatchObject({ kind: "submission" });
    await h.context.authResponse(unused, idp(1));
    const retry = { ...message, retryOf: first.attemptId };
    expect(await h.context.authResponse(retry, idp(1))).toMatchObject({ retryAt: 64_000 });
    vi.setSystemTime(64_000);
    const second = await h.context.authResponse(retry, idp(1));
    await expect(h.context.authResponse(unused, idp(1))).rejects.toMatchObject({ kind: "submission" });
    expect(h.saved[sendKey].token).toBe(second.attemptId);
    vi.setSystemTime(86_000);
    await h.context.authResponse({ ...unused, attemptId: second.attemptId }, idp(1));
    await expect(h.context.authResponse({ ...message, retryOf: second.attemptId }, idp(1))).rejects.toMatchObject({ kind: "submission" });
  });

  it("retains different credential generations without letting an old reply unlock the new one", async () => {
    const h = harness(), first = await h.context.authResponse(message, idp(1));
    const oldGeneration = await h.context.authGeneration(h.context.fixtureRecord);
    h.context.fixtureRecord = { ...h.context.fixtureRecord, payload: { encrypted: "another-synthetic-account" } };
    const second = await h.context.authResponse(message, idp(2));
    expect(second.code).toBeTypeOf("string");
    vi.setSystemTime(56_000);
    await expect(h.context.authResponse({ ...message, type: "auth-totp-unused", attemptId: first.attemptId }, idp(1))).rejects.toMatchObject({ kind: "submission" });
    expect(h.saved[sendKey].token).toBe(second.attemptId);
    expect(h.saved[timeKey][oldGeneration].notBefore).toBe(60_000);
  });

  it.each([[95_000, 95_000], [119_000, 124_000]])("uses the later server deadline and safe code window (%i)", async (until, retryAt) => {
    const saved = {}, h = harness({ saved });
    await state(h).observe("cle", until);
    await state(h).observe("koan", 50_000);
    expect(await h.context.authResponse(message, idp(1))).toEqual({ ok: true, retryAt });
    expect(h.context.generateTotp).not.toHaveBeenCalled();
    const restarted = harness({ saved });
    vi.setSystemTime(retryAt);
    expect((await restarted.context.authResponse(message, idp(1))).code).toMatch(/^\d{6}$/);
    expect(saved["koan-plus-server-waits-v1"].cle).toBe(until);
  });

  it("rechecks a server wait received after code issue", async () => {
    const h = harness(), issued = await h.context.authResponse(message, idp(1));
    await state(h).observe("koan", 95_000);
    expect(await h.context.authResponse({ ...message, type: "auth-totp-check", attemptId: issued.attemptId }, idp(1)))
      .toMatchObject({ ok: true, allowed: false, retryAt: 95_000 });
    expect(h.saved[sendKey].token).toBe(issued.attemptId);
  });

  it("keeps the consumed window when a server wait ends earlier", async () => {
    const h = harness(), issued = await h.context.authResponse(message, idp(1));
    await state(h).confirm(await h.context.authGeneration(h.context.fixtureRecord), 1, issued.attemptId);
    await state(h).observe("cle", 50_000);
    expect(await h.context.authResponse(message, idp(2))).toEqual({ ok: true, retryAt: 64_000 });
    expect(h.saved["koan-plus-server-waits-v1"].cle).toBe(50_000);
  });

  it("resumes a registration wait after restart without replacing its transaction", async () => {
    vi.setSystemTime(59_999);
    const saved = {}, session = {};
    let h = harness({ saved, session });
    const result = await h.context.authResponse({ type: "auth-mfa-pending-save", documentToken: "registration-document",
      secret: "A".repeat(16), temporaryCancelCode: "12345678" }, registration);
    expect(result).toMatchObject({ retryAt: 64_000 });
    expect(h.context.generateTotp).not.toHaveBeenCalled();
    h = harness({ saved, session }); vi.setSystemTime(64_000);
    const issued = await h.context.authResponse({ type: "auth-mfa-totp", documentToken: "registration-document", transactionId: result.transactionId }, registration);
    expect(issued.code).toMatch(/^\d{6}$/);
    expect(session.authPendingMfa.transactionId).toBe(result.transactionId);
  });

  it("keeps a submitted registration pending across restart and rejects another credential generation", async () => {
    const saved = {}, session = {};
    let h = harness({ saved, session });
    const request = { type: "auth-mfa-pending-save", documentToken: "registration-document", secret: "A".repeat(16), temporaryCancelCode: "12345678" };
    const issued = await h.context.authResponse(request, registration);
    h = harness({ saved, session });
    await expect(h.context.authResponse(request, registration)).rejects.toMatchObject({ kind: "submission" });
    await expect(h.context.authResponse({ type: "auth-mfa-totp", documentToken: request.documentToken,
      transactionId: issued.transactionId }, registration)).rejects.toMatchObject({ kind: "submission" });
    h.context.fixtureRecord.payload = { encrypted: "different-synthetic-generation" };
    h.executeScript.mockResolvedValueOnce([{ result: true }]);
    await expect(h.context.authResponse({ type: "auth-mfa-confirm-save", transactionId: issued.transactionId }, registration)).rejects.toMatchObject({ kind: "submission" });
    expect(h.context.writeAuthRecord).not.toHaveBeenCalled();
    expect(session.authPendingMfa.transactionId).toBe(issued.transactionId);
  });

  it("never exposes a code when its durable time record cannot be written", async () => {
    const h = harness();
    h.chrome.storage.local.set.mockRejectedValueOnce(new Error("synthetic full storage"));
    await expect(h.context.authResponse(message, idp(1))).rejects.toMatchObject({ kind: "storage" });
    expect(h.context.generateTotp).not.toHaveBeenCalled();
    await expect(h.context.authResponse(message, idp(1))).rejects.toMatchObject({ kind: "storage" });
  });

  it("uses the clock after a delayed protection-state read", async () => {
    const h = harness(), get = h.chrome.storage.local.get;
    get.mockImplementation(async key => {
      if (key === "koan-plus-server-waits-v1") vi.setSystemTime(64_000);
      return { [key]: h.saved[key] };
    });
    const issued = await h.context.authResponse(message, idp(1));
    expect(issued).toMatchObject({ validFrom: 64_000, validUntil: 86_000 });
    expect(h.context.generateTotp.mock.calls[0][1]).toBe(64_000);
  });

  it("does not discard a corrupt time record", async () => {
    const protection = globalThis.KoanPlusResponsePolicy.createRequestState(memoryArea({ [timeKey]: { fixture: { notBefore: "broken" } } }));
    await expect(protection.reserveTotp("fixture", 1, "document", "attempt")).rejects.toMatchObject({ kind: "storage" });
  });
});

describe("post-registration login confirmation", () => {
  it.each([[true, true], [true, false], [false, true], [false, false]])("authenticates only missing services (KOAN=%s CLE=%s)", async (koan, cle) => {
    const h = harness(), order = [];
    h.context.probeKoanLogin = vi.fn(async () => { order.push("probe-koan"); return { ok: koan }; });
    h.context.findReadyCleTab = vi.fn(async () => { order.push("probe-cle"); return cle ? { id: 4 } : null; });
    h.context.ensureCleLogin = vi.fn(async () => { order.push("login-cle"); });
    h.context.ensureKoanLogin = vi.fn(async () => { order.push("login-koan"); });
    await h.context.authResponse({ type: "auth-mfa-reconnect" }, { id: "synthetic", url: "chrome-extension://synthetic/index.html" });
    expect(order).toEqual(["probe-koan", "probe-cle", ...(!cle ? ["login-cle"] : []), ...(!koan ? ["login-koan"] : [])]);
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it("keeps saved login optional and stops if the credential generation changes", async () => {
    const h = harness(); h.context.fixtureRecord.enabled = false;
    h.context.probeKoanLogin = vi.fn(async () => ({ ok: false }));
    h.context.findReadyCleTab = vi.fn(async () => null);
    h.context.ensureCleLogin = vi.fn(async () => { h.context.fixtureRecord.payload = { encrypted: "new-account" }; });
    h.context.ensureKoanLogin = vi.fn();
    await h.context.reconnectAfterMfa(h.context.fixtureRecord, {});
    expect(h.context.probeKoanLogin).not.toHaveBeenCalled();
    h.context.fixtureRecord.enabled = true;
    await h.context.reconnectAfterMfa(h.context.fixtureRecord, {});
    expect(h.context.ensureCleLogin).toHaveBeenCalledOnce();
    expect(h.context.ensureKoanLogin).not.toHaveBeenCalled();
  });
});
