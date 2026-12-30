import { expect, test, type Page } from "@playwright/test";
import {
  cacheGroups,
  selectedCacheKeys,
  CLE_CACHE_KEY,
  CLE_MATERIALS_CACHE_KEY,
  GRADES_CACHE_KEY,
  KOAN_CACHE_KEY,
  PRIVACY_VERSION,
  TERMS_VERSION,
} from "../src/storage";

const ONBOARDING_KEY = "koan-plus-onboarding-v1";
const THEME_KEY = "koan-plus-theme";
function onboardingRecord() {
  return {
    completed: true,
    termsVersion: TERMS_VERSION,
    privacyVersion: PRIVACY_VERSION,
    acceptedAt: new Date().toISOString(),
  };
}

function fixture({ loaded = true } = {}) {
  const updatedAt = loaded ? new Date().toISOString() : null;
  return {
    onboarding: onboardingRecord(),
    koan: {
      schedule: [],
      courses: [],
      changes: [],
      surveys: [],
      notices: [],
      lightUpdatedAt: updatedAt,
      snapshotUpdatedAt: updatedAt,
      scheduleUpdatedAt: updatedAt,
      futureScheduleUpdatedAt: updatedAt,
      coursesUpdatedAt: updatedAt,
      changesUpdatedAt: updatedAt,
      futureChangesUpdatedAt: updatedAt,
      surveysUpdatedAt: updatedAt,
      noticesUpdatedAt: updatedAt,
      snapshotVersion: 2,
      snapshotComplete: true,
      warnings: [],
    },
    cle: {
      courses: [],
      tasks: [],
      messages: [],
      unreadMessages: 0,
      updatedAt,
      coursesUpdatedAt: updatedAt,
      tasksUpdatedAt: updatedAt,
      messagesUpdatedAt: updatedAt,
      taskStatusesUpdatedAt: updatedAt,
      taskScopeVersion: 3,
      taskStatusCursor: 0,
      warnings: [],
    },
  };
}

async function seed(page: Page, value: ReturnType<typeof fixture>) {
  await page.addInitScript(({ keys, value: initialValue }) => {
    localStorage.setItem(keys.onboarding, JSON.stringify(initialValue.onboarding));
    localStorage.setItem(keys.koan, JSON.stringify(initialValue.koan));
    localStorage.setItem(keys.cle, JSON.stringify(initialValue.cle));
    localStorage.setItem(keys.theme, "light");
  }, {
    keys: {
      onboarding: ONBOARDING_KEY,
      koan: KOAN_CACHE_KEY,
      cle: CLE_CACHE_KEY,
      theme: THEME_KEY,
    },
    value,
  });
}

async function seedOnce(page: Page, value: ReturnType<typeof fixture>) {
  await page.addInitScript(({ keys, value: initialValue }) => {
    const marker = "koan-plus-ui-fixture-seeded";
    if (sessionStorage.getItem(marker)) return;
    sessionStorage.setItem(marker, "1");
    localStorage.setItem(keys.onboarding, JSON.stringify(initialValue.onboarding));
    localStorage.setItem(keys.koan, JSON.stringify(initialValue.koan));
    localStorage.setItem(keys.cle, JSON.stringify(initialValue.cle));
    localStorage.setItem(keys.theme, "light");
  }, {
    keys: {
      onboarding: ONBOARDING_KEY,
      koan: KOAN_CACHE_KEY,
      cle: CLE_CACHE_KEY,
      theme: THEME_KEY,
    },
    value,
  });
}

async function expectNoHorizontalOverflow(page: Page) {
  await expect.poll(() => page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  )).toBe(true);
}

test("390px navigation stays compact and skip link reaches the main content", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page, fixture());
  await page.goto("/");

  const navigation = page.getByRole("navigation", { name: "画面切替" });
  await expect(navigation).toBeVisible();
  await expect(page.getByRole("button", { name: "設定", exact: true })).toBeVisible();

  const skipLink = page.getByRole("link", { name: "本文へ移動" });
  await skipLink.focus();
  await skipLink.click();
  await expect(page.locator("#main-content")).toBeFocused();
  await expectNoHorizontalOverflow(page);
});

test("1024px settings collapses to one column without overflow", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await seed(page, fixture());
  await page.goto("/");
  await page.getByRole("button", { name: "設定", exact: true }).click();

  await expect(page.locator(".preferences-title h1")).toBeVisible();
  await expect(page.getByRole("tab", { name: "データ管理", exact: true })).toBeVisible();
  const columnCount = await page.locator(".settings-container").evaluate((element) =>
    getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/).length,
  );
  expect(columnCount).toBe(1);
  await expectNoHorizontalOverflow(page);
});

test("sync details close on view change and focus leaving the popover", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await seed(page, fixture());
  await page.goto("/");

  const details = page.locator(".sync-details");
  await details.locator("summary").click();
  await expect(details).toHaveAttribute("open", "");
  await page.getByRole("button", { name: "授業", exact: true }).click();
  await expect(details).not.toHaveAttribute("open", "");

  await details.locator("summary").click();
  await expect(details).toHaveAttribute("open", "");
  await page.getByRole("button", { name: "設定", exact: true }).focus();
  await expect(details).not.toHaveAttribute("open", "");
});

test("closing a dialog releases focus immediately and reopening interrupts its exit", async ({ page }) => {
  await seed(page, fixture());
  await page.goto("/");
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.locator(".storage-management-summary").click();
  const trigger = page.getByRole("button", { name: "キャッシュを削除", exact: true });
  await trigger.click();
  const overlay = page.locator(".settings-modal-overlay");
  await overlay.evaluate(async el => {
    await Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished));
  });
  await page.addStyleTag({ content: ".dialog-presence[inert] > .settings-modal-overlay { transition-duration: 20s; }" });
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(overlay).toBeAttached();
  await trigger.click();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "キャンセル", exact: true })).toBeFocused();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.keyboard.press("Escape");
  await expect(overlay).toHaveCount(0);
});

test("settings shows one proportional cache bar and handles empty groups", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 960 });
  await seedOnce(page, fixture());
  await page.goto("/");
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("tab", { name: "データ管理" }).click();
  const keys = [KOAN_CACHE_KEY, CLE_CACHE_KEY, GRADES_CACHE_KEY, CLE_MATERIALS_CACHE_KEY];
  await page.evaluate(({ keys, allKeys }) => {
    allKeys.forEach(key => localStorage.removeItem(key));
    keys.forEach((key, i) => localStorage.setItem(key, "あ".repeat(i + 1)));
    localStorage.setItem("unrelated", "x".repeat(100));
  }, { keys, allKeys: selectedCacheKeys([...cacheGroups]) });
  const refresh = page.getByRole("button", { name: "使用量を再確認" });
  await refresh.click();
  await expect(page.locator(".storage-total")).toHaveText("30 B");
  await expect(page.locator(".storage-key li")).toHaveText(["KOAN 3 B", "CLE 6 B", "成績 9 B", "資料 12 B"]);
  const ratios = () => page.locator(".storage-bar span").evaluateAll(parts =>
    parts.map(part => Math.round(100 * part.getBoundingClientRect().width / part.parentElement!.getBoundingClientRect().width)));
  expect(await ratios()).toEqual([10, 20, 30, 40]);
  await page.locator(".settings-container").screenshot({ animations: "disabled", path: testInfo.outputPath("storage.png") });
  await page.evaluate(keys => keys.forEach(key => localStorage.removeItem(key)), keys);
  await refresh.click();
  await expect(page.locator(".storage-total")).toHaveText("0 B");
  expect(await ratios()).toEqual([0, 0, 0, 0]);
});

test("cache deletion requires confirmation and preserves onboarding", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await seedOnce(page, fixture());
  await page.goto("/");
  await page.getByRole("button", { name: "設定", exact: true }).click();

  await page.locator(".storage-management-summary").click();
  await page.getByRole("button", { name: "キャッシュを削除", exact: true }).click();
  await expect(page.getByRole("heading", { name: "削除するデータを選択", exact: true })).toBeVisible();
  const dialog = page.getByRole("dialog");
  await dialog.screenshot({ animations: "disabled", path: testInfo.outputPath("cache.png") });
  const total = dialog.locator(".cache-selection-total strong");
  const initialTotal = await total.innerText();
  await dialog.getByRole("checkbox", { name: "KOAN", exact: true }).uncheck();
  await expect(total).not.toHaveText(initialTotal);
  for (const box of await dialog.getByRole("checkbox").all()) await box.uncheck();
  await expect(total).toHaveText("0 B");
  await expect(dialog.getByRole("button", { name: "選択したデータを削除" })).toBeDisabled();
  await expect(page.getByText(/認証情報・二段階認証情報・テーマ・利用規約への同意は削除されません/)).toBeVisible();
  await expect(page.getByRole("button", { name: "選択したデータを削除", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "キャンセル", exact: true }).click();
  await expect(page.getByRole("tab", { name: "データ管理", exact: true })).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), KOAN_CACHE_KEY)).not.toBeNull();

  await page.getByRole("button", { name: "キャッシュを削除", exact: true }).click();
  await page.getByRole("button", { name: "選択したデータを削除", exact: true }).click();
  await expect(page.getByText("キャッシュを削除しました。")).toBeVisible();
  await expect(page.getByRole("button", { name: "キャッシュを削除", exact: true })).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), KOAN_CACHE_KEY)).toBeNull();
  expect(await page.evaluate((key) => localStorage.getItem(key), CLE_CACHE_KEY)).toBeNull();
  expect(await page.evaluate((key) => localStorage.getItem(key), ONBOARDING_KEY)).not.toBeNull();
});

test("fresh, idle and partial refresh states remain distinguishable", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await seed(page, fixture({ loaded: false }));
  await page.goto("/");

  const details = page.locator(".sync-details");
  await expect(details.locator("summary")).toContainText("同期の詳細");
  await expect(page.locator("main .page-source-status, main .source-status-strip")).toHaveCount(0);
  await expect(page.locator(".collection-feedback").filter({ hasText: "はまだ取得していません" }).first()).toBeVisible();
  await details.locator("summary").click();
  const popover = details.getByRole("region", { name: "同期の詳細" });
  await expect(popover).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(popover).toBeFocused();
  await page.keyboard.press("End");
  await expect(popover.locator(".sync-times dd").last()).toBeInViewport();
  await expect(details.locator(".source-status")).toHaveCount(4);
  await expect(details.locator(".source-status-name")).toHaveText(["KOAN", "CLE", "掲示", "成績"]);
  await expect(page.locator("main [role=alert]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(details).not.toHaveAttribute("open", "");

  await page.reload();
  await seed(page, fixture());
  await page.reload();
  await page.locator(".sync-details summary").click();
  await expect(page.locator(".sync-details .source-status-fresh")).toHaveCount(3);
  await expect(page.locator(".sync-details .source-status-idle")).toHaveCount(1);
  await expect(page.getByText("最終成功", { exact: false }).first()).toBeVisible();
  await page.keyboard.press("Escape");

  await page.addInitScript(({ koanKey, gradesKey }) => {
    const koan = JSON.parse(localStorage.getItem(koanKey)!);
    koan.changesUpdatedAt = koan.noticesUpdatedAt = new Date(Date.now() - 2 * 60_000).toISOString();
    localStorage.setItem(koanKey, JSON.stringify(koan));
    localStorage.setItem(gradesKey, JSON.stringify({ creditsTotal: 0, cumulativeGpa: "", termGpas: [], groups: [], courses: [], history: [], updatedAt: new Date().toISOString() }));
    const pending = new Promise<void>(resolve => { (window as any).releaseRefresh = resolve; });
    const chromeMock = {
      runtime: {
        sendMessage: async (message: { type?: string }) => {
          if (message.type === "auth-settings") {
            return { ok: true, configured: true, enabled: true, autoSubmit: true, mfaEnabled: true, idHint: "fixture" };
          }
          if (message.type === "auth-get-secrets") return { ok: true, configured: false };
          if (message.type === "auth-claim-startup-refresh") return { ok: true, shouldRefresh: false };
          if (message.type === "auth-claim-dashboard-refresh") return { ok: true, allowed: true };
          if (message.type === "auth-ensure-koan") {
            await pending;
            return {
              ok: true,
              tabId: 1,
              portalHtml: "<html><body><div id='portal-body'></div></body></html>",
              portalUrl: "https://koan.osaka-u.ac.jp/campusweb/campusportal.do?page=main",
            };
          }
          if (message.type === "auth-ensure-cle") return { ok: true, tabId: 2 };
          if (message.type === "cle-fetch") {
            await pending;
            return { ok: false, error: "fixture partial failure" };
          }
          return { ok: true };
        },
      },
    };
    Object.defineProperty(window, "chrome", { configurable: true, value: chromeMock });
  }, { koanKey: KOAN_CACHE_KEY, gradesKey: GRADES_CACHE_KEY });
  await page.route("https://koan.osaka-u.ac.jp/**", async (route) => {
    await route.fulfill({
      body: "<html><body></body></html>",
      headers: { "access-control-allow-origin": "*", "content-type": "text/html" },
      status: 200,
    });
  });
  await page.reload();
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await expect(page.getByRole("button", { name: "更新中…", exact: true })).toBeVisible();
  const sweep = page.locator(".sync-sweep-track");
  await expect(sweep).toBeVisible();
  await page.evaluate(() => (window as any).releaseRefresh());
  await expect(sweep).toBeHidden();
  await expect(sweep).toHaveCSS("opacity", "0");
  const syncDetails = page.locator(".sync-details");
  await expect(syncDetails.locator("summary")).toContainText("同期の詳細", { timeout: 10_000 });
  await syncDetails.locator("summary").click();
  await expect(syncDetails.locator(".source-status-partial").first()).toBeVisible({ timeout: 10_000 });
  await expect(page.locator("main .page-source-status, main .source-status-strip")).toHaveCount(0);
  await expect(page.locator("main [role=alert]")).toHaveCount(0);
  await expect(page.locator("header .source-status")).toHaveCount(4);
});

test("grades tables expose captions and column scopes", async ({ page }) => {
  await seed(page, fixture());
  await page.addInitScript(({ key, value }) => {
    localStorage.setItem(key, JSON.stringify(value));
  }, {
    key: GRADES_CACHE_KEY,
    value: {
      creditsTotal: 2,
      cumulativeGpa: "3.50",
      termGpas: [{ year: "2026", term: "前期", gpa: "3.50" }],
      groups: [{
        name: "専門",
        credits: 2,
        courses: [{
          majorCategory: "専門",
          minorCategory: "必修",
          course: "脳科学",
          credits: 2,
          year: "2026",
          term: "前期",
          grade: "A",
          pass: "合格",
        }],
      }],
      courses: [],
      history: [{
        code: "A-1",
        course: "脳科学",
        teacher: "教員",
        year: "2026",
        grade: "A",
        pass: "合格",
      }],
      updatedAt: new Date().toISOString(),
    },
  });
  await page.goto("/");
  await page.getByRole("button", { name: "成績", exact: true }).click();

  const gradeTable = page.locator(".desktop-grade-table");
  await expect(gradeTable.getByRole("caption")).toHaveText("科目小区分の成績一覧");
  await expect(gradeTable.getByRole("columnheader")).toHaveCount(4);
  expect(await gradeTable.getByRole("columnheader").evaluateAll((headers) =>
    headers.every((header) => header.getAttribute("scope") === "col"))).toBe(true);
  await expect(gradeTable.getByRole("rowheader", { name: "専門 1科目" })).toHaveAttribute("scope", "rowgroup");
  await expect(gradeTable.getByRole("rowheader", { name: "脳科学" })).toBeVisible();
  await expect(page.getByRole("button", { name: /専門 1科目/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("表示中", { exact: true })).toHaveCount(0);
  await page.getByRole("tab", { name: "学期 GPA" }).click();
  const gpa = page.getByRole("table", { name: "学期ごとの GPA" });
  await expect(gpa).toBeVisible();
  expect(await gpa.getByRole("columnheader").evaluateAll((headers) =>
    headers.length === 3 && headers.every((header) => header.getAttribute("scope") === "col"))).toBe(true);
  await expect(page.locator(".gpa-point circle")).toHaveCount(1);
  await page.getByRole("tab", { name: "履修成績" }).click();
  const history = page.getByRole("table", { name: "履修成績" });
  await expect(history).toBeVisible();
  expect(await history.getByRole("columnheader").evaluateAll((headers) =>
    headers.length === 5 && headers.every((header) => header.getAttribute("scope") === "col"))).toBe(true);
});

async function seedMaterialCourse(page: Page) {
  const value = fixture();
  Object.assign(value.koan, {
    courses: [{
      code: "C-1",
      departmentCode: "",
      year: "2026",
      title: "資料授業",
      day: "月",
      period: "1",
      teacherAndRoom: "教員 / A101",
      syllabusUrl: "",
    }],
  });
  Object.assign(value.cle, {
    courses: [{
      courseId: "cle-1",
      displayId: "",
      timetableCode: "C-1",
      name: "資料授業",
      available: true,
    }],
  });
  await seed(page, value);
}

test("material preview allows a single download before the final attachment arrives", async ({ page }) => {
  await seedMaterialCourse(page);
  await page.route("https://**/*", route => route.abort());
  await page.addInitScript(() => {
    const slow = new Promise<void>(resolve => window.addEventListener("fixture-release", () => resolve(), { once: true }));
    const sendMessage = async (message: { type: string; request?: { url: string; options: { method: string } } }) => {
      if (message.type === "auth-ensure-cle") return { ok: true, tabId: 2 };
      if (message.type === "auth-claim-startup-refresh") return { ok: true, shouldRefresh: false };
      if (message.type !== "cle-fetch") return { ok: true };
      if (message.request?.options.method !== "GET") throw new Error("Unexpected method");
      const path = new URL(message.request.url).pathname;
      if (path.endsWith("/slow/attachments")) await slow;
      const results = path.endsWith("/contents")
        ? ["fast", "slow"].map(id => ({ id, title: id, contentHandler: "resource/x-bb-file" }))
        : [{ id: "attachment", fileName: path.includes("/slow/") ? "slow.pdf" : "fast.pdf" }];
      return { ok: true, response: { ok: true, status: 200, text: JSON.stringify({ results }) } };
    };
    Object.defineProperty(window, "chrome", { configurable: true, value: { runtime: { sendMessage } } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "授業", exact: true }).click();
  await page.getByRole("button", { name: /資料授業/ }).first().click();
  await page.getByRole("tab", { name: /^資料/ }).click();
  await expect(page.getByText(/1件を表示中/)).toBeVisible();
  const single = page.getByRole("button", { name: "fastをダウンロード" });
  const refresh = page.getByRole("button", { name: "再取得", exact: true });
  await expect(single).toBeEnabled();
  await expect(refresh).toBeDisabled();
  await expect(refresh).toHaveAttribute("aria-busy", "true");
  await expect(refresh).toHaveText("更新中…");
  const batch = page.getByRole("button", { name: /件の資料をすべてダウンロード/ });
  await expect(batch).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event("fixture-release")));
  await expect(page.getByRole("button", { name: "slowをダウンロード" })).toBeVisible();
  await expect(single).toBeEnabled();
  await expect(refresh).toBeEnabled();
  await expect(refresh).toHaveText("再取得");
  await expect(batch).toBeEnabled();
  await expect(page.getByText(/1件を表示中/)).toHaveCount(0);
});

test("material download controls name the item and batch count", async ({ page }) => {
  await seedMaterialCourse(page);
  await page.addInitScript(() => {
    const sendMessage = async (message: { type: string; files: { fileName: string }[] }) => {
      if (message.type !== "cle-download-batch") return { ok: true };
      (window as any).selectedFiles = message.files.map(item => item.fileName);
      return { ok: true, started: 1, failed: [{ fileName: message.files[1].fileName, error: "fixture" }] };
    };
    Object.defineProperty(window, "chrome", { configurable: true, value: { runtime: { sendMessage } } });
  });
  await page.addInitScript(({ key, courseId, updatedAt }) => {
    localStorage.setItem(key, JSON.stringify({
      [courseId]: {
        courseId,
        materials: [
          {
            id: "material-1",
            contentId: "content-1",
            attachmentId: "attachment-1",
            title: "講義資料",
            fileName: "lecture.pdf",
            mimeType: "application/pdf",
            size: 1024,
            addedAt: updatedAt,
            folderPath: [],
            downloadUrl: "https://www.cle.osaka-u.ac.jp/materials/lecture.pdf",
          },
          ...Array.from({ length: 19 }, (_, index) => ({
            id: `material-${index + 2}`,
            contentId: `content-${index + 2}`,
            attachmentId: `attachment-${index + 2}`,
            title: index < 6 ? `exercise-${index + 1}.pdf` : `演習資料${index + 1}`,
            fileName: `exercise-${index + 1}.pdf`,
            mimeType: "application/pdf",
            size: index === 18 ? 0 : 2048,
            isNew: index === 0,
            addedAt: updatedAt,
            folderPath: [],
            downloadUrl: `https://www.cle.osaka-u.ac.jp/materials/exercise-${index + 1}.pdf`,
          })),
        ],
        updatedAt,
        complete: true,
        warnings: [],
      },
    }));
  }, {
    key: CLE_MATERIALS_CACHE_KEY,
    courseId: "cle-1",
    updatedAt: new Date().toISOString(),
  });
  await page.goto("/");
  await page.getByRole("button", { name: "授業", exact: true }).click();
  await page.getByRole("button", { name: /資料授業/ }).first().click();
  const materialsTab = page.getByRole("tab", { name: "資料 新着 1", exact: true });
  await expect(materialsTab.locator("b")).toHaveText("1");
  await materialsTab.click();

  await expect(page.getByRole("button", { name: "講義資料をダウンロード", exact: true })).toBeVisible();
  const batch = page.getByRole("button", { name: "20件の資料をすべてダウンロード", exact: true });
  const last = page.getByRole("button", { name: "演習資料19をダウンロード", exact: true });
  await expect(batch).toBeInViewport({ ratio: 1 });
  const files = page.locator(".course-materials");
  const toolbar = files.locator(".materials-toolbar");
  await expect(toolbar).not.toContainText(/件|取得日時|容量不明/);
  await expect(files.getByText("新着", { exact: true })).toHaveCount(1);
  const controls = toolbar.locator(":scope > *");
  await expect(controls).toHaveCount(3);
  expect(await controls.evaluateAll(items => new Set(items.map(item => item.getBoundingClientRect().top)).size)).toBe(1);
  const top = (await toolbar.boundingBox())!.y;
  await files.locator(".material-info").first().hover();
  expect(await files.locator(".material-row button").first().evaluate(el => getComputedStyle(el).backgroundColor))
    .toBe("rgba(0, 0, 0, 0)");
  await expect(last).not.toBeInViewport();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(batch).toBeInViewport({ ratio: 1 });
  await files.locator(".materials-list").evaluate(el => { el.scrollTop = el.scrollHeight; });
  expect((await toolbar.boundingBox())!.y).toBe(top);
  expect(await files.locator(".materials-list").evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  const first = files.locator(".material-info").filter({ hasText: "講義資料" });
  await expect(first.locator("strong")).toHaveText("講義資料");
  await expect(first.locator("strong")).toHaveAttribute("title", "lecture.pdf");
  await expect(first).not.toContainText("lecture.pdf");
  await expect(first.locator("small")).toHaveText(/PDF · .+ · 1 KB/);
  const duplicate = files.locator(".material-info").first();
  await expect(duplicate.locator("strong")).toContainText("exercise-1");
  await expect(duplicate.locator("span")).toHaveCount(0);
  await expect(duplicate.locator("small")).toContainText("PDF · ");
  const search = files.getByRole("textbox", { name: "資料を検索" });
  await expect(files.getByLabel("開始履歴なし")).toHaveCount(0);
  await expect(files.locator(".materials-refresh .refresh-icon")).toBeVisible();
  for (const item of [files.locator(".materials-toolbar"), files.locator(".material-row").first()]) {
    expect(await item.evaluate(el => el.clientWidth === el.parentElement!.clientWidth)).toBe(true);
  }
  await search.fill("lecture.pdf");
  await expect(files.locator(".material-row")).toHaveCount(1);
  await expect(first.locator("strong")).toHaveText("講義資料");
  await search.fill("ＥＸＥＲＣＩＳＥ-1.");
  await expect(files.locator(".material-row")).toHaveCount(1);
  await files.getByRole("button", { name: "検索語を消去" }).click();
  await expect(search).toBeFocused();
  await files.getByLabel("選択 lecture.pdf").check();
  await files.getByLabel("選択 exercise-1.pdf").check();
  await expect(files.locator(".materials-download-all")).toHaveAttribute("title", /3 KB/);
  await files.getByRole("button", { name: "選択した2件をダウンロード" }).click();
  await expect(files.locator(".materials-result")).toContainText("ダウンロード開始 1件");
  await expect(files.getByText("開始済み")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("koan-plus-material-starts-v1"))).toBeNull();
  expect(await page.evaluate(() => (window as any).selectedFiles)).toEqual(["資料授業/lecture.pdf", "資料授業/exercise-1.pdf"]);
  await expect(files.locator(".material-row")).toHaveCount(20);
  await expect(files.getByLabel("選択 exercise-1.pdf")).toBeVisible();
});

test("unfetched resources do not claim there are no deadlines even when other data is cached", async ({ page }) => {
  const value = fixture();
  value.koan.scheduleUpdatedAt = null;
  value.koan.surveysUpdatedAt = null;
  value.cle.tasksUpdatedAt = null;
  await seed(page, value);
  await page.goto("/");
  await expect(page.locator(".next-actions .collection-feedback")).toContainText("はまだ取得していません");
  await expect(page.locator(".selected-deadline-panel")).toHaveCount(0);
  await expect(page.getByText("この日の締切はありません", { exact: true })).toHaveCount(0);
  await expect(page.getByText("対応が必要な課題・締切はありません", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "時間割を取得", exact: true })).toBeVisible();
});

test("notice filters prioritize importance and keep search controls concise", async ({ page }) => {
  const value = fixture();
  Object.assign(value.koan, { notices: [
    { title: "試験の日程変更について", priority: "", href: "https://koan.osaka-u.ac.jp/fixture1", genre: "教務", unread: true, department: "全学", author: "教務係", period: "2026/09/05", live: true },
    { title: "登録内容のお知らせ", priority: "○", href: "https://koan.osaka-u.ac.jp/fixture2", genre: "教務", unread: false, department: "全学", author: "教務係", period: "2026/09/05", live: true },
  ] });
  await seed(page, value);
  await page.goto("/");
  await page.getByRole("button", { name: "掲示", exact: true }).click();
  const genres = page.getByRole("region", { name: "ジャンル" });
  const states = page.getByRole("group", { name: "状態" });
  const academic = genres.getByRole("button", { name: /^教務/ });
  await expect(academic.locator("b")).toHaveText("2");
  await states.getByRole("button", { name: /^重要/ }).press("Enter");
  await expect(page.locator(".desktop-notice-row")).toHaveCount(1);
  await expect(academic.locator("b")).toHaveText("1");
  await genres.getByRole("button", { name: /^その他/ }).click();
  await expect(states.locator("b")).toHaveText(["0", "0", "0", "0", "0"]);
  await expect(page.getByRole("heading", { name: "条件に一致する掲示はありません" })).toBeVisible();
  await academic.click();
  await states.getByRole("button", { name: /^要確認/ }).click();
  const candidate = page.locator(".desktop-notice-row").filter({ hasText: "試験の日程変更について" });
  await expect(candidate.locator(".notice-flag")).toHaveText("未読");
  await expect(page.locator("#notice-results")).not.toContainText("候補の理由");
  await page.getByRole("textbox", { name: "掲示を検索" }).fill("一致しない語句");
  await expect(page.locator(".desktop-notice-row")).toHaveCount(0);
  await page.getByRole("button", { name: "検索語を消去" }).click();
  await expect(page.getByRole("textbox", { name: "掲示を検索" })).toHaveValue("");
  await expect(academic).toHaveAttribute("aria-pressed", "true");
  await expect(states.getByRole("button", { name: /^要確認/, pressed: true })).toBeVisible();
  await genres.getByRole("button", { name: /^全ジャンル/ }).click();
  await states.getByRole("button", { name: /^すべて/ }).click();
  await expect(page.locator(".desktop-notice-row")).toHaveCount(2);
});

test("unknown assignment evidence stays unfinished and legacy grades remain visible", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.route("**/*", (route) => new URL(route.request().url()).hostname === "127.0.0.1"
    ? route.continue() : route.abort());
  const value = courseOverviewFixture();
  const dueAt = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  Object.assign(value.cle, { tasks: [
    { id: "unknown", courseId: "cle-0", courseName: "基礎神経科学", title: "確認が必要な合成課題", dueAt, status: "状態不明", statusSource: "unknown" },
    { id: "legacy", courseId: "cle-0", courseName: "基礎神経科学", title: "保存済みの合成成績", dueAt, status: "採点済み", score: 18, possibleScore: 20 },
  ] });
  await seed(page, value);
  await page.goto("/");
  await page.getByRole("button", { name: "授業", exact: true }).click();
  await page.getByRole("button", { name: /基礎神経科学/ }).first().click();
  const detail = page.locator(".desktop-course-detail");
  await expect(detail.getByRole("tab", { name: "課題 1" })).toHaveAttribute("aria-selected", "true");
  await detail.getByRole("button", { name: /^未確認/ }).click();
  const unknown = detail.getByRole("link", { name: /確認が必要な合成課題/ });
  await expect(unknown).toBeVisible();
  await expect(unknown.locator(".task-submission")).toHaveText("状態不明");
  await expect(unknown.locator(".task-due")).not.toContainText("期限超過");
  await detail.getByRole("button", { name: /^提出済み・採点済み/ }).click();
  await expect(detail.getByRole("link", { name: /保存済みの合成成績/ })).toContainText("18/20");
});

function courseOverviewFixture() {
  const value = fixture();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date());
  Object.assign(value.koan, {
    courses: ["基礎神経科学", "統計学"].map((title, i) => ({ code: `C-${i}`, departmentCode: "", year: "2026", title, day: "月", period: String(i + 1), teacherAndRoom: "教員 / A101", syllabusUrl: "https://koan.osaka-u.ac.jp/" })),
    changes: [{ type: "休講", date: today, period: "1", course: "基礎神経科学" }, { type: "補講", date: "2025/01/01", period: "2", course: "基礎神経科学" }],
    notices: [{ title: "基礎神経科学 KOAN掲示", href: "https://koan.osaka-u.ac.jp/notice?keijino=1", genre: "授業", priority: "", unread: true, department: "", author: "", period: today, live: true }],
  });
  Object.assign(value.cle, {
    courses: value.koan.courses.map((course: { code: string; title: string }, i: number) => ({ courseId: `cle-${i}`, timetableCode: course.code, displayId: "", name: course.title, available: true })),
    tasks: [{ id: "done", courseId: "cle-0", courseName: "基礎神経科学", title: "完了したレポート", dueAt: null, status: "提出済み" }, { id: "active", courseId: "cle-0", courseName: "基礎神経科学", title: "取り組むレポート", dueAt: `${today}T23:59:59+09:00`, status: "未着手" }],
    announcements: [{ id: "ann", courseId: "cle-0", courseName: "基礎神経科学", title: "CLEからの授業連絡", body: "<p>連絡の本文です。</p>", created: new Date().toISOString() }],
    announcementsUpdatedAt: new Date().toISOString(), announcementsPendingCount: 0,
    messages: [{ courseId: "cle-0", courseName: "基礎神経科学", unreadCount: 2 }], unreadMessages: 2,
  });
  return value;
}

test("course tabs keep timetable and changes visible, merge communications, and support keyboard selection", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await seed(page, courseOverviewFixture());
  await page.goto("/");
  await page.getByRole("button", { name: "授業", exact: true }).click();
  const side = page.locator(".weekly-side");
  const initialBounds = await side.boundingBox();
  await page.getByRole("button", { name: /基礎神経科学/ }).first().click();
  await expect.poll(async () => (await side.boundingBox())!.width).toBeCloseTo(1440 * 0.58, 0);
  const expandedBounds = await side.boundingBox();
  const rows = await side.locator(".desktop-course-meta dd").evaluateAll(items =>
    items.map(item => ({ left: item.getBoundingClientRect().left, top: item.getBoundingClientRect().top })));
  expect(rows).toHaveLength(2);
  expect(rows[1].left).toBeGreaterThan(rows[0].left);
  expect(rows[1].top).toBe(rows[0].top);
  const detail = page.locator(".desktop-course-detail");
  await expect(detail.getByRole("tab", { name: "課題 1" })).toHaveAttribute("aria-selected", "true");
  await expect(detail.getByRole("link", { name: /取り組むレポート/ })).toBeVisible();
  await expect(detail.locator("details.task-archive")).toHaveCount(0);
  await detail.getByRole("button", { name: /^提出済み・採点済み/ }).click();
  await expect(detail.getByRole("link", { name: /完了したレポート/ })).toBeVisible();
  await detail.getByRole("tab", { name: "課題 1" }).focus();
  await page.keyboard.press("ArrowRight");
  const unreadTab = detail.getByRole("tab", { name: "連絡 未読 3" });
  await expect(unreadTab).toBeFocused();
  await expect(unreadTab.locator("b")).toHaveText("3");
  await expect(detail.locator(".desktop-course-links a").first().locator("svg.external-link-icon")).toBeVisible();
  await expect(detail.getByText("基礎神経科学 KOAN掲示", { exact: true })).toBeVisible();
  await expect(detail.getByText("CLEからの授業連絡", { exact: true })).toBeVisible();
  await expect(detail.locator(".course-current-changes")).toContainText("休講");
  await expect(detail.locator(".course-current-changes")).not.toContainText("補講");
  await expect(detail.getByRole("link", { name: /^CLE\s*（新しいタブで開きます）/ })).toBeVisible();
  const secondCourse = page.getByRole("button", { name: "統計学" });
  await secondCourse.click();
  await expect(detail.getByRole("heading", { name: "統計学", exact: true })).toBeFocused();
  await expect(detail.getByRole("tab", { name: "課題 0" })).toHaveAttribute("aria-selected", "true");
  await expect(detail.getByText("取り組むレポート", { exact: true })).toHaveCount(0);
  expect(await side.boundingBox()).toEqual(expandedBounds);
  await detail.getByRole("button", { name: "授業詳細を閉じる" }).click();
  await expect(secondCourse).toBeFocused();
  await expect.poll(() => side.boundingBox()).toEqual(initialBounds);
});

test("home shows tasks and both communication sources at the same time", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seed(page, courseOverviewFixture());
  await page.goto("/");
  const home = page.locator(".home-content");
  await expect(home.getByRole("heading", { level: 2 })).toHaveText(["課題", "連絡"]);
  const communications = home.getByRole("region", { name: "連絡", exact: true });
  await expect(communications.getByText("CLEからの授業連絡", { exact: true })).toBeVisible();
  await expect(communications.getByText("基礎神経科学 KOAN掲示", { exact: true })).toBeVisible();
  await expect(communications.getByText("未読メッセージ 2件")).toBeVisible();
  await expect(home.locator(".communication-source, .selected-deadline-panel")).toHaveCount(0);
  await home.getByRole("button", { name: /連絡一覧/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "連絡" })).toBeFocused();
  const body = page.getByRole("button", { name: /CLEからの授業連絡/ });
  await body.click();
  await expect(page.getByRole("dialog")).toContainText("連絡の本文です。");
  await page.keyboard.press("Escape");
  await expect(body).toBeFocused();
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1, name: "ホーム" })).toBeFocused();
});

test("long CLE announcements scroll by keyboard with the close action in view", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  const value = courseOverviewFixture();
  const title = "授業連絡 " + "ABC".repeat(40);
  Object.assign(value.cle, { announcements: [{
    id: "long", courseId: "cle-0", courseName: "基礎神経科学", title,
    body: "<p>連絡の本文です。</p>".repeat(80), created: new Date().toISOString(),
  }] });
  await seed(page, value);
  await page.goto("/");
  const trigger = page.locator(".home-content").getByRole("button", { name: title });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: title });
  const body = dialog.getByRole("region");
  await expect(body).toBeFocused();
  await page.keyboard.press("End");
  await expect.poll(() => body.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
  const close = dialog.getByRole("button", { name: "閉じる" });
  await expect(close).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("opening a CLE announcement contacts no third party and keeps its content readable", async ({ page }) => {
  const requests: string[] = [];
  await page.route(url => url.hostname.endsWith(".example") || url.hostname === "www.cle.osaka-u.ac.jp", route => {
    requests.push(new URL(route.request().url()).hostname);
    return route.fulfill({ status: 204 });
  });
  const value = courseOverviewFixture();
  Object.assign(value.cle, { announcements: [{
    id: "media", courseId: "cle-0", courseName: "基礎神経科学", title: "画像つきの連絡", created: new Date().toISOString(),
    body: `<style>@import "https://css.example/a.css"; p { background: url(https://css.example/b) }</style>
      <p style="color: red; background: url(https://bg.example/a)">強調した本文</p>
      <table background="https://bg.example/t"><tr><td>表</td></tr></table>
      <img src="https://img.example/a.png" srcset="https://img.example/b.png 2x" alt="外部の図">
      <a href="https://link.example/"><img src="https://img.example/c.png" alt="図つきリンク"></a>
      <picture><source srcset="https://img.example/d.png"><img src="//img.example/e.png" alt="別の図"></picture>
      <video src="https://video.example/a.mp4" poster="https://video.example/p.png"></video>
      <video><source src="https://video.example/b.mp4"></video>
      <audio><source src="https://audio.example/c.mp3"></audio>
      <a href="/fixture.pdf">配布資料</a>
      <svg><image href="https://svg.example/a.png"/></svg>
      <img src="/fixture.png" alt="CLEの図">`,
  }] });
  await seed(page, value);
  await page.goto("/");
  await page.locator(".home-content").getByRole("button", { name: "画像つきの連絡" }).click();
  const body = page.getByRole("dialog").getByRole("region");
  await expect(body.getByText("強調した本文")).toHaveCSS("color", "rgb(255, 0, 0)");
  await expect(body.getByRole("link", { name: "外部の図" })).toHaveAttribute("href", "https://img.example/a.png");
  await expect(body.getByRole("link", { name: "図つきリンク" })).toHaveAttribute("target", "_blank");
  await expect(body.getByRole("link", { name: "https://video.example/a.mp4" })).toBeVisible();
  for (const url of ["https://video.example/b.mp4", "https://audio.example/c.mp3"]) {
    await expect(body.getByRole("link", { name: url })).toHaveAttribute("href", url);
  }
  await expect(body.getByRole("link", { name: "配布資料" })).toHaveAttribute("href", "https://www.cle.osaka-u.ac.jp/fixture.pdf");
  await expect(body.locator("img")).toHaveAttribute("src", "https://www.cle.osaka-u.ac.jp/fixture.png");
  await expect.poll(() => requests).toContain("www.cle.osaka-u.ac.jp");
  await page.waitForLoadState("networkidle");
  expect(requests.filter(host => host !== "www.cle.osaka-u.ac.jp")).toEqual([]);
});

test("desktop scrolling keeps both home panes and top navigation independent", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 600 });
  const value = courseOverviewFixture();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date());
  Object.assign(value.koan, {
    schedule: Array.from({ length: 16 }, (_, i) => ({ date: today, title: `合成授業 ${i + 1}`, period: "1", room: "A101" })),
    notices: Array.from({ length: 24 }, (_, i) => ({
      title: `確認用の長い掲示 ${i + 1}：基礎神経科学の授業に関するお知らせ`,
      href: `https://koan.osaka-u.ac.jp/campusweb/notice?keijino=${i + 1}`,
      genre: "授業", priority: "○", unread: true, department: "全学", author: "教務係",
      period: "2025/09/05", live: true,
    })),
  });
  await seed(page, value);
  await page.goto("/");
  const header = page.locator(".app-topbar");
  const home = page.locator(".home-content");
  const schedule = page.locator(".daily-schedule");
  const headerY = (await header.boundingBox())!.y;
  expect(await schedule.evaluate(element => element.scrollTop)).toBe(0);
  await home.getByRole("button", { name: /連絡一覧/ }).click();
  const results = page.locator(".task-list-scroll");
  await results.getByRole("button", { name: /確認用の長い掲示 24/ }).focus();
  await expect(results.getByRole("button", { name: /確認用の長い掲示 24/ })).toBeInViewport();
  expect(await results.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await page.goBack();
  expect(await schedule.evaluate((element) => element.scrollTop)).toBe(0);

  await schedule.hover();
  await page.mouse.wheel(0, 4000);
  await expect.poll(() => schedule.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect((await header.boundingBox())!.y).toBe(headerY);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(await page.locator(".app-shell").evaluate((element) => element.scrollTop)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(600);
  await expect(page.getByRole("button", { name: "ホーム", exact: true })).toBeInViewport();
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.locator(".storage-management-summary").press("Enter");
  const deleteCache = page.getByRole("button", { name: "キャッシュを削除", exact: true });
  await deleteCache.focus();
  await expect(deleteCache).toBeInViewport();
  expect((await header.boundingBox())!.y).toBe(headerY);
});

test("personal notices are independent of enrollment and separate from university notices", async ({ page }) => {
  const value = courseOverviewFixture();
  const base = value.koan.notices[0];
  value.koan.notices.push(
    { ...base, genre: "個別連絡", title: "書類の確認依頼", department: "教務係", href: base.href + "2" },
    { ...base, genre: "教務", title: "統計学の公開講座", href: base.href + "3" },
    { ...base, genre: "授業", title: "履修済み科目の補講", href: base.href + "4" },
  );
  await seed(page, value);
  await page.goto("/");
  const preview = page.getByRole("region", { name: "連絡", exact: true });
  await expect(preview).toContainText("書類の確認依頼");
  await preview.getByRole("button", { name: /連絡一覧/ }).click();
  const list = page.getByRole("region", { name: "連絡一覧", exact: true });
  await expect(list.locator(".communication-item")).toHaveCount(5);
  await list.getByRole("button", { name: /^個別連絡/ }).click();
  await expect(list.locator(".communication-item")).toHaveCount(1);
  await expect(list).toContainText("書類の確認依頼");
  await list.getByRole("button", { name: /^授業連絡/ }).click();
  await expect(list.locator(".communication-item")).toHaveCount(4);
  await expect(list).not.toContainText(/書類の確認依頼|公開講座/);
  await expect(list.locator(".communication-item").filter({ hasText: "履修済み科目の補講" })).toContainText("その他の授業連絡");
  await list.locator(".task-option").filter({ hasText: /^すべて/ }).click();
  await expect(list.locator(".communication-item")).toHaveCount(5);
  await page.getByRole("navigation").getByRole("button", { name: "掲示", exact: true }).click();
  await expect(page.locator(".desktop-notice-row")).toHaveCount(1);
  await expect(page.locator(".desktop-notice-row")).toContainText("統計学の公開講座");
});

test("personal notices are available before courses load", async ({ page }) => {
  const value = courseOverviewFixture();
  Object.assign(value.koan, { courses: [], coursesUpdatedAt: null,
    notices: [{ ...value.koan.notices[0], genre: "個別連絡", title: "窓口からのご案内" }] });
  await seed(page, value);
  await page.goto("/");
  await page.getByRole("button", { name: /連絡一覧/ }).click();
  const list = page.getByRole("region", { name: "連絡一覧", exact: true });
  await list.getByRole("button", { name: /^個別連絡/ }).click();
  await expect(list.locator(".communication-item")).toHaveText([/窓口からのご案内/]);
  await expect(list.locator(".collection-feedback")).toHaveCount(0);
});

test("home limits messages, announcements and notices to registered courses", async ({ page }) => {
  const value = courseOverviewFixture();
  const general = Array.from({ length: 40 }, (_, i) => ({
    title: `大学からの合成お知らせ ${i + 1}`, href: `https://koan.osaka-u.ac.jp/campusweb/notice?keijino=${i + 2}`,
    genre: "学生生活", priority: i === 39 ? "○" : "", unread: true, department: "全学", author: "教務係",
    period: "2025/01/01", live: true,
  }));
  Object.assign(value.koan, { notices: [
    { ...general[0], href: "https://koan.osaka-u.ac.jp/campusweb/notice?keijino=new", title: "【重要】件名だけの新しい案内", unread: false, period: "2026/09/08" },
    ...general,
    { ...general[0], title: "統計学の重要連絡", period: value.koan.notices[0].period, genre: "授業", priority: "○", href: "https://koan.osaka-u.ac.jp/notice?keijino=100" },
  ] });
  const unread = [{ courseId: "cle-0", courseName: "基礎神経科学", unreadCount: 2 },
    { courseId: "cle-1", courseName: "統計学", unreadCount: 1 },
    { courseId: "cle-2", courseName: "数学", unreadCount: 4 },
    { courseId: "cle-3", courseName: "情報科学", unreadCount: 3 }];
  Object.assign(value.cle, { messages: [unread[2], ...unread, unread[0]], unreadMessages: 14,
    courses: [...value.cle.courses, { courseId: "cle-2", name: "数学", timetableCode: "OLD", displayId: "2025-01-000001-A" }],
    announcements: [...value.cle.announcements, { id: "old", courseId: "cle-2", courseName: "数学", title: "前年度の連絡", created: "2030-01-01" }] });
  await page.setViewportSize({ width: 1440, height: 900 });
  await seed(page, value);
  await page.goto("/");
  const preview = page.getByRole("region", { name: "連絡", exact: true });
  await expect(preview.locator(".communication-item")).toHaveCount(4);
  await expect(preview.locator(".communication-item").nth(3)).toContainText(unread[1].courseName);
  await expect(preview).not.toContainText(/数学|情報科学|前年度の連絡|大学からの合成お知らせ/);
  const rows = preview.locator(".communication-item");
  await expect(rows.nth(0)).toContainText("未読メッセージ 2件");
  await expect(rows.nth(0).locator("time, .communication-date")).toHaveCount(0);
  await expect(rows.nth(1)).toContainText("統計学の重要連絡");
  await expect(rows.nth(1).locator("em")).toHaveText("重要");
  await expect(rows.nth(2)).toContainText("CLEからの授業連絡");
  await preview.getByRole("button", { name: /連絡一覧/ }).click();
  const list = page.getByRole("region", { name: "連絡一覧", exact: true });
  await expect(list.getByRole("button", { name: /件名だけの新しい案内/ })).toHaveCount(0);
  const allRows = list.locator(".communication-item");
  await expect(allRows).toHaveCount(4);
  await expect(allRows.nth(0)).toContainText("未読メッセージ 2件");
  await expect(allRows.nth(3)).toContainText("統計学の重要連絡");
  await expect(allRows.nth(2)).toContainText("CLEからの授業連絡");
  await expect(allRows.nth(1)).toContainText(unread[1].courseName);
  await expect(allRows.nth(3)).toBeInViewport();
  await expect(list).not.toContainText(/数学|情報科学|前年度の連絡|大学からの合成お知らせ/);
  await expect(list.getByText("未読メッセージ 2件", { exact: true })).toHaveCount(1);
});

test("benefits filter includes research candidates without extra classification labels", async ({ page }) => {
  const value = fixture();
  Object.assign(value.koan, { notices: [
    "学生向け無料講座の案内", "謝礼あり：実験参加者募集", "認知研究参加者募集", "旅費・謝金を受けるみなさまへ", "地域ボランティア募集", "無料をうたう詐欺への注意喚起",
  ].map((title, i) => ({ title, priority: "", href: `https://koan.osaka-u.ac.jp/fixture-benefit-${i}`, genre: "その他", unread: false, department: "全学", author: "担当係", period: "2026/09/05", live: true })) });
  await seed(page, value);
  await page.goto("/");
  await page.getByRole("button", { name: "掲示", exact: true }).click();
  await page.getByRole("button", { name: /^特典・謝礼/ }).click();
  await expect(page.locator(".desktop-notice-row")).toHaveCount(3);
  await expect(page.locator(".desktop-notice-row .row-subject")).toHaveText([
    "学生向け無料講座の案内全学 / 担当係",
    "謝礼あり：実験参加者募集全学 / 担当係",
    "認知研究参加者募集全学 / 担当係",
  ]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});


test("settings shows auth actions and keeps language available on both tabs", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await seed(page, fixture());
  await page.addInitScript(() => Object.defineProperty(window, "chrome", { configurable: true, value: { runtime: { sendMessage: async (message: { type: string }) => {
    if (message.type === "auth-settings") return { ok: true, configured: true, enabled: false, mfaEnabled: true, autoSubmit: true, idHint: "fixture" };
    if (message.type === "auth-get-secrets") return { ok: true, configured: true, totpSecret: "JBSWY3DPEHPK3PXP", temporaryCancelCode: "" };
    return { ok: true };
  } } } }));
  await page.goto("/");
  await page.getByRole("button", { name: "設定", exact: true }).click();
  const main = page.locator(".settings-container");
  await expect(main.locator(".settings-main").getByRole("heading", { level: 2 })).toHaveText(["自動ログイン", "二段階認証"]);
  await expect(page.getByRole("heading", { name: "現在の状態", exact: true })).toHaveCount(0);
  await expect(main.locator(".setting-state")).toHaveText(["保存済み", "登録済み"]);
  await expect(main.getByRole("button", { name: "キャッシュを削除", exact: true })).not.toBeVisible();
  await main.getByRole("tab", { name: "ログインと認証" }).press("ArrowRight");
  await expect(main.getByRole("tab", { name: "データ管理" })).toBeFocused();
  await expect(main.getByRole("button", { name: "キャッシュを削除", exact: true })).toBeInViewport();
  await expect(main.getByRole("combobox", { name: "表示言語" })).toBeVisible();
  await main.getByRole("tab", { name: "データ管理" }).press("Home");
  await expect(main.getByRole("tab", { name: "ログインと認証" })).toBeFocused();
  await expect(main.getByRole("button", { name: "キャッシュを削除", exact: true })).not.toBeVisible();
  await main.getByRole("button", { name: "ログイン情報を変更", exact: true }).click();
  await expect(page.getByLabel("大阪大学個人ID", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "キャンセル", exact: true }).click();
  await expect(page.getByLabel("大阪大学個人ID", { exact: true })).toHaveCount(0);
  await expect(main.locator(".auth-card")).toHaveCount(2);
  await main.screenshot({ animations: "disabled", path: testInfo.outputPath("settings.png") });
  await page.getByRole("button", { name: "ダークモードに切り替え" }).click();
  await main.screenshot({ animations: "disabled", path: testInfo.outputPath("settings-dark.png") });
  await expect(main.getByText(/共用PC/)).toBeVisible();
  const reset = main.getByRole("button", { name: "再設定" });
  const manual = page.getByRole("button", { name: "手動入力", exact: true });
  const key = page.getByLabel("手動入力用キー", { exact: true });
  await reset.click();
  await manual.click();
  await page.getByRole("dialog").screenshot({ animations: "disabled", path: testInfo.outputPath("manual.png") });
  await key.fill("fixture");
  await page.keyboard.press("Escape");
  await expect(reset).toBeFocused();
  await reset.click();
  await manual.click();
  await expect(key).toHaveValue("");
  await page.keyboard.press("Escape");
  await expectNoHorizontalOverflow(page);
});


test("academic links and known notices navigate without waiting for auth probes", async ({ page, context }) => {
  const value = courseOverviewFixture();
  value.koan.notices[0].priority = "○";
  value.koan.notices.push({ ...value.koan.notices[0], genre: "教務", title: "全学案内", href: "https://koan.osaka-u.ac.jp/notice?keijino=2" });
  await seed(page, value);
  await page.addInitScript(() => {
    (window as any).navigationChecks = [];
    Object.defineProperty(window, "chrome", { configurable: true, value: { runtime: { sendMessage: (message: { type: string }) => {
      if (message.type === "auth-settings") return Promise.resolve({ ok: true, configured: false, enabled: false });
      if (message.type === "auth-get-secrets") return Promise.resolve({ ok: true, configured: false });
      (window as any).navigationChecks.push(message.type);
      return new Promise(() => {}); // A stalled probe must not hold navigation hostage.
    } } } });
    localStorage.setItem("koan-plus-snapshot-lease-v1", JSON.stringify({ owner: "fixture-crawl", expiresAt: Date.now() + 60_000 }));
  });
  await context.route("https://www.cle.osaka-u.ac.jp/**", route => route.fulfill({ body: "Synthetic CLE destination" }));
  await context.route("https://koan.osaka-u.ac.jp/**", route => route.fulfill({ body: "Synthetic KOAN destination" }));
  await page.goto("/");
  const open = async (action: () => Promise<void>, expected: string) => {
    const nextPage = context.waitForEvent("page");
    await action();
    const popup = await nextPage;
    await expect(popup).toHaveURL(expected);
    expect(await popup.evaluate(() => window.opener === null)).toBe(true);
    await popup.close();
  };
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await open(() => page.getByRole("link", { name: /^CLE\s*（新しいタブで開きます）/ }).click(), "https://www.cle.osaka-u.ac.jp/ultra/messages");
  await page.getByRole("button", { name: "ホーム", exact: true }).click();
  await open(() => page.getByRole("region", { name: "連絡", exact: true }).getByRole("button", { name: /基礎神経科学 KOAN掲示/ }).click(), value.koan.notices[0].href);
  await page.getByRole("button", { name: "掲示", exact: true }).click();
  await open(() => page.locator(".desktop-notice-row").first().click(), value.koan.notices[1].href);
  expect(await page.evaluate(() => (window as any).navigationChecks)).toEqual([]);
});

test("empty pending list opens completed tasks and keeps keyboard focus in the list", async ({ page }) => {
  const value = courseOverviewFixture();
  value.cle.tasks.splice(1);
  await seed(page, value);
  await page.goto("/");
  await page.getByRole("button", { name: "課題", exact: true }).click();
  await page.getByRole("button", { name: "提出済み・採点済みを表示" }).click();
  const list = page.getByRole("region", { name: "課題一覧の表示領域" });
  await expect(list).toBeFocused();
  await expect(list.getByText("完了したレポート")).toBeVisible();
});

test("empty states distinguish verified zero, unfetched grades and unavailable selection", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const value = fixture();
  Object.assign(value.cle, { announcementsUpdatedAt: new Date().toISOString(), announcements: [], messagesComplete: true });
  await seed(page, value);
  await page.goto("/");
  await expect(page.locator(".next-actions").getByText("課題はありません", { exact: true })).toBeVisible();
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("01-home-empty.png") });
  await page.getByRole("button", { name: "授業", exact: true }).click();
  await expect(page.getByRole("heading", { name: "授業情報がありません" })).toBeVisible();
  await expect(page.getByText("授業を選択して詳細を表示")).toHaveCount(0);
  await page.getByRole("button", { name: "掲示", exact: true }).click();
  await expect(page.getByRole("heading", { name: "掲示はありません", exact: true })).toBeVisible();
  await expect(page.getByText("検索キーワードや絞り込み条件を変更してください。")).toHaveCount(0);
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("02-notices-empty.png") });
  await page.getByRole("button", { name: "成績", exact: true }).click();
  await expect(page.getByRole("heading", { name: "成績はまだ取得していません" })).toBeVisible();
  await expect(page.getByRole("button", { name: "成績を取得", exact: true })).toBeVisible();
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("03-grades-unfetched.png") });
});

test("unconfirmed course empty states retain their recovery guidance in both themes", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const value = fixture();
  Object.assign(value.koan, { courses: [{code: "C-1", departmentCode: "", year: "2026", title: "確認用の授業", day: "月", period: "1", teacherAndRoom: "教員 / A101", syllabusUrl: ""}] });
  await seed(page, value);
  await page.goto("/");
  await page.getByRole("button", { name: "授業", exact: true }).click();
  const outside = page.getByRole("region", { name: "時間割外の科目" });
  await expect(outside.getByRole("heading", { name: "時間割外の科目はありません" })).toBeVisible();
  const artwork = outside.locator(".empty-state-icon svg");
  await expect(artwork).toBeVisible();
  const pane = (await outside.boundingBox())!;
  const heading = (await outside.locator("h2").boundingBox())!;
  const picture = (await artwork.boundingBox())!;
  const copy = (await outside.locator(".empty-state-content").boundingBox())!;
  expect(picture.width).toBeGreaterThan(180);
  expect(picture.x + picture.width / 2).toBeCloseTo(pane.x + pane.width / 2, 0);
  expect((picture.y + copy.y + copy.height) / 2).toBeCloseTo((heading.y + heading.height + pane.y + pane.height) / 2, 0);
  await expect(outside.locator(".empty-state-desc")).toHaveCount(0);
  await expect(outside.getByRole("button")).toHaveCount(0);
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("outside-empty.png") });
  await page.getByRole("button", { name: /^確認用の授業、/ }).click();
  const panel = page.getByRole("tabpanel");
  await expect(panel.getByText("CLEの対応する授業が未確認です")).toBeVisible();
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("04-course-unconfirmed.png") });
  await page.getByRole("tab", { name: "連絡 件数未確認", exact: true }).click();
  await expect(panel.getByText("連絡はまだ取得していません")).toBeVisible();
  await page.getByRole("button", { name: "ダークモードに切り替え" }).click();
  const selected = page.getByRole("tab", { name: "連絡 件数未確認", exact: true, selected: true });
  await expect(selected).toHaveCSS("color", "rgb(180, 175, 240)");
  const tabs = page.getByRole("tablist", { name: "授業情報" });
  await expect.poll(() => tabs.evaluate(el => getComputedStyle(el, "::before").backgroundColor))
    .toBe("rgb(130, 123, 201)");
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("05-course-dark.png") });
});

test("a filtered zero explains filters rather than claiming no notices exist", async ({ page }) => {
  const value = fixture();
  Object.assign(value.koan, { notices: [{title: "合成の掲示", priority: "", href: "https://koan.osaka-u.ac.jp/fixture", genre: "教務", unread: false, department: "全学", author: "教務係", period: "2026/09/05", live: true}] });
  await seed(page, value);
  await page.goto("/");
  await page.getByRole("button", { name: "掲示", exact: true }).click();
  await page.getByRole("textbox", { name: "掲示を検索" }).fill("一致しない検索語");
  await expect(page.getByRole("heading", { name: "条件に一致する掲示はありません" })).toBeVisible();
  await expect(page.getByText("検索キーワードや絞り込み条件を変更してください。")).toBeVisible();
  await page.getByRole("textbox", { name: "掲示を検索" }).fill("");
  await expect(page.getByRole("button", { name: /合成の掲示/ })).toBeVisible();
});

test("settings deletion dialogs distinguish credentials from MFA and restore focus", async ({ page }, testInfo) => {
  await seed(page, fixture());
  await page.addInitScript(() => {
    Object.defineProperty(window, "chrome", { configurable: true, value: { runtime: {
      sendMessage: async ({ type }: { type: string }) => {
        if (type === "auth-settings") return { ok: true, configured: true, enabled: false, mfaEnabled: true, idHint: "fixture" };
        if (type === "auth-get-secrets") return { ok: true, configured: true, totpSecret: "JBSWY3DPEHPK3PXP" };
        return { ok: true };
      },
    } } });
  });
  await page.goto("/");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("設定").click();
  for (const [trigger, title, file] of [
    ["認証情報を削除", "認証情報を削除しますか", "credentials"],
    ["登録情報を削除", "二段階認証情報を削除しますか", "mfa"],
  ]) {
    const edit = button(file === "credentials" ? "ログイン情報を変更" : "再設定");
    await edit.click();
    await button(trigger).click();
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    await expect(dialog.getByRole("button", { name: "キャンセル" })).toBeFocused();
    await dialog.screenshot({ animations: "disabled", path: testInfo.outputPath(file + ".png") });
    await page.keyboard.press("Escape");
    await expect(button(trigger)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(edit).toBeFocused();
  }
});

test("MFA registration shows only the current step", async ({ page }, testInfo) => {
  await seed(page, fixture());
  await page.addInitScript(() => {
    Object.defineProperty(window, "chrome", { configurable: true, value: {
      runtime: { sendMessage: async ({ type }: { type: string }) => {
        if (type === "auth-settings") return { ok: true, configured: true, enabled: false, mfaEnabled: false };
        if (type === "auth-focus-pending-mfa") return new Promise(() => {});
        return { ok: true };
      } },
      tabs: { create() {} },
    } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("button", { name: "新しく登録する", exact: true }).click();
  await page.getByRole("button", { name: "二段階認証を自動登録する", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const heading = dialog.getByRole("heading", { level: 3 });
  await expect(heading).toHaveText(["二段階認証を自動登録します"]);
  await page.getByRole("dialog").screenshot({ animations: "disabled", path: testInfo.outputPath("consent.png") });
  for (const box of await dialog.getByRole("checkbox").all()) await box.check();
  await dialog.getByRole("button", { name: "登録を開始", exact: true }).click();
  await expect(heading).toHaveText(["二段階認証を登録中…"]);
});

async function openMfaSettings(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seed(page, fixture());
  await page.addInitScript(() => {
    Object.defineProperty(window, "chrome", { configurable: true, value: { runtime: { sendMessage: async (message: { type: string }) => {
      if (message.type === "auth-settings") return { ok: true, configured: true, enabled: false, mfaEnabled: true, autoSubmit: true, idHint: "fixture" };
      if (message.type === "auth-get-secrets") return { ok: true, configured: true, totpSecret: "JBSWY3DPEHPK3PXP", temporaryCancelCode: "DUMMY-CANCEL-0123456789" };
      return { ok: true };
    } } } });
    let writes = 0;
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { if (++writes > 1) throw new Error("fixture clipboard unavailable"); } } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "設定", exact: true }).click();
}

test("MFA QR is ready without fetching scripts after opening settings", async ({ page }) => {
  await openMfaSettings(page);
  await page.route("**/*.js*", route => route.abort());
  await page.getByRole("button", { name: "登録情報・QRコードを表示", exact: true }).click();
  await expect(page.locator(".qr-box canvas")).toHaveJSProperty("width", 200);
});

test("MFA QR drawing failure offers manual setup and retries on a fresh canvas", async ({ page }) => {
  await openMfaSettings(page);
  const errors: string[] = [];
  page.on("console", message => { if (message.type() === "error") errors.push(message.type()); });
  await page.evaluate(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: Parameters<typeof original>) {
      if (this.closest(".qr-box")) return null;
      return original.apply(this, args);
    } as typeof original;
    Object.assign(window, { restoreCanvas: () => { HTMLCanvasElement.prototype.getContext = original; } });
  });
  await page.getByRole("button", { name: "登録情報・QRコードを表示", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "登録情報・QRコード", exact: true });
  await expect(dialog.getByRole("alert")).toContainText("QRコードを表示できませんでした");
  await expect(dialog.getByRole("button", { name: "手動入力用キーを表示" })).toBeEnabled();
  await page.evaluate(() => (window as Window & { restoreCanvas(): void }).restoreCanvas());
  await dialog.getByRole("button", { name: "再試行" }).click();
  await expect(dialog.locator(".qr-box canvas")).toHaveJSProperty("width", 200);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("MFA QR dialog keeps copy feedback inside and masks secrets again after closing", async ({ page }, testInfo) => {
  await openMfaSettings(page);
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("settings-collapsed.png") });
  const open = page.getByRole("button", { name: "登録情報・QRコードを表示", exact: true });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "登録情報・QRコード", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { level: 3 })).toHaveText(["登録情報・QRコード"]);
  await expect(dialog.getByRole("img", { name: /二段階認証登録用QRコード/ })).toHaveJSProperty("width", 200);
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("mfa-qr.png") });
  await dialog.getByRole("button", { name: "手動入力用キーをコピー", exact: true }).click();
  await expect(dialog.getByRole("status")).toHaveText("手動入力用キーをコピーしました。");
  await dialog.getByRole("button", { name: "手動入力用キーを表示", exact: true }).click();
  await expect(dialog.getByText("JBSWY3DPEHPK3PXP", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "一時解除コードを表示", exact: true }).click();
  await expect(dialog.getByText("DUMMY-CANCEL-0123456789", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "一時解除コードをコピー", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("コピーできませんでした");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();
  await open.click();
  await expect(dialog.getByText("JBSWY3DPEHPK3PXP", { exact: true })).not.toBeVisible();
  await expect(dialog.getByText("DUMMY-CANCEL-0123456789", { exact: true })).not.toBeVisible();
  await expect(dialog.getByRole("status")).toBeEmpty();
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
  await page.getByRole("button", { name: "ダークモードに切り替え" }).click();
  await open.click();
  await expect(dialog.locator(".qr-box")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("mfa-qr-dark.png") });
});

for (const allowTechnicalData of [false, true]) {
  test(`Firefox contact link respects technical data consent (${allowTechnicalData}) without replacing the dashboard`, async ({ page, context }) => {
    await seed(page, fixture());
    await context.route("https://docs.google.com/**", route => route.fulfill({ contentType: "text/html", body: "<p>Synthetic contact form</p>" }));
    await page.addInitScript(allowed => {
      Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Synthetic Firefox test" });
      Object.defineProperty(window, "chrome", { configurable: true, value: {
        runtime: {
          getURL: () => "moz-extension://synthetic-uuid/",
          getManifest: () => ({ version: "1.5.0" }),
          sendMessage: async () => ({ ok: true, configured: false, enabled: false, mfaEnabled: false }),
        },
        permissions: { getAll: async () => ({ data_collection: allowed ? ["technicalAndInteraction"] : [] }) },
      } });
    }, allowTechnicalData);
    await page.goto("/");
    await page.getByRole("button", { name: "設定", exact: true }).click();
    await page.evaluate(() => {
      const permissions = (window as any).chrome.permissions;
      const original = permissions.getAll;
      permissions.getAll = () => new Promise(resolve => {
        (window as any).releaseContact = () => resolve(original());
      });
    });
    const dashboardUrl = page.url();
    const [popup] = await Promise.all([
      page.waitForEvent("popup"),
      page.getByRole("link", { name: "お問い合わせ" }).click(),
    ]);
    await expect(popup.getByRole("status")).toContainText("お問い合わせフォームを開いています…");
    await page.evaluate(() => (window as any).releaseContact());
    await expect.poll(() => popup.url()).toContain("docs.google.com/forms/");
    const params = new URL(popup.url()).searchParams;
    expect(params.get("entry.206461699")).toBe("1.5.0");
    expect(params.get("entry.673140482")).toBe(allowTechnicalData ? "Synthetic Firefox test" : null);
    expect(page.url()).toBe(dashboardUrl);
    await popup.close();
  });
}

test("both switch labels wait for storage and retain the saved value on failure", async ({ page }) => {
  await seed(page, fixture());
  await page.addInitScript(() => {
    const settings = { ok: true, configured: true, enabled: false, mfaEnabled: true };
    Object.defineProperty(window, "chrome", { configurable: true, value: { runtime: {
      sendMessage: async ({ type }: { type: string }) => {
        if (type === "auth-settings") return settings;
        if (type === "auth-get-secrets") return { ...settings, totpSecret: "SYNTHETIC" };
        if (type === "auth-save") {
          await new Promise<void>(resolve => window.addEventListener("finish-save", () => resolve(), { once: true }));
          return { ok: false, error: "synthetic failure" };
        }
        return { ok: true };
      },
    } } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "設定", exact: true }).click();
  for (const [index, checked] of [false, true].entries()) {
    const row = page.locator(".toggle-heading").nth(index);
    const input = row.getByRole("checkbox");
    await expect(input).toBeEnabled();
    await row.locator("p").first().click();
    await expect(input).toBeDisabled();
    await expect(input).toBeChecked({ checked });
    await page.evaluate(() => window.dispatchEvent(new Event("finish-save")));
    await expect(input).toBeEnabled();
    await expect(input).toBeChecked({ checked });
  }
});

test("stale assignments stay distinguishable from fresh messages and notices allow immediate manual updates", async ({ page }) => {
  const value = fixture();
  value.cle.tasksUpdatedAt = new Date(Date.now() - 60 * 60_000).toISOString();
  await seed(page, value);
  await page.goto("/");
  const details = page.locator(".sync-details");
  await expect(details.locator("summary")).toContainText("一部の情報が古くなっています");
  await details.locator("summary").click();
  const row = (title: string) => details.locator(".sync-times > div").filter({ hasText: title });
  await expect(row("課題")).toContainText("要更新");
  await expect(row("CLEメッセージ")).not.toContainText("要更新");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "掲示", exact: true }).click();
  await expect(page.locator(".update-group > button")).toBeEnabled();
  await expect(page.locator(".update-group > button")).toHaveAccessibleName("更新");
});

test("selective cache removal keeps the timetable and the current settings view", async ({ page }) => {
  await seedOnce(page, courseOverviewFixture());
  await page.goto("/");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("設定").click();
  await page.locator(".storage-management-summary").click();
  await button("キャッシュを削除").click();
  const dialog = page.getByRole("dialog");
  for (const name of ["KOAN", "成績", "資料"]) await dialog.getByRole("checkbox", { name }).uncheck();
  await button("選択したデータを削除").click();
  await expect(button("キャッシュを削除")).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), CLE_CACHE_KEY)).toBeNull();
  expect(await page.evaluate(key => localStorage.getItem(key), KOAN_CACHE_KEY)).not.toBeNull();
  await button("授業").click();
  await expect(page.getByRole("button", { name: /基礎神経科学/ }).first()).toBeVisible();
});

test("weekly grid stays fixed and separates intensive, Sunday and unscheduled classes", async ({ page }) => {
  const value = courseOverviewFixture();
  const base = { departmentCode: "", year: "2026", syllabusUrl: "", day: "", period: "", teacherAndRoom: "" };
  Object.assign(value.koan, { courses: [
    { ...base, code: "FIX-1", title: "合成集中", teacher: "", room: "オンライン", isIntensive: true },
    { ...base, code: "FIX-2", title: "合成日曜", day: "日", period: "2" },
    { ...base, code: "FIX-3", title: "合成未定" },
    { ...base, code: "FIX-4", title: "合成通常", day: "月", period: "1" },
  ] });
  await seed(page, value);
  await page.goto("/");
  await page.getByRole("button", { name: "授業", exact: true }).click();
  const grid = page.getByRole("table", { name: "授業時間割" });
  await expect(grid.getByRole("rowheader")).toHaveCount(1);
  await expect(grid.getByRole("cell")).toHaveCount(5);
  const outside = page.locator(".outside-course");
  await expect(outside.filter({ hasText: "合成未定" })).toContainText("曜日時限未定");
  await expect(outside.filter({ hasText: "合成日曜" })).toContainText("日曜授業");
  const intensive = outside.filter({ hasText: "合成集中" });
  await expect(intensive).toContainText("集中講義");
  await intensive.click();
  const meta = page.locator(".desktop-course-meta");
  await expect(meta.locator("div").filter({ hasText: "教室" })).toContainText("オンライン");
  await expect(meta.locator("div").filter({ hasText: "教員" })).toContainText("未取得");
  await expect(grid.getByRole("cell")).toHaveCount(5);
});
