import { afterEach, describe, expect, it, vi } from "vitest";
import {
  acquireLease,
  BOARD_URL,
  CHANGES_URL,
  CREDIT_STATUS_URL,
  GENRES,
  GRADE_HISTORY_URL,
  getKnownNoticeUrl,
  getKnownNoticeUrls,
  cleanupNoticeResolveAttempts,
  mergeCourses,
  mergeNotices,
  NOTICE_CACHE_MAX_ITEMS,
  NOTICE_CACHE_WARNING_THRESHOLD,
  NOTICE_SNAPSHOT_VERSION,
  noticeKey,
  parseChangeHeaderDate,
  parseKoanSurveyPeriod,
  parseNotices,
  refreshGrades,
  refreshLight,
  refreshSnapshot,
  resolveNoticeUrl,
  retainNotices,
  SCHEDULE_URL,
  SURVEYS_URL,
  type CourseRegistration,
  type KoanData,
  type Notice,
} from "./koan";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function stubLocalStorage() {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    get length() {
      return values.size;
    },
    getItem: (key: string) => values.get(key) || null,
    key: (index: number) => [...values.keys()][index] || null,
    setItem: (key: string, value: string) => values.set(key, String(value)),
    removeItem: (key: string) => values.delete(key),
  });
  return values;
}

function stubUnavailableLocalStorage() {
  const unavailable = () => {
    throw new Error("storage unavailable");
  };
  vi.stubGlobal("localStorage", {
    get length() {
      return unavailable();
    },
    getItem: unavailable,
    key: unavailable,
    removeItem: unavailable,
    setItem: unavailable,
  });
}

function freshKoanData(): KoanData {
  const updatedAt = new Date().toISOString();
  return {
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
  };
}

function course(
  code: string,
  day: string,
  period: string,
  isIntensive = false,
): CourseRegistration {
  return {
    code,
    day,
    period,
    isIntensive,
    departmentCode: "",
    syllabusUrl: "",
    teacherAndRoom: "",
    title: code,
    year: "2025",
  };
}

function notice(id: string, overrides: Partial<Notice> = {}): Notice {
  return {
    title: `掲示 ${id}`,
    href: `https://koan.osaka-u.ac.jp/notice?id=${encodeURIComponent(id)}`,
    genre: "授業",
    priority: "",
    unread: false,
    department: "",
    author: "",
    period: "",
    live: false,
    ...overrides,
  };
}

const boardFixtureHref = "campusportal.do?flow=confirm&event=confirm&keijitype=1&genrecd=2&seqNo=3";
const genreHeaders = ["ジャンル", "表題", "重要度", "予備", "掲示期間"];
const unreadHeaders = ["表題", "重要度", "予備", "ジャンル", "所属", "氏名", "掲示期間"];

function anchor(textContent: string, href: string) {
  return { textContent, getAttribute: (name: string) => name === "href" ? href : null };
}

function boardPage(
  headers: string | string[],
  data: Array<{ values: string[]; href: string }>,
  titleIndex: number,
  links: Array<ReturnType<typeof anchor>> = [],
) {
  const headerValues = Array.isArray(headers) ? headers : [headers];
  const headerRow = {
    textContent: headerValues.join(""),
    querySelectorAll: vi.fn((selector: string) =>
      selector === ":scope > th, :scope > td"
        ? headerValues.map((value) => ({ textContent: value }))
        : []),
  };
  const dataRows = data.map(({ values, href }) => {
    const link = anchor(values[titleIndex], href);
    const cells = values.map((value, index) => ({
      textContent: value,
      querySelector: (selector: string) => selector === "a" && index === titleIndex ? link : null,
    }));
    return {
      textContent: values.join(""),
      querySelectorAll: (selector: string) => selector === "td" ? cells : [],
    };
  });
  const rows = vi.fn((selector: string) => selector === "tr" ? [headerRow, ...dataRows] : []);
  const anchors = vi.fn(() => links);
  const doc = {
    querySelectorAll: (selector: string) => selector === "table"
      ? [{ querySelectorAll: rows }]
      : selector === "a" ? anchors() : [],
  } as unknown as Document;
  return { doc, rows, anchors, header: headerRow.querySelectorAll };
}

function emptyPage(textContent = ""): Document {
  return {
    body: { textContent },
    querySelectorAll: () => [],
    querySelector: () => null,
    getElementById: () => null,
  } as unknown as Document;
}

function stubKoanPages(pages: Record<string, Document>) {
  const constructed = vi.fn();
  const parse = vi.fn((html: string) => pages[html] ?? emptyPage());
  vi.stubGlobal("DOMParser", class {
    constructor() { constructed(); }
    parseFromString = parse;
  });
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  const requests: Array<{ url: string; startedAt: number }> = [];
  const fetch = vi.fn(async (url: string) => {
    requests.push({ url, startedAt: Date.now() });
    if (!Object.prototype.hasOwnProperty.call(pages, url)) throw new Error(`unexpected fixture request: ${url}`);
    return { ok: true, url, text: async () => url };
  });
  vi.stubGlobal("fetch", fetch);
  return { constructed, parse, requests, fetch };
}

function detailHref(id: string, flow = "fixture-old") {
  return `https://koan.osaka-u.ac.jp/campusweb/campussquare.do?_flowExecutionKey=${flow}&_eventId=displayMidoku&keijitype=1&genrecd=2&seqNo=${id}`;
}

function genreRow(id: string, genre = GENRES[0]) {
  return { values: [genre, `掲示 ${id}`, "", "", "2026/09/05"], href: detailHref(id, "fixture-live") };
}

function unreadRow(id: string) {
  return { values: [`掲示 ${id}`, "○", "", GENRES[0], "合成所属", "合成掲載者", "2026/09/05"], href: detailHref(id, "fixture-live") };
}

function genreUrl(index: number) {
  return new URL(`?fixtureGenre=${index}`, BOARD_URL).href;
}

function genreLinks() {
  return GENRES.map((genre, index) => anchor(genre, genreUrl(index)));
}

describe("mergeCourses", () => {
  it("preserves every slot when the same course has three or more meetings", () => {
    const [merged] = mergeCourses([
      course("ABC001", "月", "1限"),
      course("ABC001", "水", "2限"),
      course("ABC001", "金", "3限"),
    ]);

    expect(merged.day).toBe("月,水,金");
    expect(merged.period).toBe("月1,水2,金3");
  });

  it("keeps a mixed regular/intensive course on the regular timetable", () => {
    const [merged] = mergeCourses([
      course("ABC001", "月", "1限"),
      course("ABC001", "集中", "随時", true),
    ]);

    expect(merged.isIntensive).toBe(false);
    expect(merged.period).toBe("月1");
  });
});

describe("noticeKey", () => {
  it("does not collapse notices when KOAN changes its query parameter names", () => {
    const notice = (href: string): Notice => ({
      title: href,
      href,
      genre: "授業",
      priority: "",
      unread: false,
      department: "",
      author: "",
      period: "",
      live: true,
    });

    expect(noticeKey(notice("https://koan.osaka-u.ac.jp/notice?id=1")))
      .not.toBe(noticeKey(notice("https://koan.osaka-u.ac.jp/notice?id=2")));
  });

  it("uses URL parsing only for keys outside the literal KOAN query grammar", () => {
    const constructed = vi.fn();
    vi.stubGlobal("URL", class extends URL {
      constructor(...args: ConstructorParameters<typeof URL>) {
        super(...args);
        constructed();
      }
    });
    expect(noticeKey(notice("fixture-key", { href: detailHref("fixture-key") }))).toBe("1:2:fixture-key");
    expect(constructed).not.toHaveBeenCalled();
    expect(noticeKey(notice("fixture-key", { href: detailHref("fixture%2Dkey") }))).toBe("1:2:fixture-key");
    expect(constructed).toHaveBeenCalledTimes(1);
  });

  it.each([
    "?keijitype=1&genrecd=2&seqNo=3",
    "?seqNo=3&_eventId=detail&keijitype=1&genrecd=2",
    "?keijitype=1&keijitype=9&genrecd=2&seqNo=3",
    "?keijitype=&keijitype=9&genrecd=2&seqNo=3",
    "?keijitype&keijitype=9&genrecd=2&seqNo=3",
    "?keijitype=1&%67enrecd=%32&seqNo=3%3A4",
    "?keijitype=1&genrecd=A+B&seqNo=%FF",
    "?keijitype=1&genrecd=2#&seqNo=3",
    "?keijitype=1&genrecd=2&SEQNO=3",
    "?keijitype=1&meta=genrecd=2&seqNo=3",
    "?keijitype=1&&genrecd=2&seqNo=3#fragment",
    "?keijitype=1&genrecd=2&seqNo=3\n",
  ])("matches the URL API for %s", (query) => {
    const href = `https://koan.osaka-u.ac.jp/campusweb/../notice${query}`;
    const url = new URL(href);
    const parts = ["keijitype", "genrecd", "seqNo"].map((param) => url.searchParams.get(param));
    expect(noticeKey(notice("test", { href }))).toBe(parts.every(Boolean)
      ? parts.join(":") : `${url.pathname}${url.search}`);
  });

  it.each(["/campusweb/notice?keijitype=1&genrecd=2&seqNo=3", "https://[broken"])(
    "preserves URL errors for %s", (href) => {
      expect(() => noticeKey(notice("invalid", { href }))).toThrow(TypeError);
    },
  );
});

describe("bulletin table parsing", () => {
  it("accepts KOAN's concatenated header-cell layout", () => {
    const { doc, rows, header } = boardPage(
      "ジャンル表題重要度所属氏名掲示期間",
      [{ values: ["授業", "授業のお知らせ", "", "", "", "", "2026/09/05"], href: boardFixtureHref }],
      1,
    );

    expect(parseNotices(doc, "https://koan.osaka-u.ac.jp/campusweb/")).toMatchObject([{
      title: "授業のお知らせ",
      genre: "授業",
      href: "https://koan.osaka-u.ac.jp/campusweb/campusportal.do?flow=confirm&event=confirm&keijitype=1&genrecd=2&seqNo=3",
    }]);
    expect(rows).toHaveBeenCalledTimes(1);
    expect(header).toHaveBeenCalledTimes(1);
  });

  it("maps the live 授業 board columns by their headers", () => {
    const { doc } = boardPage(
      ["ジャンル", "曜日・時限", "開講科目名", "担当者", "表題", "重要度", "掲示期間", "掲載者"],
      [{ values: ["授業", "月1", "合成科目", "合成担当者", "休講のお知らせ", "○", "2026/09/05", "教務"], href: boardFixtureHref }],
      4,
    );

    expect(parseNotices(doc, "https://koan.osaka-u.ac.jp/campusweb/")).toMatchObject([{
      title: "休講のお知らせ",
      genre: "授業",
      priority: "○",
      period: "2026/09/05",
    }]);
  });

  it("omits title placeholders that cannot open a notice", () => {
    const rows = ["", "#detail", "https://example.invalid/notice"].map((href) => ({ ...genreRow("placeholder"), href }));
    const { doc } = boardPage(genreHeaders, rows, 1);
    expect(parseNotices(doc, BOARD_URL)).toEqual([]);
  });
});

describe("parseChangeHeaderDate", () => {
  it("uses the date printed in the KOAN table header", () => {
    expect(parseChangeHeaderDate("8/3(月)", new Date(2026, 7, 6, 12))).toBe("2026-08-03");
  });

  it("handles a year boundary when the header omits the year", () => {
    expect(parseChangeHeaderDate("12/29(月)", new Date(2026, 0, 2, 12))).toBe("2025-12-29");
    expect(parseChangeHeaderDate("1/5(月)", new Date(2025, 11, 29, 12))).toBe("2026-01-05");
  });

  it("preserves an explicit year from the header", () => {
    expect(parseChangeHeaderDate("2026年8月3日(月)", new Date(2027, 0, 1, 12))).toBe("2026-08-03");
  });

  it("validates month ends and only uses real leap days near the anchor", () => {
    expect(parseChangeHeaderDate("2025-02-29")).toBe("");
    expect(parseChangeHeaderDate("4/31", new Date(2026, 4, 1))).toBe("");
    expect(parseChangeHeaderDate("2/29", new Date(2025, 0, 1))).toBe("2024-02-29");
  });
});

describe("parseKoanSurveyPeriod", () => {
  it("converts a Japanese survey period from JST to stable ISO timestamps", () => {
    expect(parseKoanSurveyPeriod(
      "2026年07月10日10時 - 2026年08月31日23時",
    )).toEqual({
      startAt: "2026-07-10T01:00:00.000Z",
      endAt: "2026-08-31T14:00:00.000Z",
    });
  });

  it("rejects invalid dates without shifting the other endpoint", () => {
    expect(parseKoanSurveyPeriod("2025年2月29日 - 2028年2月29日8時30分")).toEqual({
      startAt: null,
      endAt: "2028-02-28T23:30:00.000Z",
    });
  });
});

describe("localStorage leases", () => {
  it("does not let an old owner release a replacement lease", () => {
    const values = stubLocalStorage();
    const release = acquireLease("test-lease", 60_000, "busy");
    values.set("test-lease", JSON.stringify({
      expiresAt: Date.now() + 60_000,
      owner: "new-owner",
    }));

    release();

    expect(values.get("test-lease")).toContain("new-owner");
  });

  it("blocks active legacy timestamp leases and upgrades expired ones", () => {
    const values = stubLocalStorage();
    values.set("legacy-lease", String(Date.now() + 60_000));
    expect(() => acquireLease("legacy-lease", 60_000, "busy")).toThrow("busy");

    values.set("legacy-lease", String(Date.now() - 1));
    const release = acquireLease("legacy-lease", 60_000, "busy");
    expect(JSON.parse(values.get("legacy-lease") || "{}")).toMatchObject({
      owner: expect.any(String),
    });
    release();
    expect(values.get("legacy-lease")).toBeUndefined();
  });
});

describe("best-effort coordination storage", () => {
  it("keeps a fresh light refresh running when every storage operation throws", async () => {
    stubUnavailableLocalStorage();
    vi.stubGlobal("DOMParser", class {
      parseFromString() {
        return {
          getElementById: (id: string) => id === "portal-body" ? {} : null,
          querySelector: () => null,
        };
      }
    });

    await expect(refreshLight(freshKoanData(), {
      portalHtml: "<div id=\"portal-body\"></div>",
    })).resolves.toMatchObject({
      schedule: [],
      courses: [],
      changes: [],
      surveys: [],
      notices: [],
    });
  });

  it("does not turn snapshot network failure into a storage failure", async () => {
    stubUnavailableLocalStorage();
    vi.stubGlobal("window", {
      setTimeout,
      clearTimeout,
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("snapshot fixture network")));

    await expect(refreshSnapshot(freshKoanData())).rejects.toThrow("snapshot fixture network");
  });

  it("does not turn grades network failure into a storage failure", async () => {
    stubUnavailableLocalStorage();
    vi.stubGlobal("window", {
      setTimeout,
      clearTimeout,
    });
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn().mockResolvedValue({ ok: false, error: "grades fixture network" }),
      },
    });

    await expect(refreshGrades(undefined, 1)).rejects.toMatchObject({ kind: "network" });
  });

  it("does not turn notice URL lookup network failure into a storage failure", async () => {
    stubUnavailableLocalStorage();
    vi.stubGlobal("window", {
      setTimeout,
      clearTimeout,
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("notice fixture network")));

    await expect(resolveNoticeUrl(notice("storage-unavailable"))).rejects.toThrow("notice fixture network");
  });
});

const portalHtml = '<!doctype html><head><script>const marker = "<div id=portal-body>";</script></head><body><div id="portal-body"></div></body>';
const savedSchedule = [{ title: "合成時間割", period: "1限", room: "" }];

describe("light refresh parsing", () => {
  it("skips parsing supplied portal HTML when the current schedule has entries", async () => {
    stubLocalStorage();
    const { parse, fetch } = stubKoanPages({});
    const data = { ...freshKoanData(), schedule: savedSchedule };
    await expect(refreshLight(data, { portalHtml })).resolves.toMatchObject({ schedule: savedSchedule });
    expect(parse).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("parses the portal once when it supplies the fallback schedule", async () => {
    stubLocalStorage();
    const doc = {
      getElementById: () => ({}),
      querySelector: (selector: string) => selector === ".mysch-portlet-list" && {
        querySelectorAll: () => [{ textContent: "1限: 合成時間割" }],
      },
    } as unknown as Document;
    const { parse } = stubKoanPages({ [portalHtml]: doc });
    await expect(refreshLight(freshKoanData(), { portalHtml })).resolves.toMatchObject({ schedule: savedSchedule });
    expect(parse.mock.calls).toEqual([[portalHtml, "text/html"]]);
  });

  it.each([false, true])("accepts genuine portal markup with credential widget fields (DOM fallback %s)", async (fallback) => {
    stubLocalStorage();
    const id = fallback ? "portal&#45;body" : "portal-body";
    const html = `<div id="${id}"><input id="USER_ID" type="hidden"><input id="USER_PASSWORD" type="password"></div>`;
    const doc = {
      ...emptyPage(),
      getElementById: (id: string) => id === "portal-body" ? {} : null,
      querySelector: () => ({}),
    } as unknown as Document;
    const { parse, fetch } = stubKoanPages({ [html]: doc });
    await expect(refreshLight({ ...freshKoanData(), schedule: savedSchedule }, { portalHtml: html }))
      .resolves.toMatchObject({ schedule: savedSchedule });
    expect(parse).toHaveBeenCalledTimes(fallback ? 1 : 0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    '<form><input id="USER_PASSWORD" type="password"></form>',
    '<form><input name="OTP_CODE"></form>',
    '<main id="error-page">合成エラー</main>',
    '<!-- <div id="portal-body"> -->',
    '<script>const marker = \'<div id="portal-body">\';</script>',
    '<div data-marker=\'id="portal-body"\'></div>',
    '<template><div id="portal-body"></div></template>',
    '<noembed><div id="portal-body"></div></noembed>',
    '<noframes><div id="portal-body"></div></noframes>',
    '<div id="wrong" id="portal-body"></div>',
  ])("rejects misleading login markup before fetching (%s)", async (html) => {
    stubLocalStorage();
    const { fetch, parse } = stubKoanPages({});
    const data = { ...freshKoanData(), schedule: savedSchedule, noticesUpdatedAt: null };
    await expect(refreshLight(data, { portalHtml: html })).rejects.toMatchObject({
      message: "KOANにログインしてから更新してください。",
    });
    expect(parse).toHaveBeenCalledWith(html, "text/html");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps unread metadata, marks only unknown keys new and parses the board once", async () => {
    stubLocalStorage();
    const board = boardPage(unreadHeaders, [unreadRow("old"), unreadRow("new"), unreadRow("new")], 0);
    const { parse } = stubKoanPages({ [BOARD_URL]: board.doc });
    const data = {
      ...freshKoanData(),
      schedule: savedSchedule,
      noticesUpdatedAt: null,
      notices: [
        notice("old", { href: detailHref("old") }),
        notice("absent", { unread: true, live: true, isNew: true }),
      ],
    };

    const result = await refreshLight(data, { portalHtml });
    expect(result.notices).toMatchObject([
      { title: "掲示 old", unread: true, live: true, isNew: false, department: "合成所属", author: "合成掲載者" },
      { title: "掲示 absent", unread: false, live: false, isNew: false },
      { title: "掲示 new", unread: true, live: true, isNew: true },
    ]);
    expect(parse).toHaveBeenCalledTimes(1);
    expect(board.rows).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("clears unread flags for a verified board without an unread table only (%s)", async (confirmedEmpty) => {
    stubLocalStorage();
    const doc = {
      ...emptyPage(confirmedEmpty ? "" : "合成掲示板のエラー"),
      querySelectorAll: (selector: string) => selector === "a" && confirmedEmpty ? genreLinks() : [],
    } as unknown as Document;
    stubKoanPages({ [BOARD_URL]: doc });
    const data = {
      ...freshKoanData(),
      schedule: savedSchedule,
      noticesUpdatedAt: null,
      notices: [notice("saved", { live: true, unread: true })],
    };
    const result = await refreshLight(data, { portalHtml });
    expect(result.notices[0]).toMatchObject({ unread: !confirmedEmpty, live: !confirmedEmpty });
    expect(Boolean(result.noticesUpdatedAt)).toBe(confirmedEmpty);
    expect(result.warnings.length).toBe(confirmedEmpty ? 0 : 1);
  });

  it.each([false, true])("distinguishes a verified empty survey table from an unrelated table (%s)", async (valid) => {
    stubLocalStorage();
    const header = vi.fn(() => (valid ? ["タイトル", "実施期間", "状態", "入力 状況"] : ["タイトル"])
      .map((label) => ({ textContent: label })));
    const rows = vi.fn(() => [{ querySelectorAll: header }]);
    const tables = vi.fn(() => [{ querySelectorAll: rows }]);
    stubKoanPages({ [SURVEYS_URL]: { querySelectorAll: tables } as unknown as Document });
    const surveys: KoanData["surveys"] = [{
      title: "合成アンケート", courseName: "", slot: "", startAt: null, endAt: null,
      status: "受付中", responseStatus: "未入力", completed: false, kind: "general",
    }];
    const result = await refreshLight({ ...freshKoanData(), schedule: savedSchedule, surveys, surveysUpdatedAt: null }, { portalHtml });
    expect(result.surveys).toEqual(valid ? [] : surveys);
    expect(result.warnings.length).toBe(valid ? 0 : 1);
    expect(tables).toHaveBeenCalledTimes(1);
    expect(rows).toHaveBeenCalledTimes(1);
    expect(header).toHaveBeenCalledTimes(1);
  });

  it("uses the next-week link to anchor change dates and reads each header once", async () => {
    stubLocalStorage();
    const next = `${CHANGES_URL}&day=20270104`;
    const readHeader = vi.fn(() => "12/29(火)");
    const docAnchors = vi.fn(() => [anchor("週>>", next)]);
    const row = (period: string) => ({
      querySelector: () => ({ textContent: period }),
      querySelectorAll: () => [{
        classList: { contains: (value: string) => value === "kyuko-kyuko" },
        textContent: "合成休講", querySelectorAll: () => [],
      }],
    });
    const table = {
      querySelectorAll: (selector: string) => selector === "tr:first-child th"
        ? [{ get textContent() { return readHeader(); } }]
        : [{}, row("1限"), row("2限"), {}],
    };
    const doc = { querySelector: () => table, querySelectorAll: docAnchors } as unknown as Document;
    const { requests } = stubKoanPages({ [CHANGES_URL]: doc });
    const data = { ...freshKoanData(), schedule: savedSchedule, changesUpdatedAt: null };
    const result = await refreshLight(data, { portalHtml });
    expect(result.changes).toMatchObject([
      { date: "2026-12-29", period: "1限", type: "休講" },
      { date: "2026-12-29", period: "2限", type: "休講" },
    ]);
    expect(readHeader).toHaveBeenCalledTimes(1);
    expect(docAnchors).toHaveBeenCalledTimes(1);
    expect(requests.map(({ url }) => url)).toEqual([CHANGES_URL]);
  });

  it("ignores invalid calendar dates and keeps only cached dates within the schedule horizon", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 2, 2, 12));
    stubLocalStorage();
    const calendar = {
      querySelectorAll: () => ["20260302", "20260230"].map((date) => ({
        querySelector: () => ({ getAttribute: () => `addSchedule(${date})` }),
        querySelectorAll: () => [{ textContent: "1限: 合成取得科目" }],
      })),
    };
    const doc = {
      querySelector: () => calendar,
      querySelectorAll: calendar.querySelectorAll,
      getElementById: () => calendar,
    } as unknown as Document;
    stubKoanPages({ [SCHEDULE_URL]: doc });
    const schedule = ["2026-03-02", "2026-03-20", "2026-05-10"].map((date) => ({
      date, title: "合成保存科目", period: "1限", room: "",
    }));
    const result = await refreshLight({ ...freshKoanData(), schedule, scheduleUpdatedAt: null }, { portalHtml });
    expect(result.schedule.map(({ date, title }) => [date, title])).toEqual([
      ["2026-03-02", "合成取得科目"], ["2026-03-20", "合成保存科目"],
    ]);
  });
});

describe("bulletin snapshot traversal", () => {
  it("indexes the root once and waits exactly 750 ms between zero-latency requests", async () => {
    vi.useFakeTimers();
    stubLocalStorage();
    const root = boardPage(unreadHeaders, [], 0, genreLinks());
    const pages = Object.fromEntries(GENRES.map((_, index) => [genreUrl(index), emptyPage("掲示はありません")]));
    const { requests, constructed, parse } = stubKoanPages({ ...pages, [BOARD_URL]: root.doc });
    const pending = refreshSnapshot(freshKoanData());
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toMatchObject({ snapshotComplete: true, notices: [], warnings: [] });
    expect(requests.map(({ url }) => url)).toEqual([BOARD_URL, ...Object.keys(pages)]);
    expect(requests.slice(1).map(({ startedAt }, index) => startedAt - requests[index].startedAt))
      .toEqual(GENRES.map(() => 750));
    expect(constructed).toHaveBeenCalledTimes(1);
    expect(parse).toHaveBeenCalledTimes(GENRES.length + 1);
    expect(root.anchors).toHaveBeenCalledTimes(1);
  });

  it("stops after two genre-specific known pages and warns using the union of retained keys", async () => {
    vi.useFakeTimers();
    stubLocalStorage();
    const firstGenre = genreUrl(0);
    const secondPage = `${firstGenre}&page=2`;
    const thirdPage = `${firstGenre}&page=3`;
    const root = boardPage(unreadHeaders, [], 0, genreLinks());
    const first = boardPage(genreHeaders, [genreRow("known")], 1, [anchor("次へ >>", secondPage)]);
    const second = boardPage(genreHeaders, [genreRow("also-known")], 1, [anchor("次へ >>", thirdPage)]);
    const known = notice("known", { href: detailHref("known") });
    const previous = {
      ...freshKoanData(),
      snapshotVersion: NOTICE_SNAPSHOT_VERSION,
      notices: [...Array.from({ length: NOTICE_CACHE_MAX_ITEMS }, (_, index) => notice(`old-${index}`)), known, notice("also-known", { href: detailHref("also-known") })],
    };
    const pages = Object.fromEntries(GENRES.map((_, index) => [genreUrl(index), emptyPage("掲示はありません")]));
    const { requests } = stubKoanPages({ ...pages, [BOARD_URL]: root.doc, [firstGenre]: first.doc, [secondPage]: second.doc });
    const pending = refreshSnapshot(previous);
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(result.snapshotComplete).toBe(true);
    expect(result.notices).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: "掲示 known", href: detailHref("known", "fixture-live") }),
      expect.objectContaining({ title: "掲示 also-known", href: detailHref("also-known", "fixture-live") }),
      expect.objectContaining({ title: "掲示 old-0" }),
    ]));
    const warnings: string[] = [];
    mergeNotices([...result.notices, ...previous.notices], warnings);
    expect(result.warnings).toEqual(warnings);
    expect(requests.map(({ url }) => url)).not.toContain(thirdPage);
    expect(first.rows).toHaveBeenCalledTimes(1);
    expect(second.rows).toHaveBeenCalledTimes(1);
  });

  it("retains the page already read when the deadline expires during the next wait", async () => {
    vi.useFakeTimers();
    stubLocalStorage();
    const start = Date.now();
    const root = boardPage(unreadHeaders, [], 0, genreLinks());
    const page = boardPage(genreHeaders, [genreRow("partial")], 1, [anchor("次へ >>", "?page=2")]);
    const { requests, parse } = stubKoanPages({ [BOARD_URL]: root.doc, [genreUrl(0)]: page.doc });
    parse.mockImplementation((html) => {
      if (html === BOARD_URL) return root.doc;
      vi.setSystemTime(start + 179_500);
      return page.doc;
    });
    const pending = refreshSnapshot(freshKoanData());
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toMatchObject({
      snapshotComplete: false,
      notices: [{ title: "掲示 partial" }],
      warnings: [expect.stringContaining("制限時間")],
    });
    expect(requests.map(({ url }) => url)).toEqual([BOARD_URL, genreUrl(0)]);
  });
});

describe("notice URL cache", () => {
  it("treats an unexpired null result as a negative cache hit", async () => {
    const values = stubLocalStorage();
    const target = notice("negative");
    values.set("koan-plus-notice-url-cache-v1", JSON.stringify({
      [noticeKey(target)]: { url: null, expiresAt: Date.now() + 60_000 },
    }));

    await expect(resolveNoticeUrl(target)).resolves.toBeNull();
    expect(values.has("koan-plus-notice-resolve-lease-v1")).toBe(false);
  });

  it("caches unread and genre neighbors in one bounded write and only fetches list pages", async () => {
    vi.useFakeTimers();
    const values = stubLocalStorage();
    const write = vi.spyOn(globalThis.localStorage, "setItem");
    const cleanupKey = vi.spyOn(globalThis.localStorage, "key");
    const key = "koan-plus-notice-url-cache-v1";
    const expiresAt = Date.now() + 60_000;
    values.set(key, JSON.stringify({
      expired: { url: detailHref("expired"), expiresAt: Date.now() - 1 },
      foreign: { url: "https://example.invalid/notice", expiresAt },
      ...Object.fromEntries(Array.from({ length: 200 }, (_, index) => [
        `prior-${index}`, { url: detailHref(`prior-${index}`), expiresAt },
      ])),
    }));
    const root = boardPage(unreadHeaders, [unreadRow("unread-neighbor")], 0, genreLinks());
    const next = `${genreUrl(0)}&page=2`;
    const first = boardPage(genreHeaders, [genreRow("page-one")], 1, [anchor("次へ >>", next)]);
    const second = boardPage(genreHeaders, [genreRow("target"), genreRow("page-two"), {
      ...genreRow("external"), href: "https://example.invalid/notice",
    }], 1);
    const { requests, fetch } = stubKoanPages({
      [BOARD_URL]: root.doc, [genreUrl(0)]: first.doc, [next]: second.doc,
    });
    const targets = ["target", "unread-neighbor", "page-one", "page-two"].map((id) => notice(id, { href: detailHref(id) }));
    const pending = resolveNoticeUrl(targets[0]);
    const concurrent = resolveNoticeUrl(targets[0]);
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toBe(detailHref("target", "fixture-live"));
    await expect(concurrent).resolves.toBe(detailHref("target", "fixture-live"));
    for (const target of targets) await expect(resolveNoticeUrl(target)).resolves.toBe(target.href.replace("fixture-old", "fixture-live"));
    expect(requests.map(({ url }) => url)).toEqual([BOARD_URL, genreUrl(0), next]);
    expect(requests.slice(1).map(({ startedAt }, index) => startedAt - requests[index].startedAt)).toEqual([750, 750]);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(cleanupKey).toHaveBeenCalledTimes(1);
    expect(write.mock.calls.filter(([entry]) => entry === key)).toHaveLength(1);
    const stored = JSON.parse(values.get(key)!);
    expect(Object.keys(stored)).toHaveLength(200);
    expect(stored).not.toHaveProperty("expired");
    expect(stored).not.toHaveProperty("foreign");
    expect(stored).not.toHaveProperty("prior-0");
    expect(stored).toHaveProperty("prior-199");
  });

  it.each([true, false])("reserves old negatives and the requested result during a 12-page crawl (found %s)", async (found) => {
    vi.useFakeTimers();
    const values = stubLocalStorage();
    const cacheKey = "koan-plus-notice-url-cache-v1";
    const target = notice("target", { href: detailHref("target") });
    const negative = notice("previous-miss", { href: detailHref("previous-miss") });
    const expired = notice("expired-miss", { href: detailHref("expired-miss") });
    const expiresAt = Date.now() + 60_000;
    const previous = { url: null, expiresAt };
    values.set(cacheKey, JSON.stringify({
      [noticeKey(negative)]: previous,
      ...Object.fromEntries(Array.from({ length: 199 }, (_, index) => [
        noticeKey(notice(`old-${index}`, { href: detailHref(`old-${index}`) })),
        { url: detailHref(`old-${index}`), expiresAt },
      ])),
      [noticeKey(expired)]: { url: null, expiresAt: Date.now() - 1 },
    }));
    const root = boardPage(unreadHeaders, [], 0, genreLinks());
    const pageUrls = Array.from({ length: 12 }, (_, index) => index ? `${genreUrl(0)}&page=${index + 1}` : genreUrl(0));
    const pages = Object.fromEntries(pageUrls.map((url, index) => {
      const rows = Array.from({ length: 24 }, (_, row) => genreRow(`sibling-${index}-${row}`));
      if (found && index === pageUrls.length - 1) rows.unshift(genreRow("target"));
      const links = index < pageUrls.length - 1 ? [anchor("次へ >>", pageUrls[index + 1])] : [];
      return [url, boardPage(genreHeaders, rows, 1, links).doc];
    }));
    const { requests } = stubKoanPages({ [BOARD_URL]: root.doc, ...pages });
    const expected = found ? detailHref("target", "fixture-live") : null;
    const pending = resolveNoticeUrl(target);
    await vi.runAllTimersAsync();
    await expect(pending).resolves.toBe(expected);
    const stored = JSON.parse(values.get(cacheKey)!);
    expect(Object.keys(stored)).toHaveLength(200);
    expect(Object.keys(stored).filter((key) => key.startsWith("1:2:sibling-"))).toHaveLength(175);
    expect(stored[noticeKey(target)].url).toBe(expected);
    expect(stored[noticeKey(negative)]).toEqual(previous);
    expect(stored[noticeKey(expired)]).toBeUndefined();
    const previousTarget = notice("old-198", { href: detailHref("old-198") });
    expect(getKnownNoticeUrl(previousTarget)).toBe(previousTarget.href);
    await expect(resolveNoticeUrl(negative)).resolves.toBeNull();
    await expect(resolveNoticeUrl(target)).resolves.toBe(expected);
    expect(requests.map(({ url }) => url)).toEqual([BOARD_URL, ...pageUrls]);
  });

  it("uses one slot for the requested link when the cache is full of negatives", async () => {
    const values = stubLocalStorage();
    const cacheKey = "koan-plus-notice-url-cache-v1";
    const expiresAt = Date.now() + 60_000;
    const negatives = Array.from({ length: 200 }, (_, index) => notice(`missing-${index}`));
    values.set(cacheKey, JSON.stringify(Object.fromEntries(negatives.map((entry) => [
      noticeKey(entry), { url: null, expiresAt },
    ]))));
    const target = notice("target", { href: detailHref("target") });
    const root = boardPage(unreadHeaders, [unreadRow("target"), unreadRow("sibling")], 0, genreLinks());
    const { fetch } = stubKoanPages({ [BOARD_URL]: root.doc });
    await expect(resolveNoticeUrl(target)).resolves.toBe(detailHref("target", "fixture-live"));
    const stored = JSON.parse(values.get(cacheKey)!);
    expect(Object.keys(stored)).toHaveLength(200);
    expect(stored[noticeKey(negatives[0])]).toBeUndefined();
    for (const entry of negatives.slice(1)) expect(stored[noticeKey(entry)]).toEqual({ url: null, expiresAt });
    expect(getKnownNoticeUrl(target)).toBe(detailHref("target", "fixture-live"));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects a detail link masquerading as page navigation without losing already observed URLs", async () => {
    vi.useFakeTimers();
    const values = stubLocalStorage();
    const root = boardPage(unreadHeaders, [], 0, genreLinks());
    const genre = boardPage(genreHeaders, [genreRow("neighbor")], 1, [anchor("次へ >>", detailHref("trap", "fixture-live"))]);
    const { requests } = stubKoanPages({ [BOARD_URL]: root.doc, [genreUrl(0)]: genre.doc });
    const target = notice("target", { href: detailHref("target") });
    const pending = expect(resolveNoticeUrl(target)).rejects.toThrow("掲示一覧の移動リンクを確認できませんでした。");
    await vi.runAllTimersAsync();
    await pending;
    expect(requests.map(({ url }) => url)).toEqual([BOARD_URL, genreUrl(0)]);
    expect(getKnownNoticeUrl(notice("neighbor", { href: detailHref("neighbor") }))).toBe(detailHref("neighbor", "fixture-live"));
    expect(JSON.parse(values.get("koan-plus-notice-url-cache-v1")!)).not.toHaveProperty(noticeKey(target));
  });
});

describe("grades table parsing", () => {
  it("indexes all grade headers once while retaining table precedence and official totals", async () => {
    stubLocalStorage();
    const historyHeaders = ["時間割コード", "開講科目名", "教員氏名", "評語", "合否"];
    const creditHeaders = ["科目詳細区分", "科目小区分", "科目名", "単位数", "合否"];
    const textCells = (values: string[]) => values.map((textContent) => ({ textContent }));
    const table = (headers: string[], rows: string[][], total?: string) => ({
      querySelectorAll: vi.fn((selector: string) => selector === "th"
        ? textCells(headers).map((cell) => ({ ...cell, nextElementSibling: { textContent: total } }))
        : rows.map((row) => ({ querySelectorAll: () => textCells(row) }))),
    });
    const wrapper = table([...historyHeaders, "別の見出し"], [["", "FIXTURE0", "合成不要", "", "", "", "2026", "S", "合"]]);
    const history = table(historyHeaders, [["", "FIXTURE1", "合成成績科目", "", "", "合成教員", "2026", "S", "合"]]);
    const credits = table(creditHeaders, [
      ["", "合成区分", "基礎", "合成修得科目", "", "", "2", "2026", "秋", "A", "合"],
      ["", "合成区分", "基礎", "合成不合格科目", "", "", "3", "2026", "秋", "F", "否"],
    ]);
    const term = table(["年度", "学期", "ＧＰＡ", "計算日時"], [["2026", "秋", "3.20", ""]]);
    const cumulative = table(["ＧＰＡ", "計算日時"], [["3.50", ""]]);
    const total = table(["修得単位数"], [], "42 単位");
    const historyTables = vi.fn(() => [wrapper, history]);
    const creditTables = vi.fn(() => [credits, term, cumulative, total]);
    const input = { value: "fixture-flow", closest: () => form };
    const form = { querySelector: (selector: string) => selector.includes("_flowExecutionKey") ? input : null };
    const formDoc = { querySelector: () => input } as unknown as Document;
    const { constructed, parse } = stubKoanPages({
      form: formDoc,
      history: { querySelectorAll: (selector: string) => selector === "table" ? historyTables() : [] } as unknown as Document,
      credits: { querySelectorAll: (selector: string) => selector === "table" ? creditTables() : [] } as unknown as Document,
    });
    const responses = ["form", "history", "form", "credits"];
    const sendMessage = vi.fn(async ({ request }: { request: { url: string } }) => ({
      ok: true, tabId: 4, response: { ok: true, url: request.url, text: responses.shift() },
    }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });

    const result = await refreshGrades(undefined, 3);
    expect(result).toMatchObject({
      creditsTotal: 42,
      cumulativeGpa: "3.50",
      termGpas: [{ year: "2026", term: "秋", gpa: "3.20" }],
      history: [{ code: "FIXTURE1", course: "合成成績科目" }],
      courses: [{ course: "合成修得科目", credits: 2 }],
      groups: [{ name: "基礎", credits: 2, courses: [{ course: "合成修得科目" }] }],
    });
    expect(sendMessage.mock.calls.map(([{ request }]) => request.url)).toEqual([
      GRADE_HISTORY_URL, new URL(GRADE_HISTORY_URL).origin + "/campusweb/campussquare.do",
      CREDIT_STATUS_URL, new URL(CREDIT_STATUS_URL).origin + "/campusweb/campussquare.do",
    ]);
    expect(constructed).toHaveBeenCalledTimes(1);
    expect(parse).toHaveBeenCalledTimes(4);
    expect(historyTables).toHaveBeenCalledTimes(1);
    expect(creditTables).toHaveBeenCalledTimes(1);
    for (const item of [wrapper, history, credits, term, cumulative, total]) {
      expect(item.querySelectorAll.mock.calls.filter(([selector]) => selector === "th")).toHaveLength(1);
    }
  });
});

describe("notice resolve attempt retention", () => {
  it("removes expired dynamic keys but keeps active and static keys", () => {
    const values = stubLocalStorage();
    const prefix = "koan-plus-notice-resolve-attempt-v1:";
    values.set(`${prefix}old`, String(Date.now() - 11_000));
    values.set(`${prefix}fresh`, String(Date.now() - 1_000));
    values.set("koan-plus-notice-resolve-attempt-v1", String(Date.now()));

    expect(cleanupNoticeResolveAttempts()).toBe(1);
    expect(values.has(`${prefix}old`)).toBe(false);
    expect(values.has(`${prefix}fresh`)).toBe(true);
    expect(values.has("koan-plus-notice-resolve-attempt-v1")).toBe(true);
  });
});

describe("notice cache retention", () => {
  it("warns at the soft limit without deleting records", () => {
    const notices = Array.from(
      { length: NOTICE_CACHE_WARNING_THRESHOLD + 1 },
      (_, index) => notice(`soft-${index}`),
    );

    const result = retainNotices(notices);

    expect(result.notices).toHaveLength(NOTICE_CACHE_WARNING_THRESHOLD + 1);
    expect(result.dropped).toBe(0);
    expect(result.warnings[0]).toContain(`${NOTICE_CACHE_WARNING_THRESHOLD}件`);
  });

  it("drops old read non-live records before protected notices at the hard limit", () => {
    const oldRead = notice("old-read");
    const bulk = Array.from(
      { length: NOTICE_CACHE_MAX_ITEMS },
      (_, index) => notice(`bulk-${index}`),
    );
    const protectedNotices = [
      notice("unread", { unread: true }),
      notice("live", { live: true }),
      notice("important", { priority: "○" }),
    ];

    const result = retainNotices([oldRead, ...bulk, ...protectedNotices]);

    expect(result.notices).toHaveLength(NOTICE_CACHE_MAX_ITEMS);
    expect(result.dropped).toBe(4);
    expect(result.notices.map(noticeKey)).not.toContain(noticeKey(oldRead));
    for (const protectedNotice of protectedNotices) {
      expect(result.notices.map(noticeKey)).toContain(noticeKey(protectedNotice));
    }
    expect(result.warnings.join(" ")).toContain("整理しました");
  });

  it("applies the same bound through mergeNotices and reports warnings", () => {
    const warnings: string[] = [];
    const notices = Array.from(
      { length: NOTICE_CACHE_MAX_ITEMS + 1 },
      (_, index) => notice(`merge-${index}`),
    );

    const merged = mergeNotices(notices, warnings);

    expect(merged).toHaveLength(NOTICE_CACHE_MAX_ITEMS);
    expect(warnings.length).toBeGreaterThan(0);
  });
});


describe("immediate notice links", () => {
  it("prefers live individual links and uses only valid, unexpired local resolutions", () => {
    const values = stubLocalStorage();
    const cached = notice("cached", { href: "https://koan.osaka-u.ac.jp/campusweb/fixture?keijitype=1&genrecd=2&seqNo=3" });
    const live = { ...cached, live: true, href: cached.href + "&event=confirm" };
    const expired = notice("expired");
    const foreign = notice("foreign", { live: true, href: "https://example.org/" });
    const board = notice("board", { live: true, href: BOARD_URL });
    values.set("koan-plus-notice-url-cache-v1", JSON.stringify({
      [noticeKey(cached)]: { url: cached.href, expiresAt: Date.now() + 60_000 },
      [noticeKey(expired)]: { url: expired.href, expiresAt: Date.now() - 1 },
    }));
    expect(getKnownNoticeUrls([cached, expired, foreign, board])).toEqual(new Map([[noticeKey(cached), cached.href]]));
    expect(getKnownNoticeUrls([cached], [live])).toEqual(new Map([[noticeKey(cached), live.href]]));
  });
  it("opens a known live URL even while the bulletin crawler owns its lease", async () => {
    const values = stubLocalStorage();
    const target = notice("direct", { live: true });
    values.set("koan-plus-snapshot-lease-v1", JSON.stringify({ owner: "crawler", expiresAt: Date.now() + 60_000 }));
    values.set("koan-plus-notice-resolve-failure-v1", JSON.stringify({ retryAt: Date.now() + 60_000 }));
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    expect(getKnownNoticeUrl(target)).toBe(target.href);
    await expect(resolveNoticeUrl(target)).resolves.toBe(target.href);
    expect(fetch).not.toHaveBeenCalled();
    expect(values.has("koan-plus-notice-resolve-lease-v1")).toBe(false);
  });
  it("reuses resolved links but rejects foreign destinations and expired cache entries", () => {
    const values = stubLocalStorage();
    const target = notice("cached");
    values.set("koan-plus-notice-url-cache-v1", JSON.stringify({ [noticeKey(target)]: { url: target.href, expiresAt: Date.now() + 60_000 } }));
    expect(getKnownNoticeUrl(target)).toBe(target.href);
    values.set("koan-plus-notice-url-cache-v1", JSON.stringify({ [noticeKey(target)]: { url: target.href, expiresAt: Date.now() - 1 } }));
    expect(getKnownNoticeUrl(target)).toBeNull();
    expect(getKnownNoticeUrl({ ...target, live: true, href: "https://example.org/" })).toBeNull();
    expect(getKnownNoticeUrl({ ...target, live: true, href: "javascript:alert(1)" })).toBeNull();
  });
});
