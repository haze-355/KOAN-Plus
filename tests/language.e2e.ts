import { test, expect } from "@playwright/test";
import { fixture } from "../scripts/store-demo/fixture.mjs";
import { CLE_CACHE_KEY, PRIVACY_VERSION, TERMS_VERSION } from "../src/storage";

test.use({ locale: "en-GB" });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const runtime = { sendMessage: async () => ({ ok: true, configured: false, enabled: false, mfaEnabled: false }) };
    Object.defineProperty(window, "chrome", { configurable: true, value: { runtime } });
  });
});

test("theme toggle keeps its appearance when leaving onboarding", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const toggle = page.locator(".theme-toggle-btn");
  const appearance = () => toggle.evaluate(el => {
    const { width, height, border, borderRadius, color, backgroundColor } = getComputedStyle(el);
    return { width, height, border, borderRadius, color, backgroundColor };
  });
  await expect(toggle).toBeVisible();
  const light = await appearance();
  const language = await page.locator(".language-select select").evaluate(el => {
    const { borderRadius, borderColor } = getComputedStyle(el);
    return { borderRadius, borderColor };
  });
  expect(light.borderRadius).toEqual(language.borderRadius);
  await toggle.click();
  await page.mouse.move(0, 0);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const dark = await appearance();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue without saving" }).click();
  await expect(page.getByRole("navigation")).toBeVisible();
  await expect.poll(appearance).toEqual(dark);
  await toggle.click();
  await page.mouse.move(0, 0);
  await expect.poll(appearance).toEqual(light);
  await expect(page.locator(".sync-details summary")).toHaveCSS("border-color", "rgba(0, 0, 0, 0)");
  for (const selector of [".theme-toggle-btn", ".update-group > button"]) {
    const control = page.locator(selector);
    await expect(control).toHaveCSS("border-radius", language.borderRadius);
    await expect(control).toHaveCSS("border-color", language.borderColor);
  }
});

test("refresh and theme buttons share interaction colors in both themes", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue without saving" }).click();
  const refresh = page.locator(".update-group > button");
  const toggle = page.locator(".theme-toggle-btn");
  const states = async (button: typeof refresh) => {
    const colors = () => button.evaluate(el => {
      const { backgroundColor, borderColor, color, outline } = getComputedStyle(el);
      return { backgroundColor, borderColor, color, outline };
    });
    await page.mouse.move(0, 0);
    await button.blur();
    const idle = await colors();
    await button.hover();
    const hover = await colors();
    await page.mouse.down();
    const pressed = await colors();
    await page.mouse.move(0, 0);
    await page.mouse.up();
    await button.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(button).toBeFocused();
    const focus = await colors();
    expect(hover.backgroundColor).not.toBe(idle.backgroundColor);
    expect(pressed.backgroundColor).not.toBe(hover.backgroundColor);
    expect(focus.outline).not.toBe(idle.outline);
    return { idle, hover, pressed, focus };
  };
  await expect(refresh).toBeEnabled();
  expect(await states(refresh)).toEqual(await states(toggle));
  await toggle.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await states(refresh)).toEqual(await states(toggle));
});

test("browser default, onboarding switch, settings and reload", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Set up automatic login" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  const select = page.locator(".language-select select");
  await expect(select).toHaveValue("en");
  await page.getByRole("button", { name: "Privacy Policy" }).click();
  await expect(page.getByRole("dialog")).toContainText("Overview");
  await page.mouse.move(8, 8);
  await page.mouse.down();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.mouse.up();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByRole("button", { name: "Privacy Policy" })).toBeFocused();
  await page.getByLabel("University of Osaka personal ID").fill("synthetic");
  await page.getByRole("checkbox").check();
  await select.selectOption("ja");
  await expect(page.getByLabel("大阪大学個人ID")).toHaveValue("synthetic");
  await expect(page.getByRole("checkbox")).toBeChecked();
  await page.reload();
  await expect(select).toHaveValue("ja");
  await select.selectOption("en");
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Continue without saving" }).click();
  const navigation = page.getByRole("navigation", { name: "Main navigation" });
  for (const width of [1280, 1121, 1051, 811]) {
    await page.setViewportSize({ width, height: 720 });
    const last = await navigation.getByRole("button", { name: "Settings" }).boundingBox();
    const sync = await page.locator(".sync-details summary").boundingBox();
    expect(last!.x + last!.width).toBeLessThanOrEqual(sync!.x);
    const theme = await page.locator(".theme-toggle-btn").boundingBox();
    expect(theme!.x + theme!.width).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  for (const name of ["Home", "Courses", "Tasks", "Notices", "Grades", "Settings"]) {
    await page.getByRole("button", { name, exact: true }).click();
    await expect(page.getByRole("heading", { name, exact: true }).first()).toBeAttached();
    if (name === "Notices") {
      await expect(page.locator(".notice-genres")).toContainText("Campus life");
      await expect(page.locator(".notice-genres")).not.toContainText("Personal messages");
    }
  }
  await select.selectOption("ja");
  await expect(page.getByRole("button", { name: "設定", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "ja");
  await expect(page.getByRole("button", { name: "ホーム" })).toBeVisible();
});

test("extension preference overrides browser and responds to other tabs", async ({ page }) => {
  await page.addInitScript(() => {
    const listeners = new Set<Function>();
    const storage = {
      local: {
        get: async (key: string) => ({ [key]: "ja" }),
        set: async () => { throw new Error("synthetic failure"); },
      },
      onChanged: {
        addListener: (listener: Function) => listeners.add(listener),
        removeListener: (listener: Function) => listeners.delete(listener),
      },
    };
    Object.defineProperty(window, "browser", { configurable: true, value: { storage } });
    window.addEventListener("fixture-change", () => {
      for (const listener of listeners) listener({ "koan-plus-display-language": { newValue: "en" } }, "local");
    });
  });
  await page.goto("/");
  const select = page.getByRole("combobox");
  await expect(select).toHaveValue("ja");
  await select.selectOption("en");
  await expect(page.getByRole("alert")).toContainText("保存できません");
  await expect(select).toHaveValue("ja");
  await page.evaluate(() => window.dispatchEvent(new Event("fixture-change")));
  await expect(select).toHaveValue("en");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("English labels leave fetched task titles intact", async ({ page }) => {
  const cle = structuredClone(fixture.cle);
  cle.tasks = [{ ...cle.tasks[0], title: "設定", status: "未着手", dueAt: null }];
  await page.addInitScript(({ cache, key, termsVersion, privacyVersion }) => {
    localStorage.setItem(key, JSON.stringify(cache));
    localStorage.setItem("koan-plus-onboarding-v1", JSON.stringify({
      completed: true, acceptedAt: new Date().toISOString(), termsVersion, privacyVersion,
    }));
  }, { cache: cle, key: CLE_CACHE_KEY, termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION });
  await page.goto("/");
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await page.locator(".task-filters").getByRole("button", { name: /^No deadline/ }).click();
  const row = page.locator(".task-row").filter({ hasText: "設定" });
  await expect(row).toContainText("No deadline");
  await expect(row).toContainText("Not started");
});

for (const [locale, code, label, heading, settings, privacy, overview] of [
  ["zh-CN", "zh-Hans", "简体中文", "设置自动登录", "设置", "隐私政策", "在本地处理和存储的数据"],
  ["zh-TW", "zh-Hant", "繁體中文", "設定自動登入", "設定", "隱私權政策", "在裝置上處理及儲存的資料"],
  ["ko-KR", "ko", "한국어", "자동 로그인 설정", "설정", "개인정보 처리방침", "기기에서 처리하고 저장하는 데이터"],
] as const) {
  test.describe(code, () => {
    test.use({ locale });
    test("browser default, localized privacy policy and saved switches", async ({ page }) => {
      await page.goto("/");
      const select = page.locator(".language-select select");
      await expect(select).toHaveValue(code);
      await expect(page.locator("#onboarding-title")).toHaveText(heading);
      await expect(select.locator("option:checked")).toHaveText(label);
      expect(await page.evaluate(() => localStorage.getItem("koan-plus-display-language"))).toBeNull();
      const body = page.getByRole("dialog").locator("pre");
      await page.getByRole("button", { name: privacy, exact: true }).click();
      await expect(body).toHaveAttribute("lang", code);
      await expect(body).toContainText(overview);
      await expect(body).not.toContainText("Overview");
      await expect(body).not.toContainText("端末上で処理・保存するデータ");
      await page.keyboard.press("Escape");
      await select.selectOption("ja");
      await page.reload();
      await expect(select).toHaveValue("ja");
      await page.getByRole("checkbox").check();
      await page.getByRole("button", { name: "保存せずにはじめる" }).click();
      await page.getByRole("navigation").getByText("設定").click();
      await select.selectOption(code);
      await expect(page.locator("html")).toHaveAttribute("lang", code);
      expect(await page.evaluate(() => localStorage.getItem("koan-plus-display-language"))).toBe(code);
      await page.reload();
      await expect(page.locator(".app-nav")).toContainText(settings);
      await expect(page.locator("html")).toHaveAttribute("lang", code);
    });
  });
}

for (const [code, label, governingLaw, contact] of [
  ["ja", "利用規約", "本規約は日本法に準拠します。", "お問い合わせ"],
  ["en", "Terms of Use", "These Terms are governed by the laws of Japan.", "Contact"],
  ["zh-Hans", "使用条款", "本条款适用日本法律。", "联系我们"],
  ["zh-Hant", "使用條款", "本條款以日本法律為準據法。", "聯絡我們"],
  ["ko", "이용약관", "본 약관의 준거법은 일본법입니다.", "문의"],
]) {
  test(`terms of use in ${code}`, async ({ page }) => {
    await page.goto("/");
    await page.locator(".language-select select").selectOption(code);
    await page.getByRole("button", { name: label, exact: true }).click();
    const body = page.getByRole("dialog", { name: label }).locator("pre");
    await expect(body).toHaveAttribute("lang", code);
    await expect(body).toContainText(governingLaw);
    await expect(body).toContainText(`11. ${contact}`);
    expect((await body.innerText()).match(/^\d+\. /gm)).toHaveLength(11);
  });
}

test("only the requested dictionary loads and a late response cannot undo a switch", async ({ page }) => {
  const requested: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (/^\/src\/i18n\/(en|zh-Hans|zh-Hant|ko)\.ts$/.test(path)) requested.push(path);
  });
  const delayed = page.waitForEvent("request", request => new URL(request.url()).pathname === "/src/i18n/ko.ts");
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/i18n/ko.ts*", async route => {
    await gate;
    await route.continue();
  });
  await page.goto("/");
  const select = page.locator(".language-select select");
  await expect(select).toHaveValue("en");
  expect(requested).toEqual(["/src/i18n/en.ts"]);
  await select.selectOption("ko");
  const korean = await delayed;
  await select.selectOption("ja");
  await expect(select).toHaveValue("ja");
  release();
  await (await korean.response())!.finished();
  await expect(page.locator("html")).toHaveAttribute("lang", "ja");
  expect(requested).toEqual(["/src/i18n/en.ts", "/src/i18n/ko.ts"]);
});

test("a missing dictionary leaves setup usable in Japanese", async ({ page }) => {
  await page.route("**/i18n/en.ts*", route => route.abort());
  await page.goto("/");
  const select = page.locator(".language-select select");
  await expect(select).toHaveValue("ja");
  await expect(page.getByRole("alert")).toContainText("表示言語を読み込めませんでした");
  await select.selectOption("ko");
  await expect(page.locator("#onboarding-title")).toHaveText("자동 로그인 설정");
  await expect(page.getByRole("alert")).toHaveCount(0);
});
