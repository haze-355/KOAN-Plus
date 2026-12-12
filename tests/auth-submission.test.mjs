import { readFileSync } from "node:fs";
import vm from "node:vm";
import { expect, it, vi } from "vitest";

const source = readFileSync("public/auth-content.js", "utf8");
const policy = readFileSync("public/response-policy.js", "utf8");

it.each(["chrome-extension:", "moz-extension:"])("never clicks or resends a password after an unknown background result (%s)", async protocol => {
  const click = vi.fn(), timers = [];
  class Element { closest() { return form; } }
  class Form extends Element { addEventListener() {} requestSubmit() { click(); } }
  class Input extends Element {
    get value() { return this.current || ""; }
    set value(value) { this.current = value; }
    dispatchEvent() {}
  }
  const form = new Form(), id = new Input(), password = new Input();
  const submit = Object.assign(new Input(), { form, click });
  const sendMessage = vi.fn(async ({ type }) => {
    if (type === "auth-credentials") return { ok: true, credentials: { id: "synthetic-student", password: "synthetic-password" }, autoSubmit: true };
    throw new Error("synthetic missing acknowledgement");
  });
  const window = { addEventListener() {}, setTimeout: fn => timers.push(fn) }; window.top = window;
  const context = vm.createContext({ URL, window, Event: class {}, HTMLElement: Element, HTMLInputElement: Input, HTMLFormElement: Form,
    location: { href: "https://ou-idp.auth.osaka-u.ac.jp/idp/synthetic", origin: "https://ou-idp.auth.osaka-u.ac.jp" },
    document: { documentElement: { outerHTML: '<input name="USER_PASSWORD">' },
      getElementById: key => key === "USER_ID" ? id : key === "USER_PASSWORD" ? password : null,
      querySelector: () => submit, contains: () => true },
    chrome: { runtime: { getURL: () => `${protocol}//synthetic/`, sendMessage } },
  });
  vm.runInContext(policy, context); vm.runInContext(source, context);
  for (let i = 0; i < 12; i++) await Promise.resolve();
  for (const timer of timers) timer();
  for (let i = 0; i < 12; i++) await Promise.resolve();
  expect(sendMessage.mock.calls.filter(([message]) => message.type === "auth-submit-idp")).toHaveLength(1);
  expect(click).not.toHaveBeenCalled();
});
