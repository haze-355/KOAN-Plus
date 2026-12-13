import { afterEach, expect, it, vi } from "vitest";
import { prepareAcademicConnection, academicLinkUrl, checkLoginStatus, ensureCleLogin, ensureKoanLogin, isFirefoxDataConsentEnv } from "./auth";

afterEach(() => vi.unstubAllGlobals());

it("accepts academic navigation without any asynchronous login checks", () => {
  for (const url of ["https://koan.osaka-u.ac.jp/campusweb/campusportal.do?page=main", "https://www.cle.osaka-u.ac.jp/ultra/messages"])
    expect(academicLinkUrl(url)).toBe(url);
});

it("keeps the existing academic destination restrictions for native links", () => {
  for (const url of ["javascript:alert(1)", "http://koan.osaka-u.ac.jp/campusweb/", "https://example.org/", "https://www.cle.osaka-u.ac.jp.example.org/", "https://koan.osaka-u.ac.jp/other", "invalid"])
    expect(academicLinkUrl(url)).toBeNull();
});

it("forwards optional probe flags and preserves verified navigation metadata", async () => {
  const sendMessage = vi.fn().mockResolvedValue({
    ok: true, koanLoggedIn: false, cleLoggedIn: true, cleTabId: 5,
  });
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  expect(await checkLoginStatus({ koan: false })).toEqual({
    koanLoggedIn: false, cleLoggedIn: true, cleTabId: 5,
  });
  expect(sendMessage).toHaveBeenLastCalledWith({ type: "auth-check-login", koan: false });
  await ensureKoanLogin({ requireTab: true, includePortalHtml: false });
  expect(sendMessage).toHaveBeenLastCalledWith({ type: "auth-ensure-koan", requireTab: true, includePortalHtml: false });
  await ensureKoanLogin();
  expect(sendMessage).toHaveBeenLastCalledWith({ type: "auth-ensure-koan", requireTab: false });
});

it("re-evaluates Firefox consent when the runtime URL changes", () => {
  const getURL = vi.fn().mockReturnValue("moz-extension://synthetic/");
  vi.stubGlobal("chrome", { runtime: { getURL } });
  expect(isFirefoxDataConsentEnv()).toBe(true);
  expect(isFirefoxDataConsentEnv()).toBe(true);
  getURL.mockReturnValue("chrome-extension://synthetic/");
  expect(isFirefoxDataConsentEnv()).toBe(false);
});

it("shares simultaneous CLE login checks and drops both successes and failures", async () => {
  const sendMessage = vi.fn().mockResolvedValueOnce({ ok: false, error: "fixture" })
    .mockResolvedValue({ ok: true, tabId: 7 });
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  const failures = await Promise.allSettled([ensureCleLogin(), ensureCleLogin()]);
  expect(failures.map(result => result.status)).toEqual(["rejected", "rejected"]);
  await Promise.all([ensureCleLogin(), ensureCleLogin()]);
  expect(sendMessage).toHaveBeenCalledTimes(2);
  expect((await ensureCleLogin()).tabId).toBe(7);
  expect(sendMessage).toHaveBeenCalledTimes(3);
});

it("prepares only trusted origins once per hint lifetime without fetching pages", () => {
  const hints = new Set<{ href?: string }>();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("location", { protocol: "moz-extension:" });
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("document", {
    head: {
      querySelector: (selector: string) => [...hints].find(hint => selector.includes(`href="${hint.href}"`)),
      append: (hint: HTMLLinkElement) => hints.add(hint),
    },
    createElement: () => ({
      href: "",
      setAttribute(name: string, value: string) { Object.assign(this, { [name]: value }); },
      remove() { hints.delete(this); },
    }),
  });
  vi.useFakeTimers();
  try {
    prepareAcademicConnection("https://example.org/");
    prepareAcademicConnection("https://www.cle.osaka-u.ac.jp/ultra/messages");
    prepareAcademicConnection("https://www.cle.osaka-u.ac.jp/ultra/courses");
    prepareAcademicConnection("https://koan.osaka-u.ac.jp/campusweb/fixture?item=synthetic");
    expect([...hints]).toMatchObject([
      { rel: "preconnect", href: "https://www.cle.osaka-u.ac.jp" },
      { rel: "preconnect", href: "https://koan.osaka-u.ac.jp" },
    ]);
    expect(fetch).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30_000);
    expect(hints.size).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("bounds ordinary and shared login requests and releases a hung login", async () => {
  vi.useFakeTimers();
  try {
    const sendMessage = vi.fn().mockImplementation(() => new Promise(() => {}));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    const check = expect(checkLoginStatus()).rejects.toMatchObject({ kind: "network" });
    const login = ensureCleLogin();
    const expired = expect(login).rejects.toMatchObject({ kind: "network" });
    await vi.advanceTimersByTimeAsync(20_000);
    await check;
    await vi.advanceTimersByTimeAsync(109_999);
    expect(ensureCleLogin()).toBe(login);
    await vi.advanceTimersByTimeAsync(1);
    await expired;
    sendMessage.mockResolvedValue({ ok: true });
    await ensureCleLogin();
    expect(sendMessage).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("clears the worker cooldown when connected and classifies disconnected waits", async () => {
  const { clearDashboardRefresh } = await import("./auth");
  const { universityWait } = await import("./request-error");
  vi.stubGlobal("chrome", undefined);
  await clearDashboardRefresh();
  const sendMessage = vi.fn().mockResolvedValueOnce({ ok: true }).mockRejectedValue(new Error("fixture"));
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  await clearDashboardRefresh();
  expect(sendMessage).toHaveBeenCalledWith({ type: "auth-clear-dashboard-refresh" });
  await expect(universityWait("koan")).rejects.toMatchObject({ kind: "network" });
});

it("reauthenticates a KOAN read only once and never retries submission failures", async () => {
  const { retryKoanRead } = await import("./auth");
  const sendMessage = vi.fn().mockResolvedValue({ ok: true, tabId: 9 });
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  const read = vi.fn().mockRejectedValue({ kind: "authentication" });
  await expect(retryKoanRead(read, read, { requireTab: true })).rejects.toMatchObject({ kind: "authentication" });
  expect(read).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenLastCalledWith({ ok: true, tabId: 9 });
  read.mockRejectedValue({ kind: "submission" });
  await expect(retryKoanRead(read, read)).rejects.toMatchObject({ kind: "submission" });
  expect(sendMessage).toHaveBeenCalledTimes(1);
});
