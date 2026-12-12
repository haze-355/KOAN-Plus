import { MANUAL_REFRESH_TTL_MS } from "./sync";
import { groupCredits } from "./grades";

const BASE_URL = "https://koan.osaka-u.ac.jp/campusweb/";
export const PORTAL_URL = `${BASE_URL}campusportal.do?page=main`;
export const SCHEDULE_URL = `${BASE_URL}campussquare.do?_flowId=PTW0001200-flow`;
export const COURSE_REGISTRATION_URL = `${BASE_URL}campussquare.do?_flowId=RSW0001000-flow`;
export const CHANGES_URL = `${BASE_URL}campussquare.do?_flowId=KHW0001100-flow`;
export const SURVEYS_URL = `${BASE_URL}campussquare.do?_flowId=ENW4201000-flow`;
export const BOARD_URL = `${BASE_URL}campussquare.do?_flowId=KJW0001100-flow`;
export const GRADE_HISTORY_URL = `${BASE_URL}campussquare.do?_flowId=SIW0001200-flow`;
export const CREDIT_STATUS_URL = `${BASE_URL}campussquare.do?_flowId=SIW0001300-flow`;

export const SNAPSHOT_TTL_MS = 6 * 60 * 60 * 1000;
export const NOTICE_SNAPSHOT_VERSION = 2;
export const LIGHT_REFRESH_TTL_MS = 10 * 60 * 1000;
export const SCHEDULE_REFRESH_TTL_MS = 30 * 60 * 1000;
export const FUTURE_SCHEDULE_REFRESH_TTL_MS = 6 * 60 * 60 * 1000;
export const FUTURE_CHANGES_REFRESH_TTL_MS = 6 * 60 * 60 * 1000;
export const SURVEYS_REFRESH_TTL_MS = 30 * 60 * 1000;
export const COURSES_REFRESH_TTL_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15 * 1000;
const BOARD_REQUEST_GAP_MS = 750;
const MAX_BOARD_PAGES_PER_GENRE = 12;
const MAX_BOARD_TRAVERSE_PAGES_PER_GENRE = 100;
const SCHEDULE_RANGE_WEEKS = 8;
const MAX_SCHEDULE_MONTH_PAGES = 4;
const CHANGES_RANGE_WEEKS = 8;
const SNAPSHOT_MAX_DURATION_MS = 3 * 60 * 1000;
const NOTICE_RESOLVE_MAX_DURATION_MS = 60 * 1000;
const LIGHT_LEASE_KEY = "koan-plus-light-refresh-lease-v1";
const LIGHT_ATTEMPT_KEY = "koan-plus-light-refresh-attempt-v1";
const LIGHT_FAILURE_KEY = "koan-plus-light-refresh-failure-v1";
const SNAPSHOT_LEASE_KEY = "koan-plus-snapshot-lease-v1";
const SNAPSHOT_ATTEMPT_KEY = "koan-plus-snapshot-attempt-v1";
const SNAPSHOT_COMPLETED_KEY = "koan-plus-snapshot-completed-v2";
const SNAPSHOT_FAILURE_KEY = "koan-plus-snapshot-failure-v1";
const NOTICE_RESOLVE_LEASE_KEY = "koan-plus-notice-resolve-lease-v1";
const NOTICE_RESOLVE_ATTEMPT_KEY = "koan-plus-notice-resolve-attempt-v1";
const NOTICE_RESOLVE_FAILURE_KEY = "koan-plus-notice-resolve-failure-v1";
const NOTICE_URL_CACHE_KEY = "koan-plus-notice-url-cache-v1";
const GRADES_LEASE_KEY = "koan-plus-grades-lease-v1";
const GRADES_ATTEMPT_KEY = "koan-plus-grades-attempt-v1";
const NOTICE_URL_TTL_MS = 6 * 60 * 60 * 1000;
const NOTICE_URL_FAILURE_TTL_MS = 10 * 60 * 1000;
const NOTICE_URL_CACHE_MAX_ITEMS = 200;
const NOTICE_URL_CACHE_MAX_SIBLINGS = 175;
const NOTICE_RESOLVE_ATTEMPT_TTL_MS = 10 * 1000;
const KOAN_LOGIN_REQUIRED = "KOANにログインしてから更新してください。";

// Keep a large soft limit so ordinary users never lose old notices merely
// because a new semester started. The hard limit is still small enough to
// keep the JSON localStorage record comfortably below typical browser quotas.
export const NOTICE_CACHE_WARNING_THRESHOLD = 4_000;
export const NOTICE_CACHE_MAX_ITEMS = 5_000;

export const GENRES = [
  "授業",
  "個別連絡",
  "教務",
  "副専攻・副ﾌﾟﾛｸﾞﾗﾑ",
  "教職",
  "奨学支援",
  "ｷｬﾘｱ支援",
  "学生生活",
  "留学生向け",
  "海外留学",
  "その他",
];



export type ScheduleItem = {
  date?: string;
  period: string;
  title: string;
  room: string;
  kind?: "course" | "holiday" | "other";
};
export type CourseRegistration = {
  code: string;
  departmentCode: string;
  year: string;
  title: string;
  day: string;
  period: string;
  teacherAndRoom: string;
  syllabusUrl: string;
  isIntensive?: boolean;
};
export type ChangeItem = { type: string; date: string; period: string; course: string };
export type KoanSurvey = {
  title: string;
  courseName: string;
  slot: string;
  startAt: string | null;
  endAt: string | null;
  status: string;
  responseStatus: string;
  completed: boolean;
  kind: "course" | "general";
};
export type Notice = {
  title: string;
  href: string;
  genre: string;
  priority: string;
  unread: boolean;
  department: string;
  author: string;
  period: string;
  live: boolean;
  isNew?: boolean;
};
export type KoanData = {
  schedule: ScheduleItem[];
  courses: CourseRegistration[];
  changes: ChangeItem[];
  surveys: KoanSurvey[];
  notices: Notice[];
  lightUpdatedAt: string | null;
  snapshotUpdatedAt: string | null;
  scheduleUpdatedAt: string | null;
  futureScheduleUpdatedAt: string | null;
  coursesUpdatedAt: string | null;
  changesUpdatedAt: string | null;
  futureChangesUpdatedAt: string | null;
  surveysUpdatedAt: string | null;
  noticesUpdatedAt: string | null;
  snapshotVersion?: number;
  snapshotGenreSyncAt?: Record<string, string>;
  snapshotGenreVersions?: Record<string, number>;
  snapshotComplete?: boolean;
  warnings?: string[];
};
export type GradeHistoryItem = {
  code: string;
  course: string;
  teacher: string;
  year: string;
  grade: string;
  pass: string;
};
export type CreditCourse = {
  majorCategory: string;
  minorCategory: string;
  course: string;
  credits: number;
  year: string;
  term: string;
  grade: string;
  pass: string;
};
export type CreditGroup = {
  name: string;
  credits: number;
  courses: CreditCourse[];
};
export type TermGpa = {
  year: string;
  term: string;
  gpa: string;
};
export type GradeData = {
  creditsTotal: number | null;
  cumulativeGpa: string;
  termGpas: TermGpa[];
  groups: CreditGroup[];
  courses: CreditCourse[];
  history: GradeHistoryItem[];
  updatedAt: string;
};

const normalize = (value: unknown) => String(value || "").replace(/\s+/g, " ").trim();
const pause = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));
const htmlRequests = new Map<string, Promise<{ doc: Document; url: string }>>();
const noticeResolveRequests = new Map<string, Promise<string | null>>();
let htmlParser: DOMParser | undefined;
let htmlParserConstructor: typeof DOMParser | undefined;

function parseHtml(html: string) {
  if (!htmlParser || htmlParserConstructor !== DOMParser) {
    htmlParserConstructor = DOMParser;
    htmlParser = new DOMParser();
  }
  return htmlParser.parseFromString(html, "text/html");
}

function isValidKoanDate(year: number, month: number, day: number) {
  if (year < 1000 || year > 9999) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function parseDateKey(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(date.getDate() + days);
  return next;
}

function formatDateKey(date: Date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

function requireKoanUrl(url: string | URL) {
  const parsed = typeof url === "string" ? new URL(url) : url;
  if (parsed.protocol !== "https:" || parsed.origin !== "https://koan.osaka-u.ac.jp") {
    throw new Error("KOAN以外への通信は許可されていません。");
  }
}

async function fetchHtml(url: string, options?: RequestInit) {
  requireKoanUrl(url);
  const method = options?.method || "GET";
  const key = method === "GET" ? url : "";
  const existing = key ? htmlRequests.get(key) : undefined;
  if (existing) return existing;
  const request = (async () => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        credentials: "include",
        redirect: "follow",
        ...options,
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`KOANの取得に失敗しました (${response.status})。`);
      }
      requireKoanUrl(response.url);
      return {
        doc: parseHtml(await response.text()),
        url: response.url,
      };
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        throw new Error("KOANの応答が15秒以内に返りませんでした。");
      }
      throw error;
    } finally {
      window.clearTimeout(timeout);
    }
  })();
  if (key) htmlRequests.set(key, request);
  try {
    return await request;
  } finally {
    if (key && htmlRequests.get(key) === request) htmlRequests.delete(key);
  }
}

type StorageReadResult =
  | { ok: true; value: string | null }
  | { ok: false };

// These keys coordinate tabs and cache notice URL searches. They are not the
// source of truth for fetched data, so a blocked or full storage area should
// disable coordination rather than abort a network refresh.
function safeStorageGet(key: string): StorageReadResult {
  try {
    return { ok: true, value: localStorage.getItem(key) };
  } catch {
    return { ok: false };
  }
}

function safeStorageSet(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function safeStorageRemove(key: string) {
  try {
    localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

function safeStorageLength() {
  try {
    return localStorage.length;
  } catch {
    return 0;
  }
}

function safeStorageKey(index: number) {
  try {
    return localStorage.key(index);
  } catch {
    return null;
  }
}

function readTimestamp(key: string) {
  const result = safeStorageGet(key);
  const value = Number.parseInt(result.ok ? result.value || "" : "", 10);
  return Number.isFinite(value) ? value : 0;
}

type LeaseState = {
  expiresAt: number;
  owner: string | null;
};

function parseLease(raw: string | null): LeaseState | null {
  if (!raw) return null;

  // Releases before the owner-token migration wrote a bare expiry timestamp.
  // Continue to understand those records so an active old tab still blocks a
  // new refresh instead of being treated as immediately expired.
  const legacyExpiresAt = Number.parseInt(raw, 10);
  if (Number.isFinite(legacyExpiresAt)) {
    return { expiresAt: legacyExpiresAt, owner: null };
  }

  try {
    const parsed = JSON.parse(raw) as Partial<LeaseState>;
    const expiresAt = Number(parsed.expiresAt);
    if (!Number.isFinite(expiresAt)) return null;
    return {
      expiresAt,
      owner: typeof parsed.owner === "string" && parsed.owner ? parsed.owner : null,
    };
  } catch {
    return null;
  }
}

function readLease(key: string): LeaseState | null {
  const result = safeStorageGet(key);
  return result.ok ? parseLease(result.value) : null;
}

function leaseExpiresAt(key: string) {
  return readLease(key)?.expiresAt || 0;
}

function createLeaseOwner() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

type FailureState = {
  count: number;
  nextRetryAt: number;
};

export type SnapshotAvailability = {
  blockedUntil: number;
  reason: "completed" | "retry" | "backoff" | "syncing" | "resolving" | null;
};

function readFailureState(key: string): FailureState {
  try {
    const result = safeStorageGet(key);
    if (!result.ok) return { count: 0, nextRetryAt: 0 };
    const state = JSON.parse(result.value || "{}") as Partial<FailureState>;
    return {
      count: Number.isFinite(state.count) ? Number(state.count) : 0,
      nextRetryAt: Number.isFinite(state.nextRetryAt) ? Number(state.nextRetryAt) : 0,
    };
  } catch {
    return { count: 0, nextRetryAt: 0 };
  }
}

function requireRetryAvailable(key: string, label: string) {
  const retryAt = readFailureState(key).nextRetryAt;
  if (retryAt <= Date.now()) return;
  const seconds = Math.max(1, Math.ceil((retryAt - Date.now()) / 1000));
  throw new Error(`${label}は失敗後の待機中です。${seconds}秒後に再試行できます。`);
}

function recordFailure(key: string, maxDelay = 60 * 60 * 1000) {
  const previous = readFailureState(key);
  const count = previous.count + 1;
  const delay = Math.min(maxDelay, 60 * 1000 * (2 ** Math.min(count - 1, 6)));
  safeStorageSet(key, JSON.stringify({
    count,
    nextRetryAt: Date.now() + delay,
  }));
}

export function getLightRetryAt() {
  return Math.max(
    readTimestamp(LIGHT_ATTEMPT_KEY) + MANUAL_REFRESH_TTL_MS,
    readFailureState(LIGHT_FAILURE_KEY).nextRetryAt,
    leaseExpiresAt(LIGHT_LEASE_KEY),
  );
}

export function getGradesRetryAt() {
  return Math.max(readTimestamp(GRADES_ATTEMPT_KEY) + MANUAL_REFRESH_TTL_MS, leaseExpiresAt(GRADES_LEASE_KEY));
}

export function getSnapshotAvailability(): SnapshotAvailability {
  const now = Date.now();
  const snapshotLeaseUntil = leaseExpiresAt(SNAPSHOT_LEASE_KEY);
  if (snapshotLeaseUntil > now) {
    return { blockedUntil: snapshotLeaseUntil, reason: "syncing" };
  }
  const noticeResolveLeaseUntil = leaseExpiresAt(NOTICE_RESOLVE_LEASE_KEY);
  if (noticeResolveLeaseUntil > now) {
    return { blockedUntil: noticeResolveLeaseUntil, reason: "resolving" };
  }
  const candidates: Array<{
    blockedUntil: number;
    reason: SnapshotAvailability["reason"];
  }> = [
    {
      blockedUntil: readTimestamp(SNAPSHOT_COMPLETED_KEY) + SNAPSHOT_TTL_MS,
      reason: "completed",
    },
    {
      blockedUntil: readTimestamp(SNAPSHOT_ATTEMPT_KEY) + 10 * 60 * 1000,
      reason: "retry",
    },
    {
      blockedUntil: readFailureState(SNAPSHOT_FAILURE_KEY).nextRetryAt,
      reason: "backoff",
    },
  ];
  return candidates
    .filter((candidate) => candidate.blockedUntil > now)
    .sort((left, right) => right.blockedUntil - left.blockedUntil)[0] || {
      blockedUntil: 0,
      reason: null,
    };
}

function timestampValue(value: string | null | undefined) {
  const timestamp = value ? new Date(value).getTime() : 0;
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function isFresh(value: string | null | undefined, ttl: number) {
  const timestamp = timestampValue(value);
  const age = Date.now() - timestamp;
  return timestamp > 0 && age >= 0 && age < ttl;
}

function koanPartUpdatedAt(
  data: KoanData | null | undefined,
  key: keyof Pick<
    KoanData,
    | "scheduleUpdatedAt"
    | "futureScheduleUpdatedAt"
    | "coursesUpdatedAt"
    | "changesUpdatedAt"
    | "futureChangesUpdatedAt"
    | "surveysUpdatedAt"
    | "noticesUpdatedAt"
  >,
) {
  if (data && key in data) return data[key] || null;
  return data?.lightUpdatedAt || null;
}

function latestTimestamp(values: Array<string | null | undefined>) {
  const latest = Math.max(0, ...values.map(timestampValue));
  return latest ? new Date(latest).toISOString() : null;
}

export function isKoanCacheFresh(data: KoanData, refreshRecent = false) {
  const recentTtl = refreshRecent ? MANUAL_REFRESH_TTL_MS : LIGHT_REFRESH_TTL_MS;
  // Older cache records predate these independently refreshed datasets. Treat
  // them as stale instead of borrowing lightUpdatedAt and silently skipping the
  // first survey/future-change fetch after an upgrade.
  if (!("futureChangesUpdatedAt" in data) || !("surveysUpdatedAt" in data)) {
    return false;
  }
  return (
    isFresh(koanPartUpdatedAt(data, "changesUpdatedAt"), recentTtl) &&
    isFresh(koanPartUpdatedAt(data, "noticesUpdatedAt"), recentTtl) &&
    isFresh(koanPartUpdatedAt(data, "scheduleUpdatedAt"), SCHEDULE_REFRESH_TTL_MS) &&
    isFresh(koanPartUpdatedAt(data, "futureScheduleUpdatedAt"), FUTURE_SCHEDULE_REFRESH_TTL_MS) &&
    isFresh(koanPartUpdatedAt(data, "futureChangesUpdatedAt"), FUTURE_CHANGES_REFRESH_TTL_MS) &&
    isFresh(koanPartUpdatedAt(data, "surveysUpdatedAt"), SURVEYS_REFRESH_TTL_MS) &&
    isFresh(koanPartUpdatedAt(data, "coursesUpdatedAt"), COURSES_REFRESH_TTL_MS)
  );
}

/** @internal Exposed for storage-coordination tests. */
export function acquireLease(key: string, milliseconds: number, message: string) {
  const now = Date.now();
  const current = readLease(key);
  if (current && current.expiresAt > now) throw new Error(message);

  const owner = createLeaseOwner();
  if (!safeStorageSet(key, JSON.stringify({
    expiresAt: now + milliseconds,
    owner,
  } satisfies LeaseState))) {
    // Coordination state is best-effort. A blocked or full storage area must
    // not prevent the actual KOAN request from continuing.
    return () => undefined;
  }

  // localStorage writes are synchronous. Verifying the value after the write
  // gives a racing tab a deterministic loser in the common case where both
  // checked an expired lease at the same time.
  const verification = safeStorageGet(key);
  if (!verification.ok) return () => undefined;
  const verifiedLease = parseLease(verification.value);
  if (verifiedLease?.owner !== owner) {
    throw new Error(message);
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const latestResult = safeStorageGet(key);
    const latest = latestResult.ok ? parseLease(latestResult.value) : null;
    // An expired owner must never delete a newer execution's lease.
    if (latest?.owner === owner) safeStorageRemove(key);
  };
}

function requireCooldown(key: string, milliseconds: number, message: string) {
  if (Date.now() - readTimestamp(key) < milliseconds) throw new Error(message);
}

function requireNoActiveLease(key: string, message: string) {
  if (leaseExpiresAt(key) > Date.now()) throw new Error(message);
}

function requireTimeBudget(deadline: number, message: string) {
  if (Date.now() >= deadline) throw new Error(message);
}

type KoanTabResponse = {
  ok: boolean;
  status: number;
  text: string;
  url: string;
};

type KoanTabMessage = {
  ok: boolean;
  response?: KoanTabResponse;
  error?: string;
  tabId?: number;
};

async function withTimeout<T>(task: Promise<T>, milliseconds: number, message: string) {
  let timeoutId: number | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timeoutId = window.setTimeout(() => reject(new Error(message)), milliseconds);
      }),
    ]);
  } finally {
    if (timeoutId !== undefined) window.clearTimeout(timeoutId);
  }
}

async function fetchHtmlFromKoanTab(
  url: string,
  options?: RequestInit,
  tabId?: number,
) {
  requireKoanUrl(url);
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
    throw new Error("成績取得はChrome拡張機能から実行してください。");
  }
  const result = await withTimeout(
    chrome.runtime.sendMessage({
      type: "koan-fetch",
      request: { url, options },
      tabId,
    }) as Promise<KoanTabMessage>,
    32000,
    "成績取得から応答がありませんでした。保存済みデータを保持し、再試行します。",
  );
  if (!result.ok || !result.response) {
    throw new Error(result.error || "KOANタブから応答を取得できませんでした。");
  }
  if (!result.response.ok) {
    throw new Error(`KOANの取得に失敗しました (${result.response.status})。`);
  }
  requireKoanUrl(result.response.url);
  return {
    doc: parseHtml(result.response.text),
    url: result.response.url,
    tabId: result.tabId,
  };
}

function indexTables(doc: Document) {
  let creditsTotalHeading: Element | undefined;
  const tables = Array.from(doc.querySelectorAll("table"), (table) => {
    const cells = table.querySelectorAll("th");
    const headers = new Set<string>();
    for (const cell of cells) {
      const header = normalize(cell.textContent);
      if (header === "修得単位数") creditsTotalHeading ??= cell;
      headers.add(header);
    }
    return { table, headers, headerCount: cells.length };
  });
  return { tables, creditsTotalHeading };
}

function findTable(tables: ReturnType<typeof indexTables>["tables"], headers: string[]) {
  let best: (typeof tables)[number] | undefined;
  for (const candidate of tables) {
    if ((!best || candidate.headerCount < best.headerCount) &&
        headers.every((header) => candidate.headers.has(header))) best = candidate;
  }
  return best?.table;
}

function directRows(table: Element | undefined) {
  if (!table) return [];
  return [...table.querySelectorAll(":scope > tbody > tr")];
}

function cells(row: Element) {
  return [...row.querySelectorAll(":scope > td")].map((cell) =>
    normalize(cell.textContent),
  );
}

function parseNumber(value: string) {
  const number = Number.parseFloat(value.replace(/[^\d.-]/g, ""));
  return Number.isFinite(number) ? number : 0;
}

function requireLogin(doc: Document) {
  if (!doc.getElementById("portal-body")) throw new Error(KOAN_LOGIN_REQUIRED);
}

function hasPortalBodyMarkup(html: string) {
  // Skip comments, raw text elements and quoted attributes. Let the DOM parser
  // decide when the marker is in an unusual or ambiguous HTML context.
  const tags = /<!--[\s\S]*?(?:-->|$)|<!doctype\b[^>]*>|<(script|style|title|textarea)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>[\s\S]*?<\/\1\s*>|<(\/?[a-z][\w:-]*)((?:[^"'<>]|"[^"]*"|'[^']*')*)>|</gi;
  for (const [token, , tag, attributes] of html.matchAll(tags)) {
    if (token === "<" || /^(?:script|style|title|textarea|template|noscript|iframe|noembed|noframes|xmp|plaintext|select|frameset|svg|math)\b/i.test(tag || "")) return false;
    if (!tag || !/^(?:body|div|main|section)$/i.test(tag)) continue;
    const names = /\s+([^\s=\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    for (const [, name, double, single, bare] of attributes.matchAll(names)) {
      if (name.toLowerCase() !== "id") continue;
      if ((double ?? single ?? bare) === "portal-body") return true;
      break;
    }
  }
  return false;
}

function requireElement(doc: Document, selector: string, label: string) {
  if (!doc.querySelector(selector)) {
    throw new Error(`${label}の画面構造を確認できませんでした。以前のデータを保持します。`);
  }
}

function parseSchedule(doc: Document): ScheduleItem[] {
  const list = doc.querySelector(".mysch-portlet-list");
  if (!list) return [];
  return [...list.querySelectorAll("li")]
    .map((item) => normalize(item.textContent))
    .filter(Boolean)
    .map((text) => {
      const match = text.match(/^(\d+)限:\s*(.+?)(?:\s*@\s*(.+))?$/);
      return match
        ? {
          period: `${match[1]}限`,
          title: match[2],
          room: match[3] || "",
          kind: "course" as const,
        }
        : {
          period: "",
          title: text,
          room: "",
          kind: text.startsWith("[休日]") ? "holiday" as const : "other" as const,
        };
    });
}

function calendarDate(cell: Element) {
  const onclick = cell.querySelector(".cal-head-img a")?.getAttribute("onclick") || "";
  const match = onclick.match(/addSchedule\((\d{4})(\d{2})(\d{2})\)/);
  return match && isValidKoanDate(Number(match[1]), Number(match[2]), Number(match[3]))
    ? `${match[1]}-${match[2]}-${match[3]}` : "";
}

function parseWeeklySchedule(doc: Document): ScheduleItem[] {
  const calendar = doc.getElementById("schedule-calender");
  if (!calendar) return [];
  return [...calendar.querySelectorAll(":scope > tbody > tr > td")]
    .flatMap((cell) => {
      const date = calendarDate(cell);
      if (!date) return [];
      return [...cell.querySelectorAll(".cal-content .kaiko")]
        .map((item) => normalize(item.textContent))
        .filter(Boolean)
        .map((text) => {
          const match = text.match(/^(\d+)限:\s*(.+?)(?:\s*@\s*(.+))?$/);
          return match
            ? {
              date,
              period: `${match[1]}限`,
              title: match[2],
              room: match[3] || "",
              kind: "course" as const,
            }
            : {
              date,
              period: "",
              title: text,
              room: "",
              kind: text.startsWith("[休日]") ? "holiday" as const : "other" as const,
            };
        });
    });
}

function maxCalendarDate(doc: Document) {
  const dates = [...doc.querySelectorAll("#schedule-calender > tbody > tr > td")]
    .map(calendarDate)
    .filter(Boolean)
    .map((date) => parseDateKey(date).getTime());
  return dates.length ? Math.max(...dates) : 0;
}

async function submitScheduleEvent(doc: Document, eventId: string) {
  const form = doc.querySelector<HTMLFormElement>("#ScheduleListForm");
  const executionKey = form
    ?.querySelector<HTMLInputElement>('input[name="_flowExecutionKey"]')
    ?.value;
  if (!form || !executionKey) {
    throw new Error("スケジュール管理画面を開始できませんでした。");
  }
  const params = new URLSearchParams({
    _flowExecutionKey: executionKey,
    _eventId: eventId,
  });
  return fetchHtml(new URL(form.getAttribute("action") || "campussquare.do", SCHEDULE_URL).href, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
    },
    body: params.toString(),
  });
}

async function fetchScheduleRange(includeFuture: boolean) {
  const pages: Document[] = [];
  let page = await fetchHtml(SCHEDULE_URL);
  const horizon = addDays(new Date(), SCHEDULE_RANGE_WEEKS * 7).getTime();
  for (let index = 0; index < MAX_SCHEDULE_MONTH_PAGES; index += 1) {
    requireElement(page.doc, "#schedule-calender", "時間割");
    pages.push(page.doc);
    if (!includeFuture || maxCalendarDate(page.doc) >= horizon ||
        index === MAX_SCHEDULE_MONTH_PAGES - 1) break;
    page = await submitScheduleEvent(page.doc, "setNextMonth");
  }
  if (includeFuture && maxCalendarDate(pages[pages.length - 1]) < horizon) {
    throw new Error("時間割を8週間先まで取得できませんでした。以前のデータを保持します。");
  }
  return pages;
}

function calendarRange(doc: Document) {
  const dates = [...doc.querySelectorAll("#schedule-calender > tbody > tr > td")]
    .map(calendarDate)
    .filter(Boolean)
    .sort();
  return dates.length ? { start: dates[0], end: dates[dates.length - 1] } : null;
}

function mergeCurrentSchedule(
  currentPages: Document[],
  previousSchedule: ScheduleItem[],
  includeFuture: boolean,
) {
  const fetched = mergeSchedule(currentPages.flatMap(parseWeeklySchedule));
  if (includeFuture || !currentPages.length) return fetched;
  const range = calendarRange(currentPages[0]);
  if (!range) return fetched.length ? fetched : previousSchedule;
  const horizon = addDays(new Date(), SCHEDULE_RANGE_WEEKS * 7).getTime();
  return mergeSchedule([
    ...fetched,
    ...previousSchedule.filter((item) =>
      !item.date || item.date < range.start || item.date > range.end),
  ]).filter((item) =>
    !item.date || new Date(item.date).getTime() <= horizon,
  );
}

function mergeSchedule(items: ScheduleItem[]) {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = [item.date, item.period, item.title, item.room].join("\t");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function parseSyllabusCall(value: string) {
  const match = value.match(/syllabusRefer\('([^']+)'\s*,\s*'([^']+)'\s*,\s*'([^']+)'\)/);
  return match
    ? { year: match[1], departmentCode: match[2], code: match[3] }
    : null;
}

function parseCourseRegistrations(doc: Document): CourseRegistration[] {
  const table = doc.querySelector("table.rishu-koma");
  const intensiveTable = doc.querySelector("table.rishu-etc");
  if (!table && !intensiveTable) {
    throw new Error("履修授業の表を確認できませんでした。以前のデータを保持します。");
  }
  const weekdays = ["月", "火", "水", "木", "金", "土"];
  const courses: CourseRegistration[] = [];
  if (table) {
    for (const row of [...table.querySelectorAll(":scope > tbody > tr")].slice(1)) {
      const rowCells = [...row.children].filter((cell) => cell.tagName === "TD");
      const period = normalize(rowCells[0]?.textContent);
      rowCells.slice(1).forEach((cell, index) => {
        const rows = [...cell.querySelectorAll(":scope table tr")]
          .map((innerRow) => normalize(innerRow.textContent))
          .filter(Boolean);
        if (!rows.length || rows[0] === "未登録") return;
        const onclick = [...cell.querySelectorAll("a")]
          .map((link) => link.getAttribute("onclick") || "")
          .find((value) => value.includes("syllabusRefer")) || "";
        const syllabus = parseSyllabusCall(onclick);
        const code = syllabus?.code || rows[0];
        courses.push({
          code,
          departmentCode: syllabus?.departmentCode || "",
          year: syllabus?.year || "",
          title: rows[1] || "",
          day: weekdays[index] || "",
          period,
          teacherAndRoom: rows[2] || "",
          syllabusUrl: syllabus
            ? `${BASE_URL}campussquare.do?_flowId=SYW0001000-flow&_eventId=syllabus&nendo=${syllabus.year}&jikanwarishozokucd=${syllabus.departmentCode}&jikanwaricd=${syllabus.code}`
            : "",
        });
      });
    }
  }

  for (const row of intensiveTable?.querySelectorAll(":scope > tbody > tr") || []) {
    const cells = [...row.children].filter((cell) => cell.tagName === "TD");
    if (cells.length < 7) continue;
    const rawCode = normalize(cells[2]?.textContent);
    const title = normalize(cells[4]?.textContent);
    if (!rawCode || rawCode === "時間割コード" || !title) continue;
    const onclick = [...row.querySelectorAll("a")]
      .map((link) => link.getAttribute("onclick") || "")
      .find((value) => value.includes("syllabusRefer")) || "";
    const syllabus = parseSyllabusCall(onclick);
    const teacher = normalize(cells[5]?.textContent);
    const room = normalize(cells[6]?.textContent);
    courses.push({
      code: syllabus?.code || rawCode,
      departmentCode: syllabus?.departmentCode || "",
      year: syllabus?.year || "",
      title,
      day: normalize(cells[0]?.textContent).replace(/曜日$/, ""),
      period: normalize(cells[1]?.textContent),
      teacherAndRoom: [teacher, room].filter(Boolean).join(" / "),
      syllabusUrl: syllabus
        ? `${BASE_URL}campussquare.do?_flowId=SYW0001000-flow&_eventId=syllabus&nendo=${syllabus.year}&jikanwarishozokucd=${syllabus.departmentCode}&jikanwaricd=${syllabus.code}`
        : "",
      isIntensive: true,
    });
  }
  return courses;
}

function courseSlotTokens(course: CourseRegistration) {
  const encodedSlots = [...course.period.matchAll(/([月火水木金土日])\s*(\d+)/g)]
    .map((match) => `${match[1]}${match[2]}`);
  if (encodedSlots.length) return encodedSlots;

  const period = periodNumber(course.period);
  if (!period) return [];
  return course.day
    .split(",")
    .map((day) => day.trim())
    .filter(Boolean)
    .map((day) => `${day}${period}`);
}

export function mergeCourses(items: CourseRegistration[]) {
  const grouped = new Map<string, CourseRegistration>();
  for (const item of items) {
    const current = grouped.get(item.code);
    if (!current) {
      grouped.set(item.code, item);
      continue;
    }
    const slots = new Set([
      ...courseSlotTokens(current),
      ...courseSlotTokens(item),
    ]);
    const days = [
      ...current.day.split(","),
      ...item.day.split(","),
    ].map((day) => day.trim()).filter(Boolean);
    grouped.set(item.code, {
      ...current,
      day: [...new Set(days)].join(","),
      period: slots.size ? [...slots].join(",") : current.period || item.period,
      isIntensive: Boolean(current.isIntensive && item.isIntensive),
    });
  }
  return [...grouped.values()].sort((left, right) =>
    left.code.localeCompare(right.code),
  );
}

function periodNumber(value: string) {
  return value.match(/\d+/)?.[0] || "";
}

function parseCellCourse(cell: Element) {
  const text = normalize(cell.textContent);
  const details = [...cell.querySelectorAll("td")]
    .map((item) => normalize(item.textContent))
    .filter(Boolean);
  const detail = details[details.length - 1];
  return detail || text;
}

function changeNavigation(doc: Document, responseUrl: string) {
  let nextWeek: HTMLAnchorElement | undefined;
  let previousWeek: HTMLAnchorElement | undefined;
  for (const link of doc.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const label = normalize(link.textContent);
    if (label === "週>>") nextWeek ??= link;
    if (label === "<<週") previousWeek ??= link;
    if (nextWeek && previousWeek) break;
  }
  const nextUrl = nextWeek && new URL(nextWeek.getAttribute("href") || "", responseUrl);
  const referenceUrl = nextUrl ?? (previousWeek && new URL(previousWeek.getAttribute("href") || "", responseUrl));
  const match = referenceUrl?.searchParams.get("day")?.match(/^(\d{4})(\d{2})(\d{2})$/);
  const year = Number(match?.[1]);
  const month = Number(match?.[2]);
  const day = Number(match?.[3]);
  const weekStart = isValidKoanDate(year, month, day)
    ? addDays(new Date(year, month - 1, day), nextWeek ? -7 : 7)
    : null;
  return { nextUrl, weekStart };
}

function nearestDateForMonthDay(month: number, day: number, anchorDate: Date) {
  const anchorYear = anchorDate.getFullYear();
  const anchorTime = anchorDate.getTime();
  let nearest: Date | undefined;
  let shortestDistance = Infinity;
  for (let year = anchorYear - 1; year <= anchorYear + 1; year += 1) {
    if (!isValidKoanDate(year, month, day)) continue;
    const candidate = new Date(year, month - 1, day);
    const distance = Math.abs(candidate.getTime() - anchorTime);
    if (distance >= shortestDistance) continue;
    shortestDistance = distance;
    nearest = candidate;
  }
  return nearest ? formatDateKey(nearest) : "";
}

export function parseChangeHeaderDate(value: string, anchorDate = new Date()) {
  const text = normalize(value);
  const fullDate = text.match(
    /(?:^|[^\d])(\d{4})\s*(?:年|[./-])\s*(\d{1,2})\s*(?:月|[./-])\s*(\d{1,2})/,
  );
  if (fullDate) {
    const [, year, month, day] = fullDate;
    return isValidKoanDate(Number(year), Number(month), Number(day))
      ? `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}` : "";
  }

  const monthDay = text.match(/(?:^|[^\d])(\d{1,2})\s*(?:\/|月)\s*(\d{1,2})\s*日?/);
  if (!monthDay) return text;
  return nearestDateForMonthDay(
    Number(monthDay[1]),
    Number(monthDay[2]),
    anchorDate,
  );
}

const changeTypeByClass = {
  "kyuko-kyoshitsu": "教室変更",
  "kyuko-kyuko": "休講",
  "kyuko-hoko": "補講",
  "kyuko-jishu": "試験",
};
const changeTypes = Object.entries(changeTypeByClass);

function parseChanges(
  doc: Document,
  navigationWeekStart: Date | null,
) {
  const timetable = doc.querySelector("table.kyuko-kyukohoko");
  if (!timetable) {
    throw new Error("休講・補講の画面構造を確認できませんでした。以前のデータを保持します。");
  }
  const fallbackAnchor = navigationWeekStart ?? new Date();
  let headerWeekStart: Date | undefined;
  const dates = [...timetable.querySelectorAll("tr:first-child th")]
    .map((item) => normalize(item.textContent))
    .filter(Boolean)
    .map((label) => {
      const date = parseChangeHeaderDate(label, headerWeekStart ?? fallbackAnchor);
      if (!headerWeekStart && /^\d{4}-\d{2}-\d{2}$/.test(date)) headerWeekStart = parseDateKey(date);
      return date;
    });
  const changes: ChangeItem[] = [];
  const rows = [...timetable.querySelectorAll(":scope > tbody > tr")].slice(1, -1);
  for (const row of rows) {
    const period = normalize(row.querySelector("th")?.textContent);
    const cells = [...row.querySelectorAll(":scope > td")];
    cells.forEach((cell, index) => {
      const type = changeTypes.find(([className]) => cell.classList.contains(className))?.[1];
      if (!type) return;
      changes.push({
        date: dates[index] || "",
        period,
        type,
        course: parseCellCourse(cell),
      });
    });
  }
  const weekStart = headerWeekStart ?? navigationWeekStart;
  if (changes.length) return { changes, weekStart };
  const summary = changeTypes
    .map(([className, type]) => ({
      type,
      count: Math.max(0, doc.querySelectorAll(`.${className}`).length - 1),
    }))
    .filter((item) => item.count)
    .map((item) => ({
      type: item.type,
      date: "今週",
      period: "",
      course: `${item.count}件あります。詳細はKOANで確認してください。`,
    }));
  return { changes: summary, weekStart };
}

function mergeChanges(items: ChangeItem[]) {
  const merged = new Map<string, ChangeItem>();
  for (const item of items) {
    merged.set([item.date, item.period, item.type, item.course].join("\t"), item);
  }
  return [...merged.values()].sort((left, right) =>
    left.date.localeCompare(right.date) ||
    comparePeriods(left.period, right.period) ||
    left.course.localeCompare(right.course, "ja"),
  );
}

function comparePeriods(left: string, right: string) {
  const leftMatch = left.match(/\d+/);
  const rightMatch = right.match(/\d+/);
  if (leftMatch && rightMatch) {
    const difference = Number(leftMatch[0]) - Number(rightMatch[0]);
    if (difference) return difference;
  } else if (leftMatch) {
    return -1;
  } else if (rightMatch) {
    return 1;
  }
  return left.localeCompare(right, "ja");
}

function mergeCurrentChanges(
  current: ChangeItem[],
  previous: ChangeItem[],
  weekStart: Date | null,
) {
  if (!weekStart) return current.length ? current : previous;
  const rangeStart = formatDateKey(weekStart);
  const rangeEnd = formatDateKey(addDays(weekStart, 6));
  return mergeChanges([
    ...previous.filter((item) =>
      !/^\d{4}-\d{2}-\d{2}$/.test(item.date) ||
      item.date < rangeStart ||
      item.date > rangeEnd,
    ),
    ...current,
  ]);
}

async function fetchChangesRange(includeFuture: boolean) {
  const changes: ChangeItem[] = [];
  let currentWeekStart: Date | null = null;
  let page = await fetchHtml(CHANGES_URL);
  for (
    let index = 0;
    index < (includeFuture ? CHANGES_RANGE_WEEKS : 1);
    index += 1
  ) {
    const navigation = changeNavigation(page.doc, page.url);
    const parsed = parseChanges(page.doc, navigation.weekStart);
    changes.push(...parsed.changes);
    if (index === 0) currentWeekStart = parsed.weekStart;
    if (!includeFuture || index === CHANGES_RANGE_WEEKS - 1) break;
    if (!navigation.nextUrl) {
      throw new Error("休講・補講を8週間先まで取得できませんでした。以前のデータを保持します。");
    }
    page = await fetchHtml(navigation.nextUrl.href);
  }
  return {
    changes: mergeChanges(changes),
    currentWeekStart,
  };
}

function koanDateTime(match: RegExpMatchArray | undefined) {
  if (!match) return null;
  const [, year, month, day, hour = "0", minute = "0"] = match;
  if (!isValidKoanDate(Number(year), Number(month), Number(day))) return null;
  return new Date(Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour) - 9,
    Number(minute),
  )).toISOString();
}

export function parseKoanSurveyPeriod(value: string) {
  const matches = [
    ...value.matchAll(
      /(\d{4})年(\d{1,2})月(\d{1,2})日(?:(\d{1,2})時(?:(\d{1,2})分)?)?/g,
    ),
  ];
  return {
    startAt: koanDateTime(matches[0]),
    endAt: koanDateTime(matches[1]),
  };
}

function koanCellText(cell: Element) {
  const text = normalize(cell.textContent);
  if (text) return text;
  const control = cell.querySelector<HTMLInputElement | HTMLButtonElement>(
    "input[value], button[value]",
  );
  return normalize(control?.value);
}

function parseSurveys(doc: Document): KoanSurvey[] {
  const surveys: KoanSurvey[] = [];
  let foundTable = false;
  for (const table of doc.querySelectorAll("table")) {
    const rows = [
      ...table.querySelectorAll(
        ":scope > thead > tr, :scope > tbody > tr",
      ),
    ];
    let headerCells: NodeListOf<Element> | undefined;
    const headerIndex = rows.findIndex((row) => {
      headerCells = row.querySelectorAll(":scope > th");
      return headerCells.length > 0;
    });
    if (headerIndex < 0) continue;
    const headers = Array.from(headerCells ?? [], (cell) => normalize(cell.textContent));
    const titleIndex = headers.indexOf("タイトル");
    const periodIndex = headers.indexOf("実施期間");
    const statusIndex = headers.indexOf("状態");
    const responseIndex = headers.findIndex((header) =>
      header.replace(/\s/g, "") === "入力状況"
    );
    if (
      titleIndex < 0 ||
      periodIndex < 0 ||
      statusIndex < 0 ||
      responseIndex < 0
    ) {
      continue;
    }
    foundTable = true;
    const courseIndex = headers.indexOf("開講科目名");
    const slotIndex = headers.indexOf("曜日・時限");
    for (const row of rows.slice(headerIndex + 1)) {
      const values = [
        ...row.querySelectorAll(":scope > td"),
      ].map(koanCellText);
      const title = values[titleIndex] || "";
      if (!title || /回答対象アンケートはありません/.test(title)) continue;
      const responseStatus = values[responseIndex] || "";
      const period = parseKoanSurveyPeriod(values[periodIndex] || "");
      surveys.push({
        title,
        courseName: courseIndex >= 0 ? values[courseIndex] || "" : "",
        slot: slotIndex >= 0 ? values[slotIndex] || "" : "",
        ...period,
        status: values[statusIndex] || "",
        responseStatus,
        completed: /済|回答済/.test(responseStatus),
        kind: courseIndex >= 0 ? "course" : "general",
      });
    }
  }
  if (!foundTable) {
    throw new Error("アンケートの画面構造を確認できませんでした。以前のデータを保持します。");
  }
  return surveys.sort((left, right) =>
    Number(left.completed) - Number(right.completed) ||
    (left.endAt || "9999").localeCompare(right.endAt || "9999") ||
    left.title.localeCompare(right.title, "ja"),
  );
}

function compactBoardText(value: unknown) {
  return normalize(value).replace(/\s/g, "");
}

function boardHeaderTokens(unread: boolean) {
  return unread
    ? ["表題", "重要度", "所属", "氏名", "掲示期間"]
    : ["ジャンル", "表題", "重要度", "掲示期間"];
}

function findBoardTable(doc: Document, unread: boolean) {
  const required = boardHeaderTokens(unread);
  for (const table of doc.querySelectorAll("table")) {
    const rows = table.querySelectorAll("tr");
    for (const [index, row] of rows.entries()) {
      // KOAN has also used one concatenated header cell. Keep the positional
      // fallbacks for columns without a standalone label.
      const text = compactBoardText(row.textContent);
      if (!required.every((token) => text.includes(token))) continue;
      const columns = new Map<string, number>();
      row.querySelectorAll(":scope > th, :scope > td").forEach((cell, column) => {
        const label = compactBoardText(cell.textContent);
        if (!columns.has(label)) columns.set(label, column);
      });
      return { rows, headerIndex: index, columns };
    }
  }
}

export function parseNotices(doc: Document, responseUrl: string, unread = false): Notice[] {
  return parseBoardNotices(findBoardTable(doc, unread), responseUrl, unread);
}

function parseBoardNotices(
  table: ReturnType<typeof findBoardTable>,
  responseUrl: string,
  unread: boolean,
): Notice[] {
  if (!table) return [];
  const { rows, headerIndex, columns } = table;
  const titleIndex = columns.get("表題") ?? (unread ? 0 : 1);
  const genreIndex = columns.get("ジャンル") ?? (unread ? 3 : 0);
  const priorityIndex = columns.get("重要度") ?? (unread ? 1 : 2);
  const departmentIndex = columns.get("所属") ?? 4;
  const authorIndex = columns.get("氏名") ?? 5;
  const periodIndex = columns.get("掲示期間") ?? (unread ? 6 : 4);
  const notices: Notice[] = [];
  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const cells = rows[index].querySelectorAll("td");
    const link = cells[titleIndex]?.querySelector("a");
    if (!link) continue;
    const rawHref = link.getAttribute("href") || "";
    const trimmedHref = rawHref.trim();
    if (!trimmedHref || trimmedHref.startsWith("#")) continue;
    let href: string;
    try {
      const resolved = new URL(rawHref, responseUrl);
      requireKoanUrl(resolved);
      href = resolved.href;
    } catch {
      continue;
    }
    notices.push({
      title: normalize(link.textContent),
      href,
      genre: normalize(cells[genreIndex]?.textContent) || "掲示",
      priority: normalize(cells[priorityIndex]?.textContent),
      unread,
      department: unread ? normalize(cells[departmentIndex]?.textContent) : "",
      author: unread ? normalize(cells[authorIndex]?.textContent) : "",
      period: normalize(cells[periodIndex]?.textContent),
      live: true,
    });
  }
  return notices;
}

function boardLinks(doc: Document) {
  const links = new Map<string, HTMLAnchorElement>();
  for (const link of doc.querySelectorAll<HTMLAnchorElement>("a")) {
    const label = normalize(link.textContent);
    if (!links.has(label)) links.set(label, link);
  }
  return links;
}

function requireBoardRoot(doc: Document) {
  const links = boardLinks(doc);
  const table = findBoardTable(doc, true);
  const genreCount = GENRES.filter((genre) => links.has(genre)).length;
  if (!table && genreCount < Math.ceil(GENRES.length / 2)) {
    throw new Error("掲示板の画面構造を確認できませんでした。以前のデータを保持します。");
  }
  return { links, table };
}

function isEmptyNoticePage(doc: Document) {
  const text = normalize(doc.body?.textContent);
  return /(?:該当|掲示|検索結果).*(?:ありません|0件)/.test(text);
}

function boardNavigationUrl(link: HTMLAnchorElement, responseUrl: string) {
  const url = new URL(link.getAttribute("href") || "", responseUrl);
  const params = url.searchParams;
  if (params.getAll("seqNo").some(Boolean) ||
      [...params.getAll("_eventId"), ...params.getAll("event")]
        .some((event) => /^(?:displayMidoku|detail)$/i.test(event))) {
    throw new Error("掲示一覧の移動リンクを確認できませんでした。");
  }
  return url.href;
}

export function noticeKey(notice: Notice) {
  // This grammar makes literal lookup equivalent to URLSearchParams.get().
  // Encoded, unusual or incomplete URLs use the original WHATWG URL path.
  const simple = /^https:\/\/koan\.osaka-u\.ac\.jp\/[\w./-]+\?([\w.~-]+=[\w.~-]*(?:&[\w.~-]+=[\w.~-]*)*)$/.exec(notice.href);
  if (simple) {
    const query = simple[1];
    const type = /(?:^|&)keijitype=([^&]*)/.exec(query)?.[1];
    const genre = /(?:^|&)genrecd=([^&]*)/.exec(query)?.[1];
    const seq = /(?:^|&)seqNo=([^&]*)/.exec(query)?.[1];
    if (type && genre && seq) return `${type}:${genre}:${seq}`;
  }
  const url = new URL(notice.href);
  const parts = [
    url.searchParams.get("keijitype"),
    url.searchParams.get("genrecd"),
    url.searchParams.get("seqNo"),
  ];
  return parts.every(Boolean)
    ? parts.join(":")
    : `${url.pathname}${url.search}`;
}

function isImportantNotice(notice: Notice) {
  return notice.priority === "○" ||
    /重要|要確認|締切|期限|停止|休講|変更|試験/.test(notice.title);
}

export type NoticeRetentionResult = {
  notices: Notice[];
  warnings: string[];
  dropped: number;
};

function noticeRetentionPriority(notice: Notice) {
  return (
    (notice.unread ? 1_000 : 0) +
    (notice.live ? 500 : 0) +
    (notice.isNew ? 300 : 0) +
    (isImportantNotice(notice) ? 200 : 0)
  );
}

/**
 * Keep the notice record bounded without making a normal semester rollover
 * destructive. The soft limit only emits a warning; pruning starts at the
 * hard limit and removes the oldest low-attention, read, non-live records
 * first. Protected records win ties, while array order is used as the
 * conservative recency signal because the existing schema has no fetchedAt.
 */
export function retainNotices(notices: Notice[]): NoticeRetentionResult {
  if (notices.length <= NOTICE_CACHE_WARNING_THRESHOLD) {
    return { notices, warnings: [], dropped: 0 };
  }

  const warnings = noticeRetentionWarnings(notices.length);
  if (notices.length <= NOTICE_CACHE_MAX_ITEMS) {
    return { notices, warnings, dropped: 0 };
  }

  const ranked = notices
    .map((notice, index) => ({ notice, index, priority: noticeRetentionPriority(notice) }))
    .sort((left, right) =>
      right.priority - left.priority || right.index - left.index,
    );
  const kept = ranked
    .slice(0, NOTICE_CACHE_MAX_ITEMS)
    .sort((left, right) => left.index - right.index)
    .map(({ notice }) => notice);
  const dropped = notices.length - kept.length;
  return { notices: kept, warnings, dropped };
}

function noticeRetentionWarnings(count: number) {
  const warnings: string[] = [];
  if (count > NOTICE_CACHE_WARNING_THRESHOLD) {
    warnings.push(`掲示キャッシュが${NOTICE_CACHE_WARNING_THRESHOLD}件を超えています（現在${count}件）。`);
  }
  if (count > NOTICE_CACHE_MAX_ITEMS) {
    warnings.push(
      `掲示キャッシュが上限${NOTICE_CACHE_MAX_ITEMS}件に達したため、古い既読掲示を${count - NOTICE_CACHE_MAX_ITEMS}件整理しました。`,
    );
  }
  return warnings;
}

function mergeNotice(index: Map<string, Notice>, key: string, notice: Notice) {
  const previous = index.get(key);
  index.set(key, {
    ...previous,
    ...notice,
    unread: Boolean(previous?.unread || notice.unread),
    department: notice.department || previous?.department || "",
    author: notice.author || previous?.author || "",
    live: Boolean(previous?.live || notice.live),
  });
}

export function mergeNotices(notices: Notice[], warningSink?: string[]) {
  const merged = new Map<string, Notice>();
  for (const notice of notices) mergeNotice(merged, noticeKey(notice), notice);
  const retained = retainNotices([...merged.values()]);
  warningSink?.push(...retained.warnings);
  return retained.notices;
}

function mergeLightNotices(
  previous: Notice[],
  unread: Notice[] | null,
  warningSink?: string[],
  preserveLiveLinks = false,
) {
  const index = new Map<string, Notice>();
  for (const notice of previous) {
    mergeNotice(index, noticeKey(notice), unread
      ? { ...notice, isNew: false, live: preserveLiveLinks && notice.live, unread: false }
      : notice);
  }
  for (const notice of unread ?? []) {
    const key = noticeKey(notice);
    mergeNotice(index, key, { ...notice, isNew: index.get(key)?.isNew ?? true });
  }
  const retained = retainNotices([...index.values()]);
  warningSink?.push(...retained.warnings);
  return retained.notices;
}

export function attentionScore(notice: Notice) {
  return (
    (notice.unread ? 100 : 0) +
    (notice.isNew ? 45 : 0) +
    (notice.priority === "○" ? 25 : 0) +
    (/重要|要確認|締切|期限|停止|休講|変更|試験/.test(notice.title) ? 20 : 0) +
    (notice.genre === "個別連絡" ? 15 : 0)
  );
}

export async function refreshLight(
  previous: KoanData,
  options?: {
    force?: boolean;
    refreshRecent?: boolean;
    portalHtml?: string;
    portalUrl?: string;
    onProgress?: (value: string) => void;
  },
) {
  const force = Boolean(options?.force);
  if (!force) requireRetryAvailable(LIGHT_FAILURE_KEY, "KOAN通常更新");
  if (!force) {
    requireCooldown(LIGHT_ATTEMPT_KEY, 60 * 1000, "通常更新の再試行は1分後にできます。");
  }
  const release = acquireLease(LIGHT_LEASE_KEY, 90 * 1000, "別の画面で通常更新中です。");
  safeStorageSet(LIGHT_ATTEMPT_KEY, String(Date.now()));
  try {
    const onProgress = options?.onProgress;
    onProgress?.("KOANキャッシュを確認中");
    const completed = new Set<string>();
    const warnings: string[] = [];
    const markDone = (label: string) => {
      completed.add(label);
      onProgress?.(`${[...completed].join(" / ")} 取得済み`);
    };
    const keepCached = (label: string, error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`${label}: ${message}`);
      markDone(`${label}キャッシュ`);
    };
    const now = new Date().toISOString();
    const recentTtl = options?.refreshRecent ? MANUAL_REFRESH_TTL_MS : LIGHT_REFRESH_TTL_MS;
    const changesFresh = !force &&
      isFresh(koanPartUpdatedAt(previous, "changesUpdatedAt"), recentTtl);
    const futureChangesFresh = !force &&
      "futureChangesUpdatedAt" in previous &&
      isFresh(
        koanPartUpdatedAt(previous, "futureChangesUpdatedAt"),
        FUTURE_CHANGES_REFRESH_TTL_MS,
      );
    const surveysFresh = !force &&
      "surveysUpdatedAt" in previous &&
      isFresh(
        koanPartUpdatedAt(previous, "surveysUpdatedAt"),
        SURVEYS_REFRESH_TTL_MS,
      );
    const noticesFresh = !force &&
      isFresh(koanPartUpdatedAt(previous, "noticesUpdatedAt"), recentTtl);
    const scheduleFresh = !force &&
      isFresh(koanPartUpdatedAt(previous, "scheduleUpdatedAt"), SCHEDULE_REFRESH_TTL_MS);
    const futureScheduleFresh = !force &&
      isFresh(
        koanPartUpdatedAt(previous, "futureScheduleUpdatedAt"),
        FUTURE_SCHEDULE_REFRESH_TTL_MS,
      );
    const coursesFresh = !force &&
      isFresh(koanPartUpdatedAt(previous, "coursesUpdatedAt"), COURSES_REFRESH_TTL_MS);
    const portalHtml = options?.portalHtml || "";
    let portalDoc: Document | undefined;
    if (!portalHtml || !hasPortalBodyMarkup(portalHtml)) {
      portalDoc = portalHtml ? parseHtml(portalHtml) : (await fetchHtml(PORTAL_URL)).doc;
      requireLogin(portalDoc);
    }
    markDone("ポータル");
    const [
      scheduleResult,
      coursesResult,
      changesResult,
      surveysResult,
      boardResult,
    ] = await Promise.all([
      scheduleFresh && futureScheduleFresh
        ? Promise.resolve({
          pages: [] as Document[],
          updatedAt: koanPartUpdatedAt(previous, "scheduleUpdatedAt"),
          futureUpdatedAt: koanPartUpdatedAt(previous, "futureScheduleUpdatedAt"),
        }).then((result) => {
          markDone("時間割キャッシュ");
          return result;
        })
        : fetchScheduleRange(!futureScheduleFresh)
          .then((pages) => {
            markDone(!futureScheduleFresh ? "8週間時間割" : "当月時間割");
            return {
              pages,
              updatedAt: now,
              futureUpdatedAt: !futureScheduleFresh
                ? now
                : koanPartUpdatedAt(previous, "futureScheduleUpdatedAt"),
            };
          })
          .catch((error) => {
            keepCached("時間割", error);
            return {
              pages: [] as Document[],
              updatedAt: koanPartUpdatedAt(previous, "scheduleUpdatedAt"),
              futureUpdatedAt: koanPartUpdatedAt(previous, "futureScheduleUpdatedAt"),
            };
          }),
      coursesFresh
        ? Promise.resolve({
          courses: previous.courses,
          updatedAt: koanPartUpdatedAt(previous, "coursesUpdatedAt"),
        }).then((result) => {
          markDone("履修授業キャッシュ");
          return result;
        })
        : fetchHtml(COURSE_REGISTRATION_URL)
          .then((result) => {
            markDone("履修授業");
            return { courses: mergeCourses(parseCourseRegistrations(result.doc)), updatedAt: now };
          })
          .catch((error) => {
            keepCached("履修授業", error);
            return {
              courses: previous.courses,
              updatedAt: koanPartUpdatedAt(previous, "coursesUpdatedAt"),
            };
          }),
      changesFresh && futureChangesFresh
        ? Promise.resolve({
          changes: previous.changes || [],
          updatedAt: koanPartUpdatedAt(previous, "changesUpdatedAt"),
          futureUpdatedAt: koanPartUpdatedAt(previous, "futureChangesUpdatedAt"),
        }).then((result) => {
          markDone("休講補講キャッシュ");
          return result;
        })
        : fetchChangesRange(!futureChangesFresh).then((result) => {
          markDone(!futureChangesFresh ? "8週間休講補講" : "今週の休講補講");
          return {
            changes: !futureChangesFresh
              ? result.changes
              : mergeCurrentChanges(
                result.changes,
                previous.changes || [],
                result.currentWeekStart,
              ),
            updatedAt: now,
            futureUpdatedAt: !futureChangesFresh
              ? now
              : koanPartUpdatedAt(previous, "futureChangesUpdatedAt"),
          };
        }).catch((error) => {
          keepCached("休講補講", error);
          return {
            changes: previous.changes || [],
            updatedAt: koanPartUpdatedAt(previous, "changesUpdatedAt"),
            futureUpdatedAt: koanPartUpdatedAt(previous, "futureChangesUpdatedAt"),
          };
        }),
      surveysFresh
        ? Promise.resolve({
          surveys: previous.surveys || [],
          updatedAt: koanPartUpdatedAt(previous, "surveysUpdatedAt"),
        }).then((result) => {
          markDone("アンケートキャッシュ");
          return result;
        })
        : fetchHtml(SURVEYS_URL).then((result) => {
          const surveys = parseSurveys(result.doc);
          markDone("アンケート");
          return { surveys, updatedAt: now };
        }).catch((error) => {
          keepCached("アンケート", error);
          return {
            surveys: previous.surveys || [],
            updatedAt: koanPartUpdatedAt(previous, "surveysUpdatedAt"),
          };
        }),
      noticesFresh
        ? Promise.resolve({
          unread: null,
          updatedAt: koanPartUpdatedAt(previous, "noticesUpdatedAt"),
        }).then((result) => {
          markDone("新着掲示キャッシュ");
          return result;
        })
        : fetchHtml(BOARD_URL).then((board) => {
          const { table } = requireBoardRoot(board.doc);
          // KOAN omits the unread table when the verified board has no unread notices.
          const unread = parseBoardNotices(table, board.url, true);
          markDone("新着掲示");
          return { unread, updatedAt: now };
        }).catch((error) => {
          keepCached("新着掲示", error);
          return {
            unread: null,
            updatedAt: koanPartUpdatedAt(previous, "noticesUpdatedAt"),
          };
        }),
    ]);
    onProgress?.("取得結果を整理中");
    const schedule = scheduleResult.pages.length
      ? mergeCurrentSchedule(
        scheduleResult.pages,
        previous.schedule,
        !futureScheduleFresh,
      )
      : previous.schedule;
    const rebaseNotices = (cachedNotices: Notice[]) => {
      const mergedWarnings = [...warnings];
      const notices = mergeLightNotices(cachedNotices, boardResult.unread, mergedWarnings, cachedNotices !== previous.notices);
      return { notices, warnings: mergedWarnings };
    };
    const lightUpdatedAt = latestTimestamp([
      scheduleResult.updatedAt,
      scheduleResult.futureUpdatedAt,
      coursesResult.updatedAt,
      changesResult.updatedAt,
      changesResult.futureUpdatedAt,
      surveysResult.updatedAt,
      boardResult.updatedAt,
    ]);
    if (!schedule.length && !portalDoc) {
      portalDoc = parseHtml(portalHtml);
      requireLogin(portalDoc);
    }
    const result = {
      schedule: portalDoc && !schedule.length ? parseSchedule(portalDoc) : schedule,
      courses: coursesResult.courses,
      changes: changesResult.changes,
      surveys: surveysResult.surveys,
      ...rebaseNotices(previous.notices),
      rebaseNotices,
      lightUpdatedAt,
      scheduleUpdatedAt: scheduleResult.updatedAt,
      futureScheduleUpdatedAt: scheduleResult.futureUpdatedAt,
      coursesUpdatedAt: coursesResult.updatedAt,
      changesUpdatedAt: changesResult.updatedAt,
      futureChangesUpdatedAt: changesResult.futureUpdatedAt,
      surveysUpdatedAt: surveysResult.updatedAt,
      noticesUpdatedAt: boardResult.updatedAt,
    };
    safeStorageRemove(LIGHT_FAILURE_KEY);
    return result;
  } catch (error) {
    recordFailure(LIGHT_FAILURE_KEY);
    throw error;
  } finally {
    options?.onProgress?.("");
    release();
  }
}

type GenreResult = {
  complete: boolean;
  warning?: string;
  failed?: boolean;
  stop?: boolean;
};

async function fetchGenre(
  link: HTMLAnchorElement | undefined,
  rootUrl: string,
  genre: string,
  deadline: number,
  knownKeys: Set<string> | undefined,
  stopAtKnown: boolean,
  noticeIndex: Map<string, Notice>,
): Promise<GenreResult> {
  requireTimeBudget(deadline, "掲示同期は3分で中断しました。時間を置いて再試行してください。");
  if (!link) {
    throw new Error(`${genre}の掲示リンクを確認できませんでした。`);
  }
  await pause(BOARD_REQUEST_GAP_MS);
  requireTimeBudget(deadline, "掲示同期は3分で中断しました。時間を置いて再試行してください。");
  const firstUrl = boardNavigationUrl(link, rootUrl);
  let page = await fetchHtml(firstUrl);
  const visited = new Set<string>();
  let knownOnlyPages = 0;
  let newPages = 0;
  for (let index = 0; index < MAX_BOARD_TRAVERSE_PAGES_PER_GENRE; index += 1) {
    const table = findBoardTable(page.doc, false);
    if (!table && !isEmptyNoticePage(page.doc)) {
      return {
        complete: false, failed: true, stop: true,
        warning: "掲示一覧を確認できませんでした。",
      };
    }
    const pageNotices = parseBoardNotices(table, page.url, false);
    let onlyKnown = pageNotices.length > 0;
    for (const notice of pageNotices) {
      const key = noticeKey(notice);
      onlyKnown &&= Boolean(knownKeys?.has(key));
      mergeNotice(noticeIndex, key, notice);
    }
    knownOnlyPages = onlyKnown ? knownOnlyPages + 1 : 0;
    if (!onlyKnown) newPages += 1;
    const next = Array.from(page.doc.querySelectorAll<HTMLAnchorElement>("a")).find(
      (item) => normalize(item.textContent) === "次へ >>",
    );
    if (!next || (stopAtKnown && knownOnlyPages >= 2)) {
      return { complete: true };
    }
    if (newPages >= MAX_BOARD_PAGES_PER_GENRE || index === MAX_BOARD_TRAVERSE_PAGES_PER_GENRE - 1) {
      return { complete: false, warning: `${index + 1}ページで中断しました` };
    }
    const nextUrl = boardNavigationUrl(next, page.url);
    if (visited.has(nextUrl)) {
      return { complete: false, warning: "ページ送りが循環したため中断しました", failed: true };
    }
    visited.add(nextUrl);
    await pause(BOARD_REQUEST_GAP_MS);
    if (Date.now() >= deadline) {
      return { complete: false, warning: "制限時間に達したため次回へ継続します", stop: true };
    }
    try {
      page = await fetchHtml(nextUrl);
    } catch (error) {
      return {
        complete: false, failed: true, stop: true,
        warning: error instanceof Error ? error.message : String(error),
      };
    }
  }
  return { complete: false };
}

export async function refreshSnapshot(
  previous: KoanData,
  onProgress?: (value: string) => void,
) {
  requireRetryAvailable(SNAPSHOT_FAILURE_KEY, "掲示同期");
  requireCooldown(SNAPSHOT_COMPLETED_KEY, SNAPSHOT_TTL_MS, "掲示同期は6時間に1回までです。");
  requireCooldown(SNAPSHOT_ATTEMPT_KEY, 10 * 60 * 1000, "掲示同期の再試行は10分後にできます。");
  requireNoActiveLease(NOTICE_RESOLVE_LEASE_KEY, "掲示を検索中です。完了後に同期してください。");
  const release = acquireLease(SNAPSHOT_LEASE_KEY, SNAPSHOT_MAX_DURATION_MS + REQUEST_TIMEOUT_MS, "別の画面で掲示を同期中です。");
  try {
    const noticeIndex = new Map<string, Notice>();
    const deadline = Date.now() + SNAPSHOT_MAX_DURATION_MS;
    requireTimeBudget(deadline, "掲示同期は3分で中断しました。時間を置いて再試行してください。");
    const root = await fetchHtml(BOARD_URL);
    if (new URL(root.url).origin !== "https://koan.osaka-u.ac.jp") {
      throw new Error("KOANにログインしてから更新してください。");
    }
    const { links } = requireBoardRoot(root.doc);
    safeStorageSet(SNAPSHOT_ATTEMPT_KEY, String(Date.now()));
    const syncAt = new Date().toISOString();
    const snapshotGenreSyncAt = { ...(previous.snapshotGenreSyncAt || {}) };
    const snapshotGenreVersions = { ...(previous.snapshotGenreVersions || {}) };
    const warnings: string[] = [];
    const canResume = previous.snapshotVersion === NOTICE_SNAPSHOT_VERSION || previous.snapshotComplete === false;
    const knownKeysByGenre = new Map<string, Set<string>>();
    const retainedKeys = new Set<string>();
    for (const notice of previous.notices) {
      const key = noticeKey(notice);
      retainedKeys.add(key);
      if (!canResume) continue;
      let keys = knownKeysByGenre.get(notice.genre);
      if (!keys) knownKeysByGenre.set(notice.genre, keys = new Set());
      keys.add(key);
    }
    let complete = true;
    let failed = false;
    for (const [index, genre] of GENRES.entries()) {
      onProgress?.(`${index + 1}/${GENRES.length} ${genre}`);
      // Resume interrupted crawls at unfinished genres. Re-reading completed
      // genres can consume the entire time budget and starve the final genres.
      if (previous.snapshotComplete === false &&
          snapshotGenreVersions[genre] === NOTICE_SNAPSHOT_VERSION &&
          isFresh(snapshotGenreSyncAt[genre], SNAPSHOT_TTL_MS)) continue;
      const genreCompleteForCurrentVersion =
        (previous.snapshotVersion === NOTICE_SNAPSHOT_VERSION &&
          previous.snapshotComplete !== false) ||
        snapshotGenreVersions[genre] === NOTICE_SNAPSHOT_VERSION;
      let genreResult: Awaited<ReturnType<typeof fetchGenre>>;
      try {
        genreResult = await fetchGenre(
          links.get(genre),
          root.url,
          genre,
          deadline,
          knownKeysByGenre.get(genre),
          genreCompleteForCurrentVersion,
          noticeIndex,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const genreFailed = !message.includes("3分で中断");
        failed ||= genreFailed;
        complete = false;
        warnings.push(`${genre}: ${genreFailed ? message : "制限時間に達したため次回へ継続します"}`);
        break;
      }
      if (genreResult.complete) {
        snapshotGenreSyncAt[genre] = syncAt;
        snapshotGenreVersions[genre] = NOTICE_SNAPSHOT_VERSION;
      } else {
        complete = false;
        warnings.push(`${genre}: ${genreResult.warning || "一部未取得です"}`);
      }
      failed ||= Boolean(genreResult.failed);
      if (genreResult.stop) break;
      if (Date.now() >= deadline) {
        complete = false;
        warnings.push("制限時間に達したため次回へ継続します");
        break;
      }
    }
    if (complete) {
      safeStorageSet(SNAPSHOT_COMPLETED_KEY, String(Date.now()));
    }
    // App merges the fetched snapshot into its current cache. Warning text
    // depends only on the number of unique keys before retention.
    for (const key of noticeIndex.keys()) retainedKeys.add(key);
    warnings.push(...noticeRetentionWarnings(retainedKeys.size));
    onProgress?.("");
    const result = {
      notices: retainNotices([...noticeIndex.values()]).notices,
      snapshotUpdatedAt: complete ? syncAt : previous.snapshotUpdatedAt,
      snapshotVersion: complete ? NOTICE_SNAPSHOT_VERSION : previous.snapshotVersion,
      snapshotGenreSyncAt,
      snapshotGenreVersions,
      snapshotComplete: complete,
      warnings,
    };
    if (failed) recordFailure(SNAPSHOT_FAILURE_KEY, 10 * 60 * 1000);
    else safeStorageRemove(SNAPSHOT_FAILURE_KEY);
    return result;
  } catch (error) {
    recordFailure(SNAPSHOT_FAILURE_KEY, 10 * 60 * 1000);
    throw error;
  } finally {
    release();
  }
}

type NoticeUrlCacheEntry = {
  url: string | null;
  expiresAt: number;
};

const NOTICE_RESOLVE_ATTEMPT_PREFIX = `${NOTICE_RESOLVE_ATTEMPT_KEY}:`;
const LEGACY_NOTICE_RESOLVE_ATTEMPT_PREFIX = "koan-plus-notice-resolve-attempt-";

function readNoticeUrlCache() {
  try {
    const stored = safeStorageGet(NOTICE_URL_CACHE_KEY);
    if (!stored.ok) return {};
    const parsed = JSON.parse(stored.value || "{}");
    return parsed && typeof parsed === "object"
      ? parsed as Record<string, NoticeUrlCacheEntry>
      : {};
  } catch {
    return {};
  }
}

/** Remove per-notice cooldown keys so one-year use cannot grow localStorage. */
export function cleanupNoticeResolveAttempts(now = Date.now()) {
  const keysToRemove: string[] = [];
  for (let index = 0; index < safeStorageLength(); index += 1) {
    const key = safeStorageKey(index);
    if (
      !key ||
      key === NOTICE_RESOLVE_ATTEMPT_KEY ||
      (!key.startsWith(NOTICE_RESOLVE_ATTEMPT_PREFIX) &&
        !key.startsWith(LEGACY_NOTICE_RESOLVE_ATTEMPT_PREFIX))
    ) {
      continue;
    }
    const stored = safeStorageGet(key);
    if (!stored.ok) continue;
    const attemptedAt = Number.parseInt(stored.value || "", 10);
    if (!Number.isFinite(attemptedAt) || now - attemptedAt >= NOTICE_RESOLVE_ATTEMPT_TTL_MS) {
      keysToRemove.push(key);
    }
  }
  keysToRemove.forEach((key) => safeStorageRemove(key));
  return keysToRemove.length;
}

function validatedNoticeUrl(url: unknown) {
  if (typeof url !== "string" || !url) return null;
  try {
    requireKoanUrl(url);
    return url;
  } catch {
    return null;
  }
}

function cacheNoticeUrls(target: string, updates: ReadonlyMap<string, string | null>) {
  const now = Date.now();
  const protectedEntries = new Map<string, NoticeUrlCacheEntry>();
  const otherEntries = new Map<string, NoticeUrlCacheEntry>();
  for (const [key, entry] of Object.entries(readNoticeUrlCache())) {
    const expiresAt = Number(entry?.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt <= now) continue;
    if (entry.url === null) {
      protectedEntries.set(key, { url: null, expiresAt });
    } else if (validatedNoticeUrl(entry.url)) {
      otherEntries.set(key, { url: entry.url, expiresAt });
    }
  }
  const fresh = new Map<string, NoticeUrlCacheEntry>();
  for (const [key, url] of updates) {
    if (url !== null && !validatedNoticeUrl(url)) continue;
    fresh.set(key, { url, expiresAt: now + (url ? NOTICE_URL_TTL_MS : NOTICE_URL_FAILURE_TTL_MS) });
  }
  const requested = fresh.get(target);
  fresh.delete(target);
  for (const [key, entry] of [...fresh].slice(-NOTICE_URL_CACHE_MAX_SIBLINGS)) {
    // New evidence can replace a negative entry in its reserved slot.
    const entries = protectedEntries.has(key) ? protectedEntries : otherEntries;
    entries.delete(key);
    entries.set(key, entry);
  }
  if (requested) {
    otherEntries.delete(target);
    protectedEntries.delete(target);
    protectedEntries.set(target, requested);
  }
  // If negatives alone fill the cache, the requested entry takes the oldest slot.
  const priority = [...protectedEntries].slice(-NOTICE_URL_CACHE_MAX_ITEMS);
  const remaining = NOTICE_URL_CACHE_MAX_ITEMS - priority.length;
  const recent = [...otherEntries].slice(Math.max(0, otherEntries.size - remaining));
  safeStorageSet(NOTICE_URL_CACHE_KEY, JSON.stringify(Object.fromEntries([...recent, ...priority])));
}

function collectNoticeUrls(notices: Notice[], urls: Map<string, string | null>) {
  for (const candidate of notices) {
    const key = noticeKey(candidate);
    if (!urls.has(key)) urls.set(key, candidate.href);
  }
}

async function findNoticeUrl(
  notice: Notice,
  target: string,
): Promise<string | null> {
  requireRetryAvailable(NOTICE_RESOLVE_FAILURE_KEY, "掲示の検索");
  requireNoActiveLease(SNAPSHOT_LEASE_KEY, "掲示同期中です。完了後に掲示を開いてください。");
  const release = acquireLease(NOTICE_RESOLVE_LEASE_KEY, NOTICE_RESOLVE_MAX_DURATION_MS + REQUEST_TIMEOUT_MS, "別の掲示を検索中です。");
  const urls = new Map<string, string | null>();
  try {
    const deadline = Date.now() + NOTICE_RESOLVE_MAX_DURATION_MS;
    safeStorageSet(`${NOTICE_RESOLVE_ATTEMPT_PREFIX}${target}`, String(Date.now()));
    const timeout = "掲示の検索は1分で中断しました。掲示板から直接開いてください。";
    requireTimeBudget(deadline, timeout);
    const root = await fetchHtml(BOARD_URL);
    const { links, table } = requireBoardRoot(root.doc);
    collectNoticeUrls(parseBoardNotices(table, root.url, true), urls);
    const genreLink = urls.has(target) ? undefined : links.get(notice.genre);
    let nextUrl = genreLink && boardNavigationUrl(genreLink, root.url);
    const visited = new Set<string>();
    for (let index = 0; nextUrl && index < MAX_BOARD_PAGES_PER_GENRE; index += 1) {
      if (visited.has(nextUrl)) break;
      visited.add(nextUrl);
      await pause(BOARD_REQUEST_GAP_MS);
      requireTimeBudget(deadline, timeout);
      const page = await fetchHtml(nextUrl);
      const board = findBoardTable(page.doc, false);
      if (!board && !isEmptyNoticePage(page.doc)) {
        throw new Error("掲示一覧を確認できませんでした。");
      }
      collectNoticeUrls(parseBoardNotices(board, page.url, false), urls);
      if (urls.has(target) || index === MAX_BOARD_PAGES_PER_GENRE - 1) break;
      const next = Array.from(page.doc.querySelectorAll<HTMLAnchorElement>("a")).find(
        (item) => normalize(item.textContent) === "次へ >>",
      );
      nextUrl = next && boardNavigationUrl(next, page.url);
    }
    const url = urls.get(target) ?? null;
    urls.set(target, url);
    safeStorageRemove(NOTICE_RESOLVE_FAILURE_KEY);
    return url;
  } catch (error) {
    recordFailure(NOTICE_RESOLVE_FAILURE_KEY);
    throw error;
  } finally {
    if (urls.size) cacheNoticeUrls(target, urls);
    release();
  }
}

function getLiveNoticeUrl(notice: Notice, snapshotNotices: Notice[], key: string) {
  const live = notice.live && notice.href ? notice : snapshotNotices.find(candidate =>
    candidate.live && candidate.href && noticeKey(candidate) === key);
  return validatedNoticeUrl(live?.href);
}

function getCachedNoticeUrl(key: string) {
  const entry = readNoticeUrlCache()[key];
  if (entry && Number.isFinite(Number(entry.expiresAt)) && entry.expiresAt > Date.now()) {
    return entry.url === null ? null : validatedNoticeUrl(entry.url) ?? undefined;
  }
}

/** Already resolved links never wait for authentication, a crawl, or its lease. */
export function getKnownNoticeUrl(notice: Notice, snapshotNotices: Notice[] = []): string | null {
  const key = noticeKey(notice);
  return getLiveNoticeUrl(notice, snapshotNotices, key) ?? getCachedNoticeUrl(key) ?? null;
}

/** Build the visible destinations with a single read of the local URL cache. */
export function getKnownNoticeUrls(notices: Notice[], snapshotNotices = notices) {
  const urls = new Map<string, string>();
  if (!notices.length) return urls;
  const live = new Map<string, string>();
  for (const notice of snapshotNotices) {
    if (!notice.live || !notice.href) continue;
    const key = noticeKey(notice);
    if (!live.has(key)) live.set(key, notice.href);
  }
  const cache = readNoticeUrlCache();
  const now = Date.now();
  for (const notice of notices) {
    const key = noticeKey(notice);
    const cached = cache[key];
    const url = validatedNoticeUrl((notice.live && notice.href) || live.get(key))
      ?? (cached && Number.isFinite(Number(cached.expiresAt)) && cached.expiresAt > now
        ? validatedNoticeUrl(cached.url) : null);
    if (url && url !== BOARD_URL) urls.set(key, url);
  }
  return urls;
}

export async function resolveNoticeUrl(
  notice: Notice,
  snapshotNotices: Notice[] = [],
): Promise<string | null> {
  const key = noticeKey(notice);
  const liveUrl = getLiveNoticeUrl(notice, snapshotNotices, key);
  if (liveUrl) return liveUrl;
  const cachedUrl = getCachedNoticeUrl(key);
  // An unexpired null entry is a negative hit and avoids a repeat crawl.
  if (cachedUrl !== undefined) return cachedUrl;
  const existing = noticeResolveRequests.get(key);
  if (existing) return existing;
  cleanupNoticeResolveAttempts();
  requireCooldown(
    `${NOTICE_RESOLVE_ATTEMPT_PREFIX}${key}`,
    NOTICE_RESOLVE_ATTEMPT_TTL_MS,
    "この掲示を開く操作は10秒後に再試行できます。",
  );
  const request = findNoticeUrl(notice, key);
  noticeResolveRequests.set(key, request);
  try {
    return await request;
  } finally {
    if (noticeResolveRequests.get(key) === request) noticeResolveRequests.delete(key);
  }
}

async function submitFullRangeFlow(url: string, tabId?: number) {
  const initial = await fetchHtmlFromKoanTab(url, undefined, tabId);
  const form = initial.doc.querySelector<HTMLFormElement>(
    'form input[name="_flowExecutionKey"]',
  )?.closest("form");
  const executionKey = form
    ?.querySelector<HTMLInputElement>('input[name="_flowExecutionKey"]')
    ?.value;
  if (!form || !executionKey) {
    throw new Error("成績照会画面を開始できませんでした。KOANを再読み込みしてから取得してください。");
  }
  const params = new URLSearchParams({
    _flowExecutionKey: executionKey,
    _eventId: "display",
    dummy: "",
    spanType: "0",
    nendo: form.querySelector<HTMLInputElement>('input[name="nendo"]')?.value || "",
    gakkiKbnCd:
      form.querySelector<HTMLSelectElement>('select[name="gakkiKbnCd"]')?.value ||
      "3",
  });
  return fetchHtmlFromKoanTab(
    `${BASE_URL}campussquare.do`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
      },
      body: params.toString(),
    },
    initial.tabId,
  );
}

function parseGradeHistory(table: Element): GradeHistoryItem[] {
  return directRows(table)
    .map(cells)
    .filter((row) => row.length >= 9)
    .map((row) => ({
      code: row[1],
      course: row[2],
      teacher: row[5],
      year: row[6],
      grade: row[7],
      pass: row[8],
    }));
}

function parseCreditCourses(table: Element): CreditCourse[] {
  return directRows(table)
    .map(cells)
    .filter((row) => row.length >= 11)
    .map((row) => ({
      majorCategory: row[1],
      minorCategory: row[2] || "未分類",
      course: row[3],
      credits: parseNumber(row[6]),
      year: row[7],
      term: row[8],
      grade: row[9],
      pass: row[10],
    }));
}

function isEarnedCredit(course: CreditCourse) {
  return course.credits > 0 && /^(合|認|認定)$/.test(course.pass);
}

function parseCreditsTotal(heading: Element | undefined) {
  const value = normalize(heading?.nextElementSibling?.textContent);
  return value ? parseNumber(value) : null;
}

function parseTermGpas(table: Element | undefined): TermGpa[] {
  return directRows(table)
    .map(cells)
    .filter((row) => row.length >= 3)
    .map((row) => ({ year: row[0], term: row[1], gpa: row[2] }));
}

function parseCumulativeGpa(table: Element | undefined) {
  return table ? cells(directRows(table)[0] || table)[0] || "" : "";
}

export async function refreshGrades(
  onProgress?: (message: string) => void,
  tabId?: number,
): Promise<GradeData> {
  requireCooldown(GRADES_ATTEMPT_KEY, 60 * 1000, "成績取得の再試行は1分後にできます。");
  const release = acquireLease(GRADES_LEASE_KEY, 90 * 1000, "別の画面で成績を取得中です。");
  safeStorageSet(GRADES_ATTEMPT_KEY, String(Date.now()));
  try {
    // KOAN stores these old Web Flow screens in a shared session. Keep them sequential.
    onProgress?.("履修成績を取得中");
    const gradeHistory = await submitFullRangeFlow(GRADE_HISTORY_URL, tabId);
    const historyTable = findTable(indexTables(gradeHistory.doc).tables, ["時間割コード", "開講科目名", "教員氏名", "評語", "合否"]);
    if (!historyTable) {
      throw new Error("履修成績の表を確認できませんでした。以前の成績データを保持します。");
    }
    onProgress?.("単位修得状況を取得中");
    const creditStatus = await submitFullRangeFlow(CREDIT_STATUS_URL, gradeHistory.tabId);
    const { tables, creditsTotalHeading } = indexTables(creditStatus.doc);
    const creditsTable = findTable(tables, ["科目詳細区分", "科目小区分", "科目名", "単位数", "合否"]);
    if (!creditsTable) {
      throw new Error("単位修得状況の表を確認できませんでした。以前の成績データを保持します。");
    }
    const termTable = findTable(tables, ["年度", "学期", "ＧＰＡ", "計算日時"]);
    const cumulativeTable = tables.find(({ headers }) =>
      headers.has("ＧＰＡ") && headers.has("計算日時") && !headers.has("年度"),
    )?.table;
    const courses = parseCreditCourses(creditsTable).filter(isEarnedCredit);
    return {
      creditsTotal: parseCreditsTotal(creditsTotalHeading),
      cumulativeGpa: parseCumulativeGpa(cumulativeTable),
      termGpas: parseTermGpas(termTable),
      groups: groupCredits(courses),
      courses,
      history: parseGradeHistory(historyTable),
      updatedAt: new Date().toISOString(),
    };
  } finally {
    release();
  }
}
