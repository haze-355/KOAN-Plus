import { expect, test, type Page } from "@playwright/test";
import { CLE_CACHE_KEY, GRADES_CACHE_KEY, KOAN_CACHE_KEY, ONBOARDING_KEY, PRIVACY_VERSION, TERMS_VERSION } from "../src/storage";
import { BOARD_URL, CREDIT_STATUS_URL, GRADE_HISTORY_URL, GENRES, NOTICE_SNAPSHOT_VERSION, PORTAL_URL } from "../src/koan";
import { SYNC_STATE_KEY } from "../src/sync";

// Only synthetic records and responses. No university session is used.
async function setup(page: Page, options: {
  koanWait?: number; auto?: boolean; gradesAge?: number; noticesAge?: number; recentAge?: number; hidden?: boolean;
  failGrades?: boolean; emptyGrades?: boolean; holdGrades?: boolean; mfaEnabled?: boolean;
  holdKoanAuth?: boolean; holdCleAuth?: boolean; unconfirmedLogin?: boolean; koanAuthError?: string; cleAuthError?: string; cleMessagesAge?: number;
  cleMessageWarning?: boolean; cleMessageRecovery?: boolean; cleTerminalLoop?: boolean;
  announcementCourse?: boolean; sampleGradeCourse?: boolean; coldDashboard?: boolean; holdCalendar?: boolean; materialDuringSync?: boolean;
} = {}) {
  await page.addInitScript(({ keys, options, versions }) => {
    const now = new Date().toISOString();
    const before = (age = 0) => new Date(Date.now() - age).toISOString();
    if (!localStorage.getItem("sync-fixture")) {
      localStorage.setItem("sync-fixture", "1");
      localStorage.setItem(keys.onboarding, JSON.stringify({ completed: true, termsVersion: versions.terms, privacyVersion: versions.privacy, acceptedAt: now }));
      localStorage.setItem(keys.koan, JSON.stringify({
        schedule: [], courses: [], changes: [], surveys: [], notices: [], lightUpdatedAt: now,
        snapshotVersion: 2, snapshotComplete: true, snapshotUpdatedAt: before(options.noticesAge),
        scheduleUpdatedAt: now, futureScheduleUpdatedAt: now, coursesUpdatedAt: now,
        changesUpdatedAt: before(options.recentAge), futureChangesUpdatedAt: now,
        surveysUpdatedAt: now, noticesUpdatedAt: before(options.recentAge), warnings: [],
      }));
      localStorage.setItem(keys.cle, JSON.stringify({
        courses: [], tasks: [], messages: options.cleMessageWarning ? [{ courseId: "cached-course", courseName: "保存済み連絡", unreadCount: 2 }] : [], unreadMessages: options.cleMessageWarning ? 2 : 0, updatedAt: now,
        coursesUpdatedAt: now, tasksUpdatedAt: now, messagesUpdatedAt: before(options.cleMessagesAge ?? (options.cleMessageWarning ? 120_000 : 0)), taskStatusesUpdatedAt: now,
        taskScopeVersion: 3, announcements: [], announcementsPendingCount: 0, warnings: [],
        messagesComplete: !options.cleMessageRecovery,
      }));
      // Home only shows CLE communications matched to a KOAN registration.
      const courseId = options.materialDuringSync ? "fixture" : options.cleMessageWarning ? "cached-course"
        : options.cleTerminalLoop ? "terminal-course" : options.announcementCourse ? "course" : null;
      if (courseId) {
        const koan = JSON.parse(localStorage.getItem(keys.koan)!);
        koan.courses = [{ code: "123456", departmentCode: "", year: "2026", title: "合成同期授業",
          day: "月", period: "1", teacherAndRoom: "", syllabusUrl: "" }];
        localStorage.setItem(keys.koan, JSON.stringify(koan));
        const cle = JSON.parse(localStorage.getItem(keys.cle)!);
        cle.courses = [{ courseId, timetableCode: "123456", displayId: "2026-01-123456-TEST", name: "合成同期授業", available: true }];
        if (options.materialDuringSync) cle.tasksUpdatedAt = null;
        localStorage.setItem(keys.cle, JSON.stringify(cle));
      }
      if (options.coldDashboard) {
        localStorage.removeItem(keys.koan);
        localStorage.removeItem(keys.cle);
      }
      if (!options.emptyGrades) localStorage.setItem(keys.grades, JSON.stringify({
        creditsTotal: 42, cumulativeGpa: "3.25", termGpas: [], groups: [], courses: [], history: [], updatedAt: before(options.gradesAge),
      }));
    }
    const state = window as any;
    state.syncCalls = [];
    state.syncMessages = [];
    state.failGrades = Boolean(options.failGrades);
    state.holdGrades = Boolean(options.holdGrades);
    state.autoSyncEnabled = options.auto !== false;
    state.loginReady = true;
    if (options.hidden) Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    const table = (headers: string[], row: string[] = []) => `<table><thead><tr>${headers.map((header) => `<th>${header}</th>`).join("")}</tr></thead><tbody>${row.length ? `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>` : ""}</tbody></table>`;
    const creditRow = options.sampleGradeCourse ? ["", "架空の区分", "合成小区分", "合成科目", "", "", "2", "2026", "秋", "A", "合"] : [];
    const gradeResult = table(["時間割コード", "開講科目名", "教員氏名", "評語", "合否"]) + table(["科目詳細区分", "科目小区分", "科目名", "単位数", "合否"], creditRow) + "<table><tr><th>修得単位数</th><td>48</td></tr></table>";
    const listeners = new Set<Function>();
    const waitKey = "koan-plus-server-waits-v1";
    let waits = { koan: options.koanWait ? Date.now() + options.koanWait : 0, cle: 0 };
    state.setServerWaits = (value: typeof waits) => {
      waits = value;
      for (const listener of listeners) listener({ [waitKey]: { newValue: waits } }, "local");
    };
    const storage = {
      local: { get: async (key: string) => key === waitKey ? { [key]: waits } : {} },
      onChanged: {
        addListener: (listener: Function) => listeners.add(listener),
        removeListener: (listener: Function) => listeners.delete(listener),
      },
    };
    Object.defineProperty(window, "chrome", { configurable: true, value: { storage, runtime: { sendMessage: async (message: any) => {
      state.syncCalls.push(message.type);
      state.syncMessages.push(message);
      if (message.type === "auth-settings") return { ok: true, configured: true, enabled: state.autoSyncEnabled, mfaEnabled: options.mfaEnabled ?? true, autoSubmit: true, idHint: "fixture" };
      if (message.type === "auth-release-grade-tabs") return { ok: true };
      if (message.type === "auth-check-login") return {
        ok: true, koanLoggedIn: state.loginReady && message.koan !== false, cleLoggedIn: state.loginReady && message.cle !== false,
        ...(state.loginReady && message.requireKoanTab ? { koanTabId: 9 } : {}),
        ...state.verifiedDashboardLogin,
      };
      if (message.type === "auth-ensure-koan") {
        if (options.unconfirmedLogin && !state.confirmed) return { ok: false, kind: "submission" };
        if (options.holdKoanAuth) await new Promise((resolve) => { state.releaseKoanAuth = resolve; });
        if (options.koanAuthError) return { ok: false, error: options.koanAuthError };
        return { ok: true, tabId: 1, portalHtml: '<div id="portal-body"></div>', portalUrl: "https://koan.osaka-u.ac.jp/campusweb/campusportal.do?page=main" };
      }
      if (message.type === "auth-ensure-cle") {
        if (options.unconfirmedLogin && !state.confirmed) return { ok: false, kind: "submission" };
        if (options.holdCleAuth) await new Promise(resolve => { state.releaseCleAuth = resolve; });
        if (options.cleAuthError) return { ok: false, error: options.cleAuthError };
        return { ok: true, tabId: 2 };
      }
      if (message.type === "koan-fetch") {
        if (state.holdGrades) await new Promise((resolve) => { state.releaseGrades = resolve; });
        if (state.failGrades) return { ok: false, error: "fixture grade unavailable" };
        return { ok: true, tabId: 1, response: { ok: true, status: 200, url: message.request.url,
          text: message.request.options?.method === "POST" ? gradeResult : '<form><input name="_flowExecutionKey" value="fixture-flow"></form>',
        } };
      }
      if (message.type === "cle-fetch") {
        const url = new URL(message.request.url);
        if (options.coldDashboard && options.holdCalendar && url.pathname.endsWith("/users/me/courses")) {
          const results = [{ courseId: "fixture", course: { courseId: "2026-01-123456-TEST", name: "合成同期授業" } }];
          return { ok: true, response: { ok: true, status: 200, text: JSON.stringify({ results, paging: { nextPage: null } }) } };
        }
        if (options.materialDuringSync && url.pathname.endsWith("/fixture/contents")) {
          await new Promise(resolve => { state.releaseMaterials = resolve; });
        }
        if (options.holdCalendar && url.pathname.endsWith("/calendars/items")) {
          await new Promise(resolve => { state.releaseCalendar = resolve; });
        }
        if (options.holdCalendar && url.pathname.endsWith("/messages/summary")) {
          const results = [{ courseId: "fixture", courseName: "先着した合成連絡", numUnreadMessages: 1 }];
          return { ok: true, response: { ok: true, status: 200, text: JSON.stringify({ results, paging: { nextPage: null } }) } };
        }
        if (options.cleTerminalLoop && url.pathname.includes("/messages/summary")) {
          const offset = Number(url.searchParams.get("offset") || 0);
          const limit = Number(url.searchParams.get("limit") || 100);
          return { ok: true, response: { ok: true, status: 200, text: JSON.stringify({
            results: offset === 0 ? [{ courseId: "terminal-course", courseName: "終端検証科目", numUnreadMessages: 2 }] : [],
            paging: { offset, limit: limit === 1 ? 1 : 25, nextPage: `/learn/api/v1/messages/summary?offset=1&limit=${limit}` },
          }) } };
        }
        if (options.cleMessageRecovery && url.pathname.includes("/messages/summary")) {
          const offset = Number(url.searchParams.get("offset") || 0);
          return { ok: true, response: { ok: true, status: 200, text: JSON.stringify({
            results: offset < 17 ? [{ courseId: `recovery-${offset}`, courseName: `確認用科目${offset}`, numUnreadMessages: 1 }] : [],
            paging: { nextPage: offset < 17 ? `/learn/api/v1/messages/summary?offset=${offset}&limit=100` : null },
          }) } };
        }
        if (options.cleMessageWarning && url.pathname.includes("/messages/summary")) {
          const offset = Number(url.searchParams.get("offset") || 0);
          return {
            ok: true,
            response: {
              ok: true,
              status: 200,
              text: JSON.stringify({
                results: [{ courseId: `fetched-${offset}`, courseName: "取得途中の科目", numUnreadMessages: 1 }],
                paging: { nextPage: `/learn/api/v1/messages/summary?offset=${offset + 100}&limit=100` },
              }),
            },
          };
        }
        return { ok: true, response: { ok: true, status: 200, text: '{"results":[]}' } };
      }
      return { ok: true };
    } } } });
  }, { keys: { onboarding: ONBOARDING_KEY, koan: KOAN_CACHE_KEY, cle: CLE_CACHE_KEY, grades: GRADES_CACHE_KEY }, options, versions: { terms: TERMS_VERSION, privacy: PRIVACY_VERSION } });
  const requests: string[] = [];
  await page.route("https://koan.osaka-u.ac.jp/**", async (route) => {
    const url = route.request().url();
    // Exercise the verified-tab fallback after both direct grade probes require login.
    if ([GRADE_HISTORY_URL, CREDIT_STATUS_URL].includes(url)) {
      return route.fulfill({ status: 401, body: "" });
    }
    requests.push(url);
    if (options.coldDashboard && options.holdCalendar && url.includes("RSW0001000")) {
      await route.fulfill({ contentType: "text/html", body: `<table class="rishu-koma">
        <tr><th>Period</th><th>Mon</th></tr><tr><td>1</td><td><table>
          <tr><td><a onclick="syllabusRefer('2026','01','123456')">123456</a></td></tr><tr><td>合成同期授業</td></tr></table></td></tr></table>` });
      return;
    }
    const root = GENRES.map((genre, i) => `<a href="?fixtureGenre=${i}">${genre}</a>`).join("");
    await route.fulfill({ status: 200, contentType: "text/html", body: url.includes("fixtureGenre=") ? '<form id="keijiReferForm"><p>掲示はありません</p></form>' : url.includes("KHW0001100") ? '<table class="kyuko-kyukohoko"></table>' : root });
  });
  // Catch any accidental real upstream request in new/changed code paths.
  await page.route("https://www.cle.osaka-u.ac.jp/**", (route) => route.abort());
  return requests;
}
async function calls(page: Page, type: string) {
  return page.evaluate((type) => (window as any).syncCalls.filter((value: string) => value === type).length, type);
}
async function gradesCredits(page: Page) {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "{}").creditsTotal, GRADES_CACHE_KEY);
}
async function dashboardSyncState(page: Page) {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "{}"), SYNC_STATE_KEY);
}

async function expectOwnCacheWriteIsReused(page: Page, key: string) {
  await expect(page.locator(".app-topbar")).not.toHaveClass(/is-syncing/);
  const reparses = await page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    const parse = JSON.parse;
    let count = 0;
    JSON.parse = (text, reviver) => {
      if (text === raw) count += 1;
      return parse(text, reviver);
    };
    try {
      window.dispatchEvent(new StorageEvent("storage", { key, newValue: raw }));
      return count;
    } finally {
      JSON.parse = parse;
    }
  }, key);
  expect(reparses).toBe(0);
}

test("grades only probe KOAN and reuse the verified tab and compacted cache", async ({ page }) => {
  const probes: string[] = [];
  page.on("request", request => {
    if ([GRADE_HISTORY_URL, CREDIT_STATUS_URL].includes(request.url())) probes.push(request.url());
  });
  await setup(page, { auto: false, emptyGrades: true, sampleGradeCourse: true });
  await page.goto("/");
  await page.getByRole("button", { name: "成績", exact: true }).click();
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await expect(page.getByRole("region", { name: "科目小区分" }).getByRole("button", { name: /合成小区分/ })).toBeVisible();
  const messages = await page.evaluate(() => (window as any).syncMessages);
  expect(messages.filter((message: { type: string }) => message.type === "auth-check-login")).toEqual([
    { type: "auth-check-login", koan: true, cle: false, includePortalHtml: false, requireKoanTab: true },
  ]);
  expect(await calls(page, "auth-release-grade-tabs")).toBe(1);
  expect(probes.sort()).toEqual([GRADE_HISTORY_URL, CREDIT_STATUS_URL].sort());
  expect(messages.find((message: { type: string }) => message.type === "koan-fetch")).toMatchObject({ tabId: 9 });
  expect(await calls(page, "auth-ensure-koan")).toBe(0);
  expect(await calls(page, "auth-ensure-cle")).toBe(0);

  const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), GRADES_CACHE_KEY);
  expect(stored.courses).toHaveLength(1);
  expect(stored).not.toHaveProperty("groups");
  await expectOwnCacheWriteIsReused(page, GRADES_CACHE_KEY);
  await page.reload();
  await page.getByRole("button", { name: "成績", exact: true }).click();
  await expect(page.getByRole("region", { name: "科目小区分" }).getByRole("button", { name: /合成小区分/ })).toBeVisible();
});

test("dashboard reuses manual auth results and loads compacted CLE announcements after reload", async ({ page }) => {
  const requests = await setup(page, { auto: false, announcementCourse: true, recentAge: 120_000, cleMessagesAge: 120_000 });
  await page.goto("/");
  await page.evaluate((key) => {
    const state = window as any;
    state.verifiedDashboardLogin = {
      portalHtml: '<div id="portal-body"></div>',
      portalUrl: "https://koan.osaka-u.ac.jp/campusweb/fixture",
      cleTabId: 7,
    };
    const cache = JSON.parse(localStorage.getItem(key)!);
    const created = new Date().toISOString();
    const announcement = { id: "notice", courseId: "course", courseName: "合成科目",
      title: "合成CLE連絡", body: "<p>合成の本文</p>", created };
    cache.announcements = [announcement];
    cache.announcementCourses = { course: { announcements: [announcement], updatedAt: created } };
    localStorage.setItem(key, JSON.stringify(cache));
  }, CLE_CACHE_KEY);
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).announcements, CLE_CACHE_KEY)).toBeUndefined();
  expect(requests.some((url) => url.includes("campusportal.do"))).toBe(false);
  expect(await calls(page, "auth-ensure-koan")).toBe(0);
  expect(await calls(page, "auth-ensure-cle")).toBe(0);
  const message = await page.evaluate(() => (window as any).syncMessages.find((item: { type: string }) => item.type === "cle-fetch"));
  expect(message).toMatchObject({ tabId: 7 });
  await expectOwnCacheWriteIsReused(page, CLE_CACHE_KEY);
  await page.reload();
  await expect(page.getByText("合成CLE連絡", { exact: true })).toBeVisible();
});

test("fresh results allow manual checks and reloads use cache without authentication or upstream requests", async ({ page }) => {
  const requests = await setup(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "ホーム", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "更新", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "成績", exact: true }).click();
  await expect(page.getByRole("button", { name: "更新", exact: true })).toBeEnabled();
  await page.reload();
  await expect(page.getByRole("heading", { name: "ホーム", exact: true })).toBeVisible();
  expect(await calls(page, "auth-ensure-koan")).toBe(0);
  expect(await calls(page, "auth-ensure-cle")).toBe(0);
  expect(requests).toEqual([]);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("manual refresh checks recent KOAN and CLE data twice without a cooldown", async ({ page }) => {
  const requests = await setup(page, { recentAge: 120_000 });
  await page.goto("/");
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await expect.poll(() => requests.length).toBe(2);
  await expect(page.getByRole("button", { name: "更新", exact: true })).toBeEnabled();
  expect(requests.some((url) => url.includes("KJW0001100"))).toBe(true);
  expect(requests.some((url) => url.includes("KHW0001100"))).toBe(true);
  expect(await calls(page, "auth-ensure-cle")).toBe(1);
  const refresh = page.locator(".update-group > button");
  await expect(refresh).toHaveText("更新");
  await refresh.click();
  await expect.poll(() => requests.length).toBe(4);
  await expect(refresh).toBeEnabled();
  expect(await calls(page, "auth-ensure-cle")).toBe(2);
  const urls = await page.evaluate(() => (window as any).syncMessages.filter((m: any) =>
    m.type === "cle-fetch").map((m: any) => new URL(m.request.url).pathname));
  for (const path of ["/messages/summary", "/calendars/items"]) {
    expect(urls.filter((url: string) => url.endsWith(path))).toHaveLength(2);
  }
});

test("grades and bulletin snapshots sync automatically without opening their pages", async ({ page }) => {
  const requests = await setup(page, { gradesAge: 7 * 3600_000, noticesAge: 7 * 3600_000 });
  await page.goto("/");
  await expect.poll(() => gradesCredits(page)).toBe(48);
  await expect.poll(() => page.evaluate((key) => Date.now() - Date.parse(JSON.parse(localStorage.getItem(key)!).snapshotUpdatedAt), KOAN_CACHE_KEY), { timeout: 25_000 }).toBeLessThan(60_000);
  expect(await calls(page, "koan-fetch")).toBe(4);
  expect(requests).toHaveLength(GENRES.length + 1);
  await expect(page.getByRole("heading", { name: "ホーム", exact: true })).toBeVisible();
  await page.screenshot({ path: "test-results/sync-home.png", fullPage: true });
});

test("hidden and offline pages wait until visible and connected", async ({ page, context }) => {
  await setup(page, { hidden: true, gradesAge: 7 * 3600_000 });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "ホーム", exact: true })).toBeVisible();
  expect(await calls(page, "auth-ensure-koan")).toBe(0);
  await context.setOffline(true);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const syncDetails = page.locator(".sync-details");
  await expect(syncDetails.locator("summary")).toContainText("オフライン · 保存済みを表示");
  await expect(page.locator(".offline-banner")).toHaveCount(0);
  await syncDetails.locator("summary").click();
  await expect(page.locator(".update-group > button")).toBeDisabled();
  await expect(syncDetails.locator(".sync-offline-note")).toBeVisible();
  await expect(syncDetails.locator(".sync-offline-note")).toContainText("接続後");
  await page.keyboard.press("Escape");
  await expect(syncDetails).not.toHaveAttribute("open", "");
  expect(await calls(page, "auth-ensure-koan")).toBe(0);
  await context.setOffline(false);
  await expect.poll(() => gradesCredits(page)).toBe(48);
});

test("cached content keeps a sync warning in the consolidated header only", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setup(page, { auto: false, cleMessageWarning: true });
  await page.goto("/");

  await expect(page.getByText("保存済み連絡", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await expect(page.getByText("保存済み連絡", { exact: true })).toBeVisible();
  await expect(page.locator("main .page-source-status, main .source-status-strip")).toHaveCount(0);
  await expect(page.locator("main [role=alert]")).toHaveCount(0);

  const details = page.locator(".sync-details");
  await expect(details.locator("summary")).toContainText("同期の詳細", { timeout: 25_000 });
  await expect(details.locator("summary")).toContainText("一部の情報を更新できませんでした");
  await details.locator("summary").click();
  await expect(details.locator(".source-status")).toHaveCount(4);
  await expect(details.locator(".source-status-partial")).toBeVisible();
  await expect(details.locator(".source-status-partial button")).toBeEnabled();
  await expect(details.locator(".source-status-partial .source-status-message")).toHaveCount(1);
  await expect(details.locator(".source-status-partial .source-status-message")).toContainText("メッセージ");
  await expect(page.locator("main").getByText(/一部未取得|取得済み分だけ/, { exact: false })).toHaveCount(0);
  await expect(page.locator("header").getByText("一部の情報を更新できませんでした", { exact: true })).toHaveCount(1);
  await page.screenshot({ path: "/tmp/koan-header-desktop.png", fullPage: false });
});

test("message recovery reads all seventeen pages in one pass", async ({ page }) => {
  await page.clock.install();
  await setup(page, { cleMessageRecovery: true });
  await page.goto("/");
  const cache = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "{}"), CLE_CACHE_KEY);
  const failures = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "{}").dashboard?.failures, SYNC_STATE_KEY);

  await expect.poll(async () => (await cache()).messagesComplete).toBe(true);
  const result = await cache();
  expect(result.messagesNextPage).toBeNull();
  expect(result.unreadMessages).toBe(17);
  expect(result.messages.map((item: { courseId: string }) => item.courseId).sort()).toEqual(
    Array.from({ length: 17 }, (_, i) => `recovery-${i}`).sort(),
  );
  expect(result.warnings).toEqual([]);
  await expect.poll(failures).toBe(0);
});

test("failed auto sync preserves grades and backs off across focus and reload", async ({ page }) => {
  await page.clock.install();
  await setup(page, { gradesAge: 7 * 3600_000, failGrades: true });
  await page.goto("/");
  await expect.poll(() => calls(page, "koan-fetch")).toBe(1);
  await expect.poll(() => calls(page, "auth-release-grade-tabs")).toBe(1);
  await page.getByRole("button", { name: "成績", exact: true }).click();
  await expect(page.getByText("42", { exact: true })).toBeVisible();
  await page.clock.fastForward(90_000);
  await page.evaluate(() => { window.dispatchEvent(new Event("focus")); });
  expect(await calls(page, "koan-fetch")).toBe(1);
  await page.reload();
  await expect(page.getByRole("heading", { name: "ホーム", exact: true })).toBeVisible();
  expect(await calls(page, "koan-fetch")).toBe(0);
  await page.evaluate(() => { (window as any).failGrades = false; });
  await page.clock.fastForward(60_000);
  await expect.poll(() => gradesCredits(page)).toBe(48);
});

test("simultaneous tabs share the grade result instead of fetching it twice", async ({ page, context }) => {
  await setup(page, { auto: false, gradesAge: 7 * 3600_000 });
  await page.goto("/");
  await page.getByRole("button", { name: "成績", exact: true }).click();
  await page.evaluate(() => { (window as any).holdGrades = true; });
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await expect.poll(() => calls(page, "koan-fetch")).toBe(1);
  const second = await context.newPage();
  await setup(second, { gradesAge: 7 * 3600_000 });
  await second.goto("/");
  await second.getByRole("button", { name: "成績", exact: true }).click();
  await expect(second.locator(".update-group > button")).toHaveText("更新中…");
  expect(await calls(second, "koan-fetch")).toBe(0);
  await page.evaluate(() => { (window as any).holdGrades = false; (window as any).releaseGrades(); });
  await expect(second.getByText("48", { exact: true })).toBeVisible();
  await expect(second.locator(".update-group > button")).toBeEnabled();
  expect(await calls(page, "koan-fetch")).toBe(4);
  expect(await calls(second, "koan-fetch")).toBe(0);
});

test("manual refresh becomes available when the rolling brake expires", async ({ page }) => {
  await page.clock.install();
  await setup(page, { auto: false, gradesAge: 120_000 });
  // Seed before the first render reads refresh availability. Same-tab storage writes do not fire a storage event.
  await page.addInitScript((key) => {
    const manualRuns = Array(10).fill(Date.now() - 270_000);
    localStorage.setItem(key, JSON.stringify({ grades: { retryAt: 0, failures: 0, manualRuns } }));
  }, SYNC_STATE_KEY);
  await page.goto("/");
  await page.getByRole("button", { name: "成績", exact: true }).click();
  const refresh = page.getByRole("button", { name: "更新", exact: true });
  await expect(refresh).toBeDisabled();
  await expect(refresh).toContainText("更新可能時刻");
  await expect(page.getByText("保存済みを表示中 · 自動で再試行")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(await calls(page, "auth-ensure-koan")).toBe(0);
  await page.clock.fastForward(31_000);
  await expect(refresh).toBeEnabled();
  expect(await calls(page, "auth-ensure-koan")).toBe(0);
  await refresh.click();
  await expect.poll(() => gradesCredits(page)).toBe(48);
});

test("first-load placeholders allow navigation and preserve background progress", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setup(page, { auto: false, emptyGrades: true });
  await page.goto("/");
  await page.evaluate(() => { (window as any).holdGrades = true; });
  await page.getByRole("button", { name: "成績", exact: true }).click();
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await expect(page.locator(".loading-placeholder")).toBeVisible();
  await expect(page.locator(".loading-placeholder .empty-state-desc")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "test-results/sync-loading-desktop.png", fullPage: true });
  await page.getByRole("button", { name: "ホーム", exact: true }).click();
  await expect(page.getByText(/成績を同期中/)).toBeVisible();
  await page.evaluate(() => { (window as any).holdGrades = false; (window as any).releaseGrades(); });
  await expect.poll(() => gradesCredits(page)).toBe(48);
});


test("a blocked KOAN retry does not prevent CLE updates", async ({ page }) => {
  await setup(page, { auto: false, coldDashboard: true, koanWait: 60_000 });
  await page.goto("/");
  const details = page.locator(".sync-details");
  await details.locator("summary").click();
  const action = (source: string) => details.locator(".source-status")
    .filter({ has: page.getByText(source, { exact: true }) }).getByRole("button");
  await expect(action("KOAN")).toBeDisabled();
  await expect(action("CLE")).toBeEnabled();
  await expect(details.getByText(/KOAN · 更新可能時刻/)).toBeVisible();
  await details.locator("summary").click();
  const refresh = page.locator(".update-group > button");
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect.poll(() => calls(page, "cle-fetch")).toBeGreaterThan(0);
  expect(await calls(page, "auth-ensure-koan")).toBe(0);
});

test("both services under Retry-After disable manual updates until the first deadline", async ({ page }) => {
  await page.clock.install();
  const requests = await setup(page, { recentAge: 120_000 });
  await page.goto("/");
  await page.evaluate(() => (window as any).setServerWaits({ koan: Date.now() + 8_000, cle: Date.now() + 30_000 }));
  const refresh = page.locator(".update-group > button");
  await expect(refresh).toContainText("更新可能時刻");
  await expect(refresh).toBeDisabled();
  await expect(page.locator(".sync-details summary")).not.toContainText("自動で再試行");
  expect(requests).toHaveLength(0);
  await page.clock.fastForward(8_100);
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect.poll(() => requests.length).toBe(2);
  expect(await calls(page, "cle-fetch")).toBe(0);
});

test("manual login confirmation counts as one dashboard run", async ({ page }) => {
  const requests = await setup(page, { auto: false, recentAge: 120_000 });
  await page.goto("/");
  await page.evaluate(() => { (window as any).loginReady = false; });
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect.poll(async () => (await dashboardSyncState(page)).dashboard.manualRuns).toHaveLength(0);
  await page.getByRole("button", { name: "ログイン画面を開く", exact: true }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(await calls(page, "auth-claim-dashboard-refresh")).toBe(0);
  expect((await dashboardSyncState(page)).dashboard.manualRuns).toHaveLength(1);
});

for (const failure of [
  { name: "times out", message: "KOAN認証の待機時間を超えました。" },
  { name: "rejects the login", message: "KOANの認証権限を確認できませんでした。" },
]) {
  test(`sequential CLE login waits and stops when KOAN authentication ${failure.name}`, async ({ page }) => {
    const requests = await setup(page, {
      mfaEnabled: false, holdKoanAuth: true, koanAuthError: failure.message,
      recentAge: 120_000, cleMessagesAge: 120_000,
    });
    await page.goto("/");
    await page.getByRole("button", { name: "更新", exact: true }).click();
    const syncDetails = page.locator(".sync-details");
    await syncDetails.locator("summary").click();
    await expect(syncDetails.getByText("KOANログイン完了後に更新します", { exact: true })).toBeVisible();
    expect(await calls(page, "auth-ensure-cle")).toBe(0);

    await page.evaluate(() => (window as any).releaseKoanAuth());
    await expect(syncDetails.getByText(failure.message, { exact: true })).toBeVisible();
    await expect(syncDetails.getByText("KOANログインが完了しなかったため、CLE更新を中止しました", { exact: true })).toBeVisible();
    expect(await calls(page, "auth-ensure-cle")).toBe(0);
    expect(await calls(page, "cle-fetch")).toBe(0);
    expect(requests).toHaveLength(0);
    expect((await dashboardSyncState(page)).dashboardSources.cle).toBeUndefined();
  });
}

test("dashboard actions stay busy after KOAN fails until CLE finishes", async ({ page }) => {
  await setup(page, {
    coldDashboard: true, mfaEnabled: false,
    holdCleAuth: true, cleAuthError: "fixture CLE unavailable",
  });
  await page.route(new URL(PORTAL_URL).origin + "/**", route => route.fulfill({ status: 503, body: "fixture unavailable" }));
  await page.goto("/");
  const update = page.locator(".update-group > button");
  await expect.poll(() => page.evaluate(() => typeof (window as any).releaseCleAuth)).toBe("function");
  const schedule = page.getByRole("button", { name: "時間割を再取得", exact: true });
  await expect(schedule).toBeVisible();
  const details = page.locator(".sync-details");
  await details.locator("summary").click();
  const sourceAction = (source: string) => details.locator(".source-status")
    .filter({ has: page.getByText(source, { exact: true }) }).getByRole("button");
  const actions = [schedule, sourceAction("KOAN"), sourceAction("CLE")];
  const refreshing = page.getByRole("button", { name: "更新中…", exact: true });
  await expect(refreshing).toHaveCount(1);
  for (const button of [...actions, refreshing]) {
    await expect(button).toBeDisabled();
    await expect(button).toHaveAttribute("aria-busy", "true");
    await expect(button).toHaveText("更新中…");
    await expect(button).toHaveCSS("cursor", "wait");
  }
  const icon = page.locator(".update-group .refresh-icon");
  await expect(icon).toHaveCSS("animation-iteration-count", "infinite");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(icon).toHaveCSS("animation-name", "none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() => (window as any).releaseCleAuth());
  await expect(update).toBeEnabled();
  await expect(icon).toHaveCSS("animation-name", "none");
  for (const button of actions) {
    await expect(button).toBeEnabled();
    await expect(button).not.toHaveAttribute("aria-busy", "true");
    await expect(button).toHaveText("再試行");
  }
});

test("CLE starts after successful KOAN authentication even when the KOAN data fetch later fails", async ({ page }) => {
  await setup(page, { mfaEnabled: false, recentAge: 120_000, cleMessagesAge: 120_000 });
  let releaseKoanData!: () => void;
  const waitForKoanData = new Promise<void>((resolve) => { releaseKoanData = resolve; });
  let koanRequests = 0;
  await page.route("https://koan.osaka-u.ac.jp/**", async (route) => {
    koanRequests += 1;
    await waitForKoanData;
    await route.fulfill({ status: 503, body: "fixture data unavailable" });
  });
  await page.goto("/");
  const update = page.locator(".update-group > button");
  try {
    await update.click();
    await expect.poll(() => koanRequests).toBeGreaterThan(0);
    await expect.poll(() => calls(page, "cle-fetch")).toBeGreaterThan(0);
    await expect(page.getByRole("button", { name: "更新中…", exact: true })).toBeDisabled();
  } finally {
    releaseKoanData();
  }
  await expect(update).toBeEnabled();
  await expect.poll(async () => (await dashboardSyncState(page)).dashboardSources).toMatchObject({ koan: { count: 1 } });
  expect((await dashboardSyncState(page)).dashboard.failures).toBe(0);
  expect((await dashboardSyncState(page)).dashboardSources.cle).toBeUndefined();
});

test("login-stage backoff survives reload and another tab, and explicit retry shortens it", async ({ page, context }) => {
  await page.clock.install();
  const options = {
    recentAge: 11 * 60_000, cleMessagesAge: 16 * 60_000,
    koanAuthError: "fixture KOAN authentication unavailable",
    cleAuthError: "fixture CLE authentication unavailable",
  };
  await setup(page, options);
  await page.goto("/");
  await expect.poll(() => dashboardSyncState(page)).toMatchObject({
    dashboard: { failures: 1 },
    dashboardSources: { koan: { count: 1 }, cle: { count: 1 } },
  });
  await page.clock.fastForward(70_000);
  await page.reload();
  await expect(page.getByRole("heading", { name: "ホーム", exact: true })).toBeVisible();
  await page.clock.runFor(1_000);
  expect(await calls(page, "auth-ensure-koan")).toBe(0);
  expect(await calls(page, "auth-ensure-cle")).toBe(0);

  const second = await context.newPage();
  await second.clock.install({ time: new Date(await page.evaluate(() => Date.now())) });
  await setup(second, options);
  await second.goto("/");
  await expect(second.getByRole("heading", { name: "ホーム", exact: true })).toBeVisible();
  await second.clock.runFor(1_000);
  expect(await calls(second, "auth-ensure-koan")).toBe(0);
  expect(await calls(second, "auth-ensure-cle")).toBe(0);

  await second.getByRole("button", { name: "更新", exact: true }).click();
  await expect.poll(() => dashboardSyncState(second)).toMatchObject({
    dashboard: { failures: 2 },
    dashboardSources: { koan: { count: 2 }, cle: { count: 2 } },
  });
  expect(await calls(second, "auth-ensure-koan")).toBe(1);
  expect(await calls(second, "auth-ensure-cle")).toBe(1);
});

test("another tab updates healthy CLE while KOAN is backed off after login failure", async ({ page, context }) => {
  await page.clock.install();
  await setup(page, { recentAge: 11 * 60_000, koanAuthError: "fixture KOAN authentication unavailable" });
  await page.goto("/");
  await expect.poll(() => dashboardSyncState(page)).toMatchObject({
    dashboard: { failures: 1 },
    dashboardSources: { koan: { count: 1 } },
  });
  await page.evaluate((key) => {
    const cached = JSON.parse(localStorage.getItem(key)!);
    cached.messagesUpdatedAt = new Date(Date.now() - 16 * 60_000).toISOString();
    localStorage.setItem(key, JSON.stringify(cached));
  }, CLE_CACHE_KEY);
  const second = await context.newPage();
  await second.clock.install({ time: new Date(await page.evaluate(() => Date.now()) + 70_000) });
  await setup(second);
  await second.goto("/");
  await expect.poll(() => calls(second, "cle-fetch")).toBeGreaterThan(0);
  await expect.poll(() => dashboardSyncState(second)).toMatchObject({
    dashboard: { failures: 0 },
    dashboardSources: { koan: { count: 1 } },
  });
  expect(await calls(second, "auth-ensure-koan")).toBe(0);
});

test("partial bulletin sync resumes without refetching completed genres", async ({ page }) => {
  const requests = await setup(page, { auto: false });
  await page.goto("/");
  await page.evaluate(({ key, genres }) => {
    const data = JSON.parse(localStorage.getItem(key)!);
    data.snapshotComplete = false;
    data.snapshotGenreSyncAt = Object.fromEntries(genres.slice(0, -1).map((genre) => [genre, new Date().toISOString()]));
    data.snapshotGenreVersions = Object.fromEntries(genres.slice(0, -1).map((genre) => [genre, 2]));
    data.notices = [{ title: "保存済みの合成掲示", href: "https://koan.osaka-u.ac.jp/campusweb/fixture?keijino=fixture-1", genre: "教務", priority: "", unread: false, department: "", author: "", period: "", live: true }];
    localStorage.setItem(key, JSON.stringify(data));
  }, { key: KOAN_CACHE_KEY, genres: GENRES });
  await page.getByRole("button", { name: "掲示", exact: true }).click();
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).snapshotComplete, KOAN_CACHE_KEY)).toBe(true);
  expect(requests).toHaveLength(2);
  expect(requests[1]).toContain(`fixtureGenre=${GENRES.length - 1}`);
  const refresh = page.locator(".update-group > button");
  await expect(refresh).toHaveText("更新");
  await refresh.click();
  await expect.poll(() => requests.length).toBeGreaterThan(2);
  await expect(refresh).toBeEnabled();
  await expect(page.getByText("保存済みの合成掲示", { exact: true })).toBeVisible();
});

for (const first of ["dashboard", "reference"] as const) {
  test(`concurrent dashboard and bulletin writes preserve both results when ${first} commits first`, async ({ page: reference, context }) => {
    await setup(reference, { auto: false, recentAge: 120_000 });
    await reference.goto("/");
    const original = await reference.evaluate(({ key, genres, version }) => {
      const cache = JSON.parse(localStorage.getItem(key)!);
      const stamp = new Date().toISOString();
      cache.snapshotComplete = false;
      cache.snapshotVersion = version - 1;
      cache.snapshotGenreSyncAt = Object.fromEntries(genres.slice(0, -1).map((genre) => [genre, stamp]));
      cache.snapshotGenreVersions = Object.fromEntries(genres.slice(0, -1).map((genre) => [genre, version]));
      localStorage.setItem(key, JSON.stringify(cache));
      return cache;
    }, { key: KOAN_CACHE_KEY, genres: GENRES, version: NOTICE_SNAPSHOT_VERSION });

    const dashboard = await context.newPage();
    await setup(dashboard, { auto: false });
    await dashboard.route((url) => url.href === PORTAL_URL, (route) =>
      route.fulfill({ contentType: "text/html", body: '<div id="portal-body"></div>' }));
    await dashboard.goto("/");
    const readCache = (page: Page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), KOAN_CACHE_KEY);
    const genre = GENRES.at(-1)!;
    let releaseReference!: () => void;
    let releaseDashboard!: () => void;
    const waitForReference = new Promise<void>((resolve) => { releaseReference = resolve; });
    const waitForDashboard = new Promise<void>((resolve) => { releaseDashboard = resolve; });
    let referenceStarted = false;
    let dashboardStarted = false;
    await reference.route((url) => url.searchParams.has("fixtureGenre"), async (route) => {
      referenceStarted = true;
      await waitForReference;
      await route.fulfill({ contentType: "text/html", body: `<table>
        <tr><th>ジャンル</th><th>表題</th><th>重要度</th><th>掲示期間</th></tr>
        <tr><td>${genre}</td><td><a href="/campusweb/fixture?keijino=snapshot">合成の掲示一覧項目</a></td><td></td><td>合成期間</td></tr>
      </table>` });
    });
    await dashboard.route((url) => url.href === BOARD_URL, async (route) => {
      dashboardStarted = true;
      await waitForDashboard;
      await route.fulfill({ contentType: "text/html", body: `<table>
        <tr><th>表題</th><th>重要度</th><th>種別</th><th>ジャンル</th><th>所属</th><th>氏名</th><th>掲示期間</th></tr>
        <tr><td><a href="/campusweb/fixture?keijino=unread">合成の新着掲示</a></td><td></td><td></td><td>${genre}</td><td></td><td></td><td>合成期間</td></tr>
      </table>` });
    });

    try {
      await reference.getByRole("button", { name: "掲示", exact: true }).click();
      await reference.getByRole("button", { name: "更新", exact: true }).click();
      await expect.poll(() => referenceStarted).toBe(true);
      await dashboard.getByRole("button", { name: "更新", exact: true }).click();
      await expect.poll(() => dashboardStarted).toBe(true);

      if (first === "dashboard") {
        releaseDashboard();
        await expect.poll(async () => (await readCache(dashboard)).noticesUpdatedAt).not.toBe(original.noticesUpdatedAt);
        const light = await readCache(dashboard);
        expect(light.snapshotComplete).toBe(false);
        releaseReference();
        await expect.poll(async () => (await readCache(reference)).snapshotComplete).toBe(true);
        expect(await readCache(reference)).toMatchObject({
          lightUpdatedAt: light.lightUpdatedAt, noticesUpdatedAt: light.noticesUpdatedAt, changesUpdatedAt: light.changesUpdatedAt,
          schedule: light.schedule, changes: light.changes, surveys: light.surveys, courses: light.courses,
        });
      } else {
        releaseReference();
        await expect.poll(async () => (await readCache(reference)).snapshotComplete).toBe(true);
        const snapshot = await readCache(reference);
        expect(snapshot.noticesUpdatedAt).toBe(original.noticesUpdatedAt);
        releaseDashboard();
        await expect.poll(async () => (await readCache(dashboard)).noticesUpdatedAt).not.toBe(original.noticesUpdatedAt);
        expect(await readCache(dashboard)).toMatchObject({
          snapshotUpdatedAt: snapshot.snapshotUpdatedAt, snapshotComplete: true,
          snapshotGenreSyncAt: snapshot.snapshotGenreSyncAt, snapshotGenreVersions: snapshot.snapshotGenreVersions,
        });
      }
      const cache = await readCache(dashboard);
      expect(cache.snapshotVersion).toBe(NOTICE_SNAPSHOT_VERSION);
      expect(cache.snapshotGenreVersions[genre]).toBe(NOTICE_SNAPSHOT_VERSION);
      expect(cache.notices).toEqual(expect.arrayContaining([
        expect.objectContaining({ title: "合成の新着掲示", unread: true }),
        expect.objectContaining({ title: "合成の掲示一覧項目", unread: false, live: true }),
      ]));
    } finally {
      releaseDashboard();
      releaseReference();
    }
  });
}


test("disabling auto-login during a sync stops the remaining automatic jobs", async ({ page }) => {
  const requests = await setup(page, { holdGrades: true, gradesAge: 7 * 3600_000, noticesAge: 7 * 3600_000 });
  await page.goto("/");
  await expect.poll(() => calls(page, "koan-fetch")).toBe(1);
  await page.evaluate(() => {
    (window as any).autoSyncEnabled = false;
    window.dispatchEvent(new Event("focus"));
  });
  await expect.poll(() => calls(page, "auth-settings")).toBeGreaterThan(2);
  await page.evaluate(() => { (window as any).holdGrades = false; (window as any).releaseGrades(); });
  await expect.poll(() => gradesCredits(page)).toBe(48);
  expect(requests).toEqual([]);
});


test("a verified terminal self-loop recovers messages and clears only that collection's warning", async ({ page }) => {
  await setup(page, { auto: false, cleTerminalLoop: true });
  await page.addInitScript((key) => {
    const data = JSON.parse(localStorage.getItem(key)!);
    data.messagesComplete = false;
    data.messagesPendingCount = 1;
    data.warnings = ["メッセージ: CLEメッセージの次ページカーソルが前進しなかったため、取得済み分だけを保持しました。"];
    localStorage.setItem("koan-plus-cle-messages-failure-v1", JSON.stringify({ count: 6, nextRetryAt: Date.now() + 3600_000 }));
    localStorage.setItem("koan-plus-sync-state-v1", JSON.stringify({ dashboard: { failures: 6, retryAt: Date.now() + 3600_000 } }));
    localStorage.setItem(key, JSON.stringify(data));
  }, CLE_CACHE_KEY);
  await page.goto("/");
  await expect(page.locator(".next-actions")).not.toContainText("CLEの課題を確認できていません");
  await page.locator(".sync-details summary").click();
  await expect(page.locator(".sync-popover .source-status-partial")).toContainText("次ページカーソル");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await expect.poll(async () => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).messagesComplete, CLE_CACHE_KEY)).toBe(true);
  await expect(page.getByText("終端検証科目", { exact: true })).toBeVisible();
  await expect(page.locator(".sync-details summary")).not.toContainText("一部の情報を更新できませんでした");
});

test("a failed manual refresh stays queued with automatic login disabled", async ({ page }) => {
  await page.clock.install();
  await setup(page, { auto: false, gradesAge: 7 * 3600_000, failGrades: true });
  await page.goto("/");
  await page.getByRole("button", { name: "成績", exact: true }).click();
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await page.locator(".sync-details summary").click();
  await expect(page.getByRole("alert")).toHaveText("通信に失敗しました。ログイン状態は未確認です。");
  expect(await gradesCredits(page)).toBe(42);
  await page.keyboard.press("Escape");
  await page.evaluate(() => { (window as any).failGrades = false; });
  await page.clock.fastForward(150_000);
  await expect.poll(() => gradesCredits(page)).toBe(48);
});

test("explicit grade retry escapes an old failure backoff while automatic retries remain bounded", async ({ page }) => {
  await setup(page, { auto: false, gradesAge: 7 * 3600_000 });
  await page.goto("/");
  await page.evaluate((key) => localStorage.setItem(key, JSON.stringify({ grades: { retryAt: Date.now() + 62 * 60_000, failures: 6 } })), SYNC_STATE_KEY);
  await page.getByRole("button", { name: "成績", exact: true }).click();
  expect(await calls(page, "koan-fetch")).toBe(0);
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await expect.poll(() => gradesCredits(page)).toBe(48);
  expect(await calls(page, "koan-fetch")).toBe(4);
});

test("a cold dashboard shows loading feedback until the first sync completes", async ({ page }) => {
  await setup(page, { coldDashboard: true, holdKoanAuth: true, mfaEnabled: false });
  await page.goto("/");
  await expect.poll(() => calls(page, "auth-ensure-koan")).toBe(1);
  const panel = page.getByLabel("日別時間割");
  await expect(panel.getByRole("status")).toContainText("時間割を確認しています");
  await expect(panel.locator(".skeleton-list")).toBeVisible();
  const row = panel.locator(".skeleton-row").first();
  const sweep = () => page.locator(".sync-sweep-track").evaluate(el => getComputedStyle(el, "::after").animationName);
  await expect(row).toHaveCSS("animation-name", "skeleton-pulse");
  await expect.poll(sweep).toBe("sync-sweep");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(row).toHaveCSS("animation-name", "none");
  await expect.poll(sweep).toBe("none");
  await expect(panel.getByRole("status")).toBeVisible();
  await expect(panel.getByText("選択した日の授業はありません")).toHaveCount(0);
  await page.evaluate(() => (window as any).releaseKoanAuth());
  await expect(panel.locator(".skeleton-list")).toHaveCount(0);
});

test("shows CLE messages while a calendar read is pending and commits only after completion", async ({ page }) => {
  await setup(page, { coldDashboard: true, mfaEnabled: false, holdCalendar: true });
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof (window as any).releaseCalendar)).toBe("function");
  await expect(page.getByText("先着した合成連絡", { exact: true })).toBeVisible();
  const committedCount = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) || "{}").messages?.length || 0, CLE_CACHE_KEY);
  expect(await committedCount()).toBe(0);
  await page.evaluate(() => (window as any).releaseCalendar());
  await expect.poll(committedCount).toBe(1);
});

test("cache dialog keeps actions stationary when sync finishes", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await setup(page, { coldDashboard: true, mfaEnabled: false, holdCalendar: true });
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof (window as any).releaseCalendar)).toBe("function");
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("tab", { name: "データ管理" }).click();
  await page.getByRole("button", { name: "キャッシュを削除", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const wait = dialog.getByText("更新が終わるまでお待ちください。");
  const confirm = dialog.getByRole("button", { name: "選択したデータを削除" });
  await expect(wait).toBeVisible();
  await expect(confirm).toBeDisabled();
  const positions = () => dialog.locator("button, input").evaluateAll(nodes =>
    nodes.map(node => node.getBoundingClientRect().top));
  const duringSync = await positions();
  await page.evaluate(() => (window as any).releaseCalendar());
  await expect(wait).toBeHidden();
  await expect(confirm).toBeEnabled();
  expect(await positions()).toEqual(duringSync);
});

test("opening materials during a live CLE refresh uses its verified tab", async ({ page }) => {
  await setup(page, { materialDuringSync: true, holdCalendar: true, mfaEnabled: false });
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof (window as any).releaseCalendar)).toBe("function");
  await page.getByRole("button", { name: "授業", exact: true }).click();
  await page.getByRole("button", { name: /合成同期授業/ }).first().click();
  const materials = page.locator("#course-tab-materials");
  await expect(materials).toHaveAccessibleName("資料 未取得");
  await materials.click();
  await expect(materials).toHaveAccessibleName("資料 取得中…");
  await expect.poll(() => page.evaluate(() => typeof (window as any).releaseMaterials)).toBe("function");
  await page.evaluate(() => (window as any).releaseMaterials());
  await expect(materials).toHaveAccessibleName("資料 0");
  await expect(page.getByText("ダウンロードできる資料はありません")).toBeVisible();
  expect(await calls(page, "auth-ensure-cle")).toBe(1);
  const tab = await page.evaluate(() => (window as any).syncMessages.find((message: any) =>
    message.request?.url.includes("/fixture/contents?"))?.tabId);
  expect(tab).toBe(2);
  await page.evaluate(() => (window as any).releaseCalendar());
});

test("unconfirmed sign-in offers official recovery without resubmitting", async ({ page }) => {
  await page.clock.install();
  await setup(page, { unconfirmedLogin: true, recentAge: 120_000, cleMessagesAge: 120_000 });
  await page.goto("/");
  await page.getByRole("button", { name: "更新", exact: true }).click();
  const details = page.locator(".sync-details");
  await expect(details.locator("summary")).toContainText("ログイン結果を確認してください");
  await details.locator("summary").click();
  const links = details.getByRole("link", { name: "ログイン画面を開く" });
  await expect(links).toHaveCount(2);
  await expect(links.nth(0)).toHaveAttribute("href", PORTAL_URL);
  await expect(links.nth(1)).toHaveAttribute("href", "https://www.cle.osaka-u.ac.jp/ultra");
  expect(await calls(page, "auth-ensure-koan")).toBe(1);
  expect(await calls(page, "auth-ensure-cle")).toBe(1);
  const checks = details.getByRole("button", { name: "ログインを確認", exact: true });
  await expect(checks).toHaveCount(2);
  await expect(page.locator(".update-group > button")).toBeEnabled();
  await page.evaluate(() => { (window as any).loginReady = false; });
  await checks.first().click();
  await expect(details.getByText(/公式画面でログインを完了/)).toBeVisible();
  expect(await calls(page, "auth-ensure-koan")).toBe(1);
  await page.evaluate(() => { (window as any).confirmed = true; (window as any).loginReady = true; });
  await checks.first().click();
  await expect(links).toHaveCount(1);
  await expect.poll(() => calls(page, "auth-ensure-koan")).toBe(2);
  await checks.click();
  await expect(links).toHaveCount(0);

  await expect.poll(() => calls(page, "auth-ensure-koan")).toBe(2);
  await expect.poll(() => calls(page, "auth-ensure-cle")).toBe(2);
});

test("returning from the official KOAN link verifies all KOAN rows without resubmission", async ({ page }) => {
  await page.clock.install();
  await setup(page, { unconfirmedLogin: true, recentAge: 120_000, gradesAge: 7 * 3600_000, noticesAge: 7 * 3600_000 });
  await page.goto("/");
  const details = page.locator(".sync-details");
  await details.locator("summary").click();
  const links = details.getByRole("link", { name: "ログイン画面を開く" });
  await expect(links).toHaveCount(2);
  await links.first().evaluate(link => {
    link.addEventListener("click", e => e.preventDefault(), { once: true });
    link.click();
    Object.defineProperty(document, "hasFocus", { value: () => true, configurable: true });
    (window as any).confirmed = true;
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => calls(page, "auth-ensure-koan")).toBe(4);
  await expect(links).toHaveCount(0);
  expect(await calls(page, "auth-check-login")).toBe(1);

  await expect.poll(() => gradesCredits(page)).toBe(48);
});

test("after a long absence, check unresolved sessions once and resume only signed-in services", async ({ page }) => {
  await page.clock.install();
  await setup(page, { unconfirmedLogin: true, recentAge: 120_000, cleMessagesAge: 120_000 });
  await page.goto("/");
  await page.getByRole("button", { name: "更新", exact: true }).click();
  const details = page.locator(".sync-details");
  await expect(details.locator("summary")).toContainText("ログイン結果を確認してください");
  await details.locator("summary").click();
  const links = details.getByRole("link", { name: "ログイン画面を開く" });
  await expect(links).toHaveCount(2);
  await page.evaluate(() => {
    Object.defineProperty(document, "hasFocus", { value: () => true, configurable: true });
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.fastForward(10 * 3600_000);
  expect(await calls(page, "auth-check-login")).toBe(0);
  await page.evaluate(() => {
    (window as any).verifiedDashboardLogin = { cleLoggedIn: false };
    (window as any).confirmed = true;
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  await expect(details.getByText(/公式画面でログインを完了/)).toBeVisible();
  await expect(links).toHaveCount(1);
  await expect.poll(() => calls(page, "auth-ensure-koan")).toBe(2);
  expect(await calls(page, "auth-ensure-cle")).toBe(1);
  expect(await calls(page, "auth-check-login")).toBe(2);
});
