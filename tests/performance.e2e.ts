import QRCode from "qrcode";
import { expect, test, type Page } from "@playwright/test";
import { noticeRowMinHeight } from "../src/useNoticeWindow";
import { demoNow, fixture } from "../scripts/store-demo/fixture.mjs";
import { GRADES_CACHE_KEY, KOAN_CACHE_KEY, ONBOARDING_KEY, PRIVACY_VERSION, TERMS_VERSION } from "../src/storage";

async function seed(page: Page, count = 0, delayLanguage = false) {
  await page.clock.setFixedTime(new Date(demoNow));
  await page.addInitScript(({ caches, count, key, delayLanguage }) => {
    const koan = caches[key];
    const notices = koan.notices;
    if (count) koan.notices = Array.from({ length: count }, (_, index) => ({
      ...notices[3], title: "合成掲示 " + String(index).padStart(4, "0") + (index >= 4980 ? " 長文の折り返し".repeat(12) : ""),
      href: notices[3].href + "-" + index,
    }));
    for (const [key, value] of Object.entries(caches)) localStorage.setItem(key, JSON.stringify(value));
    localStorage.setItem("koan-plus-display-language", "ja");
    const reads: Record<string, number> = {};
    (window as any).reads = reads;
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function(key) {
      reads[key] = (reads[key] ?? 0) + 1;
      return get.call(this, key);
    };
    Object.defineProperty(window, "chrome", { configurable: true, value: {
      runtime: { sendMessage: async () => ({ ok: true, configured: true, enabled: false }) },
      storage: {
        local: { get: (key: string) => new Promise(resolve => {
          if (!delayLanguage) return resolve({ [key]: "ja" });
          (window as any).finishLanguage = () => resolve({ [key]: "en" });
        }) },
        onChanged: { addListener() {}, removeListener() {} },
      },
    } });
  }, {
    count, delayLanguage, key: KOAN_CACHE_KEY,
    caches: {
      [ONBOARDING_KEY]: { completed: true, termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION, acceptedAt: demoNow },
      [KOAN_CACHE_KEY]: fixture.koan, [GRADES_CACHE_KEY]: fixture.grades,
    },
  });
  await page.goto("/");
}

const reads = (page: Page, key: string) => page.evaluate(key => (window as any).reads[key] ?? 0, key);
const nav = (page: Page, name: string) => page.getByRole("navigation").getByRole("button", { name, exact: true });

test("startup waits for authoritative language and grades load only on demand", async ({ page }) => {
  await seed(page, 0, true);
  await page.waitForFunction(() => !!(window as any).finishLanguage);
  await expect(page.locator(".startup")).toBeVisible();
  await expect(page.locator(".app-nav")).toHaveCount(0);
  await page.evaluate(() => (window as any).finishLanguage());
  await expect(nav(page, "Home")).toBeVisible();
  expect(await reads(page, GRADES_CACHE_KEY)).toBe(0);
  await nav(page, "Grades").click();
  await expect(page.locator("#grades-panel-categories")).toBeVisible();
  expect(await reads(page, GRADES_CACHE_KEY)).toBe(1);
  await page.locator("#grades-tab-categories").press("ArrowRight");
  await expect(page.locator("#grades-panel-gpa")).toBeVisible();
  await expect(page.locator('[role="tabpanel"]')).toHaveCount(1);

  expect(await page.evaluate(() => localStorage.getItem("koan-plus-display-language"))).toBe("en");
});

test("5000 notices keep native focus, scroll extent and history with bounded DOM", async ({ page }) => {
  await page.setViewportSize({ width: 850, height: 760 });
  await seed(page, 5000);
  await nav(page, "掲示").click();
  const rows = page.locator(".desktop-notice-row");
  const pane = page.locator("#notice-results");
  await expect(rows.first()).toContainText("0000");
  await expect(rows.first()).toHaveCSS("min-height", `${noticeRowMinHeight}px`);
  expect(await rows.count()).toBeLessThan(60);
  const cache = "koan-plus-notice-url-cache-v1";
  const before = await reads(page, cache);
  await rows.first().focus();
  await pane.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(rows.last()).toContainText("4999");
  await expect(rows.last()).toBeInViewport();
  await expect(rows.first()).toBeFocused();
  expect(await rows.count()).toBeLessThan(60);
  await page.keyboard.press("Tab");
  await expect(page.locator('[data-notice-index="1"]')).toBeFocused();
  await expect(page.locator('[data-notice-index="1"]')).toBeInViewport();
  await page.keyboard.press("Shift+Tab");
  await expect(rows.first()).toBeFocused();
  const input = page.getByLabel("掲示を検索");
  await input.fill("4999");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("4999");
  expect(await reads(page, cache)).toBe(before);
  await nav(page, "ホーム").click();
  await page.goBack();
  await expect(input).toHaveValue("4999");
  await expect(rows).toHaveCount(1);
});

test("80 notices remain fully mounted", async ({ page }) => {
  await seed(page, 80);
  await nav(page, "掲示").click();
  await expect(page.locator(".desktop-notice-row")).toHaveCount(80);
});

for (const fallback of [false, true]) {
  test(fallback ? "native QR failure retries via jsQR" : "native QR decode avoids pixel readback", async ({ page }) => {
    const image = await QRCode.toDataURL("synthetic non-transfer payload", { width: 320 });
    await page.addInitScript(({ image, fallback }) => {
      const stats = (window as any).qrStats = { detections: 0, pixels: 0 };
      Object.defineProperty(window, "BarcodeDetector", { configurable: true, value: class {
        static async getSupportedFormats() { return ["qr_code"]; }
        async detect() {
          stats.detections++;
          if (fallback) throw new Error("synthetic decoder failure");
          return [{ rawValue: "synthetic non-transfer payload" }];
        }
      } });
      const getPixels = CanvasRenderingContext2D.prototype.getImageData;
      CanvasRenderingContext2D.prototype.getImageData = function(x, y, w, h) {
        stats.pixels++;
        return getPixels.call(this, x, y, w, h);
      };
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
        getUserMedia: async () => {
          const source = document.createElement("canvas");
          source.width = source.height = 320;
          const frame = new Image();
          frame.src = image;
          await frame.decode();
          const stream = source.captureStream(10);
          const timer = setInterval(() => {
            if (stream.active) source.getContext("2d")!.drawImage(frame, 0, 0);
            else clearInterval(timer);
          }, 100);
          return stream;
        },
      } });
    }, { image, fallback });
    await seed(page);
    await nav(page, "設定").click();
    await page.getByRole("button", { name: "ぽけはんのQRコードを読み取る" }).click();
    await expect(page.getByRole("alert")).toContainText("対応していないQRコード");
    const stats = await page.evaluate(() => (window as any).qrStats);
    expect(stats.detections).toBe(1);
    if (fallback) expect(stats.pixels).toBeGreaterThan(0);
    else expect(stats.pixels).toBe(0);
  });
}
