import { memoryArea as policyArea } from "./helpers/background.mjs";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

const source = readFileSync("public/background.js", "utf8");
const url = "https://koan.osaka-u.ac.jp/campusweb/campussquare.do";
const cleUrl = "https://www.cle.osaka-u.ac.jp/ultra/synthetic";
const portalUrl = "https://koan.osaka-u.ac.jp/campusweb/campusportal.do?page=main";
const sender = { tab: { id: 1000 }, id: "synthetic", url: "chrome-extension://synthetic/index.html" };

function harness(tabs = [{ id: 1, status: "loading" }], execute, fetch = vi.fn()) {
  const candidates = tabs.map(tab => ({ url, ...tab }));
  let listener;
  const chrome = {
    action: { onClicked: { addListener() {} } },
    runtime: {
      id: sender.id, getURL: () => "chrome-extension://synthetic/",
      onMessage: { addListener: fn => { listener = fn; } },
    },
    tabs: {
      get: vi.fn(async id => {
        const tab = candidates.find(candidate => candidate.id === id);
        if (!tab) throw new Error("synthetic missing tab");
        return tab;
      }),
      query: vi.fn(async ({ url: pattern }) => candidates.filter(tab => tab.url.startsWith(pattern.slice(0, -1)))),
      create: vi.fn(async () => ({ id: 3 })),
      remove: vi.fn(async () => {}),
      onRemoved: { addListener() {} },
    },
    scripting: { executeScript: vi.fn(execute || (async () => [{ result: { ok: true, status: 200, text: "fixture", url } }])) },
  };
  const context = vm.createContext({ URL, TextEncoder, TextDecoder, Uint8Array, AbortController, Date, setTimeout, clearTimeout, fetch, chrome });
  context.chrome.storage ??= {};
  context.chrome.storage.local ??= policyArea();
  vm.runInContext(readFileSync("public/response-policy.js", "utf8"), context);
  vm.runInContext(source, context);
  const ready = vi.fn(async id => ({ id, url: portalUrl, status: "complete" }));
  context.waitForTabComplete = ready;
  const request = (message) => new Promise(resolve => listener(message, sender, resolve));
  const start = (options = { url }, tabId = 1) => request({ type: "koan-fetch", request: options, tabId });
  return { chrome, ready, start, request };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
describe("KOAN tab transport", () => {
  it("rejects login HTML in the worker before forwarding a grade fallback response", async () => {
    const { start } = harness(undefined, async () => [{ result: {
      ok: true, status: 200, url, text: '<form><input type="password"></form>',
    } }]);
    expect(await start()).toMatchObject({ ok: false, kind: "authentication" });
  });
  it("starts before document_idle and isolates fetch from the host page", async () => {
    const { chrome, start } = harness();
    expect(await start()).toMatchObject({ ok: true, tabId: 1 });
    expect(chrome.scripting.executeScript.mock.calls[0][0]).toMatchObject({ injectImmediately: true, world: "ISOLATED" });
    expect(chrome.tabs.get).toHaveBeenCalledWith(1);
    expect(chrome.tabs.query).not.toHaveBeenCalled();
  });
  it("recovers from a frozen pinned tab without focusing or reloading the user's tab", async () => {
    const { chrome, start } = harness([{ id: 1, frozen: true }, { id: 2, status: "complete" }]);
    expect(await start()).toMatchObject({ ok: true, tabId: 2 });
    expect(chrome.tabs.create).not.toHaveBeenCalled();
  });
  it("creates a background context when all tabs are unavailable", async () => {
    const { chrome, ready, start, request } = harness([{ id: 1, discarded: true }]);
    expect(await start()).toMatchObject({ ok: true, tabId: 3 });
    expect(chrome.tabs.create).toHaveBeenCalledWith({ url: portalUrl, active: false });
    expect(ready).toHaveBeenCalledWith(3, 7000);
    chrome.tabs.get.mockResolvedValueOnce({ id: 3, url: portalUrl, active: false });
    await request({ type: "auth-release-grade-tabs" });
    expect(chrome.tabs.remove.mock.calls).toEqual([[3]]);
  });
  it("bounds a stalled renderer and never blindly resends a Web Flow POST", async () => {
    vi.useFakeTimers();
    const { chrome, start } = harness(undefined, () => new Promise(() => {}));
    const result = start({ url, options: { method: "POST", body: "_eventId=display" } });
    await vi.advanceTimersByTimeAsync(21001);
    expect(await result).toMatchObject({ ok: false, kind: "network", tabUnresponsive: true });
    expect(chrome.scripting.executeScript).toHaveBeenCalledTimes(1);
  });
  it("does not send a POST if injection resumes after its deadline", async () => {
    const fetch = vi.fn();
    const { chrome, start } = harness(undefined, undefined, fetch);
    await start();
    const { func } = chrome.scripting.executeScript.mock.calls[0][0];
    await expect(func({ url, options: { method: "POST" } }, "KOAN", 1024, Date.now() - 1)).rejects.toThrow("開始期限");
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("authenticated fetch transport", () => {
  it("rejects a pinned tab that has left the requested origin", async () => {
    const { chrome, start } = harness([{ id: 1, url: cleUrl }, { id: 2 }]);
    expect(await start()).toMatchObject({ ok: true, tabId: 2 });
    expect(chrome.tabs.query).toHaveBeenCalledTimes(1);
  });

  it("stream-decodes characters across chunk boundaries and flushes an incomplete sequence", async () => {
    const encoded = new TextEncoder().encode("授業😀");
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(encoded.subarray(0, 1));
        controller.enqueue(encoded.subarray(1, 8));
        controller.enqueue(encoded.subarray(8));
        controller.enqueue(Uint8Array.of(0xe3));
        controller.close();
      },
    });
    const fetch = vi.fn(async () => ({ ok: true, url, status: 200, headers: new Headers(), body }));
    const { chrome, start } = harness(undefined, ({ func, args }) => func(...args).then(result => [{ result }]), fetch);
    expect(await start()).toMatchObject({ ok: true, response: { text: "授業😀�" } });
    expect(chrome.tabs.query).not.toHaveBeenCalled();
  });

  it("cancels and aborts when streamed bytes exceed the limit", async () => {
    const cancel = vi.fn();
    const reader = { read: async () => ({ value: Uint8Array.of(1, 2, 3, 4) }), cancel: async () => cancel() };
    const fetch = vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), body: { getReader: () => reader } }));
    const { chrome, start } = harness(undefined, undefined, fetch);
    await start();
    const { func } = chrome.scripting.executeScript.mock.calls[0][0];
    await expect(func({ url }, "KOAN", 3, Date.now() + 1000)).rejects.toThrow("応答が大きすぎる");
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it("validates CLE GET-only transport and uses Range GET with a 416-only plain retry", async () => {
    const cancel = vi.fn(async () => {});
    const cancelFull = vi.fn(async () => {});
    const fetch = vi.fn()
      .mockResolvedValueOnce({ status: 416, body: { cancel } })
      .mockResolvedValueOnce({
        ok: true, status: 200, body: { getReader: () => ({ cancel: cancelFull }) },
        headers: new Headers({ "content-type": "application/pdf", "content-disposition": 'attachment; filename="fixture.pdf"' }),
      });
    const { chrome, request } = harness(
      [{ id: 7, url: cleUrl, frozen: true }, { id: 8, url: cleUrl }],
      ({ func, args }) => func(...args).then(result => [{ result }]),
      fetch,
    );
    const rejected = await request({ type: "cle-fetch", request: { url: cleUrl, options: { method: "HEAD" } } });
    expect(rejected).toMatchObject({ ok: false });
    expect(fetch).not.toHaveBeenCalled();
    const result = await request({ type: "cle-head-batch", tabId: 7, urls: [cleUrl] });
    expect(result).toMatchObject({ ok: true, heads: [{ contentType: "application/pdf", ok: true }] });
    expect(chrome.scripting.executeScript.mock.calls[0][0].target.tabId).toBe(8);
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: "GET", headers: { Range: "bytes=0-0" } });
    expect(fetch.mock.calls[1][1]).toMatchObject({ method: "GET" });
    expect(fetch.mock.calls[1][1]).not.toHaveProperty("headers");
    expect(cancel).toHaveBeenCalledOnce();
    expect(cancelFull).toHaveBeenCalledOnce();
  });
});
