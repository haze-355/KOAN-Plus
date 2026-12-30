import { expect, test, type Page } from "@playwright/test";
import { demoNow, fixture } from "../scripts/store-demo/fixture.mjs";
import { CLE_CACHE_KEY, KOAN_CACHE_KEY, ONBOARDING_KEY, PRIVACY_VERSION, TERMS_VERSION } from "../src/storage";

async function start(page: Page, cached = true) {
  await page.clock.setFixedTime(new Date(demoNow));
  await page.addInitScript(caches => {
    for (const [key, value] of Object.entries(caches)) localStorage.setItem(key, JSON.stringify(value));
    const auth = new Promise<void>(resolve => { (window as any).finishAuth = resolve; });
    const mfa = new Promise<void>(resolve => { (window as any).finishMfa = resolve; });
    Object.defineProperty(window, "chrome", { configurable: true, value: {
      runtime: { sendMessage: async ({ type }: { type: string }) => {
        if (type === "auth-settings") {
          await auth;
          return { ok: true, configured: true, enabled: false, mfaEnabled: true };
        }
        if (type === "auth-get-secrets") {
          (window as any).readingMfa = true;
          await mfa;
          return { ok: true, configured: true, totpSecret: "SYNTHETIC" };
        }
        return { ok: false };
      } },
    } });
  }, {
    [ONBOARDING_KEY]: { completed: true, termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION, acceptedAt: demoNow },
    ...(cached ? { [KOAN_CACHE_KEY]: { ...fixture.koan, schedule: [], changes: [] }, [CLE_CACHE_KEY]: fixture.cle } : {}),
  });
  await page.goto("/");
  await expect(page.locator(".home-week")).toBeVisible();
}

test("schedule updates and resize snap, date clicks still move and reveal", async ({ page }) => {
  await start(page);
  await page.addStyleTag({ content: ":root { --motion-move: 30s linear; }" });
  const week = page.locator(".home-week");
  const selected = week.locator("[aria-pressed=true]");
  const transitions = () => week.evaluate(el => el.getAnimations({ subtree: true })
    .filter(a => a instanceof CSSTransition && ["width", "transform"].includes(a.transitionProperty)).length);
  await expect(selected).toHaveAccessibleName(/10月5日/);
  await page.evaluate(key => {
    const data = JSON.parse(localStorage.getItem(key)!);
    data.schedule = [{ date: "2026-10-07", title: "合成演習", period: "3限", room: "" }];
    localStorage.setItem(key, JSON.stringify(data));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  }, KOAN_CACHE_KEY);
  await expect(selected).toHaveAccessibleName(/10月7日/);
  await expect(page.locator(".daily-schedule")).toHaveCSS("animation-name", "none");
  expect(await transitions()).toBe(0);
  await week.evaluate(el => { el.style.width = "240px"; });
  await expect.poll(() => week.evaluate(el => Math.abs(parseFloat(getComputedStyle(el, "::before").width) -
    el.querySelector<HTMLElement>("[aria-pressed=true]")!.getBoundingClientRect().width) < 0.1)).toBe(true);
  expect(await transitions()).toBe(0);
  await week.locator("button").first().click();
  await expect(page.locator(".daily-schedule")).toHaveCSS("animation-name", "content-reveal");
  await expect.poll(transitions).toBeGreaterThan(0);
});

test("settings shows progress while its module is still loading", async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/SettingsPage.tsx*", async route => {
    await pending;
    await route.continue();
  });
  await start(page);
  try {
    await page.getByRole("navigation").getByText("設定").click();
    await expect(page.locator("main > .loading-placeholder .skeleton-list")).toBeVisible();
  } finally {
    release();
  }
  await expect(page.locator("#settings-panel-auth")).toBeVisible();
});

test("prefetched settings renders its tabs on the first frame", async ({ page }) => {
  await start(page);
  const settings = page.getByRole("navigation").getByText("設定");
  await settings.focus();
  await page.evaluate(async () => {
    const path = "/src/SettingsPage.tsx";
    await import(path);
  });
  const hasTabs = await settings.evaluate(button => new Promise<boolean>(resolve => {
    button.click();
    requestAnimationFrame(() => resolve(!!document.querySelector("#settings-tab-auth")));
  }));
  expect(hasTabs).toBe(true);
});

test("first sync decision and saved MFA never show provisional actions", async ({ page }) => {
  await start(page, false);
  const tasks = page.locator(".next-actions");
  await expect(tasks.locator(".loading-placeholder")).toBeVisible();
  await expect(tasks.getByText("取得する")).toHaveCount(0);
  await page.getByRole("navigation").getByText("設定").click();
  const panel = page.locator("#settings-panel-auth");
  await expect(panel.locator(".auth-pending .skeleton-list")).toBeVisible();
  await expect(panel.locator(".privacy-hint, .settings-card")).toHaveCount(0);
  await page.evaluate(() => (window as any).finishAuth());
  await page.waitForFunction(() => (window as any).readingMfa);
  await expect(panel.locator(".auth-pending .skeleton-list")).toBeVisible();
  await expect(panel.locator(".privacy-hint, .settings-card")).toHaveCount(0);
  await page.evaluate(() => (window as any).finishMfa());
  await expect(panel.locator(".privacy-hint")).toBeVisible();
  await expect(panel.locator(".mfa-card")).toContainText("登録済み");
  await page.getByRole("navigation").getByText("ホーム").click();
  await expect(tasks.getByText("取得する")).toBeVisible();
});

test("announcement opens with sanitized content on its first frame", async ({ page }) => {
  await start(page);
  await page.getByRole("navigation").getByText("授業").click();
  await page.getByRole("button", { name: /^データサイエンス入門、月曜2限/ }).click();
  await page.getByRole("tab", { name: /^連絡/ }).click();
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const body = document.querySelector(".announcement-modal-body");
      if (!body) return;
      (window as any).firstBody = body.textContent;
      observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await page.getByRole("button", { name: /第2回の授業資料を公開しました/ }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await page.evaluate(() => (window as any).firstBody)).toContain("次回の授業で使う資料");
});

test("cold task pane reveals once when data replaces the skeleton", async ({ page }) => {
  await page.addInitScript(() => {
    const reveals: string[] = (window as any).taskReveals = [];
    document.addEventListener("animationstart", event => {
      if (event.animationName === "content-reveal" && (event.target as Element).matches(".next-actions")) {
        reveals.push(event.animationName);
      }
    });
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.matches(".next-actions") && animation.id === "result-reveal") reveals.push(animation.id);
      return animation;
    };
  });
  await start(page, false);
  await expect(page.locator(".next-actions .loading-placeholder")).toBeVisible();
  await page.evaluate(({ key, data }) => {
    localStorage.setItem(key, JSON.stringify(data));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  }, { key: CLE_CACHE_KEY, data: fixture.cle });
  await expect(page.locator(".next-actions .compact-task-row").first()).toBeVisible();
  expect(await page.evaluate(() => (window as any).taskReveals)).toEqual(["result-reveal"]);
});

test("navigation animates the grade bars in sequence and respects reduced motion", async ({ page }) => {
  await start(page);
  await page.addStyleTag({ content: ".app-nav svg * { animation-play-state: paused !important; }" });
  const grades = page.locator(".app-nav").getByRole("button", { name: "成績", exact: true });
  const icon = grades.locator("svg");
  const delays = () => icon.evaluate(svg => svg.getAnimations({ subtree: true })
    .map(animation => animation.effect!.getTiming().delay));
  await grades.hover();
  expect(await delays()).toEqual([0, 75, 150]);
  await expect(icon).toHaveCSS("transform", "none");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await delays()).toEqual([]);
});

test("contacts lifts a letter from the envelope on hover and keyboard focus unless motion is reduced", async ({ page }) => {
  await start(page);
  await page.addStyleTag({ content: ".app-nav svg * { animation-play-state: paused !important; }" });
  const nav = page.locator(".app-nav");
  const contacts = nav.getByRole("button", { name: "連絡", exact: true });
  const icon = contacts.locator("svg");
  const count = () => icon.evaluate(svg => svg.getAnimations({ subtree: true }).length);
  await contacts.hover();
  expect(await count()).toBe(3);
  await icon.evaluate(svg => svg.getAnimations({ subtree: true }).forEach(a => { a.currentTime = 300; }));
  await expect(icon.locator(".nav-letter")).toHaveCSS("opacity", "1");
  await expect(icon.locator(".nav-seal")).toHaveCSS("opacity", "0");
  await expect(icon).toHaveCSS("transform", "none");
  await page.mouse.move(0, 0);
  await nav.getByRole("button", { name: "課題", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(contacts).toBeFocused();
  expect(await count()).toBe(3);
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await count()).toBe(0);
  await expect(icon.locator(".nav-letter")).toHaveCSS("opacity", "0");
});
