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
