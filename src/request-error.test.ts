import { afterEach, expect, it, vi } from "vitest";
import { checkLoginStatus } from "./auth";
import { fetchAllResults } from "./cle";
import { httpFailure, isAuthenticationError, pageFailure, requestFailure } from "./request-error";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([403, 404, 429, 503, 500])("does not select reauthentication for HTTP %i", status => {
  expect(isAuthenticationError(httpFailure(status))).toBe(false);
});
it("selects reauthentication only for explicit authentication evidence", () => {
  expect(isAuthenticationError(httpFailure(401))).toBe(true);
  expect(isAuthenticationError(pageFailure('<input name="OTP_CODE">'))).toBe(true);
  expect(isAuthenticationError(requestFailure("network"))).toBe(false);
  expect(isAuthenticationError(new Error("synthetic session 401 login network failure"))).toBe(false);
});
it.each(["reject", "unknown", "permission"])("does not claim logout when login status is %s", async mode => {
  vi.stubGlobal("chrome", { runtime: { sendMessage: async () => {
    if (mode === "reject") throw new Error("synthetic port failure");
    if (mode === "unknown") return { ok: true };
    return { ok: false, kind: "permission", status: 403 };
  } } });
  await expect(checkLoginStatus()).rejects.toMatchObject({ kind: mode === "reject" ? "network" : mode === "unknown" ? "structure" : "permission" });
});
it.each([[401, "authentication"], [403, "permission"], [404, "unavailable"], [429, "limited"], [503, "maintenance"]])("retains HTTP %i through the CLE reader", async (status, kind) => {
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("chrome", { runtime: { sendMessage: async () => ({ ok: false, kind, status }) } });
  if ([429, 503].includes(status)) vi.useFakeTimers();
  const read = fetchAllResults("https://www.cle.osaka-u.ac.jp/learn/api/public/v1/synthetic");
  const result = expect(read).rejects.toMatchObject({ kind, status });
  if ([429, 503].includes(status)) await vi.runAllTimersAsync();
  await result;
});
