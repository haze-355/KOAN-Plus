import { readFileSync } from "node:fs";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const source = readFileSync("public/auth-content.js", "utf8");
const envelope = (values = {}) => ({ ok: true, code: "123456", attemptId: "first", validFrom: 34_000, validUntil: 56_000, autoSubmit: true, ...values });
async function settle() { for (let i = 0; i < 80; i++) await Promise.resolve(); }
function content({ prompt = "認証コード", readyState, onMessage, request = async () => envelope(), check, inputEvent, registration = false, protocol = "chrome-extension:" } = {}) {
  const timers = [], listeners = {}, stored = new Map();
  class Element {
    click = vi.fn();
    classList = { contains: () => false };
    addEventListener() {}
    closest() { return null; }
  }
  class Input extends Element {
    current = "";
    get value() { return this.current; }
    set value(value) { this.current = value; }
    dispatchEvent() { inputEvent?.(); }
  }
  const input = new Input(), button = Object.assign(new Element(), { textContent: "認証", value: "確認" });
  const register = new Element(), view = Object.assign(new Input(), { current: "MfaInfoRegister.jsp" });
  const location = { origin: registration ? "https://auth-mfa.auth.osaka-u.ac.jp" : "https://ou-idp.auth.osaka-u.ac.jp", hash: "" };
  location.href = location.origin + (registration ? "/AttributeRegistSite/MfaInfoServlet" : "/idp/synthetic");
  const sendMessage = vi.fn(async message => {
    if (["auth-totp", "auth-mfa-pending-save", "auth-mfa-totp"].includes(message.type)) return request(message);
    if (message.type === "auth-totp-check") return check ? check(message) : { ok: true, allowed: true, attemptId: message.attemptId };
    if (message.type === "auth-totp-unused") return { ok: true, released: true, attemptId: message.attemptId };
    if (message.type === "auth-mfa-check-auto-tab") return { ok: true, isAutoCollect: true };
    throw new Error("unexpected synthetic message");
  });
  const window = { crypto: webcrypto, addEventListener: (type, listener) => { listeners[type] = listener; },
    setTimeout: (fn, delay) => { timers.push({ fn, delay }); } }; window.top = window;
  const context = vm.createContext({ URL, Date, crypto: webcrypto, Uint32Array, window, Event: class {}, HTMLElement: Element, HTMLInputElement: Input,
    location, sessionStorage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) },
    document: { readyState, title: "synthetic", body: { textContent: prompt, innerText: registration ? `手動入力コード：${"A".repeat(16)}` : "認証コード" },
      getElementById: key => key === "koan-plus-mfa-banner" ? button : key === "registerButton" ? register : !registration && key === "OTP_CODE" ? input : null,
      querySelector: key => key.includes('name="viewId"') ? view : registration && key.includes('name="totpCode"') ? input : key.includes(".Btn1Def") ? button : null,
      querySelectorAll: () => [button], contains: () => true },
    chrome: { runtime: { onMessage, getURL: () => `${protocol}//synthetic/`, sendMessage } },
  });
  vm.runInContext(source, context);
  return { input, button, register, sendMessage, timers, listeners, stored };
}
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(40_000); });
afterEach(() => vi.useRealTimers());

describe("content-side TOTP timing", () => {
  it("recognizes the named OTP field even before its prompt appears", async () => {
    const f = content({ prompt: "" });
    await settle();
    expect(f.input.value).toBe("123456");
    expect(f.button.click).toHaveBeenCalledOnce();
  });

  it("checks the attempt before input and immediately before clicking", async () => {
    const f = content(); await settle();
    expect(f.input.value).toBe("123456"); expect(f.button.click).toHaveBeenCalledOnce();
    expect(f.sendMessage.mock.calls.map(([m]) => m.type)).toEqual(["auth-totp", "auth-totp-check", "auth-totp-check"]);
  });

  it.each(["allowed", "revoked", "expired"])("rechecks OTP after load without reissuing it (%s)", async outcome => {
    let allowed = true;
    const f = content({ readyState: "interactive", request: async () => envelope({ validUntil: 41_000 }),
      check: async ({ attemptId }) => ({ ok: true, attemptId, allowed }) });
    await settle();
    expect(f.input.value).toBe("123456");
    expect(f.button.click).not.toHaveBeenCalled();
    expect(f.timers[0].delay).toBe(1000);
    allowed = outcome !== "revoked";
    if (outcome === "expired") {
      vi.setSystemTime(41_000);
      f.timers[0].fn();
    }
    f.listeners.load();
    await settle();
    expect(f.button.click).not.toHaveBeenCalled();
    f.timers.find(timer => timer.delay === 0).fn();
    await settle();
    expect(f.button.click).toHaveBeenCalledTimes(outcome === "allowed" ? 1 : 0);
    expect(f.sendMessage.mock.calls.map(([m]) => m.type)).toEqual(outcome === "expired"
      ? ["auth-totp", "auth-totp-check"] : ["auth-totp", "auth-totp-check", "auth-totp-check"]);
  });

  it("refreshes an expired pre-input code once", async () => {
    let issued = 0;
    const f = content({ request: async () => {
      issued++;
      if (issued === 1) { vi.setSystemTime(56_000); return envelope(); }
      vi.setSystemTime(64_000); return envelope({ attemptId: "second", code: "654321", validFrom: 64_000, validUntil: 86_000 });
    } });
    await settle();
    expect(issued).toBe(2); expect(f.input.value).toBe("654321"); expect(f.button.click).toHaveBeenCalledOnce();
    expect(f.sendMessage.mock.calls[2][0]).toMatchObject({ retryOf: "first" });
  });

  it("stops when the replacement also expires before input", async () => {
    let issued = 0;
    const f = content({ request: async () => { issued++; vi.setSystemTime(56_000); return envelope({ attemptId: String(issued) }); } });
    await settle();
    expect(issued).toBe(2); expect(f.input.value).toBe(""); expect(f.button.click).not.toHaveBeenCalled();
  });

  it("handles an acknowledgement delayed beyond expiry before input", async () => {
    let checks = 0, issued = 0;
    const f = content({ request: async () => {
      issued++;
      if (issued === 1) return envelope();
      vi.setSystemTime(64_000); return envelope({ attemptId: "second", validFrom: 64_000, validUntil: 86_000 });
    }, check: async message => {
      if (++checks === 1) vi.setSystemTime(56_000);
      return { ok: true, allowed: true, attemptId: message.attemptId };
    } });
    await settle(); expect(issued).toBe(2); expect(f.button.click).toHaveBeenCalledOnce();
  });

  it.each(["input", "click-check"])("never retries after input when expiry occurs during %s", async phase => {
    let checks = 0;
    const f = content({ inputEvent: phase === "input" ? () => vi.setSystemTime(56_000) : undefined,
      check: async message => {
        if (++checks === 2 && phase === "click-check") vi.setSystemTime(56_000);
        return { ok: true, allowed: true, attemptId: message.attemptId };
      } });
    await settle();
    expect(f.input.value).toBe("123456"); expect(f.button.click).not.toHaveBeenCalled();
    expect(f.sendMessage.mock.calls.filter(([m]) => m.type === "auth-totp")).toHaveLength(1);
    expect(f.sendMessage.mock.calls.filter(([m]) => m.type === "auth-totp-unused")).toHaveLength(0);
  });

  it.each(["issue", "pre-input", "post-input"])("never resends an unknown %s acknowledgement", async phase => {
    let checks = 0;
    const f = content({ request: async () => { if (phase === "issue") throw new Error("synthetic lost reply"); return envelope(); },
      check: async message => {
        checks++;
        if (checks === (phase === "pre-input" ? 1 : 2)) throw new Error("synthetic lost reply");
        return { ok: true, allowed: true, attemptId: message.attemptId };
      } });
    await settle();
    expect(f.button.click).not.toHaveBeenCalled();
    expect(f.sendMessage.mock.calls.filter(([m]) => m.type === "auth-totp")).toHaveLength(1);
  });

  it("ignores an obsolete attempt acknowledgement", async () => {
    const f = content({ check: async () => ({ ok: true, allowed: true, attemptId: "old-attempt" }) });
    await settle(); expect(f.input.value).toBe(""); expect(f.button.click).not.toHaveBeenCalled();
  });

  it("stops rather than resending when a server wait arrives after input", async () => {
    let checks = 0;
    const f = content({ check: async message => ({ ok: true, allowed: ++checks === 1,
      retryAt: checks === 2 ? 95_000 : 0, attemptId: message.attemptId }) });
    await settle();
    expect(f.input.value).toBe("123456"); expect(f.button.click).not.toHaveBeenCalled();
    expect(f.timers).toHaveLength(0);
    expect(f.sendMessage.mock.calls.filter(([m]) => m.type === "auth-totp")).toHaveLength(1);
  });

  it("ignores a code arriving after the document is left", async () => {
    let finish;
    const f = content({ request: () => new Promise(resolve => { finish = resolve; }) });
    f.listeners.pagehide(); finish(envelope()); await settle();
    expect(f.input.value).toBe(""); expect(f.button.click).not.toHaveBeenCalled();
  });

  it("waits in the document before requesting another code", async () => {
    let issued = 0;
    const f = content({ request: async () => ++issued === 1 ? { ok: true, retryAt: 95_000 }
      : envelope({ validFrom: 94_000, validUntil: 116_000 }) });
    await settle();
    expect(issued).toBe(1); expect(f.timers[0].delay).toBe(55_000); expect(f.input.value).toBe("");
    vi.setSystemTime(95_000); f.timers.shift().fn(); await settle();
    expect(issued).toBe(2); expect(f.button.click).toHaveBeenCalledOnce();
  });

  it("retains a newly received wait before input and refreshes only once it expires", async () => {
    let issued = 0, checks = 0;
    const f = content({ request: async () => ++issued === 1 ? envelope() : envelope({ attemptId: "second", validFrom: 94_000, validUntil: 116_000 }),
      check: async message => ({ ok: true, allowed: ++checks > 1, retryAt: checks === 1 ? 95_000 : 0, attemptId: message.attemptId }) });
    await settle(); expect(f.input.value).toBe("");
    vi.setSystemTime(95_000); f.timers.shift().fn(); await settle();
    expect(issued).toBe(2); expect(f.button.click).toHaveBeenCalledOnce();
  });

  it("rechecks a wait acknowledgement that arrived after its deadline", async () => {
    let issued = 0;
    const f = content({ request: async () => {
      if (++issued === 1) { vi.setSystemTime(65_000); return { ok: true, retryAt: 64_000 }; }
      return envelope({ validFrom: 64_000, validUntil: 86_000 });
    } });
    await settle(); expect(f.timers[0].delay).toBe(0);
    f.timers.shift().fn(); await settle();
    expect(issued).toBe(2); expect(f.button.click).toHaveBeenCalledOnce();
  });
});

describe("registration code submission", () => {
  it.each(["chrome-extension:", "moz-extension:"])("uses a correlated code for confirmation and final registration (%s)", async protocol => {
    const f = content({ registration: true, protocol, request: async () => envelope({ transactionId: "synthetic-transaction" }) });
    await settle();
    expect(f.button.click).toHaveBeenCalledOnce(); expect(f.register.click).not.toHaveBeenCalled();
    vi.setSystemTime(41_200); f.timers.shift().fn(); await settle();
    expect(f.register.click).toHaveBeenCalledOnce();
    expect(f.stored.get("koan-plus-mfa-pending-transaction")).toBe("synthetic-transaction");
    expect(f.sendMessage.mock.calls.filter(([m]) => m.type === "auth-totp")).toHaveLength(0);
  });

  it("does not register or reissue when a code expires after confirmation", async () => {
    vi.setSystemTime(55_000);
    const f = content({ registration: true, request: async () => envelope({ transactionId: "synthetic-transaction" }) });
    await settle(); expect(f.button.click).toHaveBeenCalledOnce();
    vi.setSystemTime(56_200); f.timers.shift().fn(); await settle();
    expect(f.register.click).not.toHaveBeenCalled();
    expect(f.sendMessage.mock.calls.filter(([m]) => m.type === "auth-mfa-pending-save")).toHaveLength(1);
  });
});

it("wakes a throttled TOTP wait only at retryAt and ignores the late timer", async () => {
  const listeners = new Set();
  const onMessage = { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn) };
  const wake = () => listeners.forEach(fn => fn({ type: "auth-totp-wake" }));
  const request = vi.fn().mockResolvedValueOnce({ ok: true, retryAt: 64000 })
    .mockResolvedValue(envelope({ validFrom: 64000, validUntil: 86000 }));
  const f = content({ onMessage, request });
  await settle();
  wake();
  await settle();
  expect(request).toHaveBeenCalledOnce();
  vi.setSystemTime(64000);
  wake();
  await settle();
  expect(f.button.click).toHaveBeenCalledOnce();
  expect(listeners.size).toBe(0);
  f.timers[0].fn();
  await settle();
  expect(request).toHaveBeenCalledTimes(2);
  expect(f.button.click).toHaveBeenCalledOnce();
});

describe("delayed OTP submit", () => {
  it.each(["Verify", "Authenticate"])("waits for %s and rechecks permission before one click", async label => {
    const f = content();
    Object.assign(f.button, { textContent: label, value: "", disabled: true });
    await settle();
    expect(f.button.click).not.toHaveBeenCalled();
    f.button.disabled = false;
    f.timers.shift().fn();
    await settle();
    expect(f.sendMessage.mock.calls.map(([m]) => m.type)).toEqual([
      "auth-totp", "auth-totp-check", "auth-totp-check", "auth-totp-check",
    ]);
    expect(f.button.click).toHaveBeenCalledOnce();
  });

  it.each(["timeout", "expired", "manual", "revoked", "pagehide"])("never resends or clicks after %s", async reason => {
    let checks = 0;
    const f = content({ check: m => ({ ok: true, attemptId: m.attemptId, allowed: ++checks < 3 || reason !== "revoked" }) });
    f.button.disabled = true;
    await settle();
    if (reason === "manual") f.input.value = "654321";
    if (reason === "pagehide") f.listeners.pagehide();
    if (reason === "expired") vi.setSystemTime(56_000);
    if (reason !== "timeout") f.button.disabled = false;
    for (let i = 0; i < 25; i++) {
      const timer = f.timers.shift();
      if (!timer) break;
      vi.setSystemTime(Date.now() + timer.delay);
      timer.fn();
      await settle();
    }
    if (reason === "timeout") expect(Date.now()).toBe(42_500);
    if (reason === "manual") expect(f.input.value).toBe("654321");
    expect(f.button.click).not.toHaveBeenCalled();
    expect(f.sendMessage.mock.calls.filter(([m]) => m.type === "auth-totp")).toHaveLength(1);
    expect(f.timers).toHaveLength(0);
  });
});
