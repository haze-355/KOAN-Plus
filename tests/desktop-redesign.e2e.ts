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

async function seed(page: Page, value = fixture(), now = demoNow) {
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
  await page.goto("/");
}

const nav = (page: Page, name: string) => page.getByRole("navigation", { name: "画面切替" }).getByRole("button", { name, exact: true });

test("top navigation keeps all six destinations clear of sync controls", async ({ page }) => {
  await seed(page);
  const navigation = page.getByRole("navigation", { name: "画面切替" });
  await expect(navigation.getByRole("button")).toHaveText(["ホーム", "授業", "課題", "掲示", "成績", "設定"]);
  for (const width of [1280, 1121, 1051, 811, 720]) {
    await page.setViewportSize({ width, height: 720 });
    const last = await nav(page, "設定").boundingBox();
    const sync = await page.locator(".sync-details summary").boundingBox();
    expect(last!.x + last!.width).toBeLessThanOrEqual(width);
    expect(last!.y >= sync!.y + sync!.height || last!.x + last!.width <= sync!.x).toBeTruthy();
  }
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
    await expect(page.getByRole("navigation", { name: "画面切替" }).getByRole("button")).toHaveCount(6);
    await expect(page.getByRole("button", { name: "10月5日月曜日" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByLabel("日別時間割")).toContainText("教室変更");
    await shot("01-home");
    const homeCommunications = page.getByRole("region", { name: "連絡", exact: true });
    await homeCommunications.getByRole("button", { name: /連絡一覧/ }).click();
    const allCommunications = page.getByRole("region", { name: "連絡一覧", exact: true });
    await expect(allCommunications.getByRole("link", { name: /未読メッセージ/ })).toHaveCount(4);
    await shot("19-home-communications");
    await allCommunications.getByRole("button", { name: "閉じる" }).click();
    const tuesday = page.getByRole("button", { name: "10月6日火曜日" });
    await tuesday.click();
    const classRow = page.getByRole("button", { name: /情報科学概論/ });
    await classRow.click();
    await expect(page.getByRole("heading", { name: "情報科学概論" })).toBeFocused();
    await expect(page.getByRole("tab", { name: "課題 1" })).toHaveAttribute("aria-selected", "true");
    await expectFullWidthCourseTabs(page);
    await shot("02-home-course");
    await page.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(tuesday).toHaveAttribute("aria-pressed", "true");
    await expect(classRow).toBeFocused();
    await page.getByRole("button", { name: /課題一覧/ }).click();
    await expect(nav(page, "課題")).toHaveAttribute("aria-current", "page");
    const taskSearch = page.getByRole("textbox", { name: /課題名・科目名/ });
    const searchBox = (await taskSearch.boundingBox())!;
    const rowTop = (await page.getByLabel("並べ替え", { exact: true }).boundingBox())!.y;
    expect(Math.abs(rowTop - searchBox.y)).toBeLessThan(3);
    await expect(page.getByRole("columnheader", { name: "移動先" })).toHaveCount(0);
    await shot("03-tasks");
    await taskSearch.fill("非該当");
    await expect(page.getByRole("heading", { name: "条件に一致する課題はありません" })).toBeVisible();
    await taskSearch.fill("データサイエンス 可視化");
    await page.getByRole("button", { name: /^期限切れ/ }).click();
    const unknown = page.getByRole("row", { name: /期限を過ぎた可視化レポート/ });
    await expect(unknown).toContainText("期限超過");
    await expect(unknown).toContainText("状態不明");
    await expect(page.getByRole("row", { name: /可視化の演習ノート/ })).toHaveCount(1);
    await shot("04-tasks-filtered");
    await page.getByRole("button", { name: /^すべて（未提出）/ }).click();
    const titleRows = page.locator(".desktop-task-table tbody th");
    await page.getByLabel("並べ替え", { exact: true }).selectOption("earliest");
    await expect(titleRows.first()).toContainText("可視化の演習ノート");
    await page.getByLabel("並べ替え", { exact: true }).selectOption("latest");
    await expect(titleRows.first()).toContainText("第2回レポート");
    await page.getByRole("button", { name: "検索語を消去" }).click();
    await expect(taskSearch).toBeFocused();
    await expect(page.getByRole("button", { name: /^すべて（未提出）/ })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "条件をリセット" }).click();
    await expect(page.getByRole("button", { name: /^すべて（未提出）/ })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByLabel("並べ替え", { exact: true })).toHaveValue("priority");
    await expect(page.getByRole("row", { name: /締切を確認できない課題/ })).toContainText("期限不明");

    await nav(page, "授業").click();
    const grid = page.getByRole("table", { name: "授業時間割" });
    await expect(grid.getByRole("columnheader")).toHaveCount(7);
    await expect(grid.getByRole("rowheader")).toHaveCount(6);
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
    expect(noticeBox).toEqual(searchBox);
    await expect(page.getByText("移動先", { exact: true })).toHaveCount(0);
    await shot("10-notices");
    await page.locator(".notice-filter summary").press("Enter");
    await page.getByRole("combobox", { name: "状態" }).selectOption("important");
    await page.getByRole("combobox", { name: "ジャンル" }).selectOption("教務");
    await expect(page.locator(".desktop-notice-row")).toHaveCount(1);
    await shot("11-notices-filters");
    await page.keyboard.press("Escape");
    await expect(page.locator(".notice-filter")).not.toHaveAttribute("open", "");
    await noticeSearch.fill("履修");
    await expect(page.locator(".desktop-notice-row")).toHaveCount(1);
    await page.getByRole("button", { name: "絞り込みを解除" }).click();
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
    await nav(page, "課題").click();
    await shot("15-tasks-dark");
    await page.getByRole("button", { name: "ライトモードに切り替え" }).click();
    await nav(page, "設定").click();
    await expect(page.getByRole("heading", { name: "二段階認証", exact: true })).toBeVisible();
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

test("home and course rows reuse a live notice URL from outside the displayed rows", async ({ page, context }) => {
  const value = fixture();
  const noticeUrl = "https://koan.osaka-u.ac.jp/campusweb/__fixture__/notice?keijitype=1&genrecd=2&seqNo=81";
  const liveUrl = noticeUrl + "&link=live";
  const cached = { ...value.data.koan.notices[0], title: "データサイエンス入門のお知らせ",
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

for (const resolution of ["found", "missing", "failed"] as const) {
  test(`unknown bulletin link resolves on click or falls back without marking read (${resolution})`, async ({ page, context }) => {
    const value = fixture();
    const notice = value.data.koan.notices[1];
    const destination = notice.href + "#fixture-individual";
    let lookupRequests = 0;
    await context.route("https://koan.osaka-u.ac.jp/**", async (route) => {
      const request = route.request();
      if (request.isNavigationRequest()) return route.fulfill({ body: "Synthetic navigation" });
      expect(request.url()).toBe(BOARD_URL);
      lookupRequests++;
      const table = `<table><tr><th>表題</th><th>重要度</th><th>ジャンル</th><th>所属</th><th>氏名</th><th>掲示期間</th></tr>
        <tr><td><a href="${destination}">Synthetic notice</a></td><td></td><td>授業</td><td></td><td></td><td></td></tr></table>`;
      await route.fulfill({
        status: resolution === "failed" ? 503 : 200,
        headers: {
          "access-control-allow-origin": new URL(page.url()).origin,
          "access-control-allow-credentials": "true",
          "content-type": "text/html; charset=utf-8",
        },
        body: resolution === "found" ? table : "<p>掲示はありません</p>",
      });
    });
    await seed(page, value);
    await page.evaluate(() => {
      const mock = (window as any).chrome.runtime;
      const original = mock.sendMessage;
      mock.sendMessage = async (message: { type: string }) => {
        if (message.type !== "auth-ensure-koan") return original(message);
        (window as any).fixtureMessages.push(message.type);
        return new Promise((resolve) => {
          (window as any).releaseNoticeLogin = () => resolve({ ok: true, tabId: 1 });
        });
      };
    });
    await nav(page, "掲示").click();
    const row = page.getByRole("button", { name: /線形代数学：次回授業の教室変更について/ });
    await expect(row).toHaveAccessibleName(/KOANで掲示を検索/);
    expect(lookupRequests).toBe(0);
    const opened = context.waitForEvent("page");
    await row.press("Enter");
    const tab = await opened;
    await expect(tab.getByText("掲示のリンクを確認しています…")).toBeVisible();
    await expect(row).toHaveAttribute("aria-disabled", "true");
    await expect(row).toContainText("未読");
    await row.dispatchEvent("click");
    await page.evaluate(() => (window as any).releaseNoticeLogin());
    await expect(tab).toHaveURL(resolution === "found" ? destination : BOARD_URL);
    expect(await tab.evaluate(() => window.opener)).toBe(null);
    await expect(row).not.toHaveAttribute("aria-disabled", "true");
    if (resolution === "found") await expect(row).not.toContainText("未読");
    else await expect(row).toContainText("未読");
    if (resolution === "failed") await expect(page.getByRole("alert")).toContainText("掲示一覧を開きました");
    expect(lookupRequests).toBe(1);
    expect(await page.evaluate(() => (window as any).fixtureMessages.filter((type: string) => type === "auth-ensure-koan"))).toHaveLength(1);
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
  await page.getByRole("combobox", { name: "並べ替え" }).selectOption("latest");
  await page.getByRole("button", { name: /^期限前/ }).click();
  await expect(page.getByRole("link", { name: /第2回レポート/ })).toBeVisible();
  await nav(page, "掲示").click();
  const noticeSearch = page.getByRole("textbox", { name: "掲示を検索" });
  await noticeSearch.fill("テスト　abc");
  await page.locator(".notice-filter summary").click();
  await page.getByRole("combobox", { name: "状態" }).selectOption("important");
  await expect(page.locator(".desktop-notice-row")).toHaveCount(1);
  await nav(page, "課題").click();
  await expect(taskSearch).toHaveValue("第２回　ﾃﾞｰﾀｻｲｴﾝｽ");
  await expect(page.getByRole("combobox", { name: "並べ替え" })).toHaveValue("latest");
  await expect(page.getByRole("button", { name: /^期限前/ })).toHaveAttribute("aria-pressed", "true");
  await nav(page, "掲示").click();
  await expect(noticeSearch).toHaveValue("テスト　abc");
  await expect(page.locator(".notice-filter summary")).toContainText("1件適用中");
  await expect(page.locator(".desktop-notice-row")).toHaveCount(1);
});

test("partial cache notices and assignments show no-match results and reset together", async ({ page }) => {
  const value = fixture();
  value.data.koan.snapshotComplete = false;
  value.data.cle.warnings = ["課題: 合成の一部取得"];
  await seed(page, value);
  await nav(page, "課題").click();
  await page.getByRole("textbox", { name: /課題名・科目名/ }).fill("該当しない課題");
  const tasks = page.getByRole("region", { name: "全科目の課題" });
  await expect(tasks.getByText("課題を確認できていません")).toBeVisible();
  await expect(tasks.getByRole("heading", { name: "条件に一致する課題はありません" })).toBeVisible();
  await tasks.locator(".empty-state").getByRole("button", { name: "条件をリセット" }).click();
  await expect(tasks.getByRole("link", { name: /第2回レポート/ })).toBeVisible();
  await nav(page, "掲示").click();
  await page.getByRole("textbox", { name: "掲示を検索" }).fill("該当しない掲示");
  const notices = page.getByRole("region", { name: "掲示一覧" });
  await expect(notices.getByRole("status")).toHaveText("掲示を一部取得できませんでした");
  await expect(notices.getByRole("heading", { name: "条件に一致する掲示はありません" })).toBeVisible();
  await notices.getByRole("button", { name: "条件をリセット" }).click();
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
  await panel.getByRole("button", { name: "実習の手引きをダウンロード" }).click();
  await panel.getByRole("button", { name: "1件の資料をすべてダウンロード" }).click();
  const target = "https://www.cle.osaka-u.ac.jp/__fixture__/guide.pdf";
  expect(await page.evaluate(() => (window as any).fixtureDownloads)).toEqual([
    { type: "cle-download", url: target, fileName: "guide.pdf" },
    { type: "cle-download-batch", files: [{ url: target, fileName: `${intensive}/guide.pdf` }] },
  ]);
  await panel.getByRole("button", { name: "再取得" }).click();
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(panel.getByRole("button", { name: "実習の手引きをダウンロード" })).toBeVisible();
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
  await expect(page.getByRole("button", { name: /^期限前/ })).toBeInViewport();
  await nav(page, "掲示").click();
  await page.locator(".notice-filter summary").press("Enter");
  await expect(page.getByRole("combobox", { name: "ジャンル" })).toBeInViewport();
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

test("task panes follow search, switch exclusively and open the matching course", async ({ page }, testInfo) => {
  await seed(page);
  await nav(page, "課題").click();
  const sidebar = page.locator(".task-sidebar");
  const course = sidebar.getByRole("button", { name: /データサイエンス入門/ });
  const headers = page.locator('th[scope="rowgroup"]');
  await expect(headers).toHaveText(["期限前 12", "期限切れ 2", "期限なし 2"]);
  await page.locator(".task-table-scroll").evaluate(el => el.scrollTop = 300);
  await course.click();
  await expect(page.locator(".task-table-scroll")).toHaveJSProperty("scrollTop", 0);
  await expect(sidebar.locator('[aria-pressed="true"]')).toHaveCount(1);
  await expect(page.getByRole("columnheader", { name: "科目" })).toHaveCount(0);
  await expect(headers.last()).toHaveText("提出済み・採点済み 1");
  const graded = page.getByRole("row", { name: /第1回レポート：身近なデータを探す/ });
  await expect(graded.locator(".task-due")).toHaveText("10/2 23:59");
  await expect(graded.locator(".task-due")).not.toHaveClass(/task-due-attention/);
  await expect(graded.locator(".task-due")).not.toContainText("期限超過");
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("course.png") });
  await page.getByLabel("並べ替え", { exact: true }).selectOption("latest");
  await expect(headers).toHaveCount(0);
  await page.getByRole("textbox", { name: /課題名・科目名/ }).fill("可視化の演習ノート");
  await expect(course).toContainText("超過1");
  await expect(sidebar.getByRole("button", { name: /^期限前/ })).toHaveText("期限前0");
  await sidebar.getByRole("button", { name: /^期限前/ }).click();
  await expect(page.getByRole("heading", { name: "条件に一致する課題はありません" })).toBeVisible();
  await course.click();
  await page.getByRole("button", { name: /授業詳細を開く/ }).click();
  await expect(nav(page, "授業")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "データサイエンス入門" })).toBeVisible();
});

test("home opens new undated tasks and narrow panes retain their own scroll", async ({ page }, testInfo) => {
  await seed(page);
  await expect(page.locator(".undated-link")).toHaveText("期限なし 2件 ›");
  await page.evaluate(([key, seen]) => {
    const next = JSON.parse(localStorage.getItem(key)!);
    next.tasks.push({ ...next.tasks.find((t: CleTask) => t.id === "undated"), id: "fresh", title: "新規の演習" });
    localStorage.setItem(key, JSON.stringify(next));
    window.dispatchEvent(new StorageEvent("storage", { key }));
    if (!localStorage.getItem(seen)) throw new Error("missing baseline");
  }, [CLE_CACHE_KEY, TASK_FIRST_SEEN_KEY]);
  await page.getByRole("button", { name: "期限なし 3件（新着1） ›" }).click();
  await expect(page.getByRole("button", { name: /^期限なし/, pressed: true })).toContainText("新着1");
  await expect(page.locator(".task-title-link .fresh")).toHaveCount(1);
  await expect(page.locator('th[scope="rowgroup"]')).toHaveCount(0);
  await page.setViewportSize({ width: 520, height: 760 });
  const status = page.locator("#task-status-title");
  const top = (await status.boundingBox())!.y;
  await page.locator(".task-courses").evaluate(el => el.scrollTop = 100);
  await expect(page.locator(".task-courses")).toHaveJSProperty("scrollTop", 100);
  expect((await status.boundingBox())!.y).toBe(top);
  await page.locator(".task-courses").evaluate(el => el.scrollTop = 0);
  await expect(page.getByRole("columnheader", { name: "提出状況" })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(520);
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("narrow-light.png") });
  await page.getByRole("button", { name: "ダークモードに切り替え" }).click();
  await page.screenshot({ animations: "disabled", path: testInfo.outputPath("narrow-dark.png") });
});
