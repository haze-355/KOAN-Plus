import { readFileSync } from "node:fs";
import vm from "node:vm";
import { webcrypto } from "node:crypto";
import { vi } from "vitest";

const policySource = readFileSync("public/response-policy.js", "utf8");
const backgroundSource = readFileSync("public/background.js", "utf8");
export function memoryArea(values = {}) {
  return {
    get: vi.fn(async key => structuredClone(key ? { [key]: values[key] } : values)),
    set: vi.fn(async update => Object.assign(values, structuredClone(update))),
    remove: vi.fn(async keys => { for (const key of Array.isArray(keys) ? keys : [keys]) delete values[key]; }),
  };
}
export function backgroundHarness(options = {}) {
  const saved = options.saved || {}, session = options.session || {};
  const tabs = options.tabs || [{ id: 1, url: "https://koan.osaka-u.ac.jp/campusweb/campusportal.do?page=main", status: "complete" }];
  const fetch = vi.fn(options.fetch || (async () => { throw new Error("unexpected synthetic fetch"); }));
  const executeScript = vi.fn(options.execute || (async () => [{ result: { started: true } }]));
  let listener;
  const chrome = {
    action: { onClicked: { addListener() {} } },
    runtime: { id: "synthetic", getURL: path => `chrome-extension://synthetic/${path}`, onMessage: { addListener(value) { listener = value; } } },
    tabs: {
      onRemoved: { addListener() {} },
      get: vi.fn(async id => tabs.find(tab => tab.id === id)),
      query: vi.fn(async () => tabs),
      create: vi.fn(async value => ({ id: 2, ...value })),
      update: vi.fn(async (id, value) => ({ id, ...value })),
      remove: vi.fn(async () => {}),
    },
    windows: { update: vi.fn(async () => {}) },
    storage: { local: memoryArea(saved), session: memoryArea(session) },
    scripting: { executeScript },
  };
  const context = vm.createContext({ URL, TextEncoder, TextDecoder, Uint8Array, AbortController, Date,
    setTimeout, clearTimeout, crypto: webcrypto, btoa, atob, fetch, chrome });
  vm.runInContext(policySource, context);
  vm.runInContext(backgroundSource, context);
  context.fixtureRecord = { enabled: true, payload: { encrypted: "synthetic-record" } };
  vm.runInContext("readAuthRecord = async () => fixtureRecord;", context);
  const sender = { id: "synthetic", url: "chrome-extension://synthetic/index.html", tab: { id: 1 } };
  return { context, chrome, saved, session, fetch, executeScript,
    message: (message, from = sender) => new Promise(resolve => listener(message, from, resolve)),
  };
}
