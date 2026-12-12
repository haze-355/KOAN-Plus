import { MANUAL_REFRESH_TTL_MS } from "./sync";
import { httpFailure, pageFailure, requestFailure, responseFailure, serverRetryAt, universityWait, type FailureResponse } from "./request-error";
import { loadCache, saveCache, loadGradesCache } from "./storage";
import { applyCacheOwnership, documentCacheOwner, ownerView, type CacheOwnership } from "./cache-owner";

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
const NOTICE_RESOLVE_ATTEMPT_TTL_MS = 10 * 1000;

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
type NoticeCursor = {
  nextPage: number;
  head: string;
  boundary: string;
  seen: string[];
  signatures: string[];
  changed: boolean;
};
export type SnapshotGenreState = {
  state: "unfetched" | "partial" | "failed" | "ready";
  count: number;
  checkedAt: string | null;
  coverage?: "all" | "prefix";
  cursor?: NoticeCursor;
};
export type KoanData = CacheOwnership & {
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
  snapshotState?: SnapshotGenreState["state"];
  snapshotGenres?: Record<string, SnapshotGenreState>;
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
export type GradeData = CacheOwnership & {
  creditsTotal: number | null;
  cumulativeGpa: string;
  termGpas: TermGpa[];
  groups: CreditGroup[];
  courses: CreditCourse[];
  history: GradeHistoryItem[];
  updatedAt: string;
};

const normalize = (value: unknown) => String(value || "").replace(/\s+/g, " ").trim();
export const KOAN_OWNER_RESOURCES = {
  schedule: ["schedule", "scheduleUpdatedAt", "futureScheduleUpdatedAt"],
  courses: ["courses", "coursesUpdatedAt"],
  changes: ["changes", "changesUpdatedAt", "futureChangesUpdatedAt"],
  surveys: ["surveys", "surveysUpdatedAt"],
  notices: ["notices", "noticesUpdatedAt", "snapshotUpdatedAt", "snapshotVersion", "snapshotGenreSyncAt", "snapshotGenreVersions", "snapshotComplete", "snapshotState", "snapshotGenres"],
} as const;

function emptyKoanData(data: KoanData): KoanData {
  return { ...data, schedule: [], courses: [], changes: [], surveys: [], notices: [],
    lightUpdatedAt: null, scheduleUpdatedAt: null, futureScheduleUpdatedAt: null, coursesUpdatedAt: null,
    changesUpdatedAt: null, futureChangesUpdatedAt: null, surveysUpdatedAt: null, noticesUpdatedAt: null,
    snapshotUpdatedAt: null, snapshotVersion: undefined, snapshotGenreSyncAt: {}, snapshotGenreVersions: {},
    snapshotComplete: false, snapshotState: "unfetched", snapshotGenres: {} };
}

export function visibleKoanData(data: KoanData, owner = data.ownerHash) {
  return ownerView(data, emptyKoanData(data), KOAN_OWNER_RESOURCES, owner);
}
const pause = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));
const htmlRequests = new Map<string, Promise<{ doc: Document; url: string }>>();
const noticeResolveRequests = new Map<string, Promise<string | null>>();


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

function requireKoanUrl(url: string) {
  const parsed = new URL(url);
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
    await universityWait("koan");
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        credentials: "include",
        redirect: "follow",
        ...options,
        signal: controller.signal,
      });
      const until = serverRetryAt(response.headers?.get("retry-after"));
      if (until) await universityWait("koan", until);
      const failure = httpFailure(response.status, until);
      if (failure) throw failure;
      if (!response.ok) throw requestFailure("network");
      const text = await response.text();
      const htmlError = pageFailure(text, response.url);
      if (htmlError) throw htmlError;
      requireKoanUrl(response.url);
      return {
        doc: new DOMParser().parseFromString(text, "text/html"),
        url: response.url,
      };
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        throw requestFailure("network");
      }
      if (error instanceof TypeError) throw requestFailure("network");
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
  data = visibleKoanData(data);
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
  retryAfter?: string;
};

type KoanTabMessage = FailureResponse & {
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
    throw responseFailure(result);
  }
  const failure = httpFailure(result.response.status, serverRetryAt(result.response.retryAfter))
    || pageFailure(result.response.text, result.response.url);
  if (failure) throw failure;
  if (!result.response.ok) {
    throw new Error(`KOANの取得に失敗しました (${result.response.status})。`);
  }
  requireKoanUrl(result.response.url);
  return {
    doc: new DOMParser().parseFromString(result.response.text, "text/html"),
    url: result.response.url,
    tabId: result.tabId,
  };
}

function findTable(doc: Document, headers: string[]) {
  return [...doc.querySelectorAll("table")]
    .filter((table) => {
      const text = [...table.querySelectorAll("th")].map((cell) =>
        normalize(cell.textContent),
      );
      return headers.every((header) => text.includes(header));
    })
    .sort(
      (left, right) =>
        left.querySelectorAll("th").length - right.querySelectorAll("th").length,
    )[0];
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
  if (!doc.getElementById("portal-body")) {
    throw new Error("KOANにログインしてから更新してください。");
  }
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
  return match ? `${match[1]}-${match[2]}-${match[3]}` : "";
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
  return mergeSchedule([
    ...fetched,
    ...previousSchedule.filter((item) =>
      !item.date || item.date < range.start || item.date > range.end),
  ]).filter((item) =>
    !item.date || new Date(item.date).getTime() <= addDays(new Date(), SCHEDULE_RANGE_WEEKS * 7).getTime(),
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

function changeWeekStart(doc: Document, responseUrl: string) {
  const links = [...doc.querySelectorAll<HTMLAnchorElement>("a[href]")];
  const nextWeek = links.find((link) => normalize(link.textContent) === "週>>");
  const previousWeek = links.find((link) => normalize(link.textContent) === "<<週");
  const reference = nextWeek || previousWeek;
  let navigationWeekStart: Date | null = null;
  if (reference) {
    const day = new URL(reference.getAttribute("href") || "", responseUrl)
      .searchParams.get("day");
    const match = day?.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (match) {
      const referenceDate = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
      navigationWeekStart = addDays(referenceDate, nextWeek ? -7 : 7);
    }
  }

  const headerDate = [...doc.querySelectorAll("table.kyuko-kyukohoko tr:first-child th")]
    .map((item) => parseChangeHeaderDate(item.textContent || "", navigationWeekStart || new Date()))
    .find((value) => /^\d{4}-\d{2}-\d{2}$/.test(value));
  return headerDate ? parseDateKey(headerDate) : navigationWeekStart;
}

function nearestDateForMonthDay(month: number, day: number, anchorDate: Date) {
  const candidates = [-1, 0, 1].map((yearOffset) =>
    new Date(anchorDate.getFullYear() + yearOffset, month - 1, day),
  );
  return candidates.reduce((nearest, candidate) =>
    Math.abs(candidate.getTime() - anchorDate.getTime()) <
      Math.abs(nearest.getTime() - anchorDate.getTime())
      ? candidate
      : nearest,
  );
}

export function parseChangeHeaderDate(value: string, anchorDate = new Date()) {
  const text = normalize(value);
  const fullDate = text.match(
    /(?:^|[^\d])(\d{4})\s*(?:年|[./-])\s*(\d{1,2})\s*(?:月|[./-])\s*(\d{1,2})/,
  );
  if (fullDate) {
    return formatDateKey(new Date(
      Number(fullDate[1]),
      Number(fullDate[2]) - 1,
      Number(fullDate[3]),
    ));
  }

  const monthDay = text.match(/(?:^|[^\d])(\d{1,2})\s*(?:\/|月)\s*(\d{1,2})\s*日?/);
  if (!monthDay) return text;
  return formatDateKey(nearestDateForMonthDay(
    Number(monthDay[1]),
    Number(monthDay[2]),
    anchorDate,
  ));
}

function parseChanges(
  doc: Document,
  weekStart: Date | null = null,
): ChangeItem[] {
  const timetable = doc.querySelector("table.kyuko-kyukohoko");
  if (!timetable) {
    throw new Error("休講・補講の表を確認できませんでした。以前のデータを保持します。");
  }
  const dates = [...timetable.querySelectorAll("tr:first-child th")]
    .map((item) => normalize(item.textContent))
    .filter(Boolean);
  const typeByClass: Record<string, string> = {
    "kyuko-kyoshitsu": "教室変更",
    "kyuko-kyuko": "休講",
    "kyuko-hoko": "補講",
    "kyuko-jishu": "試験",
  };
  const changes: ChangeItem[] = [];
  const rows = [...timetable.querySelectorAll(":scope > tbody > tr")].slice(1, -1);
  for (const row of rows) {
    const period = normalize(row.querySelector("th")?.textContent);
    const cells = [...row.querySelectorAll(":scope > td")];
    cells.forEach((cell, index) => {
      const className = Object.keys(typeByClass).find((name) =>
        cell.classList.contains(name),
      );
      if (!className) return;
      changes.push({
        date: dates[index]
          ? parseChangeHeaderDate(dates[index], weekStart || new Date())
          : "",
        period,
        type: typeByClass[className],
        course: parseCellCourse(cell),
      });
    });
  }
  if (changes.length) return changes;
  return [
    ["教室変更", "kyuko-kyoshitsu"],
    ["休講", "kyuko-kyuko"],
    ["補講", "kyuko-hoko"],
    ["試験", "kyuko-jishu"],
  ]
    .map(([type, className]) => ({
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
  const pages: Array<{ doc: Document; url: string; weekStart: Date | null }> = [];
  let page = await fetchHtml(CHANGES_URL);
  for (
    let index = 0;
    index < (includeFuture ? CHANGES_RANGE_WEEKS : 1);
    index += 1
  ) {
    const weekStart = changeWeekStart(page.doc, page.url);
    requireElement(page.doc, "table.kyuko-kyukohoko", "休講・補講");
    pages.push({ ...page, weekStart });
    if (!includeFuture || index === CHANGES_RANGE_WEEKS - 1) break;
    const nextWeek = [...page.doc.querySelectorAll<HTMLAnchorElement>("a[href]")]
      .find((link) => normalize(link.textContent) === "週>>");
    if (!nextWeek) {
      throw new Error("休講・補講を8週間先まで取得できませんでした。以前のデータを保持します。");
    }
    page = await fetchHtml(
      new URL(nextWeek.getAttribute("href") || "", page.url).href,
    );
  }
  return {
    changes: mergeChanges(
      pages.flatMap(({ doc, weekStart }) => parseChanges(doc, weekStart)),
    ),
    currentWeekStart: pages[0]?.weekStart || null,
  };
}

function koanDateTime(value: string) {
  const match = value.match(
    /(\d{4})年(\d{1,2})月(\d{1,2})日(?:(\d{1,2})時(?:(\d{1,2})分)?)?/,
  );
  if (!match) return null;
  const [, year, month, day, hour = "0", minute = "0"] = match;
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
    startAt: matches[0] ? koanDateTime(matches[0][0]) : null,
    endAt: matches[1] ? koanDateTime(matches[1][0]) : null,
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
  for (const table of doc.querySelectorAll("table")) {
    if (!isSurveyTable(table)) continue;
    const rows = [
      ...table.querySelectorAll(
        ":scope > thead > tr, :scope > tbody > tr",
      ),
    ];
    const headerIndex = rows.findIndex(
      (row) => row.querySelectorAll(":scope > th").length > 0,
    );
    if (headerIndex < 0) continue;
    const headers = [
      ...rows[headerIndex].querySelectorAll(":scope > th"),
    ].map((cell) => normalize(cell.textContent));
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
  return surveys.sort((left, right) =>
    Number(left.completed) - Number(right.completed) ||
    (left.endAt || "9999").localeCompare(right.endAt || "9999") ||
    left.title.localeCompare(right.title, "ja"),
  );
}

function isSurveyTable(table: Element) {
  const headers = [...table.querySelectorAll("th")].map((cell) => normalize(cell.textContent));
  return (
    headers.includes("タイトル") &&
    headers.includes("実施期間") &&
    headers.includes("状態") &&
    headers.some((header) => header.replace(/\s/g, "") === "入力状況")
  );
}

function requireSurveyRoot(doc: Document) {
  if (![...doc.querySelectorAll("table")].some(isSurveyTable)) {
    throw new Error("アンケートの画面構造を確認できませんでした。以前のデータを保持します。");
  }
}

function compactBoardText(value: unknown) {
  return normalize(value).replace(/\s/g, "");
}

function boardHeaderTokens(unread: boolean) {
  return unread
    ? ["表題", "重要度", "所属", "氏名", "掲示期間"]
    : ["ジャンル", "表題", "重要度", "掲示期間"];
}

function boardHeaderRowIndex(table: Element, unread: boolean) {
  const required = boardHeaderTokens(unread);
  return [...table.querySelectorAll("tr")].findIndex((row) => {
    // KOAN has used both one concatenated header cell and one <th> per
    // column. Inspect the row as a whole so either representation remains a
    // valid, specifically identified bulletin table.
    const text = compactBoardText(row.textContent);
    return required.every((token) => text.includes(token));
  });
}

function boardColumnIndex(table: Element, unread: boolean, token: string, fallback: number) {
  const headerIndex = boardHeaderRowIndex(table, unread);
  if (headerIndex < 0) return fallback;
  const row = [...table.querySelectorAll("tr")][headerIndex];
  const cells = [...row.querySelectorAll(":scope > th, :scope > td")];
  const index = cells.findIndex((cell) => compactBoardText(cell.textContent) === token);
  return index >= 0 ? index : fallback;
}

function findBoardTable(doc: Document, unread: boolean) {
  return [...doc.querySelectorAll("table")].find((table) =>
    boardHeaderRowIndex(table, unread) >= 0,
  );
}

export function parseNotices(doc: Document, responseUrl: string, unread = false): Notice[] {
  const table = findBoardTable(doc, unread);
  if (!table) return [];
  const headerIndex = boardHeaderRowIndex(table, unread);
  const titleIndex = boardColumnIndex(table, unread, "表題", unread ? 0 : 1);
  const genreIndex = boardColumnIndex(table, unread, "ジャンル", unread ? 3 : 0);
  const priorityIndex = boardColumnIndex(table, unread, "重要度", unread ? 1 : 2);
  const departmentIndex = boardColumnIndex(table, unread, "所属", 4);
  const authorIndex = boardColumnIndex(table, unread, "氏名", 5);
  const periodIndex = boardColumnIndex(table, unread, "掲示期間", unread ? 6 : 4);
  return [...table.querySelectorAll("tr")]
    .slice(headerIndex + 1)
    .map((row) => {
      const cells = [...row.querySelectorAll("td")];
      const link = cells[titleIndex]?.querySelector("a");
      if (!link) return null;
      let href: string;
      try {
        href = new URL(link.getAttribute("href") || "", responseUrl).href;
        requireKoanUrl(href);
      } catch {
        return null;
      }
      return {
        title: normalize(link.textContent),
        href,
        genre: normalize(cells[genreIndex]?.textContent) || "掲示",
        priority: normalize(cells[priorityIndex]?.textContent),
        unread,
        department: unread ? normalize(cells[departmentIndex]?.textContent) : "",
        author: unread ? normalize(cells[authorIndex]?.textContent) : "",
        period: normalize(cells[periodIndex]?.textContent),
        live: true,
      };
    })
    .filter((notice): notice is Notice => Boolean(notice));
}

function requireBoardRoot(doc: Document) {
  const genreCount = GENRES.filter((genre) =>
    [...doc.querySelectorAll("a")].some((item) => normalize(item.textContent) === genre)
  ).length;
  if (!findBoardTable(doc, true) && genreCount < Math.ceil(GENRES.length / 2)) {
    throw new Error("掲示板の画面構造を確認できませんでした。以前のデータを保持します。");
  }
}

function isEmptyNoticePage(doc: Document) {
  const text = normalize(doc.body?.textContent);
  return /(?:該当|掲示|検索結果).*(?:ありません|0件)/.test(text);
}

export function noticeKey(notice: Notice) {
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

function snapshotNoticeKey(notice: Notice) {
  const url = new URL(notice.href);
  url.searchParams.delete("_flowExecutionKey");
  url.searchParams.delete("jsessionid");
  url.pathname = url.pathname.replace(/;jsessionid=[^/;]*/gi, "");
  url.searchParams.sort();
  return noticeKey({ ...notice, href: url.href });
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

  const warnings = [
    `掲示キャッシュが${NOTICE_CACHE_WARNING_THRESHOLD}件を超えています（現在${notices.length}件）。`,
  ];
  if (notices.length <= NOTICE_CACHE_MAX_ITEMS) {
    return { notices, warnings, dropped: 0 };
  }

  const ranked = notices
    .map((notice, index) => ({ notice, index }))
    .sort((left, right) =>
      noticeRetentionPriority(right.notice) - noticeRetentionPriority(left.notice) ||
      right.index - left.index,
    );
  const kept = ranked
    .slice(0, NOTICE_CACHE_MAX_ITEMS)
    .sort((left, right) => left.index - right.index)
    .map(({ notice }) => notice);
  const dropped = notices.length - kept.length;
  warnings.push(
    `掲示キャッシュが上限${NOTICE_CACHE_MAX_ITEMS}件に達したため、古い既読掲示を${dropped}件整理しました。`,
  );
  return { notices: kept, warnings, dropped };
}

export function mergeNotices(notices: Notice[], warningSink?: string[], retain = true, keyOf = noticeKey) {
  const merged = new Map<string, Notice>();
  for (const notice of notices) {
    const key = keyOf(notice);
    const previous = merged.get(key);
    merged.set(key, {
      ...previous,
      ...notice,
      unread: Boolean(previous?.unread || notice.unread),
      department: notice.department || previous?.department || "",
      author: notice.author || previous?.author || "",
      live: Boolean(previous?.live || notice.live),
    });
  }
  if (!retain) return [...merged.values()];
  const retained = retainNotices([...merged.values()]);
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
  const storedPrevious = previous;
  previous = visibleKoanData(previous);
  const completedResources = new Set<string>();
  const partialResources = new Set<string>();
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
    const portal = options?.portalHtml
      ? {
        doc: new DOMParser().parseFromString(options.portalHtml, "text/html"),
        url: options.portalUrl || PORTAL_URL,
      }
      : await fetchHtml(PORTAL_URL);
    requireLogin(portal.doc);
    const owner = await documentCacheOwner(portal.doc);
    if (!owner && storedPrevious.ownerHash) warnings.push("利用者を確認できないため、以前のデータを保持しました。");
    if (owner) previous = visibleKoanData(storedPrevious, owner);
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
            (!futureScheduleFresh ? completedResources : partialResources).add("schedule");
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
            completedResources.add("courses");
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
          (!futureChangesFresh ? completedResources : partialResources).add("changes");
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
          requireSurveyRoot(result.doc);
          completedResources.add("surveys");
          markDone("アンケート");
          return { surveys: parseSurveys(result.doc), updatedAt: now };
        }).catch((error) => {
          keepCached("アンケート", error);
          return {
            surveys: previous.surveys || [],
            updatedAt: koanPartUpdatedAt(previous, "surveysUpdatedAt"),
          };
        }),
      noticesFresh
        ? Promise.resolve({
          board: null,
          updatedAt: koanPartUpdatedAt(previous, "noticesUpdatedAt"),
        }).then((result) => {
          markDone("新着掲示キャッシュ");
          return result;
        })
        : fetchHtml(BOARD_URL).then((board) => {
          requireBoardRoot(board.doc);
          partialResources.add("notices");
          markDone("新着掲示");
          return { board, updatedAt: now };
        }).catch((error) => {
          keepCached("新着掲示", error);
          return {
            board: null,
            updatedAt: koanPartUpdatedAt(previous, "noticesUpdatedAt"),
          };
        }),
    ]);
    onProgress?.("取得結果を整理中");
    const oldKeys = new Set(previous.notices.map(noticeKey));
    const unread = boardResult.board
      ? parseNotices(boardResult.board.doc, boardResult.board.url, true).map((notice) => ({
        ...notice,
        isNew: !oldKeys.has(noticeKey(notice)),
      }))
      : [];
    const schedule = scheduleResult.pages.length
      ? mergeCurrentSchedule(
        scheduleResult.pages,
        previous.schedule,
        !futureScheduleFresh,
      )
      : previous.schedule;
    const notices = mergeNotices(
      boardResult.board
        ? [
          ...previous.notices.map((notice) => ({
            ...notice,
            isNew: false,
            live: false,
            unread: false,
          })),
          ...unread,
        ]
        : previous.notices,
      warnings,
      previous.snapshotComplete !== false,
    );
    const lightUpdatedAt = latestTimestamp([
      scheduleResult.updatedAt,
      scheduleResult.futureUpdatedAt,
      coursesResult.updatedAt,
      changesResult.updatedAt,
      changesResult.futureUpdatedAt,
      surveysResult.updatedAt,
      boardResult.updatedAt,
    ]);
    const result = {
      schedule: schedule.length ? schedule : parseSchedule(portal.doc),
      courses: coursesResult.courses,
      changes: changesResult.changes,
      surveys: surveysResult.surveys,
      notices,
      lightUpdatedAt,
      scheduleUpdatedAt: scheduleResult.updatedAt,
      futureScheduleUpdatedAt: scheduleResult.futureUpdatedAt,
      coursesUpdatedAt: coursesResult.updatedAt,
      changesUpdatedAt: changesResult.updatedAt,
      futureChangesUpdatedAt: changesResult.futureUpdatedAt,
      surveysUpdatedAt: surveysResult.updatedAt,
      noticesUpdatedAt: boardResult.updatedAt,
      warnings,
    };
    safeStorageRemove(LIGHT_FAILURE_KEY);
    const owned = applyCacheOwnership(storedPrevious, { ...previous, ...result }, owner,
      [...completedResources], KOAN_OWNER_RESOURCES, [...partialResources]);
    return { ...result, ...Object.fromEntries(Object.keys(result).map(key => [key, owned[key as keyof KoanData]])),
      ownerHash: owned.ownerHash, resourceOwners: owned.resourceOwners, pendingResources: owned.pendingResources, retainedResources: owned.retainedResources,
      freshNotices: boardResult.board ? unread : null } as typeof result & CacheOwnership & { freshNotices: Notice[] | null };
  } catch (error) {
    recordFailure(LIGHT_FAILURE_KEY);
    throw error;
  } finally {
    options?.onProgress?.("");
    release();
  }
}

export function mergeKoanLightUpdate(current: KoanData, update: Partial<KoanData> & { freshNotices?: Notice[] | null }, started = current): KoanData {
  const { freshNotices, ...fields } = update;
  if (current.ownerHash && started.ownerHash !== current.ownerHash && update.ownerHash !== current.ownerHash) return current;
  const next = { ...current, ...fields };
  if (current.notices === started.notices || (current.ownerHash && update.ownerHash && current.ownerHash !== update.ownerHash)) return next;
  // A snapshot can finish while the light request is in flight. Apply only
  // freshly read rows, never its inherited cache, to avoid resurrecting removals.
  const owner = update.ownerHash || current.ownerHash;
  const viewed = visibleKoanData(current, owner);
  const notices = mergeNotices([...(freshNotices ? viewed.notices.map(notice => ({ ...notice, isNew: false, live: false, unread: false })) : viewed.notices),
    ...(freshNotices || [])], undefined, viewed.snapshotComplete !== false);
  const oldOwner = current.resourceOwners?.notices || current.ownerHash;
  next.resourceOwners = { ...next.resourceOwners, ...(oldOwner ? { notices: oldOwner } : {}) };
  next.pendingResources = { ...next.pendingResources };
  next.retainedResources = { ...next.retainedResources };
  if (owner && oldOwner && oldOwner !== owner) {
    next.notices = current.notices;
    next.retainedResources.notices = current.retainedResources?.notices || [];
    next.pendingResources.notices = { ownerHash: owner, values: {
      ...current.pendingResources?.notices?.values, notices,
      noticesUpdatedAt: fields.noticesUpdatedAt || viewed.noticesUpdatedAt,
    } };
  } else {
    next.notices = notices;
    delete next.pendingResources.notices;
    delete next.retainedResources.notices;
  }
  for (const key of KOAN_OWNER_RESOURCES.notices) {
    if (key !== "notices" && key !== "noticesUpdatedAt") (next as Record<string, unknown>)[key] = current[key];
  }
  return next;
}

type GenreResult = {
  notices: Notice[];
  complete: boolean;
  warning?: string;
  failed?: boolean;
  stop?: boolean;
};

type SnapshotUpdate = CacheOwnership & Pick<KoanData, "notices" | "snapshotUpdatedAt" | "snapshotVersion" |
  "snapshotGenreSyncAt" | "snapshotGenreVersions" | "snapshotComplete" | "snapshotState" | "snapshotGenres" | "warnings">;

function genreState(value: SnapshotGenreState | undefined): SnapshotGenreState {
  if (!value || !["unfetched", "partial", "failed", "ready"].includes(value.state)) {
    return { state: "unfetched", count: 0, checkedAt: null };
  }
  const cursor = value.cursor;
  const valid = cursor && Number.isSafeInteger(cursor.nextPage) && cursor.nextPage >= 2 &&
    typeof cursor.head === "string" && typeof cursor.boundary === "string" && typeof cursor.changed === "boolean" &&
    Array.isArray(cursor.seen) && cursor.seen.every(key => typeof key === "string") &&
    Array.isArray(cursor.signatures) && cursor.signatures.every(signature => typeof signature === "string") &&
    cursor.signatures.length === cursor.nextPage - 1;
  return {
    state: cursor && !valid ? "failed" : value.state,
    count: Number.isSafeInteger(value.count) && value.count >= 0 ? value.count : 0,
    checkedAt: typeof value.checkedAt === "string" ? value.checkedAt : null,
    ...(value.coverage === "all" || value.coverage === "prefix" ? { coverage: value.coverage } : {}),
    ...(valid ? { cursor: { ...cursor, seen: [...cursor.seen], signatures: [...cursor.signatures] } } : {}),
  };
}

class NoticeCrawlStop extends Error {
  constructor(message: string, readonly timedOut = false) { super(message); }
}

function boardNavigation(href: string, base: string) {
  const url = new URL(href, base);
  requireKoanUrl(url.href);
  if (url.searchParams.get("seqNo") || ["_eventId", "event"].some(key =>
    /^(?:read|detail|confirm|delete|update|insert|submit|register|save|displayMidoku)$/i.test(url.searchParams.get(key) || ""))) {
    throw new Error("掲示一覧のページ送りを確認できませんでした。");
  }
  return url.href;
}

async function fetchGenre(
  root: { doc: Document; url: string },
  genre: string,
  deadline: number,
  knownKeys: Set<string>,
  stopAtKnown: boolean,
  previous: SnapshotGenreState,
  checkpoint: (items: Notice[], state: SnapshotGenreState, authoritative: boolean, members?: string[]) => boolean,
): Promise<GenreResult> {
  type Page = { doc: Document; url: string; notices: Notice[]; next: string | null };
  let cursor = previous.cursor;
  const resumed = Boolean(cursor);
  let state: SnapshotGenreState = { ...previous, state: "partial", coverage: undefined, cursor };
  const pages = new Map<number, Page>();
  const visited = new Set<string>();
  const notices: Notice[] = [];
  let requests = 0, newPages = 0, knownOnlyPages = 0;
  let complete = false, warning = "";
  const save = (items: Notice[], authoritative = false) => {
    if (!checkpoint(items, state, authoritative, authoritative ? cursor?.seen : undefined)) throw new Error("掲示の途中保存に失敗したため、巡回を中断しました。");
  };
  const budget = () => {
    if (Date.now() >= deadline) throw new NoticeCrawlStop("制限時間に達したため次回へ継続します", true);
    if (requests >= MAX_BOARD_TRAVERSE_PAGES_PER_GENRE || newPages >= MAX_BOARD_PAGES_PER_GENRE) {
      throw new NoticeCrawlStop(requests + "ページで中断しました");
    }
  };
  const consume = (page: Page, number: number, verification: boolean) => {
    const items = page.notices, keys = items.map(snapshotNoticeKey), signature = JSON.stringify(keys);
    // A changed head starts a fresh pass using this response, without fetching it twice.
    if (!cursor || number === 1 && (!page.next || cursor.head !== signature || cursor.changed)) {
      cursor = { nextPage: 1, head: signature, boundary: "", seen: [], signatures: [], changed: false };
      verification = false;
    }
    if (verification && number > 1 && cursor.signatures[number - 1] !== signature) {
      const head = pages.get(1)!, firstKeys = head.notices.map(snapshotNoticeKey), firstSignature = JSON.stringify(firstKeys);
      // Keep the fetched boundary page. Reuse it when the fresh pass reaches it.
      cursor = { nextPage: 2, head: firstSignature, boundary: firstSignature,
        seen: firstKeys, signatures: [firstSignature], changed: false };
      state = { state: "partial", count: firstKeys.length, checkedAt: previous.checkedAt, cursor };
      save(items);
      return;
    }
    if (!verification) {
      if (keys.length && cursor.signatures.some((old, index) => index !== number - 1 && old === signature)) {
        state = { ...state, state: "failed", cursor: undefined };
        save(items);
        throw new Error("ページ送りが循環したため中断しました");
      }
      if (keys.some(key => cursor!.seen.includes(key))) cursor.changed = true;
      cursor.nextPage = number + 1;
      cursor.boundary = signature;
      cursor.signatures[number - 1] = signature;
    }
    cursor.seen = [...new Set([...cursor.seen, ...keys])];
    const onlyKnown = keys.length > 0 && keys.every(key => knownKeys.has(key));
    if (!verification) knownOnlyPages = onlyKnown ? knownOnlyPages + 1 : 0;
    state = { state: "partial", count: cursor.seen.length, checkedAt: previous.checkedAt, cursor };
    if (!verification && (!page.next || stopAtKnown && knownOnlyPages >= 2)) {
      const full = !page.next;
      if (!full || !cursor.changed) {
        complete = true;
        state = { state: "ready", count: cursor.seen.length, checkedAt: new Date().toISOString(), coverage: full ? "all" : "prefix" };
        save(items, full);
      } else {
        state = { ...state, cursor: undefined };
        warning = "一覧の位置ずれを検出したため、削除を保留し次回に再確認します";
        save(items);
      }
    } else {
      save(items);
    }
  };
  const read = async (url: string, number: number, verification = false): Promise<Page> => {
    budget();
    if (visited.has(url)) throw new Error("ページ送りが循環したため中断しました");
    await pause(BOARD_REQUEST_GAP_MS);
    budget();
    requests++;
    visited.add(url);
    const response = await fetchHtml(url);
    const table = findBoardTable(response.doc, false);
    const rows = table ? [...table.querySelectorAll("tr")].slice(boardHeaderRowIndex(table, false) + 1) : [];
    const expectedRows = rows.filter(row => row.querySelectorAll("td").length >= 4 && normalize(row.textContent)).length;
    const empty = expectedRows === 0 && isEmptyNoticePage(response.doc);
    const listForm = response.doc.querySelector?.("#keijiReferForm, #keijiDeleteGakuseiForm");
    if (!table && !(empty && listForm)) throw new Error("掲示一覧を確認できませんでした。");
    const items = parseNotices(response.doc, response.url);
    const anchors = [...response.doc.querySelectorAll("a")];
    const next = anchors.find(link => normalize(link.textContent) === "次へ >>");
    if (!items.length && (next || table && !empty && rows.some(row => normalize(row.textContent)))) {
      throw new Error("掲示一覧の空応答を確認できませんでした。");
    }
    if (items.length < expectedRows) {
      notices.push(...items);
      state = { ...state, state: "failed" };
      save(items);
      throw new Error("掲示一覧に解析できない行があるため、取得済み分を保持しました。");
    }
    const page: Page = { ...response, notices: items,
      next: next ? next.getAttribute("href") || response.url : null };
    pages.set(number, page);
    notices.push(...items);
    if (!items.length || !items.every(notice => knownKeys.has(snapshotNoticeKey(notice)))) newPages++;
    consume(page, number, verification);
    return page;
  };
  const jump = (page: Page, number: number): string | null => {
    for (const link of [...page.doc.querySelectorAll("a")]) {
      if (normalize(link.textContent) !== String(number)) continue;
      try { return boardNavigation(link.getAttribute("href") || "", page.url); } catch { /* Ignore non-navigation links. */ }
    }
    const head = pages.get(1);
    if (!head?.next) return null;
    let next: URL;
    try { next = new URL(head.next, head.url); } catch { return null; }
    const first = new URL(head.url);
    for (const key of ["page", "pageNo", "pageNumber", "pageIndex", "currentPage", "offset", "start", "startIndex"]) {
      const target = next.searchParams.get(key);
      if (!target || !/^\d+$/.test(target)) continue;
      const value = Number(target), current = first.searchParams.get(key);
      let start: number, step: number;
      if (current !== null && /^\d+$/.test(current)) {
        start = Number(current); step = value - start;
      } else if (/offset|start/i.test(key)) {
        if (key !== "offset" || value !== head.notices.length) continue;
        start = 0; step = value;
      } else if (value === 1 || value === 2) {
        start = value - 1; step = 1;
      } else continue;
      const position = start + (number - 1) * step;
      if (step <= 0 || !Number.isSafeInteger(position)) continue;
      next.searchParams.set(key, String(position));
      return boardNavigation(next.href, head.url);
    }
    return null;
  };
  const reach = async (number: number, verification: boolean): Promise<Page> => {
    const cached = pages.get(number);
    if (cached) {
      if (!verification && cursor?.nextPage === number) consume(cached, number, false);
      return cached;
    }
    let index = Math.max(...[...pages.keys()].filter(value => value < number));
    let page = pages.get(index)!;
    // Sequential reads always use the source's actual next link.
    const direct = number > index + 1 ? jump(page, number) : null;
    if (direct) return read(direct, number, verification);
    // An opaque next-link can only be followed through its current live flow.
    // Bridge pages are checkpointed and charged against the same request budget.
    while (index < number) {
      if (!page.next) throw new Error("掲示一覧の再開位置を確認できませんでした。");
      index++;
      const cachedStep = pages.get(index);
      if (cachedStep) {
        page = cachedStep;
        consume(page, index, index < number || verification);
      } else page = await read(boardNavigation(page.next, page.url), index, index < number || verification);
    }
    return page;
  };
  try {
    const link = [...root.doc.querySelectorAll("a")].find(item => normalize(item.textContent) === genre);
    if (!link) throw new Error(genre + "の掲示リンクを確認できませんでした。");
    const head = await read(boardNavigation(link.getAttribute("href") || "", root.url), 1, resumed);
    if (!complete && cursor && head.next) {
      const target = cursor.nextPage;
      if (resumed && target > 2) await reach(target - 1, true);
      while (!complete && state.cursor) await reach(cursor.nextPage, false);
    }
    return { notices, complete, ...(warning ? { warning } : {}) };
  } catch (error) {
    const paused = error instanceof NoticeCrawlStop;
    const cyclic = error instanceof Error && /循環|再開位置/.test(error.message);
    state = { ...state, state: paused ? "partial" : "failed", ...(cyclic ? { cursor: undefined } : {}) };
    // Keep the last successful cursor when the next page or a save fails.
    checkpoint([], state, false);
    return { notices, complete: false, warning: error instanceof Error ? error.message : "掲示の取得に失敗しました。",
      failed: !paused, stop: !paused || error.timedOut };
  }
}

export async function refreshSnapshot(
  previous: KoanData,
  onProgress?: (value: string) => void,
  onCheckpoint?: (value: SnapshotUpdate) => void,
): Promise<SnapshotUpdate> {
  requireRetryAvailable(SNAPSHOT_FAILURE_KEY, "掲示同期");
  requireCooldown(SNAPSHOT_COMPLETED_KEY, SNAPSHOT_TTL_MS, "掲示同期は6時間に1回までです。");
  requireCooldown(SNAPSHOT_ATTEMPT_KEY, 10 * 60 * 1000, "掲示同期の再試行は10分後にできます。");
  requireNoActiveLease(NOTICE_RESOLVE_LEASE_KEY, "掲示を検索中です。完了後に同期してください。");
  const release = acquireLease(SNAPSHOT_LEASE_KEY, SNAPSHOT_MAX_DURATION_MS + REQUEST_TIMEOUT_MS, "別の画面で掲示を同期中です。");
  const storedPrevious = previous;
  let root: { doc: Document; url: string };
  let owner: string | null;
  const deadline = Date.now() + SNAPSHOT_MAX_DURATION_MS;
  try {
    root = await fetchHtml(BOARD_URL);
    requireBoardRoot(root.doc);
    owner = await documentCacheOwner(root.doc);
    previous = visibleKoanData(storedPrevious, owner || storedPrevious.ownerHash);
  } catch (error) {
    const failed: KoanData = { ...storedPrevious, snapshotComplete: false, snapshotState: "failed",
      snapshotGenres: Object.fromEntries(GENRES.map(genre => [genre, genreState(storedPrevious.snapshotGenres?.[genre])])),
      warnings: ["掲示一覧の取得に失敗したため、以前のデータを保持します。"] };
    saveCache(failed);
    onCheckpoint?.(failed);
    recordFailure(SNAPSHOT_FAILURE_KEY, 10 * 60 * 1000); release(); throw error;
  }
  const snapshotGenres = Object.fromEntries(GENRES.map(genre => [genre, genreState(previous.snapshotGenres?.[genre])]));
  const snapshotGenreSyncAt = { ...(previous.snapshotGenreSyncAt || {}) };
  const snapshotGenreVersions = { ...(previous.snapshotGenreVersions || {}) };
  const confirmed = new Map<string, Set<string>>();
  let collected: Notice[] = [];
  const warnings: string[] = [];
  let snapshot: SnapshotUpdate = {
    notices: previous.notices, snapshotUpdatedAt: previous.snapshotUpdatedAt,
    snapshotVersion: previous.snapshotVersion, snapshotGenreSyncAt, snapshotGenreVersions,
    snapshotComplete: false, snapshotState: "partial", snapshotGenres, warnings,
  };
  let published = snapshot;
  const publish = () => {
    const saved = loadCache<KoanData>();
    const validSaved = saved && Array.isArray(saved.notices) && saved.notices.every(notice => {
      try { return typeof notice?.href === "string" && new URL(notice.href).origin === new URL(BASE_URL).origin; }
      catch { return false; }
    });
    const base = validSaved ? saved : previous;
    const current = visibleKoanData(base, owner || base.ownerHash);
    const retained = [...current.notices, ...collected].filter(notice =>
      !confirmed.has(notice.genre) || confirmed.get(notice.genre)!.has(snapshotNoticeKey(notice)));
    const completeScan = snapshot.snapshotComplete && GENRES.every(genre =>
      snapshotGenres[genre].state === "ready" && snapshotGenres[genre].coverage === "all");
    snapshot = { ...snapshot, notices: mergeNotices(retained, warnings, Boolean(completeScan), snapshotNoticeKey),
      snapshotGenres: Object.fromEntries(Object.entries(snapshotGenres).map(([genre, state]) => [genre, genreState(state)])),
      snapshotGenreSyncAt: { ...snapshotGenreSyncAt },
      snapshotGenreVersions: { ...snapshotGenreVersions }, warnings: [...new Set(warnings)] };
    const owned = applyCacheOwnership(base, { ...current, ...snapshot }, owner,
      completeScan ? ["notices"] : [], KOAN_OWNER_RESOURCES, ["notices"]);
    published = { ...snapshot, ...Object.fromEntries(KOAN_OWNER_RESOURCES.notices.map(key => [key, owned[key]])),
      ownerHash: owned.ownerHash, resourceOwners: owned.resourceOwners, pendingResources: owned.pendingResources, retainedResources: owned.retainedResources } as SnapshotUpdate;
    const result = saveCache(owned);
    if (!result.ok) {
      warnings.push("掲示の途中保存に失敗したため、巡回を中断しました。");
      snapshot = { ...snapshot, snapshotComplete: false, snapshotState: "failed",
        snapshotUpdatedAt: previous.snapshotUpdatedAt, snapshotVersion: previous.snapshotVersion, warnings: [...new Set(warnings)] };
    }
    onCheckpoint?.(published);
    return result.ok;
  };
  try {
    safeStorageSet(SNAPSHOT_ATTEMPT_KEY, String(Date.now()));
    let complete = true, failed = false;
    for (const [index, genre] of GENRES.entries()) {
      onProgress?.(String(index + 1) + "/" + GENRES.length + " " + genre);
      const progress = snapshotGenres[genre];
      if (previous.snapshotComplete === false && !progress.cursor && progress.state !== "failed" && progress.state !== "partial" &&
          snapshotGenreVersions[genre] === NOTICE_SNAPSHOT_VERSION &&
          isFresh(snapshotGenreSyncAt[genre], SNAPSHOT_TTL_MS)) {
        snapshotGenres[genre] = { ...progress, state: "ready", checkedAt: snapshotGenreSyncAt[genre],
          count: previous.notices.filter(notice => notice.genre === genre).length };
        continue;
      }
      const canResume = previous.snapshotVersion === NOTICE_SNAPSHOT_VERSION || previous.snapshotComplete === false;
      const knownKeys = new Set(
        (canResume ? previous.notices : []).filter(notice => notice.genre === genre).map(snapshotNoticeKey),
      );
      const knownComplete = !progress.cursor && progress.state !== "failed" && progress.state !== "partial" &&
        (previous.snapshotVersion === NOTICE_SNAPSHOT_VERSION && previous.snapshotComplete !== false ||
          snapshotGenreVersions[genre] === NOTICE_SNAPSHOT_VERSION);
      const result = await fetchGenre(root, genre, deadline, knownKeys, knownComplete, progress,
        (items, state, authoritative, members) => {
          collected = mergeNotices([...collected, ...items], undefined, false, snapshotNoticeKey);
          snapshotGenres[genre] = state;
          if (state.state === "ready") {
            snapshotGenreSyncAt[genre] = state.checkedAt!;
            snapshotGenreVersions[genre] = NOTICE_SNAPSHOT_VERSION;
          }
          if (authoritative) {
            confirmed.set(genre, new Set(members));
          }
          return publish();
        });
      if (!result.complete) {
        complete = false;
        warnings.push(genre + ": " + (result.warning || "一部未取得です"));
      }
      failed ||= Boolean(result.failed);
      if (result.stop) break;
      await pause(BOARD_REQUEST_GAP_MS);
      if (Date.now() >= deadline && index < GENRES.length - 1) {
        complete = false;
        warnings.push("制限時間に達したため次回へ継続します");
        break;
      }
    }
    snapshot = { ...snapshot, snapshotComplete: complete, snapshotState: complete ? "ready" : failed ? "failed" : "partial",
      snapshotUpdatedAt: complete ? new Date().toISOString() : previous.snapshotUpdatedAt,
      snapshotVersion: complete ? NOTICE_SNAPSHOT_VERSION : previous.snapshotVersion };
    if (!publish()) complete = false;
    if (complete) safeStorageSet(SNAPSHOT_COMPLETED_KEY, String(Date.now()));
    if (failed || snapshot.snapshotState === "failed") recordFailure(SNAPSHOT_FAILURE_KEY, 10 * 60 * 1000);
    else safeStorageRemove(SNAPSHOT_FAILURE_KEY);
    return published;
  } catch (error) {
    snapshot = { ...snapshot, snapshotComplete: false, snapshotState: "failed" };
    publish();
    recordFailure(SNAPSHOT_FAILURE_KEY, 10 * 60 * 1000);
    throw error;
  } finally {
    onProgress?.("");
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

function cacheNoticeUrl(key: string, url: string | null) {
  const cache = readNoticeUrlCache();
  const now = Date.now();
  for (const [cachedKey, entry] of Object.entries(cache)) {
    const expiresAt = Number(entry?.expiresAt);
    if (!entry || !Number.isFinite(expiresAt) || expiresAt <= now) delete cache[cachedKey];
  }
  cache[key] = {
    url,
    expiresAt: now + (url ? NOTICE_URL_TTL_MS : NOTICE_URL_FAILURE_TTL_MS),
  };
  safeStorageSet(NOTICE_URL_CACHE_KEY, JSON.stringify(cache));
}

async function findNoticeUrl(
  notice: Notice,
  snapshotNotices: Notice[],
): Promise<string | null> {
  requireRetryAvailable(NOTICE_RESOLVE_FAILURE_KEY, "掲示の検索");
  requireNoActiveLease(SNAPSHOT_LEASE_KEY, "掲示同期中です。完了後に掲示を開いてください。");
  const release = acquireLease(NOTICE_RESOLVE_LEASE_KEY, NOTICE_RESOLVE_MAX_DURATION_MS + REQUEST_TIMEOUT_MS, "別の掲示を検索中です。");
  try {
    const deadline = Date.now() + NOTICE_RESOLVE_MAX_DURATION_MS;
    const target = noticeKey(notice);
    cleanupNoticeResolveAttempts();
    safeStorageSet(`${NOTICE_RESOLVE_ATTEMPT_PREFIX}${target}`, String(Date.now()));
    const snapshotMatch = snapshotNotices.find(
      (candidate) => noticeKey(candidate) === target && candidate.live && candidate.href,
    );
    if (snapshotMatch) {
      safeStorageRemove(NOTICE_RESOLVE_FAILURE_KEY);
      return snapshotMatch.href;
    }

    const root = await fetchHtml(BOARD_URL);
    const unreadMatch = parseNotices(root.doc, root.url, true).find(
      (candidate) => noticeKey(candidate) === target,
    );
    if (unreadMatch) {
      safeStorageRemove(NOTICE_RESOLVE_FAILURE_KEY);
      return unreadMatch.href;
    }

    const genreLink = [...root.doc.querySelectorAll("a")].find(
      (item) => normalize(item.textContent) === notice.genre,
    );
    if (!genreLink) {
      safeStorageRemove(NOTICE_RESOLVE_FAILURE_KEY);
      return null;
    }

    let page = await fetchHtml(
      new URL(genreLink.getAttribute("href") || "", root.url).href,
    );
    const visited = new Set<string>();
    for (let index = 0; index < MAX_BOARD_PAGES_PER_GENRE; index += 1) {
      const match = parseNotices(page.doc, page.url).find(
        (candidate) => noticeKey(candidate) === target,
      );
      if (match) {
        safeStorageRemove(NOTICE_RESOLVE_FAILURE_KEY);
        return match.href;
      }
      const next = [...page.doc.querySelectorAll("a")].find(
        (item) => normalize(item.textContent) === "次へ >>",
      );
      if (!next || index === MAX_BOARD_PAGES_PER_GENRE - 1) break;
      const nextUrl = new URL(next.getAttribute("href") || "", page.url).href;
      if (visited.has(nextUrl)) break;
      visited.add(nextUrl);
      await pause(BOARD_REQUEST_GAP_MS);
      requireTimeBudget(deadline, "掲示の検索は1分で中断しました。掲示板から直接開いてください。");
      page = await fetchHtml(nextUrl);
    }
    safeStorageRemove(NOTICE_RESOLVE_FAILURE_KEY);
    return null;
  } catch (error) {
    recordFailure(NOTICE_RESOLVE_FAILURE_KEY);
    throw error;
  } finally {
    release();
  }
}

/** Already resolved links never wait for authentication, a crawl, or its lease. */
export function getKnownNoticeUrl(notice: Notice, snapshotNotices: Notice[] = []): string | null {
  const key = noticeKey(notice);
  const live = notice.live && notice.href ? notice : snapshotNotices.find(candidate =>
    candidate.live && candidate.href && noticeKey(candidate) === key);
  const cached = live ? undefined : readNoticeUrlCache()[key];
  const url = live?.href || (cached && cached.expiresAt > Date.now() ? cached.url : null);
  if (!url) return null;
  try { requireKoanUrl(url); return url; }
  catch { return null; }
}

export async function resolveNoticeUrl(
  notice: Notice,
  snapshotNotices: Notice[] = [],
): Promise<string | null> {
  const knownUrl = getKnownNoticeUrl(notice, snapshotNotices);
  if (knownUrl) return knownUrl;
  cleanupNoticeResolveAttempts();
  const key = noticeKey(notice);
  const cached = readNoticeUrlCache()[key];
  if (cached && cached.expiresAt > Date.now() && cached.url === null) {
    // A failed lookup is a real, short-lived negative cache entry. Treating it
    // as a miss makes repeated clicks scan the same board pages indefinitely.
    return null;
  }
  if (cached && cached.expiresAt > Date.now() && typeof cached.url === "string") {
    try {
      requireKoanUrl(cached.url);
      return cached.url;
    } catch {
      // Ignore stale or malformed entries written by an older version.
    }
  }
  const existing = noticeResolveRequests.get(key);
  if (existing) return existing;
  requireCooldown(
    `${NOTICE_RESOLVE_ATTEMPT_PREFIX}${key}`,
    NOTICE_RESOLVE_ATTEMPT_TTL_MS,
    "この掲示を開く操作は10秒後に再試行できます。",
  );
  const request = findNoticeUrl(notice, snapshotNotices)
    .then((url) => {
      if (url) requireKoanUrl(url);
      cacheNoticeUrl(key, url);
      return url;
    });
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

function parseGradeHistory(doc: Document): GradeHistoryItem[] {
  const table = findTable(doc, ["時間割コード", "開講科目名", "教員氏名", "評語", "合否"]);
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

function parseCreditCourses(doc: Document): CreditCourse[] {
  const table = findTable(doc, ["科目詳細区分", "科目小区分", "科目名", "単位数", "合否"]);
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

function parseCreditsTotal(doc: Document) {
  const heading = [...doc.querySelectorAll("th")].find(
    (cell) => normalize(cell.textContent) === "修得単位数",
  );
  if (!heading) return null;
  const value = normalize(heading.nextElementSibling?.textContent);
  return value ? parseNumber(value) : null;
}

function parseTermGpas(doc: Document): TermGpa[] {
  const table = findTable(doc, ["年度", "学期", "ＧＰＡ", "計算日時"]);
  return directRows(table)
    .map(cells)
    .filter((row) => row.length >= 3)
    .map((row) => ({ year: row[0], term: row[1], gpa: row[2] }));
}

function parseCumulativeGpa(doc: Document) {
  const table = [...doc.querySelectorAll("table")].find((candidate) => {
    const headers = [...candidate.querySelectorAll("th")].map((cell) =>
      normalize(cell.textContent),
    );
    return headers.includes("ＧＰＡ") && headers.includes("計算日時") && !headers.includes("年度");
  });
  return table ? cells(directRows(table)[0] || table)[0] || "" : "";
}

function groupCredits(courses: CreditCourse[]): CreditGroup[] {
  const groups = new Map<string, CreditCourse[]>();
  for (const course of courses) {
    groups.set(course.minorCategory, [...(groups.get(course.minorCategory) || []), course]);
  }
  return [...groups.entries()]
    .map(([name, items]) => ({
      name,
      credits: items.reduce((sum, item) => sum + item.credits, 0),
      courses: items,
    }))
    .sort((a, b) => b.credits - a.credits || a.name.localeCompare(b.name, "ja"));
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
  if (!findTable(gradeHistory.doc, ["時間割コード", "開講科目名", "教員氏名", "評語", "合否"])) {
    throw new Error("履修成績の表を確認できませんでした。以前の成績データを保持します。");
  }
  onProgress?.("単位修得状況を取得中");
  const creditStatus = await submitFullRangeFlow(CREDIT_STATUS_URL, gradeHistory.tabId);
  if (!findTable(creditStatus.doc, ["科目詳細区分", "科目小区分", "科目名", "単位数", "合否"])) {
    throw new Error("単位修得状況の表を確認できませんでした。以前の成績データを保持します。");
  }
  const courses = parseCreditCourses(creditStatus.doc).filter(isEarnedCredit);
  const gradeOwner = await documentCacheOwner(gradeHistory.doc);
  const creditOwner = await documentCacheOwner(creditStatus.doc);
  if (gradeOwner && creditOwner && gradeOwner !== creditOwner) throw new Error("取得中にアカウントが変わったため、以前の成績を保持します。");
  const next: GradeData = {
    creditsTotal: parseCreditsTotal(creditStatus.doc),
    cumulativeGpa: parseCumulativeGpa(creditStatus.doc),
    termGpas: parseTermGpas(creditStatus.doc),
    groups: groupCredits(courses),
    courses,
    history: parseGradeHistory(gradeHistory.doc),
    updatedAt: new Date().toISOString(),
  };
  return applyCacheOwnership(loadGradesCache<GradeData>() || next, next, gradeOwner || creditOwner,
    ["grades"], { grades: ["creditsTotal", "cumulativeGpa", "termGpas", "groups", "courses", "history", "updatedAt"] });
  } finally {
    release();
  }
}
