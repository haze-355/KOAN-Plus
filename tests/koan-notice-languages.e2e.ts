import { expect, test, type Page } from "@playwright/test";
import type { Language } from "../src/i18n";
import { fileURLToPath } from "node:url";

const languageKey = "koan-plus-display-language";
const detailUrl = "https://koan.osaka-u.ac.jp/campusweb/campussquare.do?_eventId=displayMidoku";
const script = fileURLToPath(new URL("../public/koan-notice-languages.js", import.meta.url));
const stylesheet = fileURLToPath(new URL("../public/koan-notice-languages.css", import.meta.url));

const ja = "青空工房では、新入生を対象とした展示見学会を開きます。";
const en = "The Blue Sky Workshop will host a guided exhibition tour for new students.";
const jaTitle = "展示見学会のお知らせ";
const enTitle = "Announcement of the Exhibition Tour";

async function openFixture(page: Page, markup: string, { url = detailUrl, lang = "ja", language = undefined as Language | undefined } = {}) {
  await page.addInitScript(({ key, initialLanguage }) => {
    type Listener = (changes: Record<string, { newValue: unknown }>, area: string) => void;
    const listeners = new Set<Listener>();
    const values: Record<string, unknown> = { [key]: initialLanguage };
    const storage = {
      local: {
        get: async (name: string) => ({ [name]: values[name] }),
        set: async (next: Record<string, unknown>) => {
          Object.assign(values, next);
          const changes = Object.fromEntries(Object.entries(next).map(([name, newValue]) => [name, { newValue }]));
          for (const listener of listeners) listener(changes, "local");
        },
      },
      onChanged: { addListener: (listener: Listener) => listeners.add(listener) },
    };
    const namespace = navigator.userAgent.includes("Firefox/") ? "browser" : "chrome";
    Object.defineProperty(globalThis, namespace, { configurable: true, value: { storage } });
  }, { key: languageKey, initialLanguage: language });
  const requests: string[] = [];
  await page.route("**/*", async route => {
    const target = route.request().url();
    requests.push(target);
    if (target !== url || !route.request().isNavigationRequest()) {
      await route.abort();
      return;
    }
    await route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html><html lang="${lang}"><body>${markup}</body></html>`,
    });
  });
  await page.goto(url);
  await page.addStyleTag({ path: stylesheet });
  await page.addScriptTag({ path: script });
  return requests;
}

async function selectLanguage(page: Page, language: Language) {
  await page.evaluate(({ key, value }) => {
    const storage = typeof browser === "undefined" ? chrome.storage : browser.storage;
    return storage!.local.set({ [key]: value });
  }, { key: languageKey, value: language });
}

test("shows only the global language and preserves the shared footer and official attachments", async ({ page }) => {
  const requests = await openFixture(page, `
    <form id="keijiDeleteGakuseiForm">
      <div class="keiji-title"><span>${jaTitle}／${enTitle}</span> <span>重要掲示</span></div>
      <div id="keijiHonbun">
        <p>※英語版は下記をご覧ください。<br>［日本語］<br>${ja}</p>
        <ul><li>参加希望の方は、受付で整理券をお受け取りください。</li></ul>
        <hr>
        <p>[English]<br>${en}<br><a href="https://example.org/tour">Read the visitor guide.</a></p>
        <table><caption>Exhibition times</caption><tr><td>Small groups can visit the gallery in the morning.</td></tr></table>
        <p>----</p>
        <p>青空工房 見学会担当<br>E-mail: <a href="mailto:tour@example.org">tour@example.org</a></p>
      </div>
      <button type="button">添付ファイル</button>
    </form>`);

  const body = page.locator("#keijiHonbun");
  const title = page.locator(".keiji-title");
  await expect(body).toHaveAttribute("lang", "ja");
  await expect(title).toHaveText(`${jaTitle} 重要掲示`);
  await expect(body).toContainText(ja, { useInnerText: true });
  await expect(body).not.toContainText(en, { useInnerText: true });
  await expect(body.getByRole("listitem")).toHaveCount(1);
  await expect(body.getByRole("link", { name: "tour@example.org" })).toBeVisible();

  await selectLanguage(page, "en");
  await expect(title).toHaveText(`${enTitle} 重要掲示`);
  await expect(body).toHaveAttribute("lang", "en");
  await expect(body).toContainText(en, { useInnerText: true });
  await expect(body).not.toContainText(ja, { useInnerText: true });
  await expect(body.getByRole("table", { name: "Exhibition times" })).toBeVisible();
  await expect(body.getByRole("link", { name: "Read the visitor guide." })).toHaveAttribute("href", "https://example.org/tour");
  await expect(body.getByRole("link", { name: "tour@example.org" })).toBeVisible();
  await expect(page.getByRole("button", { name: "添付ファイル" })).toBeVisible();
  await expect(page.getByRole("button", { name: "English", exact: true })).toHaveCount(0);
  expect(requests).toEqual([detailUrl]);
});

test("uses saved English for an English-first body and retains its native download link", async ({ page }) => {
  await openFixture(page, `
    <form id="keijiDetailForm"><table>
      <tr><th>表題</th><td>${jaTitle} (${enTitle})</td></tr>
      <tr><th>本文</th><td id="field-body"><pre>Japanese follows English.
${en} Please arrive before the tour starts.
-------
${ja}
参加を希望する方は先にチケットをお取りください。</pre>
<a href="?_eventId=download">資料.pdf</a></td></tr>
    </table></form>`, { language: "en" });
  const body = page.locator("#field-body");
  await expect(body).toHaveAttribute("lang", "en");
  await expect(body).toContainText(en, { useInnerText: true });
  await expect(body).not.toContainText(ja, { useInnerText: true });
  await expect(body).not.toContainText("Japanese follows English.", { useInnerText: true });
  await expect(body.getByRole("link", { name: "資料.pdf" })).toHaveAttribute("href", "?_eventId=download");
  await selectLanguage(page, "ja");
  await expect(body).toContainText(ja, { useInnerText: true });
  await expect(body).not.toContainText(en, { useInnerText: true });
  await expect(body.getByRole("link", { name: "資料.pdf" })).toBeVisible();
});

test("keeps mixed-language snippets and KOAN list pages in their original form", async ({ page }) => {
  await openFixture(page, `
    <form id="keijiDeleteGakuseiForm">
      <h2 id="noticeTitle">${jaTitle}／${enTitle}</h2>
      <div id="noticeBody">
        <p>${ja}</p><p>Academic English Support Desk</p>
        <p><a href="https://example.org/tour">https://example.org/tour</a></p>
      </div>
    </form>`);
  await expect(page.locator("[data-koan-plus-language]")).toHaveCount(0);
  await expect(page.locator("#noticeTitle")).toHaveText(`${jaTitle}／${enTitle}`);

  await openFixture(page, `
    <form id="keijiSearchForm"><div id="noticeBody"><p>${ja}</p><p>${en}</p></div></form>`,
    { url: "https://koan.osaka-u.ac.jp/campusweb/campussquare.do?_flowId=KJW0001100-flow" });
  await expect(page.locator("[data-koan-plus-language]")).toHaveCount(0);
  await expect(page.locator("#noticeBody")).toContainText(en);
});

test.describe("browser language", () => {
  test.use({ locale: "en-GB" });
  test("defaults to the English section when no preference is saved", async ({ page }) => {
    await openFixture(page, `
      <form id="keijiDeleteGakuseiForm">
        <div class="keiji-title"><span>${jaTitle}／${enTitle}</span></div>
        <div id="keijiHonbun"><p>［日本語］<br>${ja}</p><hr><p>[English]<br>${en}</p></div>
      </form>`);
    await expect(page.locator("#keijiHonbun")).toHaveAttribute("lang", "en");
    await expect(page.locator("#keijiHonbun")).toContainText(en, { useInnerText: true });
  });
});

for (const [locale, code] of [["zh-CN", "zh-Hans"], ["zh-HK", "zh-Hant"], ["ko-KR", "ko"]] as const) {
  test.describe(code, () => {
    test.use({ locale });
    test("retains bilingual originals and restores them after filtering", async ({ page }) => {
      const title = `${jaTitle}／${enTitle}`;
      const original = `<p>［日本語］<br>${ja}</p><hr><p>[English]<br>${en}</p>`;
      await openFixture(page, `<form id="keijiDeleteGakuseiForm">
        <div class="keiji-title"><span>${title}</span></div>
        <div id="keijiHonbun">${original}</div></form>`);
      const body = page.locator("#keijiHonbun");
      expect(await body.innerHTML()).toBe(original);
      await selectLanguage(page, "en");
      await expect(body).toHaveAttribute("lang", "en");
      await expect(body).not.toContainText(ja, { useInnerText: true });
      await selectLanguage(page, code);
      await expect(page.locator(".keiji-title")).toHaveText(title);
      await expect(body).not.toHaveAttribute("lang");
      expect(await body.innerHTML()).toBe(original);
      for (const text of [ja, en, "［日本語］", "[English]"]) {
        await expect(body).toContainText(text, { useInnerText: true });
      }
      await selectLanguage(page, "ja");
      await expect(body).not.toContainText(en, { useInnerText: true });
    });
  });
}
