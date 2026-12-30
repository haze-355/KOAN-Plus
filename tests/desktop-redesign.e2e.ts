import { createHash } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { demoNow, fixture as demo } from "../scripts/store-demo/fixture.mjs";
import { BOARD_URL, noticeKey } from "../src/koan";
import type { CleTask } from "../src/cle";
import {
  TASK_FIRST_SEEN_KEY, CLE_CACHE_KEY, CLE_MATERIALS_CACHE_KEY, GRADES_CACHE_KEY, KOAN_CACHE_KEY, PRIVACY_VERSION, TERMS_VERSION,
} from "../src/storage";

const intensive = "フィールド調査実習";
const longTitle = "科学技術と社会におけるデータの利用と研究倫理を考えるための演習";

function fixture() {
  const data = structuredClone(demo);
  data.koan.courses.push({
    code: "DEMO-INTENSIVE", departmentCode: "DEMO", year: "2026",
    title: intensive, day: "", period: "", teacherAndRoom: "担当教員 / 未定", syllabusUrl: "",
    isIntensive: true,
  });
  data.cle.courses.push({
    courseId: "demo-intensive", displayId: "", timetableCode: "DEMO-INTENSIVE", name: intensive, available: true,
  });
  data.koan.courses[7].title = longTitle;
  data.koan.schedule.filter((item) => item.title === "科学技術と社会").forEach((item) => { item.title = longTitle; });
  data.cle.courses[7].name = longTitle;
  data.cle.messages.push(...[1, 2, 3].map((index) => ({
    courseId: `demo-cle-${index}`, courseName: data.cle.courses[index].name, unreadCount: index + 1,
  })));
  data.cle.unreadMessages = data.cle.messages.reduce((sum, item) => sum + item.unreadCount, 0);
  const tasks: CleTask[] = [
    { id: "late-unknown", courseId: "demo-cle-0", courseName: "データサイエンス入門", title: "期限を過ぎた可視化レポート", dueAt: "2026-10-04T22:00:00+09:00", status: "期限切れ" },
    { id: "draft-late", courseId: "demo-cle-0", courseName: "データサイエンス入門", title: "可視化の演習ノート", dueAt: "2026-10-04T20:00:00+09:00", status: "一時保存" },
    { id: "undated", courseId: "demo-cle-1", courseName: "線形代数学", title: "提出期限のない演習", dueAt: null, status: "状態不明" },
    { id: "invalid-date", courseId: "demo-cle-2", courseName: "アカデミック・ライティング", title: "締切を確認できない課題", dueAt: "invalid", status: "状態不明" },
    { id: "submitted", courseId: "demo-cle-5", courseName: "統計学", title: "提出済み研究計画", dueAt: "2026-10-03T22:00:00+09:00", status: "提出済み" },
    ...Array.from({ length: 9 }, (_, i): CleTask => ({
      id: `future-${i}`, courseId: i % 2 ? "demo-cle-0" : "demo-cle-7", courseName: i % 2 ? "データサイエンス入門" : longTitle,
      title: `第${i + 3}回演習：分析結果と手法を比較して考察をまとめる`, dueAt: `2026-10-${i + 9 < 10 ? "0" : ""}${i + 9}T22:00:00+09:00`,
      status: i % 2 ? "未着手" : "状態不明",
    })),
  ];
  data.cle.tasks.push(...tasks);
  data.koan.notices[1].live = false;
  const cachedNotice = data.koan.notices[2];
  cachedNotice.live = false;
  const cache = { [noticeKey(cachedNotice)]: { url: cachedNotice.href, expiresAt: Date.parse(demoNow) + 60_000 } };
  const subgroup = data.grades.groups[0];
  subgroup.courses.forEach((course, index) => {
    course.majorCategory = index < 2 ? "教養教育科目" : "基盤教育科目";
  });
  data.grades.termGpas.push(
    { year: "2024", term: "春・夏", gpa: "2.85" },
    { year: "2024", term: "秋・冬", gpa: "" },
    { year: "2026", term: "秋・冬", gpa: "3.60" },
  );
  const material = {
    id: "demo-material", contentId: "demo-content", attachmentId: "demo-attachment",
    title: "実習の手引き", fileName: "guide.pdf", mimeType: "application/pdf",
    size: 1126400, addedAt: demoNow, folderPath: [], downloadUrl: "https://www.cle.osaka-u.ac.jp/__fixture__/guide.pdf",
  };
  const list = { materials: [material], updatedAt: demoNow, complete: true, warnings: [] };
  return {
    data,
    caches: {
      [KOAN_CACHE_KEY]: data.koan,
      [CLE_CACHE_KEY]: data.cle,
      [GRADES_CACHE_KEY]: data.grades,
      [CLE_MATERIALS_CACHE_KEY]: {
        "demo-intensive": { ...list, courseId: "demo-intensive" },
        "demo-cle-0": { ...list, courseId: "demo-cle-0" },
        "demo-cle-4": { ...list, courseId: "demo-cle-4", materials: [] },
      },
      "koan-plus-notice-url-cache-v1": cache,
      "koan-plus-onboarding-v1": {
        completed: true, termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION, acceptedAt: demoNow,
      },
    },
  };
}

async function seed(page: Page, value = fixture(), now = demoNow, waitUntil: "load" | "commit" = "load") {
  if (now) await page.clock.setFixedTime(new Date(now));
  await page.addInitScript((caches) => {
    for (const [key, object] of Object.entries(caches)) localStorage.setItem(key, JSON.stringify(object));
    (window as any).fixtureMessages = [];
    Object.defineProperty(window, "chrome", {
      configurable: true, value: { runtime: { sendMessage: async ({ type }: { type: string }) => {
        (window as any).fixtureMessages.push(type);
        if (type === "request-wait") return { ok: true };
        if (["auth-settings", "auth-get-secrets"].includes(type)) return { ok: true, configured: false, enabled: false };
        return { ok: false, error: "Synthetic test unavailable" };
      } } },
    });
  }, value.caches);
  await page.goto("/", { waitUntil });
}

const nav = (page: Page, name: string) => page.getByRole("navigation", { name: "画面切替" }).getByRole("button", { name, exact: true });

for (const [field, teacherAndRoom, period] of [
  ["room", "担当教員 / 合成キャンパス共同学習スペース（第５教室）", "月2,水3"],
  ["teacher", "合成教員甲・合成教員乙・合成教員丙・合成教員丁 / A101", "月2"],
  ["all", `${"LongName".repeat(8)} / ${"LongRoom".repeat(8)}`, "月2,火3,水4,木5,金6,土1"],
]) {
  test(`home course metadata shares width for long fields: ${field}`, async ({ page }) => {
    const value = fixture();
    Object.assign(value.data.koan.courses[0], { teacherAndRoom, period });
    await page.setViewportSize({ width: field === "all" ? 840 : 1050, height: 800 });
    await seed(page, value);
    await page.locator(".daily-schedule").getByRole("button", { name: /データサイエンス入門/ }).first().click();
    const meta = page.locator(".home-content .desktop-course-meta");
    await expect(meta).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const lines = await meta.locator("dd").evaluateAll(values => values.map(value => {
      const range = document.createRange();
      range.selectNodeContents(value);
      return new Set([...range.getClientRects()].map(rect => rect.top)).size;
    }));
    if (field === "all") expect(lines.every(count => count > 1)).toBe(true);
    else expect(lines).toEqual([1, 1]);
    expect(await meta.evaluate(element => [element, ...element.querySelectorAll("dd, dl, dt")].every(
      node => node.scrollWidth <= node.clientWidth + 1))).toBe(true);
  });
}

test("top navigation keeps all seven destinations clear of sync controls", async ({ page }) => {
  await seed(page);
  const navigation = page.getByRole("navigation", { name: "画面切替" });
  await expect(navigation.getByRole("button")).toHaveText(["ホーム", "授業", "課題", "連絡", "掲示", "成績", "設定"]);
  for (const width of [1280, 1121, 1051, 811, 720]) {
    await page.setViewportSize({ width, height: 720 });
    const last = await nav(page, "設定").boundingBox();
    const sync = await page.locator(".sync-details summary").boundingBox();
    expect(last!.x + last!.width).toBeLessThanOrEqual(width);
    expect(last!.y >= sync!.y + sync!.height || last!.x + last!.width <= sync!.x).toBeTruthy();
  }
});

test("English navigation fits at minimum desktop width and opens course contacts", async ({ page }) => {
  await page.setViewportSize({ width: 811, height: 800 });
  await page.addInitScript(() => localStorage.setItem("koan-plus-display-language", "en"));
  await seed(page);
  const buttons = page.locator(".app-nav button");
  await expect(buttons).toHaveCount(7);
  await expect(buttons.nth(3)).toHaveText("Messages");
  const last = (await buttons.last().boundingBox())!;
  expect(last.x + last.width).toBeLessThanOrEqual((await page.locator(".topbar-actions").boundingBox())!.x);
  await buttons.nth(3).press("Enter");
  const course = page.locator(".task-sidebar").getByRole("button", { name: /^データサイエンス入門/ });
  await course.click();
  await expect(course.locator("b")).toHaveText("3");
  await expect(page.locator(".communication-item")).toHaveCount(3);
  await page.getByRole("button", { name: /^Unread/ }).click();
  await expect(course.locator("b")).toHaveText("1");
  await expect(page.locator(".communication-item")).toHaveText([/Unread messages/]);
});

async function expectFullWidthCourseTabs(page: Page) {
  const tabs = page.getByRole("tablist", { name: "授業情報" });
  const bounds = await tabs.evaluate(list => {
    const { left, width } = list.getBoundingClientRect();
    return Array.from(list.querySelectorAll('[role="tab"]'), tab => {
      const rect = tab.getBoundingClientRect();
      return { offset: rect.left - left, width: rect.width, third: width / 3 };
    });
  });
  expect(bounds).toHaveLength(3);
  bounds.forEach(({ offset, width, third }, index) => {
    expect(offset).toBeCloseTo(index * third, 0);
    expect(width).toBeCloseTo(third, 0);
  });
}

for (const viewport of [{ width: 1280, height: 720 }, { width: 1440, height: 900 }]) {
  test(`desktop redesign flows and reference screenshots at ${viewport.width}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await seed(page);
    const shot = async (name: string) => {
      if (testInfo.project.name === "chromium") {
        await page.screenshot({ animations: "disabled", path: testInfo.outputPath(`${name}-${viewport.width}.png`) });
      }
    };
    await expect(page.getByRole("navigation", { name: "画面切替" }).getByRole("button")).toHaveCount(7);
    await expect(page.getByRole("button", { name: "10月5日月曜日" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByLabel("日別時間割")).toContainText("教室変更");
    await shot("01-home");
    const homeCommunications = page.getByRole("region", { name: "連絡", exact: true });
    await homeCommunications.getByRole("button", { name: /連絡一覧/ }).click();
    const allCommunications = page.getByRole("region", { name: "連絡一覧", exact: true });
    await expect(allCommunications.getByRole("link", { name: /未読メッセージ/ })).toHaveCount(4);
    await shot("19-home-communications");
    await page.goBack();
    const tuesday = page.getByRole("button", { name: "10月6日火曜日" });
    await tuesday.click();
    const classRow = page.getByRole("button", { name: /情報科学概論/ });
    await classRow.click();
    await expect(page.getByRole("heading", { name: "情報科学概論" })).toBeFocused();
    await expect(page.getByRole("tab", { name: "課題 1" })).toHaveAttribute("aria-selected", "true");
    await expectFullWidthCourseTabs(page);
    await shot("02-home-course");
    await page.getByRole("button", { name: "授業詳細を閉じる", exact: true }).click();
    await expect(tuesday).toHaveAttribute("aria-pressed", "true");
    await expect(classRow).toBeFocused();
    await page.getByRole("button", { name: /課題一覧/ }).click();
    await expect(nav(page, "課題")).toHaveAttribute("aria-current", "page");
    const heading = page.locator(".task-detail .pane-heading");
    const taskSearch = heading.getByRole("textbox", { name: /課題名・科目名/ });
    const taskInputHeight = (await taskSearch.boundingBox())!.height;
    const searchBox = (await heading.locator(".desktop-search").boundingBox())!;
    const title = (await heading.getByRole("heading", { name: "すべての授業" }).boundingBox())!;
    expect(Math.abs(title.y + title.height / 2 - searchBox.y - searchBox.height / 2)).toBeLessThan(3);
    expect(searchBox.width).toBeGreaterThanOrEqual(220);
    expect(searchBox.width).toBeLessThanOrEqual(260);
    expect(searchBox.height).toBeGreaterThanOrEqual(36);
    await expect(page.locator(".all-tasks table, .all-tasks .desktop-toolbar")).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "並べ替え" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "条件をリセット" })).toHaveCount(0);
    await shot("03-tasks");
    await taskSearch.fill("非該当");
    await expect(page.getByRole("heading", { name: "条件に一致する課題はありません" })).toBeVisible();
    await taskSearch.fill("データサイエンス 可視化");
    await page.getByRole("button", { name: /^未確認/ }).click();
    const unknown = page.getByRole("link", { name: /期限を過ぎた可視化レポート/ });
    await expect(unknown).not.toContainText("期限超過");
    await expect(unknown).toContainText("状態不明");
    await page.getByRole("button", { name: /^期限超過/ }).click();
    await expect(page.getByRole("link", { name: /可視化の演習ノート/ })).toHaveCount(1);
    await shot("04-tasks-filtered");
    await page.getByRole("button", { name: /^未提出/ }).click();
    const titleRows = page.locator(".task-row .row-subject strong");
    await expect(titleRows.first()).toContainText("第2回レポート");
    await expect(page.locator('.task-row[data-group="overdue"]')).toHaveCount(0);
    await page.getByRole("button", { name: "検索語を消去" }).click();
    await expect(taskSearch).toBeFocused();
    await expect(page.getByRole("button", { name: /^未提出/ })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "条件をリセット" })).toHaveCount(0);
    await page.getByRole("group", { name: "状況" }).getByRole("button", { name: /^期限なし/ }).click();
    await expect(page.getByRole("link", { name: /締切を確認できない課題/ })).toContainText("期限不明");

    await nav(page, "授業").click();
    const grid = page.getByRole("table", { name: "授業時間割" });
    await expect(grid.getByRole("columnheader")).toHaveCount(6);
    await expect(grid.getByRole("rowheader")).toHaveCount(4);
    expect((await grid.boundingBox())!.height + (await grid.boundingBox())!.y).toBeCloseTo(viewport.height, 0);
    await shot("05-weekly");
    const course = grid.getByRole("button", { name: "データサイエンス入門、月曜2限、教室A201", exact: true });
    await course.click();
    const courseTabs = page.getByRole("tablist", { name: "授業情報" });
    await expect(courseTabs.getByRole("tab", { name: /^課題/ })).toHaveAttribute("aria-selected", "true");
    await expectFullWidthCourseTabs(page);
    await shot("06-weekly-course");
    await courseTabs.getByRole("tab", { name: /^課題/ }).press("ArrowRight");
    const read = page.getByRole("button", { name: /第2回の授業資料を公開しました/ });
    await read.click();
    await expect(page.getByRole("dialog")).toContainText("次回の授業で使う資料");
    await shot("07-announcement");
    await page.keyboard.press("Escape");
    await expect(read).toBeFocused();
    await courseTabs.getByRole("tab", { name: /^連絡/ }).press("End");
    await expect(page.getByRole("button", { name: "実習の手引きをダウンロード" })).toBeVisible();
    await page.getByRole("button", { name: new RegExp(intensive) }).click();
    await expect(courseTabs.getByRole("tab", { name: "資料 1" })).toHaveAttribute("aria-selected", "true");
    await shot("08-intensive");
    await grid.getByRole("button", { name: "認知科学入門" }).click();
    await expect(courseTabs.getByRole("tab", { name: "課題 0" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel")).toContainText("課題はありません");
    await grid.getByRole("button", { name: longTitle }).click();
    await expect(page.getByRole("heading", { name: longTitle })).toBeVisible();
    expect((await grid.boundingBox())!.height + (await grid.boundingBox())!.y).toBeCloseTo(viewport.height, 0);
    await shot("09-long-course");

    await nav(page, "掲示").click();
    const noticeSearch = page.getByRole("textbox", { name: "掲示を検索" });
    const noticeBox = (await noticeSearch.boundingBox())!;
    expect(noticeBox.height).toBe(taskInputHeight);
    await expect(page.getByText("移動先", { exact: true })).toHaveCount(0);
    await shot("10-notices");
    await page.getByRole("group", { name: "状態" }).getByRole("button", { name: /^重要/ }).press("Enter");
    await page.getByRole("button", { name: /^教務/ }).click();
    await expect(page.locator(".notice-genre")).toHaveCount(0);
    await expect(page.locator(".desktop-notice-row")).toHaveCount(1);
    await shot("11-notices-filters");
    await expect(page.getByRole("button", { name: /リセット|絞り込みを解除/ })).toHaveCount(0);
    await noticeSearch.fill("履修");
    await expect(page.locator(".desktop-notice-row")).toHaveCount(1);
    await page.getByRole("button", { name: /^全ジャンル/ }).click();
    await page.getByRole("button", { name: /^すべて/ }).click();
    await expect(page.locator(".desktop-notice-columns .notice-genre")).toBeVisible();
    await expect(noticeSearch).toHaveValue("履修");

    await nav(page, "成績").click();
    const grades = page.getByRole("tabpanel", { name: "科目区分" });
    await expect(grades.getByRole("button", { name: /全学共通教育科目/ })).toHaveAttribute("aria-pressed", "true");
    await expect(grades.getByRole("rowheader", { name: /教養教育科目/ }).filter({ hasText: /2科目/ })).toBeVisible();
    await expect(grades.getByText("小計", { exact: true })).toHaveCount(2);
    await shot("12-grades");
    await grades.getByRole("button", { name: /専門教育科目/ }).click();
    await expect(grades.getByRole("heading", { name: "専門教育科目" })).toBeVisible();
    await page.getByRole("tab", { name: "科目区分" }).press("ArrowRight");
    await expect(page.getByRole("tab", { name: "学期 GPA" })).toBeFocused();
    await expect(grades).toBeHidden();
    await expect(page.locator(".gpa-point circle")).toHaveCount(5);
    await expect(page.locator(".gpa-term-line")).toHaveCount(3);
    await expect(page.locator(".gpa-label").last()).toBeInViewport();
    await expect(page.getByRole("table", { name: "学期ごとの GPA" }).getByRole("cell", { name: "未取得" })).toBeVisible();
    await shot("13-gpa");
    await page.getByRole("button", { name: "ダークモードに切り替え" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await shot("14-gpa-dark");
    await page.getByRole("tab", { name: "履修成績" }).click();
    const historyTable = page.getByRole("table", { name: "履修成績" });
    await expect(historyTable.getByRole("columnheader")).toHaveText(["科目名", "教員", "年度", "評語", "合否"]);
    await expect(historyTable.locator("tbody tr")).toHaveCount(demo.grades.history.length);
    await shot("14-history-dark");
    await nav(page, "課題").click();
    await shot("15-tasks-dark");
    await nav(page, "掲示").click();
    await noticeSearch.press("Escape");
    const genres = page.getByRole("region", { name: "ジャンル" });
    await expect(genres.getByRole("button", { name: /^(授業|個別連絡)/ })).toHaveCount(0);
    const affairs = genres.getByRole("button", { name: /^教務/ });
    await expect(affairs.locator("b")).toHaveText("1");
    await page.getByRole("group", { name: "状態" }).getByRole("button", { name: /^未読/ }).click();
    await expect(affairs.locator("b")).toHaveText("1");
    await affairs.click();
    await expect(page.locator(".desktop-notice-row")).toHaveCount(1);
    await expect(page.locator(".desktop-notice-row")).toContainText("未読");
    await expect(page.locator(".notice-genre")).toHaveCount(0);
    await shot("15-notices-dark");
    await page.getByRole("button", { name: "ライトモードに切り替え" }).click();
    await nav(page, "設定").click();
    await expect(page.getByRole("heading", { name: "自動ログインを設定", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "お問い合わせ" })).toBeVisible();
    await shot("16-settings");
    const calls = await page.evaluate(() => (window as any).fixtureMessages);
    expect(calls.every((type: string) => ["auth-settings", "auth-get-secrets"].includes(type))).toBe(true);
  });
}

test("known live and cached notice links open without probing and blocked popups leave unread state intact", async ({ page, context }) => {
  const value = fixture();
  await context.route("https://koan.osaka-u.ac.jp/**", (route) => route.fulfill({ body: "Synthetic KOAN destination" }));
  await context.route("https://www.cle.osaka-u.ac.jp/**", (route) => route.fulfill({ body: "Synthetic CLE destination" }));
  await seed(page, value);
  await nav(page, "掲示").click();
  const first = page.getByRole("button", { name: /秋学期の履修登録内容を確認してください/ });
  await page.evaluate(() => {
    (window as any).fixtureOpen = window.open;
    window.open = () => null;
  });
  await first.click();
  await expect(page.getByRole("alert")).toContainText("新しいタブを開けませんでした");
  await expect(first).toContainText("未読");
  await page.evaluate(() => { window.open = (window as any).fixtureOpen; });
  for (const index of [0, 2]) {
    const notice = value.data.koan.notices[index];
    const row = page.getByRole("button", { name: new RegExp(notice.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) });
    await expect(row).toHaveAccessibleName(/KOANの個別掲示/);
    const opened = context.waitForEvent("page");
    await row.click();
    const tab = await opened;
    await expect(tab).toHaveURL(notice.href);
    expect(await tab.evaluate(() => window.opener)).toBe(null);
    await tab.close();
  }
  expect(await page.evaluate((cacheKey) => {
    return JSON.parse(localStorage.getItem(cacheKey)!).notices.slice(0, 3).map((notice: { unread: boolean }) => notice.unread);
  }, KOAN_CACHE_KEY)).toEqual([false, true, false]);
  await nav(page, "課題").click();
  const opened = context.waitForEvent("page");
  await page.getByRole("link", { name: /第2回レポート/ }).press("Enter");
  const tab = await opened;
  await expect(tab).toHaveURL("https://www.cle.osaka-u.ac.jp/ultra/courses/demo-cle-0/grades");
  await tab.close();
  expect(await page.evaluate(() => (window as any).fixtureMessages.every((type: string) => type === "auth-settings"))).toBe(true);
});

for (const scenario of ["same name", "different name", "previous year", "unavailable child"] as const) {
  test(`merged course opens the parent and its materials: ${scenario}`, async ({ page, context }) => {
    const value = fixture();
    const { koan, cle } = value.data;
    koan.courses[0].code = "123456";
    const child = { name: koan.courses[0].title, displayId: "2026-01-123456-TEST", timetableCode: "123456" };
    Object.assign(cle.courses[0], {
      name: scenario === "same name" ? child.name : "合成合同講義",
      displayId: "2026-01-654321-TEST", timetableCode: "654321", mergedCourses: [child],
    });
    if (scenario === "previous year" || scenario === "unavailable child") {
      cle.courses.push({ ...child, courseId: "other-section", available: scenario === "previous year",
        displayId: scenario === "previous year" ? "2025-01-123456-TEST" : child.displayId });
      cle.messages.push({ courseId: "other-section", courseName: child.name, unreadCount: 99 });
    }
    await context.route("https://www.cle.osaka-u.ac.jp/**", route => route.fulfill({ body: "Synthetic CLE" }));
    await seed(page, value);
    await nav(page, "授業").click();
    await page.getByRole("button", { name: /^データサイエンス入門、月曜2限/ }).click();
    const detail = page.locator(".desktop-course-detail");
    const link = detail.getByRole("link", { name: /^CLE\s*（新しいタブで開きます）/ });
    const destination = "https://www.cle.osaka-u.ac.jp/ultra/courses/demo-cle-0/outline";
    await expect(link).toHaveAttribute("href", destination);
    const [tab] = await Promise.all([context.waitForEvent("page"), link.click()]);
    await expect(tab).toHaveURL(destination);
    await tab.close();
    await detail.getByRole("tab", { name: /^連絡/ }).click();
    await expect(detail.getByRole("link", { name: /未読メッセージ/ })).toHaveAttribute("href", /demo-cle-0\/messages$/);
    await detail.getByRole("tab", { name: /^資料/ }).click();
    await expect(detail.getByRole("button", { name: "実習の手引きをダウンロード" })).toBeVisible();
  });
}

test("home and course rows reuse a live notice URL from outside the displayed rows", async ({ page, context }) => {
  const value = fixture();
  const noticeUrl = "https://koan.osaka-u.ac.jp/campusweb/__fixture__/notice?keijitype=1&genrecd=2&seqNo=81";
  const liveUrl = noticeUrl + "&link=live";
  const cached = { ...value.data.koan.notices[0], title: "データサイエンス入門のお知らせ", genre: "授業",
    href: noticeUrl + "&link=saved", unread: true, live: false };
  const live = { ...cached, title: "全学掲示の現行リンク", href: liveUrl, live: true, priority: "" };
  value.data.koan.notices = [cached, ...value.data.koan.notices.slice(1), live];
  await context.route("https://koan.osaka-u.ac.jp/**", (route) => route.fulfill({ body: "Synthetic KOAN destination" }));
  await seed(page, value);

  const open = async (row: ReturnType<Page["getByRole"]>) => {
    await expect(row).toHaveAccessibleName(/KOANの個別掲示/);
    const [tab] = await Promise.all([context.waitForEvent("page"), row.press("Enter")]);
    await expect(tab).toHaveURL(liveUrl);
    await tab.close();
  };
  await open(page.getByRole("region", { name: "連絡", exact: true })
    .getByRole("button", { name: /データサイエンス入門のお知らせ/ }));
  await nav(page, "授業").click();
  await page.getByRole("button", { name: /^データサイエンス入門、月曜2限/ }).click();
  await page.getByRole("tab", { name: /^連絡/ }).click();
  const course = page.getByRole("tabpanel", { name: /^連絡/ });
  await expect(course.getByRole("button", { name: /全学掲示の現行リンク/ })).toHaveCount(0);
  await open(course.getByRole("button", { name: /データサイエンス入門のお知らせ/ }));
  expect(await page.evaluate(() => (window as any).fixtureMessages)).not.toContain("auth-ensure-koan");
});

test("pressing navigation and day buttons leaves a single moving highlight", async ({ page }) => {
  await seed(page);
  for (const selector of [".home-week", ".app-nav"]) {
    const group = page.locator(selector);
    const target = group.locator("button").nth(1);
    await target.hover();
    await page.mouse.down();
    await expect(target).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await page.mouse.up();
    await expect(target).toHaveAttribute(selector === ".app-nav" ? "aria-current" : "aria-pressed",
      selector === ".app-nav" ? "page" : "true");
    expect(await group.evaluate(el => getComputedStyle(el, "::before").backgroundColor))
      .not.toBe("rgba(0, 0, 0, 0)");
    await expect(target).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  }
});

test("filter pills slide while rows transfer their fill and underlined tabs stay clear", async ({ page }) => {
  await seed(page);
  const clear = "rgba(0, 0, 0, 0)";
  await page.addStyleTag({ content: ".task-status-tabs { --motion-move: 30s linear; }" });
  const check = async (selector: string, kind: "row" | "pill" | "underline" = "row") => {
    const buttons = page.locator(selector);
    const target = buttons.nth(1);
    await target.hover();
    await page.mouse.down();
    expect(await target.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(clear);
    await page.mouse.up();
    await expect(target).toHaveAttribute(kind === "underline" ? "aria-selected" : "aria-pressed", "true");
    const fills = await buttons.evaluateAll(els => els.map(el => getComputedStyle(el).backgroundColor));
    expect(fills.filter(color => color !== clear)).toHaveLength(kind === "row" ? 1 : 0);
    if (kind === "pill") {
      await expect.poll(() => target.evaluate(button => {
        const group = button.parentElement!;
        return group.getAnimations({ subtree: true }).some(animation =>
          animation instanceof CSSTransition && animation.transitionProperty === "transform");
      })).toBe(true);
    }
    expect(fills[0]).toBe(clear);
  };
  await page.getByRole("button", { name: /連絡一覧/ }).click();
  await check(".task-detail .task-filters button", "pill");
  await nav(page, "授業").click();
  await page.locator(".weekly-course-button").first().click();
  await check(".pane-tabs button", "underline");
  for (const name of ["課題", "掲示"]) {
    await nav(page, name).click();
    await check(".task-status-tabs button", "pill");
    await check(".task-option");
  }
  await nav(page, "成績").click();
  await check(".grade-group-button");
  await check(".pane-tabs button", "underline");
  await nav(page, "設定").click();
  await check(".preferences-nav button", "underline");
});

test("selection markers follow rapid changes and resize without moving controls", async ({ page }) => {
  await seed(page);
  const marker = async (selector: string) => {
    const group = page.locator(selector);
    await expect.poll(() => group.evaluate(el => {
      const css = getComputedStyle(el, "::before");
      const selected = el.querySelector<HTMLElement>(
        'button:is([aria-current=page], [aria-pressed=true], [aria-selected=true])'
      )!;
      const x = new DOMMatrix(css.transform).m41;
      const button = selected.getBoundingClientRect();
      const left = el.getBoundingClientRect().left + el.clientLeft - el.scrollLeft + x;
      return Math.abs(left - button.left) < 0.05 && Math.abs(left + parseFloat(css.width) - button.right) < 0.05;
    })).toBe(true);
  };
  await marker(".home-week");
  await page.locator(".home-week button").last().click();
  await marker(".home-week");
  await nav(page, "掲示").click();
  const filters = page.locator(".task-status-tabs");
  await marker(".task-status-tabs");
  await filters.locator("button").nth(1).click();
  await filters.locator("button").last().click();
  await marker(".task-status-tabs");
  await nav(page, "成績").click();
  await marker(".app-nav");
  await page.locator("#grades-tab-categories").press("End");
  await marker(".pane-tabs");
  await nav(page, "設定").click();
  await page.locator("#settings-tab-data").click();
  await marker(".preferences-nav");
  const tabs = page.locator(".preferences-nav");
  expect(await tabs.evaluate(el => el.getBoundingClientRect().bottom -
    el.querySelector('[aria-selected="true"]')!.getBoundingClientRect().bottom)).toBe(0);
  await page.setViewportSize({ width: 900, height: 760 });
  await marker(".app-nav");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await nav(page, "掲示").click();
  await filters.locator("button").nth(1).press("Enter");
  await marker(".task-status-tabs");
  expect(await filters.evaluate(el => getComputedStyle(el, "::before").transitionDuration)).toBe("0s");
  await marker(".app-nav");
  expect(await page.locator(".app-nav").evaluate(el => getComputedStyle(el, "::before").transitionDuration)).toBe("0s");
});

test("reveal only the changed results, never replay a search or stack animations", async ({ page }) => {
  await seed(page);
  // Hold each reveal so a second selection happens halfway through the fade.
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (animation.id === "result-reveal") {
        animation.pause();
        animation.currentTime = Number(animation.effect!.getComputedTiming().endTime) / 2;
      }
      return animation;
    };
  });
  const count = (selector: string) => page.locator(selector).evaluate(el =>
    el.getAnimations().filter(animation => animation.id === "result-reveal").length);
  await page.getByRole("button", { name: /連絡一覧/ }).click();
  await page.locator(".task-detail .task-filters button").nth(1).click();
  expect(await count("#contact-detail .task-list-scroll")).toBe(1);
  await nav(page, "課題").click();
  const search = page.getByRole("textbox", { name: /課題名・科目名/ });
  await search.fill("可視化");
  await expect(page.locator(".task-list-scroll")).toContainText("可視化");
  expect(await count(".task-list-scroll")).toBe(0);
  await page.locator(".task-status-tabs button").nth(1).click();
  const reveal = await page.locator(".task-list-scroll").evaluateHandle(el =>
    el.getAnimations().find(animation => animation.id === "result-reveal")!);
  await page.locator(".task-status-tabs button").nth(2).click();
  expect(await count(".task-list-scroll")).toBe(1);
  expect(await reveal.evaluate(animation => animation.playState)).toBe("paused");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(() => count(".task-list-scroll")).toBe(0);
  await page.locator(".task-status-tabs button").first().click();
  expect(await count(".task-list-scroll")).toBe(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await nav(page, "掲示").click();
  await page.locator(".task-status-tabs button[aria-pressed=false]").first().click();
  expect(await count("#notice-results")).toBe(1);
  await nav(page, "成績").click();
  await page.locator(".grade-group-button").nth(1).click();
  expect(await count("#grade-group-detail")).toBe(1);
  await expect(page.locator("#grade-group-detail")).toHaveCSS("transform", "none");
});

test("grade tabs remain keyboard accessible during a reveal and respect reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await seed(page);
  // Keep the reveal in flight without relying on the speed of the test runner.
  await page.addStyleTag({ content: ".grade-metrics, .desktop-grades > [role=tabpanel] { animation-play-state: paused; }" });
  await nav(page, "成績").click();
  const panel = page.getByRole("tabpanel");
  const metrics = page.locator(".grade-metrics");
  await expect(metrics).toHaveCSS("animation-name", "content-reveal");
  await expect(metrics).toHaveCSS("transform", "none");
  await expect(panel).toHaveCSS("animation-name", "content-reveal");
  await expect(panel).toHaveCSS("transform", "none");
  await page.locator("#grades-tab-categories").press("ArrowRight");
  await expect(page.locator("#grades-tab-gpa")).toBeFocused();
  await expect(panel).toHaveId("grades-panel-gpa");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(panel).toHaveCSS("animation-name", "none");
  await expect(panel).toHaveCSS("opacity", "1");
});

test("header hover moves only icons and respects reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await seed(page, fixture(), new Date(Date.parse(demoNow) + 120_000).toISOString());
  const theme = page.locator(".theme-toggle-btn");
  const stars = theme.locator(".moon-star");
  const star = stars.first();
  await expect(star).toHaveCSS("opacity", "0");
  const refresh = page.locator(".update-group > .header-action");
  const courses = page.locator(".app-nav button").filter({ has: page.locator(".nav-sheet") });
  for (const button of [page.locator(".app-nav button").first(), courses, refresh, theme]) {
    const bounds = await button.boundingBox();
    await button.hover();
    await expect.poll(() => button.locator("svg").evaluate(svg =>
      svg.getAnimations({ subtree: true }).length)).toBeGreaterThan(0);
    expect(await button.boundingBox()).toEqual(bounds);
  }
  await expect(theme.locator(".moon-crescent")).toHaveCSS("animation-name", "moon-rock");
  await expect(stars).toHaveCount(3);
  expect(await stars.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).animationDelay)))
    .toEqual(["0s", "0.12s", "0.24s"]);
  await theme.locator(".moon").evaluate(svg =>
    Promise.all(svg.getAnimations({ subtree: true }).map(animation => animation.finished)).then(() => undefined));
  expect(await theme.evaluate(button => button.matches(":hover"))).toBe(true);
  await expect(theme.locator(".moon-crescent")).toHaveCSS("transform", "none");
  expect(await stars.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).opacity)))
    .toEqual(["0", "0", "0"]);
  await theme.click();
  const rays = theme.locator(".sun path");
  await expect(rays).toHaveCount(8);
  await expect(rays.first()).toHaveCSS("animation-name", "sun-ray");
  const delays = await rays.evaluateAll(paths => paths.map(path => parseFloat(getComputedStyle(path).animationDelay)));
  expect(delays.every((delay, i) => !i || delay > delays[i - 1])).toBe(true);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(theme.locator(".sun")).toHaveCSS("transform", "none");
  await expect(rays.first()).toHaveCSS("animation-name", "none");
  await courses.hover();
  await expect(courses.locator(".nav-sheet")).toHaveCSS("animation-name", "none");
  await refresh.hover();
  await expect(refresh.locator("svg")).toHaveCSS("animation-name", "none");
  await theme.click();
  await expect(star).toHaveCSS("opacity", "0");
  await expect(theme.locator(".moon-crescent")).toHaveCSS("animation-name", "none");
  await expect(stars.last()).toHaveCSS("animation-name", "none");
});

test("theme toggle crossfades the whole page and respects reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await seed(page);
  const button = page.locator(".theme-toggle-btn");
  const root = page.locator("html");
  const supported = await page.evaluate(() => !!document.startViewTransition);
  await page.addStyleTag({ content: "::view-transition-new(root) { animation-duration: 30s; }" });
  const fading = () => page.evaluate(() => document.getAnimations().some(animation =>
    (animation.effect as KeyframeEffect)?.pseudoElement === "::view-transition-new(root)"));
  await button.click();
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expect(button).toHaveAccessibleName("ライトモードに切り替え");
  if (supported) await expect.poll(fading).toBe(true);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(fading).toBe(false);
  await button.click();
  await expect(root).toHaveAttribute("data-theme", "light");
  expect(await fading()).toBe(false);
  expect(await page.evaluate(() => localStorage.getItem("koan-plus-theme"))).toBe("light");
});

test("startup respects dark theme and reduced motion while the app loads", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("koan-plus-theme", "dark"));
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/src/App.tsx*", async route => {
    await pending;
    await route.continue();
  });
  try {
    // Firefox waits for the deliberately blocked module before firing load.
    await seed(page, fixture(), demoNow, "commit");
    const startup = page.locator('[data-theme="dark"] .startup');
    await expect(startup).toContainText("KOAN Plus を読み込んでいます…");
    await expect(startup).toHaveCSS("display", "grid");
    const sweep = () => startup.locator("span").evaluate(el => getComputedStyle(el, "::after").animationName);
    expect(await sweep()).toBe("none");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expect.poll(sweep).toBe("transition-sweep");
  } finally {
    release();
  }
  await expect(page.locator(".startup")).toHaveCount(0);
});

for (const resolution of ["found", "missing", "failed", "expired", "still-expired"] as const) {
  test(`unknown bulletin link resolves on click or falls back without marking read (${resolution})`, async ({ page, context }) => {
    const value = fixture();
    const notice = value.data.koan.notices[1];
    const destination = notice.href + "#fixture-individual";
    const expired = resolution === "expired" || resolution === "still-expired";
    const found = resolution === "found" || resolution === "expired";
    let releaseLookup!: () => void;
    const waiting = new Promise<void>(resolve => { releaseLookup = resolve; });
    let lookupRequests = 0;
    await context.route("https://koan.osaka-u.ac.jp/**", async (route) => {
      const request = route.request();
      if (request.isNavigationRequest()) return route.fulfill({ body: "Synthetic navigation" });
      expect(request.url()).toBe(BOARD_URL);
      lookupRequests++;
      await waiting;
      const table = `<table><tr><th>表題</th><th>重要度</th><th>ジャンル</th><th>所属</th><th>氏名</th><th>掲示期間</th></tr>
        <tr><td><a href="${destination}">Synthetic notice</a></td><td></td><td>授業</td><td></td><td></td><td></td></tr></table>`;
      await route.fulfill({
        status: resolution === "failed" ? 503 : resolution === "still-expired" || (expired && lookupRequests === 1) ? 401 : 200,
        headers: {
          "access-control-allow-origin": new URL(page.url()).origin,
          "access-control-allow-credentials": "true",
          "content-type": "text/html; charset=utf-8",
        },
        body: found ? table : "<p>掲示はありません</p>",
      });
    });
    await seed(page, value);
    await page.evaluate(() => {
      const mock = (window as any).chrome.runtime;
      const original = mock.sendMessage;
      mock.sendMessage = async (message: { type: string }) => {
        if (message.type !== "auth-ensure-koan") return original(message);
        (window as any).fixtureMessages.push(message.type);
        return { ok: true, tabId: 1 };
      };
    });
    await page.getByRole("button", { name: /連絡一覧/ }).click();
    const row = page.getByRole("button", { name: /線形代数学：次回授業の教室変更について/ });
    await expect(row).toHaveAccessibleName(/KOANで掲示を検索/);
    expect(lookupRequests).toBe(0);
    const opened = context.waitForEvent("page");
    await row.press("Enter");
    const tab = await opened;
    const status = tab.getByRole("status");
    await expect(status).toHaveCSS("display", "grid");
    await expect(status.getByText("掲示のリンクを確認しています…")).toBeVisible();
    await expect(status).toContainText("KOANの掲示一覧を開きます");
    await expect(row).toHaveAttribute("aria-disabled", "true");
    await expect(row).toContainText("未読");
    await row.dispatchEvent("click");
    releaseLookup();
    await expect(tab).toHaveURL(found ? destination : BOARD_URL);
    expect(await tab.evaluate(() => window.opener)).toBe(null);
    await expect(row).not.toHaveAttribute("aria-disabled", "true");
    if (found) await expect(row).not.toContainText("未読");
    else await expect(row).toContainText("未読");
    if (resolution === "failed") await expect(page.getByRole("alert")).toContainText("掲示一覧を開きました");
    expect(lookupRequests).toBe(expired ? 2 : 1);
    expect(await page.evaluate(() => (window as any).fixtureMessages.filter((type: string) => type === "auth-ensure-koan"))).toHaveLength(expired ? 1 : 0);
    await tab.close();
  });
}

test("both search tabs normalize width and retain independent filters when switching", async ({ page }) => {
  const value = fixture();
  value.data.koan.notices[0].title = "ＡＢＣ ﾃｽﾄ通知";
  await seed(page, value);
  await nav(page, "課題").click();
  const taskSearch = page.getByRole("textbox", { name: /課題名・科目名/ });
  await taskSearch.fill("第２回　ﾃﾞｰﾀｻｲｴﾝｽ");
  await page.getByRole("button", { name: /^未提出/ }).click();
  await expect(page.getByRole("link", { name: /第2回レポート/ })).toBeVisible();
  await nav(page, "掲示").click();
  const noticeSearch = page.getByRole("textbox", { name: "掲示を検索" });
  await noticeSearch.fill("テスト　abc");
  await page.getByRole("group", { name: "状態" }).getByRole("button", { name: /^重要/ }).click();
  await expect(page.locator(".desktop-notice-row")).toHaveCount(1);
  await nav(page, "課題").click();
  await expect(taskSearch).toHaveValue("第２回　ﾃﾞｰﾀｻｲｴﾝｽ");
  await expect(page.getByRole("button", { name: /^未提出/ })).toHaveAttribute("aria-pressed", "true");
  await nav(page, "掲示").click();
  await expect(noticeSearch).toHaveValue("テスト　abc");
  await expect(page.getByRole("group", { name: "状態" }).getByRole("button", { name: /^重要/, pressed: true })).toBeVisible();
  await expect(page.locator(".desktop-notice-row")).toHaveCount(1);
});

test("partial cache notices and assignments recover from no matches by clearing search", async ({ page }) => {
  const value = fixture();
  value.data.koan.snapshotComplete = false;
  value.data.cle.warnings = ["課題: 合成の一部取得"];
  await seed(page, value);
  await nav(page, "課題").click();
  await page.getByRole("textbox", { name: /課題名・科目名/ }).fill("該当しない課題");
  const tasks = page.getByRole("region", { name: "全科目の課題" });
  await expect(tasks.getByText("課題を確認できていません")).toBeVisible();
  await expect(tasks.getByRole("heading", { name: "条件に一致する課題はありません" })).toBeVisible();
  await expect(page.getByRole("button", { name: /リセット/ })).toHaveCount(0);
  await page.getByRole("button", { name: "検索語を消去" }).click();
  await expect(tasks.getByRole("link", { name: /第2回レポート/ })).toBeVisible();
  await nav(page, "掲示").click();
  await page.getByRole("textbox", { name: "掲示を検索" }).fill("該当しない掲示");
  const notices = page.getByRole("region", { name: "掲示一覧" });
  await expect(notices.getByRole("status")).toHaveText("掲示を一部取得できませんでした");
  await expect(notices.getByRole("heading", { name: "条件に一致する掲示はありません" })).toBeVisible();
  await expect(page.getByRole("button", { name: /リセット/ })).toHaveCount(0);
  await page.getByRole("button", { name: "検索語を消去" }).click();
  await expect(notices.locator(".desktop-notice-row").first()).toBeVisible();
});

test("a week crossing the previous month offers no retry for days missing from that cache", async ({ page }) => {
  await seed(page, fixture(), "2026-10-01T10:00:00+09:00");
  const schedule = page.getByLabel("日別時間割");
  await schedule.getByRole("button", { name: "今日に戻る" }).click();
  await schedule.getByRole("button", { name: /9月30日/ }).click();
  await expect(schedule.getByRole("status")).toHaveText("この日の時間割は保存されていません");
  await expect(schedule.getByRole("button", { name: /取得|再試行/ })).toHaveCount(0);
  await schedule.getByRole("button", { name: /10月1日/ }).click();
  await expect(schedule.getByText("選択した日の授業はありません")).toBeVisible();
});

test("GPA chart stretches to the pane without scaling its labels or markers", async ({ page }) => {
  await seed(page);
  await nav(page, "成績").click();
  await page.locator("#grades-tab-gpa").click();
  const chart = page.locator(".gpa-chart svg");
  for (const width of [1440, 1024, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => chart.evaluate(svg => {
      const pane = svg.closest(".gpa-trend")!.getBoundingClientRect();
      const box = svg.getBoundingClientRect();
      return box.height > 320 && Math.abs(pane.bottom - box.bottom) <= 2;
    })).toBe(true);
    await expect(chart.locator(".gpa-value").first()).toHaveCSS("font-size", "14px");
    await expect(chart.locator(".gpa-label").first()).toHaveCSS("font-size", "12px");
    await expect(chart.locator(".gpa-term-line").first()).toHaveCSS("stroke-width", "2px");
    await expect.poll(() => chart.evaluate(svg => {
      const point = svg.querySelectorAll("circle");
      const last = point[point.length - 1].getBoundingClientRect();
      return [Math.round(last.width), Math.round(svg.getBoundingClientRect().right - last.right)];
    })).toEqual([8, 56]);
  }
});

test("many legacy GPA rows keep source values while the chart plots the available half-year results", async ({ page }, testInfo) => {
  const value = fixture();
  value.data.grades.termGpas = Array.from({ length: 8 }, (_, index) => {
    const year = String(2019 + index);
    return [
      { year, term: "春学期", gpa: "0.00" },
      { year, term: "夏学期", gpa: index === 1 ? "" : "3.21" },
      { year, term: "秋学期", gpa: "0.00" },
      { year, term: index === 3 ? "後期" : "冬学期", gpa: index === 3 ? "0.00" : "3.27" },
    ];
  }).flat();
  await page.setViewportSize({ width: 1440, height: 900 });
  await seed(page, value);
  await nav(page, "成績").click();
  await page.getByRole("tab", { name: "学期 GPA" }).click();
  const plot = page.locator(".gpa-chart");
  const table = page.getByRole("table", { name: "学期ごとの GPA" });
  await expect(table.getByRole("cell", { name: "0.00", exact: true })).toHaveCount(17);
  await expect(plot.locator(".gpa-point circle")).toHaveCount(14);
  await expect(plot.locator(".gpa-value", { hasText: /0\.00/ })).toHaveCount(0);
  await expect(plot.locator(".gpa-term-line")).toHaveCount(11);
  expect(await plot.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  await page.getByRole("button", { name: "ダークモードに切り替え" }).click();
  await expect(page.locator(".gpa-point circle").first()).toHaveCSS("fill", "rgb(130, 123, 201)");
  if (testInfo.project.name === "chromium") {
    await page.screenshot({ animations: "disabled", path: testInfo.outputPath("18-legacy-gpa-dark-1440.png") });
  }
});

test("task collection feedback distinguishes unfetched, partial and verified zero", async ({ page }) => {
  await page.setViewportSize({ width: 890, height: 590 });
  const value = fixture();
  value.data.cle.tasks = [];
  value.data.cle.tasksUpdatedAt = "";
  await seed(page, value);
  await nav(page, "課題").click();
  await expect(page.getByText("課題はまだ取得していません")).toBeVisible();
  await expect(page.getByRole("heading", { name: "課題はありません" })).toHaveCount(0);
  await page.evaluate(({ key, at }) => {
    const next = JSON.parse(localStorage.getItem(key)!);
    next.tasksUpdatedAt = at;
    next.warnings = ["課題: 合成の取得失敗"];
    localStorage.setItem(key, JSON.stringify(next));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  }, { key: CLE_CACHE_KEY, at: demoNow });
  await expect(page.getByText("課題を確認できていません")).toBeVisible();
  await page.evaluate((key) => {
    const next = JSON.parse(localStorage.getItem(key)!);
    next.warnings = [];
    localStorage.setItem(key, JSON.stringify(next));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  }, CLE_CACHE_KEY);
  await expect(page.getByRole("heading", { name: "課題はありません" })).toBeVisible();
});

test("material actions use the selected course cache and preserve it after failed refresh", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await seed(page);
  await page.evaluate(() => {
    const original = window.chrome.runtime.sendMessage;
    (window as any).fixtureDownloads = [];
    window.chrome.runtime.sendMessage = (async (message: { type: string }) => {
      if (message.type === "cle-download" || message.type === "cle-download-batch") {
        (window as any).fixtureDownloads.push(message);
        return { ok: true, downloadId: 1, started: 1, failed: [] };
      }
      return original(message);
    }) as typeof original;
  });
  await nav(page, "授業").click();
  await page.getByRole("button", { name: new RegExp(intensive) }).click();
  const panel = page.getByRole("tabpanel", { name: "資料 1" });
  const download = panel.getByRole("button", { name: "実習の手引きをダウンロード" });
  const top = (await download.boundingBox())!.y;
  await download.click();
  await panel.getByRole("button", { name: "1件の資料をすべてダウンロード" }).click();
  await expect(panel.locator(".materials-result")).toBeVisible();
  expect((await download.boundingBox())!.y).toBe(top);
  const target = "https://www.cle.osaka-u.ac.jp/__fixture__/guide.pdf";
  expect(await page.evaluate(() => (window as any).fixtureDownloads)).toEqual([
    { type: "cle-download", url: target, fileName: "guide.pdf" },
    { type: "cle-download-batch", files: [{ url: target, fileName: `${intensive}/guide.pdf` }] },
  ]);
  await panel.getByRole("button", { name: "再取得" }).click();
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(download).toBeVisible();
  expect((await download.boundingBox())!.y).toBe(top);
});

test("a narrow desktop keeps search, notice filters and GPA empty state reachable", async ({ page }, testInfo) => {
  const value = fixture();
  value.data.grades.termGpas = [];
  await page.setViewportSize({ width: 720, height: 600 });
  await seed(page, value);
  await nav(page, "課題").click();
  const search = page.getByRole("textbox", { name: /課題名・科目名/ });
  await search.fill("線形代数");
  await search.press("Escape");
  await expect(search).toHaveValue("");
  await expect(page.getByRole("button", { name: /^未提出/ })).toBeInViewport();
  await nav(page, "掲示").click();
  await expect(page.getByRole("button", { name: /^全ジャンル/ })).toBeInViewport();
  if (testInfo.project.name === "chromium") {
    await page.screenshot({ animations: "disabled", path: testInfo.outputPath("17-narrow.png") });
  }
  await page.keyboard.press("Escape");
  await nav(page, "成績").click();
  await page.getByRole("tab", { name: "学期 GPA" }).click();
  await expect(page.getByRole("tabpanel", { name: "学期 GPA" })).toHaveText("学期 GPA はありません");
  await expect(page.getByRole("img", { name: /公式 GPA/ })).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await nav(page, "授業").click();
  await page.getByRole("button", { name: "データサイエンス入門" }).click();
  await expect(page.locator(".weekly-layout")).toHaveCSS("transition-property", "none");
  await expect(page.locator(".desktop-course-detail")).toHaveCSS("animation-name", "none");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(720);
});

test("home skips holidays and cancelled classes and keeps manual dates across weeks", async ({ page }) => {
  const { data, caches } = fixture();
  const lesson = { title: "合成演習", period: "2", room: "講義室" };
  data.koan.schedule = [
    { ...lesson, date: "2026-10-14" },
    { ...lesson, date: "2026-10-04" },
    { ...lesson, date: "2026-10-05" },
    { ...lesson, date: "2026-10-06", kind: "holiday", title: "休日" },
    { ...lesson, date: "2026-10-07", kind: "other", title: "学内行事" },
  ];
  data.koan.changes = [
    { date: "2026-10-05", type: "休講", course: lesson.title, period: "2" },
    { date: "2026-10-12", type: "補講", course: lesson.title, period: "3" },
  ];
  await seed(page, { data, caches });
  const panel = page.getByLabel("日別時間割");
  await expect(panel.getByRole("button", { name: /10月12日/ })).toHaveAttribute("aria-pressed", "true");
  await expect(panel).toContainText("補講");
  await panel.getByText("今日に戻る").click();
  await expect(panel).toContainText("休講");
  await panel.getByRole("button", { name: /10月8日/ }).click();
  await expect(panel.locator(".empty-state")).toContainText("選択した日の授業はありません");
  await panel.getByText("次の授業日へ").click();
  await expect(panel).toContainText("補講");
  await expect(page.locator(".app-brand img")).toHaveCount(0);
  await expect(page.locator(".app-brand b")).toHaveCSS("font-style", "italic");
});

test("home selects the earliest available class in the next month", async ({ page }) => {
  const value = fixture();
  const lesson = { title: "合成授業", period: "1", room: "" };
  value.data.koan.schedule = ["2026-11-04", "2026-10-30", "2026-11-02"].map(date => ({ ...lesson, date }));
  value.data.koan.changes = [];
  await seed(page, value, "2026-10-31T09:00:00+09:00");
  await expect(page.getByRole("button", { name: /11月2日/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("日別時間割")).toContainText("合成授業");
});

test("home advances at the last class end across a weekend and respects manual selection", async ({ page }) => {
  const value = fixture();
  const lesson = { date: "2026-10-09", title: "合成演習", period: "3限", room: "" };
  value.data.koan.schedule = [
    { ...lesson, period: "1限" }, lesson, { ...lesson, period: "5限" },
    { ...lesson, date: "2026-10-12" },
  ];
  value.data.koan.changes = [{ date: lesson.date, period: "5限", course: lesson.title, type: "休講" }];
  await page.clock.install({ time: new Date("2026-10-09T14:59:00+09:00") });
  await page.clock.pauseAt(new Date("2026-10-09T14:59:50+09:00"));
  await seed(page, value, "");
  const panel = page.getByLabel("日別時間割");
  const selected = panel.getByRole("button", { pressed: true }).and(panel.locator(".home-week button"));
  await expect(selected).toHaveAccessibleName(/10月9日/);
  await page.clock.fastForward(10_000);
  await expect(selected).toHaveAccessibleName(/10月12日/);
  await panel.getByText("今日に戻る").click();
  await page.clock.fastForward(60_000);
  await expect(selected).toHaveAccessibleName(/10月9日/);
});

for (const [time, period, expected] of [
  ["18:19", "5限", "10月5日"],
  ["18:20", "5限", "10月6日"],
  ["20:30", "未定", "10月5日"],
]) {
  test("home accounts for remaining makeup classes " + time, async ({ page }) => {
    const value = fixture();
    const lesson = { title: "合成授業", period: "2限", room: "" };
    value.data.koan.schedule = ["2026-10-05", "2026-10-06"].map(date => ({ ...lesson, date }));
    value.data.koan.changes = [{ date: "2026-10-05", period, course: "合成補講", type: "補講" }];
    await seed(page, value, "2026-10-05T" + time + ":00+09:00");
    await expect(page.locator(".home-week [aria-pressed=true]")).toHaveAccessibleName(new RegExp(expected));
  });
}

test("extension body defaults do not shrink course or grade tabs", async ({ page }) => {
  await seed(page);
  // Simulate the lower-priority font Chrome supplies on extension pages.
  await page.addStyleTag({ content: ":where(body) { font-size: 75%; }" });
  await expect(page.locator("body")).toHaveCSS("font-size", "14px");
  await nav(page, "授業").click();
  await page.locator(".weekly-course-button").first().click();
  await expect(page.locator(".desktop-course-detail .pane-tabs button").first()).toHaveCSS("font-size", "14px");
  for (const tab of ["tasks", "communications"]) {
    const count = page.locator(`#course-tab-${tab} b`);
    await expect(count).toHaveCSS("font-size", "14px");
    await expect(count).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(count).toHaveCSS("padding-inline-start", "0px");
    await expect(count).toHaveCSS("font-variant-numeric", "tabular-nums");
  }
  await nav(page, "成績").click();
  await expect(page.locator(".desktop-grades .pane-tabs button").first()).toHaveCSS("font-size", "14px");
});

test("tasks and notices align their sidebars, filters, list headers and rows", async ({ page }) => {
  await seed(page);
  const layout = async (name: string) => {
    await nav(page, name).click();
    const panes = page.locator(".group-panes");
    await expect(panes.locator(".task-row, .desktop-notice-row").first()).toBeVisible();
    return panes.evaluate(root => {
      const rect = (selector: string) => root.querySelector(selector)!.getBoundingClientRect();
      const heading = rect(".task-sidebar h2");
      const all = rect(".task-sidebar > .task-option");
      const filters = rect(".task-status-tabs");
      const row = rect(".task-row, .desktop-notice-row");
      return {
        sidebar: rect(".task-sidebar").width,
        heading: heading.height, all: all.height,
        aligned: heading.bottom === filters.top && all.bottom === filters.bottom,
        header: rect(".task-section h3, .desktop-notice-columns").height,
        search: rect(".desktop-search").x, firstRow: row.y, height: row.height,
        subject: rect(".task-detail .row-subject").x, arrow: rect(".task-detail .destination-icon").right,
      };
    });
  };
  for (const width of [1460, 1024]) {
    await page.setViewportSize({ width, height: 820 });
    const tasks = await layout("課題");
    expect(tasks).toMatchObject({ sidebar: Math.min(300, width / 4), heading: 58, all: 49, header: 40, aligned: true });
    const { height: taskHeight, ...taskLayout } = tasks;
    const { height: noticeHeight, ...noticeLayout } = await layout("掲示");
    expect(noticeLayout).toEqual(taskLayout);
    expect(noticeHeight).toBe(taskHeight);
  }
});

test("task headings use the desktop type scale", async ({ page }) => {
  await seed(page);
  await nav(page, "課題").click();
  await expect(page.locator("#task-course-title")).toHaveCSS("line-height", "24px");
  await expect(page.locator(".task-section h3").first()).toHaveCSS("line-height", "16px");
});

test("grade headings and column labels stay in place while rows scroll", async ({ page }) => {
  await page.setViewportSize({ width: 1050, height: 410 });
  await seed(page);
  await nav(page, "成績").click();
  const check = async (selector: string) => {
    const scroll = page.locator(selector);
    const heading = page.locator(".grade-detail-heading");
    const column = scroll.getByRole("columnheader").first();
    const before = await heading.boundingBox();
    const top = (await column.boundingBox())!.y;
    expect(top).toBeCloseTo(before!.y + before!.height, 0);
    await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    expect(await heading.boundingBox()).toEqual(before);
    expect((await column.boundingBox())!.y).toBeCloseTo(top, 0);
    await expect(scroll.locator("tbody tr").last()).toBeInViewport();
  };
  await check("#grade-group-detail");
  await page.locator(".grade-group-button").nth(1).click();
  await expect(page.locator("#grade-group-detail")).toHaveJSProperty("scrollTop", 0);
  await page.goBack();
  await expect.poll(() => page.locator("#grade-group-detail").evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await page.locator("#grades-tab-history").click();
  await check("#grade-history-detail");
});

test("grade summary dividers line up with the tabs and each sidebar", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await seed(page);
  await nav(page, "成績").click();
  const divider = (selector: string) => page.locator(selector).first().evaluate(el => {
    const style = getComputedStyle(el);
    return [el.getBoundingClientRect().right, style.borderRightWidth, style.borderRightStyle];
  });
  for (const width of [1461, 980, 900]) {
    await page.setViewportSize({ width, height: 800 });
    const tabs = await divider(".desktop-grades .pane-tabs");
    expect(tabs.slice(1)).toEqual(["1px", "solid"]);
    expect(await divider(".grade-metrics > div")).toEqual(tabs);
    if (width <= 900) expect(await divider(".grade-metrics > div:nth-child(3)")).toEqual(tabs);
    for (const tab of ["categories", "gpa", "history"]) {
      await page.locator(`#grades-tab-${tab}`).click();
      expect(await divider(".grade-group-list")).toEqual(tabs);
    }
  }
});

test("grade tabs share the sidebar width and show half-year GPA and filterable history", async ({ page }) => {
  await seed(page);
  await nav(page, "成績").click();
  await expect(page.locator(".grade-group-list h2")).toHaveCount(0);
  const tabs = page.locator(".desktop-grades .pane-tabs");
  const list = await page.locator(".grade-group-list").boundingBox();
  const bar = await tabs.boundingBox();
  expect(bar!.width).toBeCloseTo(list!.width, 0);
  expect(bar!.y + bar!.height).toBeCloseTo(list!.y, 0);
  for (const tab of await tabs.getByRole("tab").all()) {
    await expect(tab).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    expect(Math.abs((await tab.boundingBox())!.width - bar!.width / 3)).toBeLessThan(1);
  }
  await page.locator("#grades-tab-gpa").click();
  await expect(page.locator(".gpa-label")).toHaveText(["2024春・夏", "2024秋・冬", "2025春・夏", "2025秋・冬", "2026春・夏", "2026秋・冬"]);
  await page.locator("#grades-tab-history").click();
  const years = page.getByRole("region", { name: "年度" });
  await years.getByRole("button", { name: /^2025/ }).click();
  const rows = page.locator(".grade-history-table tbody tr");
  const expectedYears = demo.grades.history.filter(item => item.year === "2025").map(item => item.year);
  await expect(rows.locator("td:nth-child(3)")).toHaveText(expectedYears);
  await years.getByRole("button", { name: /^すべて/ }).click();
  await expect(rows).toHaveCount(demo.grades.history.length);
});

test("course task failures survive reopening without an automatic retry", async ({ page }) => {
  const value = fixture();
  Object.assign(value.data.cle, { ownerHash: "owner-v1:" + "a".repeat(64) });
  Object.assign(value.data.cle.courses[0], { displayId: "2026-01-123456-TEST", timetableCode: "123456" });
  value.data.koan.courses[0].code = "123456";
  await seed(page, value);
  const attempts = () => page.evaluate(() => (window as any).fixtureMessages.filter((type: string) => type === "auth-ensure-cle").length);
  const manualRuns = () => page.evaluate(() => JSON.parse(localStorage.getItem("koan-plus-sync-state-v1") || "{}").dashboard?.manualRuns?.length ?? 0);
  await nav(page, "授業").click();
  const open = page.getByRole("button", { name: /^データサイエンス入門、月曜2限/ });
  const retry = page.locator(".course-task-progress").getByRole("button", { name: "再試行" });
  await open.click();
  await expect(retry).toBeEnabled();
  expect(await attempts()).toBe(1);
  await page.getByRole("button", { name: "授業詳細を閉じる", exact: true }).click();
  await open.click();
  await expect(retry).toBeEnabled();
  expect(await attempts()).toBe(1);
  expect(await manualRuns()).toBe(0);
  await retry.click();
  await expect.poll(attempts).toBe(2);
  expect(await manualRuns()).toBe(1);
});

test("course tasks load only the opened course and reuse verified statuses on reopen", async ({ page }) => {
  const value = fixture();
  const salt = "a".repeat(64);
  const userId = "synthetic-student";
  const ownerHash = "owner-v1:" + createHash("sha256").update([salt, "cle", userId].join("\0")).digest("hex");
  Object.assign(value.caches, { "koan-plus-cache-owner-salt-v1": salt });
  Object.assign(value.data.cle, { ownerHash });
  Object.assign(value.data.cle.courses[0], { displayId: "2026-01-123456-TEST", timetableCode: "123456", userId });
  value.data.koan.courses[0].code = "123456";
  const old = value.data.cle.tasks.find((task: CleTask) => task.id === "late-unknown")!;
  old.dueAt = "2026-08-01T12:00:00Z";
  const history = Array.from({ length: 19 }, (_, index) => ({
    ...old, id: `past-${index}`, title: `過去の合成課題 ${index}`, status: "状態不明" as const,
  }));
  value.data.cle.tasks.push(...history);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await seed(page, value);
  await page.evaluate(({ userId, old, history }) => {
    const runtime = (window as any).chrome.runtime;
    const send = runtime.sendMessage;
    (window as any).reads = [];
    runtime.sendMessage = async (message: any) => {
      if (message.type === "auth-ensure-cle") {
        await new Promise(resolve => { (window as any).resumeTaskRead = resolve; });
        return { ok: true, tabId: 1 };
      }
      if (message.type !== "cle-fetch") return send(message);
      const path = new URL(message.request.url).pathname;
      (window as any).reads.push(path);
      const results = path.endsWith("/users/me/courses") ? [{ userId }]
        : path.endsWith("/attempts") ? [{ status: "NeedsGrading" }]
        : [old, ...history].map(task => ({
          userId, columnId: task.id, canStudentViewGradeResults: false,
          submissionStatus: { status: task.id === old.id ? "SUBMITTED" : "NO_STATUS" },
          column: { id: task.id, visible: true, columnName: task.title, contentId: "fixture",
            groupContent: false, anonymousGrading: false, permanentAnonymous: false },
        }));
      return { ok: true, response: { ok: true, status: 200, text: JSON.stringify({ results, paging: { nextPage: null } }) } };
    };
  }, { userId, old, history });
  await nav(page, "授業").click();
  expect(await page.evaluate(() => (window as any).reads)).toEqual([]);
  await page.getByRole("button", { name: /^データサイエンス入門、月曜2限/ }).click();
  const detail = page.locator(".desktop-course-detail");
  const row = detail.getByRole("link", { name: /期限を過ぎた可視化レポート/ });
  const archive = detail.getByRole("button", { name: /^提出済み・採点済み/ });
  await expect(archive).toHaveAttribute("aria-pressed", "false");
  const uncertainFilter = detail.getByRole("button", { name: /^未確認/ });
  await uncertainFilter.click();
  const older = detail.locator(".older-tasks summary");
  await expect(older).toHaveText("期限から30日以上経過 · 20件");
  await expect(row).toBeHidden();
  await older.click();
  await expect(row).toBeVisible();
  const chipTops = () => detail.locator(".task-filters button").evaluateAll(buttons =>
    buttons.map(button => button.getBoundingClientRect().top));
  await expect(detail.locator(".course-task-progress")).toContainText("確認中");
  await page.evaluate(() => document.fonts.ready);
  const loadingTops = await chipTops();
  await page.evaluate(() => (window as any).resumeTaskRead());
  await expect(detail.locator(".course-task-progress")).toHaveCount(0);
  expect(await chipTops()).toEqual(loadingTops);
  await expect(uncertainFilter.locator("b")).toHaveText("0");
  await archive.click();
  await expect(uncertainFilter).toHaveCount(0);
  await expect(row).toContainText("提出済み");
  await expect(detail.getByRole("link", { name: /過去の合成課題.*提出済み/ })).toHaveCount(19);
  await detail.getByRole("tab", { name: /^連絡/ }).click();
  await detail.getByRole("tab", { name: /^課題/ }).click();
  await expect(archive).toHaveAttribute("aria-pressed", "true");
  await expect(row).toContainText("提出済み");
  const reads: string[] = await page.evaluate(() => (window as any).reads);
  expect(reads.slice(0, 2)).toEqual([
    "/learn/api/public/v1/users/me/courses", "/learn/api/v1/courses/demo-cle-0/gradebook/grades",
  ]);
  expect(reads.slice(2).sort()).toEqual([old, ...history].map(task =>
    `/learn/api/public/v2/courses/demo-cle-0/gradebook/columns/${task.id}/attempts`).sort());
});

test("task panes combine course and status, follow search and open the matching course", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 480 });
  await seed(page);
  await nav(page, "課題").click();
  const sidebar = page.locator(".task-sidebar");
  const course = sidebar.getByRole("button", { name: /データサイエンス入門/ });
  const all = sidebar.getByRole("button", { name: /^すべての授業/ });
  const tabs = page.getByRole("group", { name: "状況" });
  const headers = page.locator(".task-section h3");
  const list = page.locator(".task-list-scroll");
  const reset = page.locator(".task-detail .pane-heading").getByRole("button", { name: "条件をリセット" });
  await expect(headers.locator("span")).toHaveText(["課題名", "提出状況", "期限"]);
  await expect(tabs.locator("button[aria-controls=task-detail] b")).toHaveText(["7", "1", "6", "2", "2"]);
  await expect(list.locator(".row-subject small")).toHaveCount(7);
  await expect(reset).toHaveCount(0);
  await list.evaluate(el => el.scrollTop = 100);
  await expect(list).toHaveJSProperty("scrollTop", 100);
  await course.click();
  await expect(list).toHaveJSProperty("scrollTop", 0);
  await expect(reset).toHaveCount(0);
  await expect(course).toHaveAttribute("aria-pressed", "true");
  await expect(all.locator("b")).toHaveText("7");
  await expect(list.locator(".row-subject small")).toHaveCount(0);
  await expect(list.getByRole("link")).toHaveCount(5);
  await expect(tabs.locator("b")).toHaveText(["5", "1", "1", "0", "1"]);
  await expect(page.locator(".task-detail .pane-heading")).toContainText("5件");
  const done = tabs.getByRole("button", { name: /^提出済み/ });
  await done.click();
  await expect(done).toHaveAttribute("aria-pressed", "true");
  await expect(list.getByRole("link")).toHaveCount(1);
  const graded = page.getByRole("link", { name: /第1回レポート：身近なデータを探す/ });
  await expect(graded.locator('[data-status="採点済み"]')).toContainText("9/10");
  await expect(graded.locator(".task-due")).toHaveText("10/2 23:59");
  await expect(graded.locator(".task-due")).not.toHaveClass(/task-due-attention/);
  await expect(graded.locator(".task-due")).not.toContainText("期限超過");
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("course.png") });
  await all.click();
  await expect(done).toHaveAttribute("aria-pressed", "true");
  await expect(list.getByRole("link")).toHaveCount(2);
  await expect(list.getByRole("link").first()).toContainText("提出済み研究計画");
  await course.click();
  await page.getByRole("textbox", { name: /課題名・科目名/ }).fill("可視化の演習ノート");
  await expect(course.locator("b")).toHaveText("0");
  await expect(all.locator("b")).toHaveText("0");
  await expect(tabs.locator("b")).toHaveText(["0", "1", "0", "0", "0"]);
  await tabs.getByRole("button", { name: /^未提出/ }).click();
  await expect(page.getByRole("heading", { name: "条件に一致する課題はありません" })).toBeVisible();
  await tabs.getByRole("button", { name: /^期限超過/ }).click();
  await expect(list.getByRole("link")).toContainText("可視化の演習ノート");
  await all.click();
  await tabs.getByRole("button", { name: /^未提出/ }).click();
  await page.getByRole("button", { name: "検索語を消去" }).click();
  await expect(reset).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: /課題名・科目名/ })).toBeFocused();
  await expect(all).toHaveAttribute("aria-pressed", "true");
  await expect(headers.locator("span")).toHaveText(["課題名", "提出状況", "期限"]);
  await expect(list.locator("details")).toHaveCount(0);
  await course.click();
  await page.getByRole("button", { name: /授業詳細を開く/ }).click();
  await expect(nav(page, "授業")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "データサイエンス入門" })).toBeVisible();
  const past = page.locator("#course-panel-tasks");
  await expect(past.locator(".task-filters b")).toHaveText(["5", "1", "1", "1"]);
  await expect(past.getByText("期限を過ぎた可視化レポート")).toBeHidden();
  await past.getByRole("button", { name: /^未確認/ }).click();
  await expect(past.getByText("期限を過ぎた可視化レポート")).toBeVisible();
  await expect(past.locator(".task-due-attention")).toHaveCount(0);
});

test("older deadlines collapse separately under overdue and uncertain, including search results", async ({ page }) => {
  const value = fixture();
  const base = value.data.cle.tasks[0];
  value.data.cle.tasks = ["未着手", "状態不明"].flatMap((status, index) =>
    [29, 30, 31].map(days => ({
      ...base, status, id: `old-${index}-${days}`, title: `合成課題${days}`,
      dueAt: new Date(Date.parse(demoNow) - days * 86400000).toISOString(),
    })));
  await seed(page, value);
  await expect(page.locator(".next-actions .home-filters b")).toHaveText(["0", "1", "1"]);
  await nav(page, "課題").click();
  const list = page.locator(".task-list-scroll");
  const older = list.locator("summary");
  await expect(page.getByRole("button", { name: /^過去の課題/ })).toHaveCount(0);
  for (const label of [/^期限超過/, /^未確認/]) {
    const filter = page.locator(".task-filters").getByRole("button", { name: label });
    await filter.click();
    await expect(filter.locator("b")).toHaveText("3");
    await expect(list.getByRole("link")).toHaveCount(1);
    await expect(list.getByRole("link")).toContainText("合成課題29");
    await expect(older).toHaveText("期限から30日以上経過 · 2件");
    await older.press("Enter");
    await expect(list.getByRole("link")).toHaveCount(3);
  }
  await page.getByRole("textbox", { name: /課題名・科目名/ }).fill("合成課題30");
  await expect(older).toHaveText("期限から30日以上経過 · 1件");
  await older.click();
  await expect(list.getByRole("link")).toContainText("合成課題30");
});

test("home orders confirmed upcoming drafts and unstarted tasks and separates counts", async ({ page }) => {
  const value = fixture();
  const base = value.data.cle.tasks[0];
  const due = (hours: number) => new Date(Date.parse(demoNow) + hours * 3600000).toISOString();
  value.data.cle.tasks = [
    { ...base, id: "later", title: "後の課題", status: "未着手", dueAt: due(12) },
    { ...base, id: "unchecked", status: "状態不明", statusUpdatedAt: undefined, dueAt: due(1) },
    { ...base, id: "draft", title: "先の課題", status: "一時保存", dueAt: due(2) },
    { ...base, id: "past", status: "一時保存", dueAt: due(-2) },
    { ...base, id: "done", status: "提出済み", dueAt: due(1) },
    { ...base, id: "future", status: "未着手", dueAt: due(1), release: { checkedAt: demoNow, start: Date.parse(due(1)) } },
  ];
  await seed(page, value);
  const home = page.locator(".next-actions");
  await expect(home.locator(".row-subject strong")).toHaveText(["先の課題", "後の課題"]);
  await expect(home.locator(".task-submission")).toHaveText(["一時保存", "未着手"]);
  const filters = home.getByRole("group", { name: "状況" });
  await expect(filters.locator("b")).toHaveText(["2", "1", "1"]);
  await expect(filters.getByRole("button", { name: /^未提出/, pressed: true })).toBeVisible();
  await filters.getByRole("button", { name: /^期限超過/ }).click();
  await expect(home.locator(".task-submission")).toHaveText(["一時保存"]);
  await expect(home.locator(".task-due")).toContainText("期限超過");
  await filters.getByRole("button", { name: /^未確認/ }).click();
  await expect(home.locator(".task-submission")).toHaveText(["未確認"]);
  await filters.getByRole("button", { name: /^未提出/ }).press("Enter");
  await expect(home.locator(".row-subject strong")).toHaveText(["先の課題", "後の課題"]);
  await expect(nav(page, "ホーム")).toHaveAttribute("aria-current", "page");
  await expect(home).not.toContainText("公開前");
});

test("home summarizes undated work without filling rows or declaring all work finished", async ({ page }) => {
  const value = fixture();
  value.data.cle.tasks = value.data.cle.tasks.filter(task => task.id === "undated");
  await seed(page, value);
  const home = page.locator(".next-actions");
  await expect(home).toContainText("期限前の未提出課題はありません");
  await expect(home.locator(".compact-task-row")).toHaveCount(0);
  await expect(home).not.toContainText("期限なし");
  await home.getByRole("button", { name: /^未確認/ }).click();
  await expect(home).toContainText("未確認の課題はありません");
  await home.getByRole("button", { name: /課題一覧/ }).click();
  const filters = page.getByRole("group", { name: "状況" });
  await expect(filters.getByRole("button", { name: /^未確認/, pressed: true })).toBeVisible();
  await expect(page.locator(".task-list-scroll details")).toHaveCount(0);
  await filters.getByRole("button", { name: /^期限なし/ }).click();
  await expect(page.locator(".task-row")).toBeVisible();
  await page.getByRole("textbox", { name: /課題名・科目名/ }).fill("提出期限のない演習");
  await expect(page.locator(".task-row")).toBeVisible();
});

test("new undated tasks stay accessible and narrow panes retain their own scroll", async ({ page }, testInfo) => {
  await seed(page);
  await page.waitForFunction(key => !!localStorage.getItem(key), TASK_FIRST_SEEN_KEY);
  await page.evaluate(([key, seen]) => {
    const next = JSON.parse(localStorage.getItem(key)!);
    next.tasks.push({ ...next.tasks.find((t: CleTask) => t.id === "undated"), id: "fresh", title: "新規の演習" });
    localStorage.setItem(key, JSON.stringify(next));
    window.dispatchEvent(new StorageEvent("storage", { key }));
    if (!localStorage.getItem(seen)) throw new Error("missing baseline");
  }, [CLE_CACHE_KEY, TASK_FIRST_SEEN_KEY]);
  await nav(page, "課題").click();
  await page.locator(".task-courses").getByRole("button", { name: /データサイエンス入門/ }).click();
  await nav(page, "ホーム").click();
  await page.locator(".next-actions").getByRole("button", { name: /課題一覧/ }).click();
  await expect(page.locator(".task-filters button").filter({ hasText: "期限なし" })).toContainText("新着 1");
  await page.getByRole("button", { name: /^期限なし/ }).click();
  await expect(page.getByRole("button", { name: /^すべての授業/, pressed: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^期限なし/, pressed: true })).toContainText("新着 1");
  await expect(page.locator(".task-row .fresh")).toHaveCount(1);
  await expect(page.locator(".task-row").first()).toContainText("新規の演習");
  await expect(page.locator(".task-row")).toHaveCount(3);
  await page.setViewportSize({ width: 520, height: 480 });
  await page.getByRole("button", { name: /^未提出/ }).click();
  const status = page.locator(".task-status-tabs");
  const all = page.getByRole("button", { name: /^すべての授業/ });
  const top = (await status.boundingBox())!.y;
  const sidebarTop = (await all.boundingBox())!.y;
  const courses = page.locator(".task-courses");
  const list = page.locator(".task-list-scroll");
  await courses.evaluate(el => el.scrollTop = 40);
  await expect(courses).toHaveJSProperty("scrollTop", 40);
  await expect(list).toHaveJSProperty("scrollTop", 0);
  await list.evaluate(el => el.scrollTop = 100);
  await expect(list).toHaveJSProperty("scrollTop", 100);
  await expect(courses).toHaveJSProperty("scrollTop", 40);
  expect((await status.boundingBox())!.y).toBe(top);
  expect((await all.boundingBox())!.y).toBe(sidebarTop);
  await page.getByRole("textbox", { name: /課題名・科目名/ }).fill("演習");
  await expect(list).toHaveJSProperty("scrollTop", 0);
  await expect(page.getByRole("button", { name: /リセット/ })).toHaveCount(0);
  await page.getByRole("button", { name: "検索語を消去" }).click();
  await courses.evaluate(el => el.scrollTop = 0);
  await page.setViewportSize({ width: 520, height: 760 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(520);
  for (const pane of [courses, list, status]) {
    expect(await pane.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("narrow-light.png") });
  await page.getByRole("button", { name: "ダークモードに切り替え" }).click();
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("narrow-dark.png") });
  await courses.getByRole("button", { name: /データサイエンス入門/ }).click();
  const heading = page.locator(".task-detail .pane-heading");
  await heading.getByRole("textbox").fill("可視化");
  await expect(heading.getByRole("button", { name: /授業詳細を開く/ })).toBeVisible();
  await expect(heading.getByRole("button", { name: "条件をリセット" })).toHaveCount(0);
  expect(await heading.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(520);
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("narrow-course.png") });
});

test("home and weekly details share the toolbar and compact timetable title", async ({ page }) => {
  const value = fixture();
  const title = "【社会】特殊講義（合成地域研究）【旧→合成演習】";
  const { koan, cle } = value.data;
  for (const item of koan.schedule) if (item.title === koan.courses[0].title) item.title = title;
  koan.courses[0].title = title;
  cle.courses[0].name = title;
  for (const task of cle.tasks) if (task.courseId === "demo-cle-0") task.courseName = title;
  await seed(page, value);
  const heading = page.locator("#selected-course-title");
  await page.getByLabel("日別時間割").getByText("合成地域研究", { exact: true }).click();
  const detail = page.locator(".desktop-course-detail");
  const back = detail.getByRole("button", { name: "授業詳細を閉じる", exact: true });
  const toolbar = async () => {
    await expect(heading).toHaveText("合成地域研究");
    await expect(detail.locator(".desktop-course-meta dt")).toHaveText(["教室", "教員"]);
    await expect(detail).toHaveCSS("animation-name", "none");
    await expect(back).toBeVisible();
    return detail.evaluate(panel => {
      const bounds = panel.getBoundingClientRect();
      return Array.from(panel.querySelectorAll(".course-toolbar button, .course-toolbar a"), el => {
        const rect = el.getBoundingClientRect();
        const inset = el.matches("button") ? rect.left - bounds.left : bounds.right - rect.right;
        return [el.textContent, Math.round(inset), Math.round(rect.top - bounds.top), Math.round(rect.width), Math.round(rect.height)];
      });
    });
  };
  const homeToolbar = await toolbar();
  expect(homeToolbar).toHaveLength(3);
  expect(homeToolbar[0]).toEqual(["", 16, 12, 36, 36]);
  await back.click();
  await nav(page, "授業").click();
  const cell = page.getByRole("table", { name: "授業時間割" }).getByRole("button", { name: /^合成地域研究、/ });
  await expect(cell.locator("strong")).toHaveText("合成地域研究");
  await cell.click();
  expect(await toolbar()).toEqual(homeToolbar);
  await nav(page, "課題").click();
  await expect(page.getByText("合成地域研究", { exact: true }).first()).toBeVisible();
  await expect(page.getByText(title)).toHaveCount(0);
});

test("browser history restores home, undated tasks, filters, search and independent scroll", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 480 });
  await seed(page);
  const openTasks = page.locator(".next-actions").getByRole("button", { name: /課題一覧/ });
  await openTasks.click();
  const undated = page.getByRole("button", { name: /^期限なし/ });
  await undated.click();
  const active = page.getByRole("button", { name: /^期限なし/, pressed: true });
  await expect(active).toBeVisible();
  await page.goBack();
  await expect(undated).toBeVisible();
  await page.goForward();
  await expect(active).toBeVisible();
  await page.getByRole("button", { name: /^未提出/ }).click();
  const list = page.locator(".task-list-scroll");
  await expect(list).toHaveCSS("overscroll-behavior-x", "auto");
  await list.evaluate(el => el.scrollTop = 100);
  await expect(list).toHaveJSProperty("scrollTop", 100);
  const course = page.locator(".task-sidebar").getByRole("button", { name: /データサイエンス入門/ });
  await course.click();
  const search = page.getByRole("textbox", { name: /課題名・科目名/ });
  await search.fill("可視化");
  await search.fill("可視化の演習");
  expect(await page.evaluate(() => JSON.stringify(history.state))).not.toContain("可視化");
  await page.goBack();
  await expect(search).toHaveValue("");
  await expect(list).toHaveJSProperty("scrollTop", 100);
  await page.goForward();
  await expect(course).toHaveAttribute("aria-pressed", "true");
  await expect(search).toHaveValue("可視化の演習");
  await page.getByRole("button", { name: /授業詳細を開く/ }).click();
  await expect(page.locator(".desktop-course-detail")).toBeVisible();
  await page.goBack();
  await expect(search).toHaveValue("可視化の演習");
  await page.goForward();
  await page.getByRole("tab", { name: /^連絡/ }).click();
  await page.getByRole("button", { name: "授業詳細を閉じる" }).click();
  await expect(search).toHaveValue("可視化の演習");
  await expect(course).toHaveAttribute("aria-pressed", "true");
});

test("browser history visits course tabs individually and Close exits the entire detail", async ({ page }) => {
  await seed(page);
  await nav(page, "授業").click();
  const course = page.getByRole("button", { name: "データサイエンス入門、月曜2限、教室A201", exact: true });
  await course.click();
  const tab = page.getByRole("tab", { name: /^連絡/ });
  await tab.click();
  await tab.focus();
  await tab.press("Enter");
  const tasks = page.getByRole("tab", { name: /^課題/ });
  await page.goBack();
  await expect(tasks).toHaveAttribute("aria-selected", "true");
  await expect(tasks).toBeFocused();
  await page.goBack();
  await expect(course).toHaveAttribute("aria-pressed", "false");
  await page.goForward();
  await expect(tasks).toHaveAttribute("aria-selected", "true");
  await page.goForward();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "授業詳細を閉じる" }).click();
  await expect(course).toHaveAttribute("aria-pressed", "false");
  await page.goBack();
  await expect(nav(page, "ホーム")).toHaveAttribute("aria-current", "page");
});

test("browser history returns to the same home position and branches after going back", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 480 });
  await seed(page);
  const home = page.locator(".home-content");
  const communications = home.getByRole("button", { name: /連絡一覧/ });
  await communications.evaluate(el => el.scrollIntoView({ block: "center" }));
  const position = await home.evaluate(el => el.scrollTop);
  expect(position).toBeGreaterThan(0);
  await communications.click();
  await expect(page.locator("#contact-detail")).toBeVisible();
  await page.goBack();
  await expect(home).toHaveJSProperty("scrollTop", position);
  await nav(page, "掲示").click();
  const search = page.getByRole("textbox", { name: "掲示を検索" });
  await search.fill("教室");
  const important = page.getByRole("group", { name: "状態" }).getByRole("button", { name: /^重要/ });
  await important.click();
  await page.goBack();
  await expect(important).toHaveAttribute("aria-pressed", "false");
  await expect(search).toHaveValue("教室");
  await page.goBack();
  await expect(home).toHaveJSProperty("scrollTop", position);
  await page.goForward();
  await expect(search).toHaveValue("教室");
});

test("a generic notice title appears under the course named in its own column", async ({ page }) => {
  const value = fixture();
  Object.assign(value.data.koan.notices[0], {
    genre: "授業", title: "休講のお知らせ", course: "データサイエンス入門", slot: "月2",
  });
  await seed(page, value);
  await nav(page, "授業").click();
  await page.getByRole("button", { name: /^データサイエンス入門、月曜2限/ }).click();
  await page.getByRole("tab", { name: /^連絡/ }).click();
  const course = page.getByRole("tabpanel", { name: /^連絡/ });
  await expect(course.getByRole("button", { name: /休講のお知らせ/ })).toBeVisible();
});

test("home contact chips filter in place and preserve selection in the full list", async ({ page }) => {
  const value = fixture();
  Object.assign(value.data.koan.notices[0], { genre: "個別連絡", title: "合成の個別通知", unread: false });
  await seed(page, value);
  const home = page.getByRole("region", { name: "連絡", exact: true });
  const filters = page.getByRole("group", { name: "連絡の種類" });
  const personal = filters.getByRole("button", { name: /^個別連絡/ });
  await expect(filters.getByRole("button", { name: /^すべて/, pressed: true })).toBeVisible();
  await personal.click();
  await expect(home.getByText("合成の個別通知")).toBeVisible();
  await expect(home.getByRole("button", { name: "連絡一覧 ›", exact: true })).toBeVisible();
  await expect(home.locator(".communication-item")).toHaveCount(Number(await personal.locator("b").innerText()));
  await expect(page.locator(".next-actions")).toBeVisible();
  await home.getByRole("button", { name: /連絡一覧/ }).click();
  await expect(page.locator(".task-sidebar").getByRole("button", { name: /^個別連絡/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#contact-detail")).toContainText("合成の個別通知");
  await page.goBack();
  await expect(personal).toHaveAttribute("aria-pressed", "true");
  await filters.getByRole("button", { name: /^授業連絡/ }).press("Enter");
  await expect(home).not.toContainText("合成の個別通知");
  await filters.getByRole("button", { name: /^未読/ }).click();
  await expect(home).not.toContainText("合成の個別通知");
  await expect(home.getByRole("link", { name: /未読メッセージ/ }).first()).toBeVisible();
});

test("unmatched course notices stay visible in course communications", async ({ page }) => {
  const value = fixture();
  Object.assign(value.data.koan.notices[0], { genre: "授業", title: "休講のお知らせ", course: "合成未登録演習" });
  await seed(page, value);
  await page.getByRole("button", { name: /連絡一覧/ }).click();
  const filters = page.locator(".task-sidebar");
  await filters.getByRole("button", { name: /^授業連絡/ }).click();
  const list = page.getByRole("region", { name: "連絡一覧", exact: true });
  const row = list.getByRole("button", { name: /休講のお知らせ/ });
  await expect(row).toContainText("その他の授業連絡 · 合成未登録演習");
  await filters.getByRole("button", { name: /^個別連絡/ }).click();
  await expect(row).toHaveCount(0);
});

test("browser history restores daily schedules and communication filters without duplicate steps", async ({ page }) => {
  await seed(page);
  const monday = page.getByRole("button", { name: "10月5日月曜日" });
  const tuesday = page.getByRole("button", { name: "10月6日火曜日" });
  await tuesday.click();
  await tuesday.click();
  await page.goBack();
  await expect(monday).toHaveAttribute("aria-pressed", "true");
  await page.goForward();
  await expect(tuesday).toHaveAttribute("aria-pressed", "true");
  const open = page.getByRole("button", { name: /連絡一覧/ });
  await open.click();
  const filters = page.locator(".task-sidebar");
  const personal = filters.getByRole("button", { name: /^個別連絡/ });
  const course = filters.getByRole("button", { name: /^授業連絡/ });
  await personal.click();
  await course.click();
  await course.click();
  await page.goBack();
  await expect(personal).toHaveAttribute("aria-pressed", "true");
  await page.goBack();
  await expect(filters.getByRole("button", { name: /^すべて/ })).toHaveAttribute("aria-pressed", "true");
  await page.goForward();
  await expect(personal).toHaveAttribute("aria-pressed", "true");
  await page.goBack();
  await expect(filters.getByRole("button", { name: /^すべて/ })).toHaveAttribute("aria-pressed", "true");
  await page.goBack();
  await expect(open).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "ホーム" })).toBeFocused();
  await expect(tuesday).toHaveAttribute("aria-pressed", "true");
  await page.goBack();
  await expect(monday).toHaveAttribute("aria-pressed", "true");
});

test("daily schedule hides survey entries but keeps other events and the survey section", async ({ page }) => {
  const value = fixture();
  const event = { date: "2026-10-05", kind: "other", period: "", room: "" };
  value.data.koan.schedule = [
    { ...event, title: "[アンケート]合成調査" },
    { ...event, title: "アンケート説明会" },
    { ...event, date: "2026-10-06", title: "[Survey]Demo" },
    { ...event, date: "2026-10-07", title: "[アンケート]合成調査" },
    { date: "2026-10-07", title: "合成演習", period: "3限", room: "演習室", kind: "course" },
  ];
  value.data.koan.changes = [];
  value.data.koan.surveys = [{
    title: "合成調査", courseName: "", slot: "", startAt: demoNow, endAt: "2026-10-10T12:00:00+09:00",
    status: "回答受付中", responseStatus: "未回答", completed: false, kind: "course",
  }];
  await seed(page, value);
  const panel = page.getByLabel("日別時間割");
  await panel.getByRole("button", { name: /10月5日/ }).click();
  await expect(panel).toContainText("アンケート説明会");
  await expect(panel).toContainText("合成演習");
  await expect(panel).not.toContainText("合成調査");
  await expect(page.getByText("合成調査", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: /10月6日/ }).click();
  await expect(panel).toContainText("選択した日の授業はありません");
});

test("home previews upcoming dates and shares additional rows on tall screens", async ({ page }) => {
  const value = fixture();
  const lesson = { title: "合成演習", period: "3限", room: "演習室" };
  value.data.koan.schedule = ["05", "07", "12", "13"].map(day => ({ ...lesson, date: `2026-10-${day}` }));
  value.data.koan.changes = [{ date: "2026-10-07", type: "休講", course: lesson.title, period: "3限" }];
  await page.setViewportSize({ width: 1440, height: 900 });
  await seed(page, value);
  const panel = page.getByLabel("日別時間割");
  const days = panel.locator(".daily-heading time");
  await expect(days).toHaveText(["10/5 月曜日", "10/7 水曜日", "10/12 月曜日"]);
  await expect(page.locator("main.dashboard-layout")).toHaveCSS("width", "1440px");
  await expect(panel).not.toContainText("コマ");
  await expect(panel.locator(".daily-hours").first()).toHaveText("13:30 – 15:00");
  await expect(panel.locator(".following-day").first()).toContainText("休講");
  await expect(panel.getByRole("button", { name: /10月7日/ })).toHaveAttribute("data-class", "false");
  await panel.getByRole("button", { name: /10月6日/ }).click();
  await expect(panel).toContainText("選択した日の授業はありません");
  await expect(days).toHaveText(["10/6 火曜日", "10/7 水曜日", "10/12 月曜日", "10/13 火曜日"]);
  const tasks = page.locator(".next-actions .compact-task-row");
  const contacts = page.locator(".home-content .communication-item");
  await expect(tasks).toHaveCount(5);
  await expect(contacts).toHaveCount(4);
  expect(await tasks.first().evaluate(row => row.querySelector(".task-due")!.getBoundingClientRect().left <
    row.querySelector(".row-subject")!.getBoundingClientRect().left)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 650 });
  await expect(tasks).toHaveCount(3);
  await expect(contacts).toHaveCount(3);
});

test("task search recovers matches, counts follow status and only the home shortcut resets filters", async ({ page }) => {
  await seed(page);
  await nav(page, "課題").click();
  const search = page.getByRole("textbox", { name: /課題名・科目名/ });
  await search.fill("提出済み研究計画");
  const sidebar = page.locator(".task-sidebar");
  const all = sidebar.getByRole("button", { name: /^すべての授業/ });
  const stats = sidebar.getByRole("button", { name: /^統計学/ });
  await expect(all.locator("b")).toHaveText("0");
  await page.locator(".task-list-scroll").getByRole("button", { name: /提出済み・採点済み.*1件/ }).click();
  await expect(all.locator("b")).toHaveText("1");
  await expect(stats.locator("b")).toHaveText("1");
  await expect(page.locator(".task-row")).toHaveCount(1);
  await stats.click();
  await nav(page, "ホーム").click();
  await nav(page, "課題").click();
  await expect(search).toHaveValue("提出済み研究計画");
  await expect(stats).toHaveAttribute("aria-pressed", "true");
  await nav(page, "ホーム").click();
  await page.getByRole("button", { name: /課題一覧/ }).click();
  await expect(search).toHaveValue("");
  await expect(all).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".task-row")).toHaveCount(7);
  await page.goBack();
  await expect(nav(page, "ホーム")).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(search).toHaveValue("提出済み研究計画");
  await expect(stats).toHaveAttribute("aria-pressed", "true");
});

test("notice empty state removes genre and scope together but retains the query and history", async ({ page }) => {
  await seed(page);
  await nav(page, "掲示").click();
  await page.getByRole("button", { name: /^教務 / }).click();
  await page.getByRole("group", { name: "状態" }).getByRole("button", { name: /^重要 / }).click();
  const search = page.getByRole("textbox", { name: "掲示を検索" });
  await search.fill("図書館");
  const reset = page.getByRole("button", { name: /絞り込みを解除/ });
  await reset.click();
  await expect(search).toHaveValue("図書館");
  await expect(page.locator(".desktop-notice-row")).toHaveCount(1);
  await expect(page.locator(".desktop-notice-row")).toContainText("図書館");
  await page.goBack();
  await expect(reset).toBeVisible();
  await expect(search).toHaveValue("図書館");
  await search.fill("非該当");
  await expect(reset).toHaveCount(0);
});

test("long lists keep keyboard focus, search and selection across offscreen blocks", async ({ page }) => {
  const value = fixture();
  const list = value.caches[CLE_MATERIALS_CACHE_KEY]["demo-intensive"];
  list.materials = Array.from({ length: 160 }, (_, i) => ({
    ...list.materials[0], id: String(i), attachmentId: String(i), fileName: `file-${i}.pdf`, title: `資料${i}`,
  }));
  value.data.cle.tasks = Array.from({ length: 160 }, (_, i) => ({
    ...value.data.cle.tasks[0], id: String(i), title: `演習${i}`, status: "未着手", dueAt: null,
  }));
  await seed(page, value);
  await nav(page, "課題").click();
  await page.locator(".task-filters").getByRole("button", { name: /^期限なし/ }).click();
  const tasks = page.locator(".task-section .task-row");
  await expect(tasks).toHaveCount(160);
  await tasks.last().focus();
  await expect(tasks.last()).toBeInViewport();
  await page.getByRole("textbox", { name: /課題名・科目名/ }).fill("演習159");
  await expect(tasks).toHaveCount(1);
  await expect(tasks).toHaveText(/演習159/);

  await nav(page, "授業").click();
  await page.getByRole("button", { name: new RegExp(intensive) }).click();
  const files = page.locator(".materials-list");
  const check = (i: number) => files.getByLabel(`選択 file-${i}.pdf`, { exact: true });
  await check(0).check();
  await check(159).check();
  await expect(page.getByRole("button", { name: "選択した2件をダウンロード" })).toBeVisible();
  await page.keyboard.press("Shift+Tab");
  await expect(files.locator(".material-row button").nth(158)).toBeFocused();
  await expect(check(0)).toBeChecked();
  await expect(check(159)).toBeInViewport();
  await page.getByRole("tab", { name: /^資料/ }).focus();
  await nav(page, "ホーム").click();
  await page.goBack();
  await expect.poll(() => files.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
});

test("material failures stay visible and retries preserve paths without restarting successful files", async ({ page }) => {
  const value = fixture();
  const list = value.caches[CLE_MATERIALS_CACHE_KEY]["demo-intensive"];
  list.materials = Array.from({ length: 20 }, (_, i) => ({
    ...list.materials[0], id: String(i), attachmentId: String(i), title: `資料${i}`,
    downloadUrl: `https://www.cle.osaka-u.ac.jp/__fixture__/${i}.pdf`,
  }));
  await seed(page, value);
  await page.evaluate(() => {
    const original = window.chrome.runtime.sendMessage;
    const batches: string[][] = (window as any).batches = [];
    let single = 0;
    window.chrome.runtime.sendMessage = (async (message: { type: string; files: { fileName: string }[] }) => {
      if (message.type === "cle-download") {
        single++;
        if (single === 3) throw new Error("合成テストの応答なし");
        return single === 1 ? { ok: false, error: "合成テストの保存失敗" } : { ok: true, downloadId: 3 };
      }
      if (message.type !== "cle-download-batch") return original(message);
      batches.push(message.files.map(file => file.fileName));
      if (batches.length === 3) throw new Error("合成テストの応答なし");
      const failed = batches.length === 1 ? [{ fileName: message.files[19].fileName, error: "保存失敗" }] : [];
      return { ok: true, started: message.files.length - failed.length, failed };
    }) as typeof original;
  });
  await nav(page, "授業").click();
  await page.getByRole("button", { name: new RegExp(intensive) }).click();
  const row = page.locator(".material-row").last();
  await row.getByRole("button").click();
  await expect(row.getByRole("alert")).toBeInViewport({ ratio: 1 });
  await row.getByRole("button", { name: /再試行/ }).click();
  await expect(row.getByRole("alert")).toHaveCount(0);
  await expect(row.getByRole("status")).toHaveText("ダウンロード開始");
  const batch = page.getByRole("button", { name: /20件の資料をすべて/ });
  await batch.click();
  const retry = page.getByRole("button", { name: "失敗分だけ再試行" });
  await expect(retry).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".materials-result")).toContainText("失敗 1件");
  await row.getByRole("button").focus();
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press("Shift+Tab");
    await expect.poll(() => page.evaluate(() => {
      const button = document.activeElement!;
      const box = button.getBoundingClientRect();
      return button.closest(".material-row") !== null &&
        document.elementFromPoint(box.x + box.width / 2, box.y + 2) === button;
    })).toBe(true);
  }
  await retry.click();
  await expect(page.locator(".materials-result")).toContainText("ダウンロード開始 20件");
  await expect(row.locator(".materials-error")).toHaveCount(0);
  const batches = await page.evaluate(() => (window as any).batches);
  expect(batches[1]).toEqual([`${intensive}/guide (20).pdf`]);
  await batch.click();
  await expect(page.locator(".materials-result")).toContainText("ダウンロード履歴");
  await expect(retry).toHaveCount(0);
  await row.getByRole("button").click();
  await expect(row.getByRole("alert")).toContainText("ダウンロード履歴");
  await expect(row.getByRole("status")).toHaveCount(0);
  await expect(row.getByRole("button")).toHaveAccessibleName("資料19をダウンロード");
});

test("material batches respect the worker limit and retry only the failure across chunks", async ({ page }) => {
  const value = fixture();
  const list = value.caches[CLE_MATERIALS_CACHE_KEY]["demo-intensive"];
  list.materials = Array.from({ length: 501 }, (_, i) => ({
    ...list.materials[0], id: String(i), attachmentId: String(i), fileName: `guide-${i}.pdf`,
    downloadUrl: `https://www.cle.osaka-u.ac.jp/__fixture__/${i}.pdf`,
  }));
  await seed(page, value);
  await page.evaluate(() => {
    const original = window.chrome.runtime.sendMessage;
    const requests: string[][] = (window as any).requests = [];
    window.chrome.runtime.sendMessage = (async (message: { type: string; files: { fileName: string }[] }) => {
      if (message.type !== "cle-download-batch") return original(message);
      requests.push(message.files.map(file => file.fileName));
      const failed = requests.length === 1 ? [{ fileName: message.files[0].fileName, error: "保存失敗" }] : [];
      return { ok: true, started: message.files.length - failed.length, failed };
    }) as typeof original;
  });
  await nav(page, "授業").click();
  await page.getByRole("button", { name: new RegExp(intensive) }).click();
  await page.getByRole("button", { name: /501件の資料をすべて/ }).click();
  await expect(page.locator(".materials-result")).toContainText("ダウンロード開始 500件");
  await page.getByRole("button", { name: "失敗分だけ再試行" }).click();
  await expect(page.locator(".materials-result")).toContainText("ダウンロード開始 501件");
  const requests: string[][] = await page.evaluate(() => (window as any).requests);
  expect(requests.map(files => files.length)).toEqual([500, 1, 1]);
  expect(new Set(requests.slice(0, 2).flat()).size).toBe(501);
  expect(requests[2]).toEqual([requests[0][0]]);
});

test("empty lists stay centered below their controls", async ({ page }) => {
  const { data, caches } = fixture();
  Object.assign(data.cle, { tasks: [], announcements: [], messages: [], announcementsUpdatedAt: demoNow });
  Object.assign(data.koan, { notices: [], surveys: [], schedule: [], changes: [] });
  Object.assign(data.grades, { termGpas: [], history: [], groups: [], courses: [] });
  caches[CLE_MATERIALS_CACHE_KEY]["demo-cle-0"].materials = [];
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await seed(page, { data, caches });

  async function centered(selector: string, controls?: string) {
    const pane = page.locator(selector);
    const state = pane.locator(".empty-state");
    await expect(state).toBeVisible();
    await expect.poll(() => pane.evaluate((element, controls) => {
      const bounds = element.getBoundingClientRect();
      const top = controls ? element.querySelector(controls)!.getBoundingClientRect().bottom : bounds.top;
      const icon = element.querySelector(".empty-state-icon")!.getBoundingClientRect();
      const copy = element.querySelector(".empty-state-content")!.getBoundingClientRect();
      const contentCenter = (icon.top + copy.bottom) / 2;
      return Math.abs(contentCenter - (top + bounds.bottom) / 2);
    }, controls), { message: selector }).toBeLessThan(2);
  }

  await centered(".home-schedule", ".daily-heading");
  await expect(page.locator(".next-actions .home-task-empty")).toHaveText("課題はありません");
  await centered('[aria-labelledby="home-communications-title"]', ".pane-heading");
  await page.getByRole("button", { name: /連絡一覧/ }).click();
  await centered(".task-detail", ".task-filters");
  await expect(page.locator('.task-detail .task-filters button[data-empty="true"]')).toHaveCount(2);
  await nav(page, "授業").click();
  await page.getByRole("button", { name: "データサイエンス入門" }).click();
  const emptyLayout = () => page.locator(".course-scroll-panel:visible .empty-state").evaluate(state => {
    const icon = state.querySelector(".empty-state-icon")!.getBoundingClientRect();
    const copy = state.querySelector(".empty-state-content")!.getBoundingClientRect();
    return [icon.x, icon.y, icon.width, icon.height, copy.y];
  });
  await centered("#course-panel-tasks", ".task-filters");
  await page.getByRole("tab", { name: /^連絡/ }).click();
  await centered("#course-panel-communications");
  const communicationLayout = await emptyLayout();
  await page.getByRole("tab", { name: /^資料/ }).click();
  await centered("#course-panel-materials");
  expect(await emptyLayout()).toEqual(communicationLayout);
  await expect(page.getByRole("button", { name: "再取得" })).toBeVisible();
  await nav(page, "課題").click();
  await page.getByRole("button", { name: /^未提出/ }).click();
  await centered(".task-list-scroll");
  await nav(page, "掲示").click();
  await centered(".notice-list-section");
  await nav(page, "成績").click();
  await centered(".grade-group-list");
  await page.locator("#grades-tab-gpa").click();
  await centered(".desktop-grades", ".pane-tabs");
  await page.locator("#grades-tab-history").click();
  await centered(".desktop-grades", ".pane-tabs");
});

test("course history expands and collapses", async ({ page }) => {
  const value = fixture();
  value.data.koan.changes.push({ date: "2026-09-28", type: "休講", course: "データサイエンス入門", period: "2" });
  await seed(page, value);
  await nav(page, "授業").click();
  await page.getByRole("button", { name: /^データサイエンス入門、月曜2限/ }).click();
  const details = page.locator(".course-change-history");
  await details.locator("summary").press("Enter");
  await expect(details).toHaveJSProperty("open", true);
  await details.locator("summary").click();
  await expect(details).toHaveJSProperty("open", false);
});

test("task reset clears both filters, keeping search and browser history", async ({ page }) => {
  await seed(page);
  await nav(page, "課題").click();
  await page.locator(".task-courses").getByRole("button", { name: /^統計学/ }).click();
  await page.getByRole("button", { name: /^未提出/ }).click();
  const search = page.getByRole("textbox", { name: /課題名・科目名/ });
  await search.fill("可視化");
  await page.getByRole("button", { name: /絞り込みを解除/ }).click();
  await expect(search).toHaveValue("可視化");
  await expect(page.locator(".task-row").first()).toBeVisible();
  await expect(page.locator(".task-list-scroll")).toBeFocused();
  await page.goBack();
  await expect(page.getByRole("button", { name: /絞り込みを解除/ })).toBeVisible();
  await expect(search).toHaveValue("可視化");
});

test("deadline boundary updates the open list at the exact second", async ({ page }) => {
  const value = fixture();
  const now = Date.parse(demoNow);
  value.data.cle.tasks = [15, 60].map(seconds => ({
    ...value.data.cle.tasks[0], id: String(seconds), status: "未着手", title: `締切${seconds}秒`,
    dueAt: new Date(now + seconds * 1000).toISOString(),
    release: { checkedAt: demoNow, end: now + seconds * 1000 },
  }));
  await page.clock.install({ time: new Date(now - 10000) });
  await page.clock.pauseAt(new Date(now));
  await seed(page, value, "");
  await nav(page, "課題").evaluate(button => button.click());
  const rows = page.locator(".task-row");
  await expect(rows).toHaveCount(2);
  for (const seconds of [15, 60]) {
    const row = rows.filter({ hasText: `締切${seconds}秒` });
    await page.clock.runFor((seconds === 15 ? 15000 : 45000) - 1);
    await expect(row).toHaveAttribute("data-group", "upcoming");
    await page.clock.runFor(1);
    await expect(row).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^公開前・制限中・終了/ }).first()).toContainText(seconds === 15 ? "1" : "2");
  }
  await page.locator(".task-status-tabs").getByRole("button", { name: /^公開前・制限中・終了/ }).evaluate(button => button.click());
  await expect(rows.filter({ hasText: "受付終了" })).toHaveCount(2);
});

test("home preview puts open tasks ahead of closed releases without losing them", async ({ page }) => {
  const value = fixture();
  const now = Date.parse(demoNow);
  value.data.cle.tasks = Array.from({ length: 7 }, (_, i) => ({
    ...value.data.cle.tasks[0], id: String(i), title: i === 6 ? "今日の提出分" : `終了分${i}`,
    dueAt: new Date(now + (i + 1) * 3600000).toISOString(),
    release: i === 6 ? undefined : { checkedAt: demoNow, end: now - 1000 },
  }));
  await seed(page, value);
  await expect(page.locator(".next-actions .compact-task-row").first()).toContainText("今日の提出分");
  await nav(page, "課題").click();
  await expect(page.locator(".task-row")).toHaveCount(1);
  await page.getByRole("button", { name: /^公開前・制限中・終了/ }).click();
  await expect(page.locator(".task-row").filter({ hasText: "受付終了" })).toHaveCount(6);
});

test("next class from Sunday moves forward across the week", async ({ page }) => {
  await seed(page);
  const panel = page.getByLabel("日別時間割");
  const positions = () => panel.locator(".schedule-week-label strong, .home-week button, .daily-schedule").evaluateAll(
    elements => elements.map(el => el.getBoundingClientRect().top));
  await expect(panel.getByRole("button", { name: /10月11日/ })).toBeVisible();
  await expect(panel.locator(".schedule-week-label button")).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  const original = await positions();
  await panel.getByRole("button", { name: /10月11日/ }).click();
  await expect(panel.getByText("次の授業日へ")).toBeVisible();
  expect(await positions()).toEqual(original);
  await panel.getByRole("button", { name: /次の授業日へ/ }).click();
  await expect(panel.getByRole("button", { name: /10月12日/ })).toHaveAttribute("aria-pressed", "true");
  expect(await positions()).toEqual(original);
  await panel.getByText("今日に戻る").click();
  await expect(panel.getByRole("button", { name: /10月5日/ })).toHaveAttribute("aria-pressed", "true");
  expect(await positions()).toEqual(original);
});

test("weekly grid keeps Saturday, sixth period and gaps while the detail pane expands", async ({ page }) => {
  const value = fixture();
  Object.assign(value.data.koan.courses[0], { period: "月2,土6" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await seed(page, value);
  await nav(page, "授業").click();
  const grid = page.getByRole("table", { name: "授業時間割" });
  await expect(grid.getByRole("columnheader").last()).toHaveText("土");
  await expect(grid.getByRole("rowheader")).toHaveCount(6);
  await expect(grid.getByRole("cell")).toHaveCount(36);
  const saturday = grid.getByRole("cell").last().getByRole("button");
  await expect(saturday).toHaveText(/データサイエンス入門/);
  const widths = await saturday.evaluate(async button => {
    const layout = button.closest(".weekly-layout")!;
    const side = layout.querySelector(".weekly-side")!;
    const width = () => side.getBoundingClientRect().width;
    const start = width();
    button.click();
    await new Promise(requestAnimationFrame);
    const transition = layout.getAnimations().find(a =>
      a instanceof CSSTransition && a.transitionProperty === "grid-template-columns")!;
    transition.currentTime = 75;
    const middle = width();
    transition.finish();
    return [start, middle, width()];
  });
  expect(widths[1]).toBeGreaterThan(widths[0]);
  expect(widths[1]).toBeLessThan(widths[2]);
  await page.setViewportSize({ width: 960, height: 800 });
  await expect.poll(async () => (await saturday.boundingBox())!.width).toBeGreaterThan(70);
  await expect(saturday).toBeInViewport();
  const filters = page.locator(".weekly-side .task-filters");
  await expect.poll(() => filters.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
});

test("weekly courses distinguish hover, press and selection while the timetable narrows", async ({ page }) => {
  await seed(page);
  await nav(page, "授業").click();
  const course = page.locator(".weekly-course-button").first();
  const fill = () => course.evaluate(el => getComputedStyle(el).backgroundColor);
  const idle = await fill();
  const bounds = await course.boundingBox();
  await course.hover();
  await expect(course).not.toHaveCSS("box-shadow", "none");
  await course.evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished)); });
  const hovered = await fill();
  expect(hovered).not.toBe(idle);
  await page.mouse.down();
  expect(await fill()).not.toBe(hovered);
  await page.mouse.up();
  await expect(course).toHaveAttribute("aria-pressed", "true");
  await page.mouse.move(0, 0);
  await expect(course).toHaveCSS("background-color", idle);
  await expect(course).toHaveCSS("box-shadow", /2px/);
  await expect.poll(async () => (await course.boundingBox())!.width).toBeLessThan(bounds!.width);
  expect((await course.boundingBox())!.y).toBe(bounds!.y);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await course.hover();
  await expect(course).toHaveCSS("transition-duration", "0s");
  expect(await fill()).toBe(hovered);
});

test("course filters keep a visible pending zero even without any tasks", async ({ page }) => {
  const value = fixture();
  value.data.cle.tasks = [];
  await page.setViewportSize({ width: 960, height: 800 });
  await seed(page, value);
  for (const view of ["ホーム", "授業"]) {
    await nav(page, view).click();
    const source = page.locator(view === "ホーム" ? ".daily-schedule" : ".weekly-grid");
    await source.getByRole("button", { name: /データサイエンス入門/ }).first().click();
    await page.locator("#course-tab-tasks").click();
    const panel = page.locator("#course-panel-tasks");
    const chip = panel.locator(".task-filters button");
    await expect(chip).toHaveAccessibleName(/未提出\s*0/);
    await expect(chip.locator("b")).toHaveCSS("clip-path", "none");
    await expect(panel.getByText("課題はありません", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "授業詳細を閉じる" }).click();
  }
});

test("weekly task chips fit a desktop sidebar with a new grade and double digit total", async ({ page }, testInfo) => {
  const value = fixture();
  const grade = value.data.cle.tasks.find((task: CleTask) => task.status === "採点済み")!;
  value.data.cle.tasks = [grade, ...Array.from({ length: 19 }, (_, i) => ({
    ...grade, id: `submitted-${i}`, title: `合成課題${i}`, status: "提出済み" as const,
  }))];
  Object.assign(value.caches, { [TASK_FIRST_SEEN_KEY]: { tasks: { "@grades": 1 } } });
  await page.setViewportSize({ width: 1460, height: 900 });
  await seed(page, value);
  await nav(page, "授業").click();
  await page.getByRole("button", { name: /^データサイエンス入門、月曜2限/ }).click();
  await page.getByRole("tab", { name: "課題 0" }).click();
  const panel = page.locator("#course-panel-tasks");
  const filters = panel.locator(".task-filters");
  await expect(filters.locator("button b")).toHaveText(["0", "20"]);
  const done = filters.getByRole("button", { name: /提出済み・採点済み.*20.*新しい採点 1件/ });
  await expect(done.locator(".task-new-count")).toHaveText("新着 1");
  await done.click();
  await expect(done).toHaveAttribute("aria-pressed", "true");
  for (const width of [1920, 1600, 1460, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => filters.evaluate(el => ({
      lines: new Set(Array.from(el.children, child => (child as HTMLElement).offsetTop)).size,
      overflow: el.scrollWidth - el.clientWidth,
    }))).toEqual({ lines: 1, overflow: 0 });
    await filters.screenshot({ animations: "disabled", path: testInfo.outputPath(`task-chips-${width}.png`) });
  }
});

test("course totals exclude completed work and a newly observed grade stays discoverable", async ({ page }) => {
  const value = fixture();
  Object.assign(value.caches, { [TASK_FIRST_SEEN_KEY]: { tasks: { "@grades": 1 } } });
  await seed(page, value);
  await page.locator(".daily-row").filter({ hasText: "データサイエンス入門" }).first().click();
  const panel = page.locator("#course-panel-tasks");
  await expect(page.locator("#course-tab-tasks")).toHaveAccessibleName("課題 7");
  await expect(panel.getByRole("link").first()).toContainText("第2回レポート");
  const completed = panel.locator(".task-filters button").filter({ hasText: "新しい採点 1" });
  await expect(completed).toBeVisible();
  await expect(panel.getByText("第1回レポート", { exact: false })).toBeHidden();
  await completed.click();
  await expect(panel.getByRole("link", { name: /第1回レポート/ })).toContainText("新着");
});

test("weekly changes lead to the affected course and the latest semester spans categories", async ({ page }) => {
  await seed(page);
  await nav(page, "授業").click();
  await expect(page.locator('.weekly-grid [aria-current="date"]')).toHaveText("月");
  await expect(page.locator(".weekly-course-button .slot-change")).toContainText("今日 教室変更");
  await page.locator(".weekly-changes button").first().click();
  await expect(page.locator("#selected-course-title")).toHaveText("線形代数学");
  await nav(page, "成績").click();
  await page.locator(".latest-semester").click();
  await expect(page.locator("#grade-group-detail")).not.toContainText("2025");
  await expect(page.locator("#grade-group-detail")).toContainText("2026");
});

test("the messages sidebar lists courses by visible count below the fixed groups", async ({ page }) => {
  const value = fixture();
  const { koan, cle } = value.data;
  const base = koan.notices[0];
  koan.notices = ["統計学", "統計学", "線形代数学"].map((course, i) => ({
    ...base, genre: "授業", course, unread: i === 2, title: course + "の連絡" + i, href: base.href + i,
  }));
  Object.assign(cle, { messages: [], announcements: [] });
  await seed(page, value);
  await nav(page, "連絡").click();
  const options = page.locator(".task-courses .task-option");
  await expect(options.locator("strong").first()).toHaveText("個別連絡");
  await expect(options.locator("strong").nth(1)).toHaveText("授業連絡");
  await expect(options.nth(2)).toHaveText(/^統計学\s*2$/);
  await expect(options.nth(3)).toHaveText(/^線形代数学\s*1$/);
  await expect(options.nth(4)).toHaveText(/0$/);
  await page.locator("#contact-detail").getByRole("button", { name: /^未読/ }).click();
  await expect(options.nth(2)).toHaveText(/^線形代数学\s*1$/);
  await expect(options.nth(3)).toHaveText(/0$/);
});

test("home counts include older contacts and carry course and unread filters into history", async ({ page }) => {
  const value = fixture();
  const { koan, cle } = value.data;
  const base = koan.notices[0];
  koan.notices = ["授業", "個別連絡"].map((genre, i) => ({
    ...base, genre, period: "2025/01/01", unread: true, title: "合成連絡" + i, href: base.href + i,
  }));
  Object.assign(cle, { messages: [], announcements: [] });
  await seed(page, value);
  const home = page.getByRole("region", { name: "連絡", exact: true });
  await expect(home.getByRole("button", { name: /0 \/ 2\s+連絡一覧/ })).toBeVisible();
  await expect(home).toContainText("最近の連絡はありません");
  await home.getByRole("button", { name: /^授業連絡\s*1/ }).click();
  await home.getByRole("button", { name: /0 \/ 1\s+連絡一覧/ }).press("Enter");
  await expect(nav(page, "連絡")).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".communication-item")).toHaveText([/合成連絡0/]);
  await page.goBack();
  await home.getByRole("button", { name: "期間を過ぎた未読 1件" }).click();
  await expect(page.getByRole("button", { name: /^未読/, pressed: true })).toBeVisible();
  await expect(page.locator(".communication-item")).toHaveText([/合成連絡0/]);
  const search = page.getByRole("textbox", { name: "連絡を検索" });
  await search.fill("合成連絡1");
  await expect(page.locator(".communication-item")).toHaveCount(0);
  await page.getByRole("button", { name: /^個別連絡/ }).click();
  await expect(page.locator(".communication-item")).toHaveText([/合成連絡1/]);
  await page.goBack();
  await expect(search).toHaveValue("合成連絡1");
  await expect(page.locator(".communication-item")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "条件に一致する連絡はありません" })).toBeVisible();
  await page.getByRole("button", { name: "絞り込みを解除" }).click();
  await expect(page.locator(".communication-item")).toHaveCount(2);
});
