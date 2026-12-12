import { afterEach, expect, it, vi } from "vitest";
import { academicLinkUrl, checkLoginStatus, ensureKoanLogin, isFirefoxDataConsentEnv } from "./auth";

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
