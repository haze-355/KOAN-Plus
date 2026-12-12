import { restoreCleAnnouncements, sortedAnnouncements } from "./cle-cache";
import { MANUAL_REFRESH_TTL_MS } from "./sync";
import { applyCacheOwnership, hashCacheOwner, ownerView, resourceOwner, type CacheOwnership } from "./cache-owner";
import { crawlCleList, type CleListCrawl } from "./cle-crawl";
import { httpFailure, isAuthenticationError, pageFailure, requestFailure, responseFailure, type FailureKind, type FailureResponse } from "./request-error";
import {
  CLE_MATERIALS_CACHE_KEY,
  loadCleMaterialsCache,
  loadCleCache,
  saveCleCache,
  saveCleMaterialsCache,
} from "./storage";

export { compactCleCache, restoreCleAnnouncements } from "./cle-cache";

const CLE_ORIGIN = "https://www.cle.osaka-u.ac.jp";
const API_ORIGIN = `${CLE_ORIGIN}/learn/api`;
const REQUEST_TIMEOUT_MS = 30 * 1000;
const CLE_REFRESH_DEADLINE_MS = 120 * 1000;
const REQUEST_RETRY_LIMIT = 2;
const RETRY_BASE_DELAY_MS = 500;
const RETRY_MAX_DELAY_MS = 10 * 1000;
const MAX_RESPONSE_TEXT_LENGTH = 10 * 1024 * 1024;
const MAX_MESSAGE_PAGES = 8;
const MESSAGE_PAGE_SIZE = 100;
const MESSAGE_SUMMARY_PATH = "/learn/api/v1/messages/summary";
const MESSAGE_SUMMARY_FIELDS = "courseId,courseName,numUnreadMessages";
const TASK_STATUS_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const TASK_STATUS_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
const NORMAL_STATUS_TASK_LIMIT = 6;
const MAX_STATUS_TASK_LIMIT = 12;
const MAX_STATUS_COURSES_PER_REFRESH = 12;
const GRADED_STATUS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MAX_ANNOUNCEMENT_COURSES_PER_REFRESH = 12;
// Material lists are intentionally kept usable for longer than the dashboard
// summary. Opening a course should be cache-first; an explicit "再取得" is
// available when the user needs to verify the latest list immediately.
const MATERIALS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
export const MATERIALS_CACHE_MAX_COURSES = 50;
export const MATERIALS_CACHE_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const MATERIALS_CACHE_RETRY_MAX_COURSES = 25;
const MATERIALS_PAGE_SIZE = 100;
const MAX_MATERIAL_FOLDER_DEPTH = 8;
const MAX_API_PAGES = 100;
const MATERIAL_FETCH_CONCURRENCY = 3;
const SYNC_CONCURRENCY = 3;
const CLE_LEASE_KEY = "koan-plus-cle-refresh-lease-v1";
const CLE_ATTEMPT_KEY = "koan-plus-cle-refresh-attempt-v1";
const CLE_FAILURE_KEY = "koan-plus-cle-refresh-failure-v1";
const CLE_COURSES_FAILURE_KEY = "koan-plus-cle-courses-failure-v1";
const CLE_TASKS_FAILURE_KEY = "koan-plus-cle-tasks-failure-v1";
const CLE_MESSAGES_FAILURE_KEY = "koan-plus-cle-messages-failure-v1";
const CLE_TASK_SCOPE_VERSION = 3;
export const CLE_TASKS_TTL_MS = 10 * 60 * 1000;
export const CLE_MESSAGES_TTL_MS = 15 * 60 * 1000;
export const CLE_MESSAGES_FOCUSED_TTL_MS = 5 * 60 * 1000;
export const CLE_COURSES_TTL_MS = 24 * 60 * 60 * 1000;
export const CLE_TASK_STATUSES_TTL_MS = 30 * 60 * 1000;
export const CLE_ANNOUNCEMENTS_TTL_MS = 2 * 60 * 60 * 1000;

export const CLE_MESSAGES_URL = `${CLE_ORIGIN}/ultra/messages`;
export const CLE_CALENDAR_URL = `${CLE_ORIGIN}/ultra/calendar`;

export type CleTaskStatus =
  | "未着手"
  | "一時保存"
  | "提出済み"
  | "採点済み"
  | "期限切れ"
  | "状態不明";

export type CleTask = {
  id: string;
  courseId: string;
  courseName: string;
  title: string;
  dueAt: string | null;
  status: CleTaskStatus;
  score?: number;
  possibleScore?: number;
  statusUpdatedAt?: string | null;
  statusSource?: "published-grade" | "grade-status" | "attempt" | "empty-attempts" | "unknown";
  statusFailureCount?: number;
  statusNextRetryAt?: number;
};

export type CleMessageCourse = {
  courseId: string;
  courseName: string;
  unreadCount: number;
};

export type CleCourse = {
  courseId: string;
  displayId: string;
  timetableCode: string;
  name: string;
  available?: boolean;
  userId?: string;
  mergedCourses?: Array<Pick<CleCourse, "displayId" | "timetableCode" | "name">>;
};

export type CleAnnouncement = {
  id: string;
  courseId: string;
  courseName: string;
  title: string;
  body: string;
  created: string;
};

export type CleAnnouncementCourseCache = {
  announcements: CleAnnouncement[];
  updatedAt: string | null;
  failureCount?: number;
  nextRetryAt?: number;
};

export type CleMaterial = {
  id: string;
  contentId: string;
  attachmentId: string;
  title: string;
  fileName: string;
  mimeType: string;
  size: number;
  addedAt: string;
  folderPath: string[];
  folderIds?: string[];
  downloadUrl: string;
};

export type CleMaterialList = CacheOwnership & {
  courseId: string;
  materials: CleMaterial[];
  updatedAt: string;
  complete?: boolean;
  warnings?: string[];
  crawl?: MaterialCrawl;
  unownedCrawl?: MaterialCrawl;
  unownedHistory?: MaterialCrawl[];
};

type MaterialCrawl = {
  version: 1;
  ownerHash?: string;
  queue: Array<{ contentId: string | null; path: string[]; ids?: string[]; depth: number }>;
  doneContents: string[];
  doneFolders: string[];
  materials: CleMaterial[];
  pages: Record<string, CleListCrawl>;
  documents: Array<[string, CleDocumentStub]>;
  stable: boolean;
  retryAt?: number;
};
const MATERIAL_OWNER_RESOURCES = { materials: ["materials", "updatedAt", "complete", "warnings", "crawl"] } as const;

export type CleData = CacheOwnership & {
  courses: CleCourse[];
  tasks: CleTask[];
  messages: CleMessageCourse[];
  unreadMessages: number;
  announcements?: CleAnnouncement[];
  updatedAt: string | null;
  tasksUpdatedAt: string | null;
  messagesUpdatedAt: string | null;
  messagesNextPage?: string | null;
  messagesComplete?: boolean;
  messagesPendingCount?: number;
  messagesPaginationVersion?: number;
  coursesUpdatedAt: string | null;
  taskStatusesUpdatedAt: string | null;
  taskScopeVersion?: number;
  taskStatusCursor?: number;
  announcementsUpdatedAt?: string | null;
  announcementCourses?: Record<string, CleAnnouncementCourseCache>;
  announcementsPendingCount?: number;
  taskStatusPendingCount?: number;
  warnings?: string[];
  listCrawls?: Record<string, CleListCrawl>;
  listCrawlHistory?: Record<string, CleListCrawl[]>;
};

export const CLE_OWNER_RESOURCES = {
  courses: ["courses", "coursesUpdatedAt"],
  tasks: ["tasks", "tasksUpdatedAt", "taskStatusesUpdatedAt", "taskStatusCursor", "taskStatusPendingCount"],
  messages: ["messages", "unreadMessages", "messagesUpdatedAt", "messagesNextPage", "messagesComplete", "messagesPendingCount", "messagesPaginationVersion"],
  announcements: ["announcements", "announcementsUpdatedAt", "announcementCourses", "announcementsPendingCount"],
} as const;

export function visibleCleData(data: CleData) {
  return ownerView(data, EMPTY_CLE_DATA, CLE_OWNER_RESOURCES);
}

export const EMPTY_CLE_DATA: CleData = {
  courses: [],
  tasks: [],
  messages: [],
  unreadMessages: 0,
  announcements: [],
  updatedAt: null,
  tasksUpdatedAt: null,
  messagesUpdatedAt: null,
  messagesNextPage: null,
  messagesComplete: true,
  messagesPendingCount: 0,
  coursesUpdatedAt: null,
  taskStatusesUpdatedAt: null,
  taskScopeVersion: CLE_TASK_SCOPE_VERSION,
  taskStatusCursor: 0,
  announcementsUpdatedAt: null,
  announcementCourses: {},
  announcementsPendingCount: 0,
  taskStatusPendingCount: 0,
  warnings: [],
};

function cachedAnnouncementCourses(data?: CleData | null) {
  const cache = { ...data?.announcementCourses };
  for (const item of data?.announcements || []) {
    if (!item?.courseId || data?.announcementCourses?.[item.courseId]) continue;
    const legacy = cache[item.courseId] ??= { announcements: [], updatedAt: null };
    legacy.announcements.push(item);
  }
  return cache;
}

type CleTabResponse = {
  ok: boolean;
  status: number;
  text?: string;
  url?: string;
  retryAfterMs?: number | string;
  retryAfter?: string;
  contentDisposition?: string;
  contentType?: string;
};

type CleTabMessage = FailureResponse & {
  ok: boolean;
  response?: CleTabResponse;
  error?: string;
  downloadId?: number;
  files?: Array<{ url: string; fileName: string; contentId?: string }>;
  heads?: Array<{ url: string; ok: boolean; contentDisposition: string; contentType: string }>;
};

type JsonRecord = Record<string, unknown>;
export type CleActiveCourse = {
  code: string;
  title: string;
  year: string;
};
type CleRefreshOptions = {
  activeCourses?: CleActiveCourse[];
  priorityCourseCode?: string;
  messagesFocused?: boolean;
  refreshRecent?: boolean;
  bypassBackoff?: boolean;
};

const jsonRequests = new Map<string, Promise<unknown>>();
const materialRequests = new Map<string, Promise<CleMaterialList>>();
const downloadRequests = new Map<string, Promise<number>>();

type CleRefreshContext = {
  deadlineAt: number;
  ownerHash?: string | null;
  ownerConflict?: boolean;
  persistLists?: boolean;
  partialLists?: Set<string>;
  listErrors?: Map<string, unknown>;
  requiresOwner?: boolean;
  taskOwnerHash?: string;
  listStore?: { read: (url: string) => CleListCrawl | undefined; save: (url: string, state: CleListCrawl) => boolean };
};

class CleRequestSemaphore {
  private readonly limit: number;
  private active = 0;
  private queue: Array<{ slots: number; start: () => void }> = [];

  constructor(limit: number) {
    this.limit = Math.max(1, Math.floor(limit) || 1);
  }

  private drain() {
    while (this.queue.length && this.active + this.queue[0].slots <= this.limit) {
      const { slots, start } = this.queue.shift()!;
      this.active += slots;
      start();
    }
  }

  async run<T>(
    task: (holdUntil: (request: Promise<unknown>) => void) => Promise<T>,
    context?: CleRefreshContext,
    requestedSlots = 1,
  ): Promise<T> {
    ensureRefreshTime(context);
    const slots = Math.max(1, Math.min(this.limit, Math.floor(requestedSlots) || 1));
    await new Promise<void>((resolve, reject) => {
      const ticket = {
        slots,
        start: () => {
          if (timer !== undefined) globalThis.clearTimeout(timer);
          resolve();
        },
      };
      const timer = context && globalThis.setTimeout(() => {
        const index = this.queue.indexOf(ticket);
        if (index >= 0) this.queue.splice(index, 1);
        reject(new CleDeadlineError());
        this.drain();
      }, refreshRemaining(context));
      this.queue.push(ticket);
      this.drain();
    });
    let inFlight: Promise<unknown> | undefined;
    const release = () => {
      this.active -= slots;
      this.drain();
    };
    try {
      ensureRefreshTime(context);
      return await task((request) => { inFlight = request; });
    } finally {
      // A caller deadline can expire before the background GET settles.
      if (inFlight) void inFlight.then(release, release);
      else release();
    }
  }
}

// All JSON reads share one cap, including a materials modal opened mid-refresh.
const cleRequests = new CleRequestSemaphore(Math.min(SYNC_CONCURRENCY, MATERIAL_FETCH_CONCURRENCY));

class CleRequestError extends Error {
  readonly kind: FailureKind;
  readonly status: number;
  readonly retryAfterMs: number;
  readonly retryable: boolean;

  constructor(
    message: string,
    options: {
      status?: number;
      retryAfterMs?: number;
      retryable?: boolean;
      cause?: unknown;
      kind?: FailureKind;
    } = {},
  ) {
    super(message);
    this.name = "CleRequestError";
    const cause = options.cause as Partial<FailureResponse> | undefined;
    this.status = options.status || cause?.status || 0;
    this.kind = options.kind || cause?.kind || httpFailure(this.status)?.kind || "network";
    this.retryAfterMs = Math.max(0, options.retryAfterMs || 0, (cause?.retryAt || 0) - Date.now());
    this.retryable = options.retryable ?? (this.status ? isRetryableStatus(this.status) : this.kind === "network");
  }
}

class CleDeadlineError extends Error {
  constructor() {
    super("CLE更新の全体期限に達したため、取得できたデータだけを保持しました。");
    this.name = "CleDeadlineError";
  }
}

class ClePartialResultsError extends Error {
  readonly results: JsonRecord[];

  constructor(message: string, results: JsonRecord[]) {
    super(message);
    this.name = "ClePartialResultsError";
    this.results = results;
  }
}

function isRetryableStatus(status: number) {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function parseRetryAfter(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, value);
  }
  if (typeof value !== "string") return 0;
  const normalized = value.trim();
  if (!normalized) return 0;
  const seconds = Number(normalized);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const timestamp = Date.parse(normalized);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : 0;
}

function refreshRemaining(context?: CleRefreshContext) {
  return context ? Math.max(0, context.deadlineAt - Date.now()) : Number.POSITIVE_INFINITY;
}

function ensureRefreshTime(context?: CleRefreshContext) {
  if (context && refreshRemaining(context) <= 0) throw new CleDeadlineError();
}

function retryDelay(error: CleRequestError, attempt: number) {
  if (error.retryAfterMs > 0) return error.retryAfterMs;
  const exponential = Math.min(
    RETRY_MAX_DELAY_MS,
    RETRY_BASE_DELAY_MS * (2 ** attempt),
  );
  // A small jitter prevents several tabs/courses from retrying in lockstep.
  const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(exponential / 2)));
  return Math.min(
    RETRY_MAX_DELAY_MS,
    exponential + jitter,
  );
}

async function waitForRetry(milliseconds: number, context?: CleRefreshContext) {
  ensureRefreshTime(context);
  const delay = Math.min(milliseconds, refreshRemaining(context));
  if (delay <= 0) throw new CleDeadlineError();
  await new Promise<void>((resolve) => {
    globalThis.setTimeout(resolve, delay);
  });
  ensureRefreshTime(context);
}

function readCoordinationValue(key: string) {
  try {
    return globalThis.localStorage?.getItem(key) || null;
  } catch {
    // Coordination state is advisory. A blocked or unavailable Web Storage
    // must not turn an otherwise usable CLE response into a sync failure.
    return null;
  }
}

function writeCoordinationValue(key: string, value: string) {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return false;
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function removeCoordinationValue(key: string) {
  try {
    globalThis.localStorage?.removeItem(key);
  } catch {
    // Best effort: stale coordination state is preferable to failing data
    // acquisition when storage is unavailable or quota-restricted.
  }
}

function readTimestamp(key: string) {
  const value = Number.parseInt(readCoordinationValue(key) || "", 10);
  return Number.isFinite(value) ? value : 0;
}

function timestampValue(value: string | null | undefined) {
  const timestamp = value ? new Date(value).getTime() : 0;
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function isFresh(value: string | null | undefined, ttl: number) {
  return isFreshAt(value, ttl, Date.now());
}

function isFreshAt(
  value: string | null | undefined,
  ttl: number,
  now: number,
) {
  const timestamp = timestampValue(value);
  const age = now - timestamp;
  return timestamp > 0 && age >= 0 && age < ttl;
}

function clePartUpdatedAt(previous: CleData | null | undefined, key: keyof Pick<
  CleData,
  "coursesUpdatedAt" | "tasksUpdatedAt" | "messagesUpdatedAt" | "taskStatusesUpdatedAt" | "announcementsUpdatedAt"
>) {
  if (previous && key in previous) {
    return (previous[key] as string | null) || null;
  }
  return previous?.updatedAt || null;
}

function latestTimestamp(values: Array<string | null | undefined>) {
  const latest = Math.max(0, ...values.map(timestampValue));
  return latest ? new Date(latest).toISOString() : null;
}

export function isCleCacheFresh(data: CleData, refreshRecent = false) {
  data = visibleCleData(data);
  if (data.taskScopeVersion !== CLE_TASK_SCOPE_VERSION) return false;
  if (data.courses?.length && !data.courses.some((c) => "available" in c)) {
    return false;
  }
  const hasAnnouncementScope = Boolean(
    data.announcementsUpdatedAt ||
    (data.announcements?.length || 0) > 0 ||
    Object.keys(data.announcementCourses || {}).length > 0,
  );
  const pendingStatuses = data.taskStatusPendingCount || 0;
  const statusSelection = pendingStatuses ? selectTaskStatusTargets(data.tasks, { force: false }) : null;
  return (
    isFresh(clePartUpdatedAt(data, "coursesUpdatedAt"), CLE_COURSES_TTL_MS) &&
    isFresh(clePartUpdatedAt(data, "tasksUpdatedAt"), refreshRecent ? MANUAL_REFRESH_TTL_MS : CLE_TASKS_TTL_MS) &&
    isFresh(clePartUpdatedAt(data, "messagesUpdatedAt"), refreshRecent ? MANUAL_REFRESH_TTL_MS : CLE_MESSAGES_TTL_MS) &&
    data.messagesComplete !== false &&
    (data.messagesPendingCount || 0) === 0 &&
    (statusSelection
      ? statusSelection.candidateCount > 0 && statusSelection.targets.length === 0
      : isFresh(clePartUpdatedAt(data, "taskStatusesUpdatedAt"), refreshRecent ? MANUAL_REFRESH_TTL_MS : CLE_TASK_STATUSES_TTL_MS)) &&
    (data.announcementsPendingCount || 0) === 0 &&
    (!hasAnnouncementScope || isFresh(
      clePartUpdatedAt(data, "announcementsUpdatedAt"),
      CLE_ANNOUNCEMENTS_TTL_MS,
    ))
  );
}

type FailureState = {
  count: number;
  nextRetryAt: number;
};

function readFailureState(key: string): FailureState {
  try {
    const state = JSON.parse(readCoordinationValue(key) || "{}") as Partial<FailureState>;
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

function retryAvailable(key: string) {
  return readFailureState(key).nextRetryAt <= Date.now();
}

function recordFailure(key: string, retryAfterMs = 0) {
  const previous = readFailureState(key);
  const count = previous.count + 1;
  const base = Math.min(60 * 60 * 1000, 60 * 1000 * (2 ** Math.min(count - 1, 6)));
  const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(base / 4)));
  const delay = Math.max(Math.min(60 * 60 * 1000, base + jitter), retryAfterMs);
  writeCoordinationValue(key, JSON.stringify({
    count,
    nextRetryAt: Date.now() + delay,
  }));
}

function retryAfterFromError(error: unknown) {
  return error instanceof CleRequestError ? error.retryAfterMs : 0;
}

function acquireLease() {
  const now = Date.now();
  if (readTimestamp(CLE_LEASE_KEY) > now) {
    throw new Error("別の画面でCLEを更新中です。");
  }
  const leaseValue = `${now + CLE_REFRESH_DEADLINE_MS + REQUEST_TIMEOUT_MS}:${Math.random().toString(36).slice(2)}`;
  const release = () => {
    if (readCoordinationValue(CLE_LEASE_KEY) === leaseValue) {
      removeCoordinationValue(CLE_LEASE_KEY);
    }
  };
  // A failed write disables the cross-tab lease. Still return a guarded
  // release function in case a host implementation threw after mutating its
  // backing store.
  if (writeCoordinationValue(CLE_LEASE_KEY, leaseValue)) {
    let verified: string | null | undefined;
    try {
      verified = globalThis.localStorage?.getItem(CLE_LEASE_KEY);
    } catch {
      // Coordination remains best effort if reading storage itself fails.
      return release;
    }
    if (verified !== leaseValue) throw new Error("別の画面でCLEを更新中です。");
  }
  return release;
}

function requireCooldown(key: string, milliseconds: number, message: string) {
  if (Date.now() - readTimestamp(key) < milliseconds) throw new Error(message);
}

function requireCleApiUrl(url: string) {
  const parsed = new URL(url);
  if (parsed.origin !== CLE_ORIGIN || !parsed.pathname.startsWith("/learn/api/")) {
    throw new Error("CLE API以外への通信は許可されていません。");
  }
}

function isCleAuthenticationError(error: unknown) {
  return isAuthenticationError(error);
}

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" ? (value as JsonRecord) : {};
}

function asString(value: unknown) {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown) {
  const parsed = typeof value === "number"
    ? value
    : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

function finiteNumber(value: unknown) {
  const parsed = typeof value === "number"
    ? value
    : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

function asBoolean(value: unknown) {
  return value === true || String(value).toLowerCase() === "true";
}

function results(value: unknown) {
  const items = asRecord(value).results;
  return Array.isArray(items) ? items.map(asRecord) : [];
}

function requiredResults(value: unknown, label: string) {
  const items = asRecord(value).results;
  if (!Array.isArray(items)) {
    throw new Error(`${label}の応答形式を確認できませんでした。以前のデータを保持します。`);
  }
  return items.map(asRecord);
}

function pagingNextUrl(value: unknown) {
  const paging = asRecord(asRecord(value).paging);
  return asString(paging.nextPage);
}

function courseCodeFromDisplayId(value: string) {
  return value.match(/^\d{4}-\d{2}-(\d{6})-/)?.[1] || "";
}

function courseYearFromDisplayId(value: string) {
  return value.match(/^(\d{4})-/)?.[1] || "";
}

function cleanCourseName(value: string) {
  const withoutCode = value.replace(/^[^:]+:\s*\d+\s*/, "");
  const japanese = withoutCode.split(/\s*\/\s*/)[0];
  return japanese
    .replace(/^【取消】/, "")
    .replace(/\s*【[^】]*】/g, "")
    .replace(/[ 　]+/g, "")
    .toLowerCase();
}

type NamedCourse = { course: CleCourse; name: string };

function courseMatchesCode(course: CleCourse, code?: string) {
  return Boolean(code && (course.timetableCode === code || course.mergedCourses?.some((child) => child.timetableCode === code)));
}

function* courseNameFragments(name: string) {
  for (let start = 0; start < name.length; start += 1) {
    for (let end = start + 1; end <= name.length; end += 1) {
      yield name.slice(start, end);
    }
  }
}

function indexCourseNames(courses: NamedCourse[]) {
  const wholeNames = new Map<string, number>();
  const fragments = new Map<string, number>();
  courses.forEach(({ name }, index) => {
    if (!name || wholeNames.has(name)) return;
    wholeNames.set(name, index);
    for (const fragment of courseNameFragments(name)) {
      if (!fragments.has(fragment)) fragments.set(fragment, index);
    }
  });
  return (name: string) => {
    // Preserve the first course for either direction of the substring match.
    let first = fragments.get(name) ?? Infinity;
    for (const fragment of courseNameFragments(name)) {
      first = Math.min(first, wholeNames.get(fragment) ?? Infinity);
    }
    return courses[first]?.course;
  };
}

export function resolveActiveCleCourses(
  courses: CleCourse[],
  activeCourses: CleActiveCourse[],
) {
  if (!activeCourses.length) return [];
  type YearCourses = { all: NamedCourse[]; byCode: Map<string, NamedCourse[]> };
  const byYear = new Map<string, YearCourses>();
  for (const course of courses) {
    if (course.available === false) continue;
    for (const identity of [course, ...(course.mergedCourses || [])]) {
      const year = courseYearFromDisplayId(identity.displayId);
      let bucket = byYear.get(year);
      if (!bucket) {
        bucket = { all: [], byCode: new Map() };
        byYear.set(year, bucket);
      }
      const entry = { course, name: cleanCourseName(identity.name) };
      bucket.all.push(entry);
      const sameCode = bucket.byCode.get(identity.timetableCode);
      if (sameCode) sameCode.push(entry);
      else bucket.byCode.set(identity.timetableCode, [entry]);
    }
  }
  const nameIndexes = new Map<NamedCourse[], ReturnType<typeof indexCourseNames>>();
  const resolved = new Map<string, CleCourse>();
  for (const active of activeCourses) {
    const bucket = byYear.get(active.year);
    if (!bucket) continue;
    const sameCode = bucket.byCode.get(active.code);
    let match = sameCode?.[0].course;
    if (sameCode?.length !== 1) {
      const candidates = sameCode || bucket.all;
      let findByName = nameIndexes.get(candidates);
      if (!findByName) {
        findByName = indexCourseNames(candidates);
        nameIndexes.set(candidates, findByName);
      }
      match = findByName(cleanCourseName(active.title)) || match;
    }
    if (match) resolved.set(match.courseId, match);
  }
  return [...resolved.values()];
}

function isYes(value: unknown) {
  return value === true || String(value).toLowerCase() === "yes" || String(value) === "1";
}

async function withTimeout<T>(
  task: Promise<T>,
  milliseconds: number,
  context?: CleRefreshContext,
) {
  ensureRefreshTime(context);
  const remaining = refreshRemaining(context);
  const timeoutMs = Math.min(milliseconds, remaining);
  if (timeoutMs <= 0) throw new CleDeadlineError();
  let timeoutId: ReturnType<typeof globalThis.setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timeoutId = globalThis.setTimeout(
          () => reject(remaining <= milliseconds
            ? new CleDeadlineError()
            : new Error("CLE APIの応答が30秒以内に返りませんでした。CLEタブを再読み込みして再試行してください。")),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timeoutId !== undefined) globalThis.clearTimeout(timeoutId);
  }
}

async function fetchJsonOnce(
  url: string,
  tabId: number | undefined,
  context: CleRefreshContext | undefined,
  holdUntil: (request: Promise<unknown>) => void,
) {
  ensureRefreshTime(context);
  requireCleApiUrl(url);
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
    throw new Error("CLE取得はChrome拡張機能から実行してください。");
  }
  let result: CleTabMessage;
  try {
    const response = chrome.runtime.sendMessage({
      type: "cle-fetch",
      request: { url, options: { method: "GET" } },
      tabId,
    }) as Promise<CleTabMessage>;
    holdUntil(response);
    result = await withTimeout(response, REQUEST_TIMEOUT_MS, context);
  } catch (error) {
    if (error instanceof CleDeadlineError) throw error;
    throw new CleRequestError(
      error instanceof Error ? error.message : String(error),
      { retryable: !isCleAuthenticationError(error), cause: error },
    );
  }
  if (!result?.ok || !result.response) {
    const classified = responseFailure(result);
    throw new CleRequestError(
      classified.kind === "network" && /応答しませんでした/.test(result?.error || "") ? "CLEタブが応答しませんでした。" : classified.message,
      { cause: classified },
    );
  }
  const response = result.response;
  const parsedStatus = Number(response.status);
  const status = Number.isFinite(parsedStatus) ? parsedStatus : 0;
  const retryAfterMs = parseRetryAfter(response.retryAfterMs ?? response.retryAfter);
  const classified = httpFailure(status, retryAfterMs ? Date.now() + retryAfterMs : 0);
  if (classified || !response.ok) {
    throw new CleRequestError(
      (classified || requestFailure("network")).message,
      {
        status,
        retryAfterMs,
        retryable: isRetryableStatus(status),
        kind: classified?.kind,
      },
    );
  }
  const text = response.text || "";
  const htmlError = pageFailure(text, response.url);
  if (htmlError) throw new CleRequestError(htmlError.message, { cause: htmlError, retryable: false });
  if (response.url) {
    const responseUrl = new URL(response.url);
    if (responseUrl.protocol !== "https:" || responseUrl.origin !== CLE_ORIGIN) {
      throw new CleRequestError("CLE以外へリダイレクトされたため、取得を中止しました。", {
        retryable: false,
      });
    }
  }
  if (text.length > MAX_RESPONSE_TEXT_LENGTH) {
    throw new CleRequestError("CLEの応答が大きすぎるため、取得を中止しました。", {
      retryable: false,
    });
  }
  try {
    const value: unknown = JSON.parse(text);
    if (context) {
      const pathname = new URL(url).pathname;
      const ids = pathname.endsWith("/users/me/courses")
        ? results(value).map(item => asString(item.userId)).filter(Boolean)
        : /\/gradebook\/columns\/[^/]+\/users\/me$/.test(pathname)
        ? [asString(asRecord(value).userId)].filter(Boolean) : [];
      for (const id of new Set(ids)) {
        const owner = await hashCacheOwner("cle", id);
        if (owner && context.ownerHash && context.ownerHash !== owner) context.ownerConflict = true;
        if (owner && !context.ownerConflict) context.ownerHash = owner;
      }
      if (context.ownerConflict) context.ownerHash = null;
    }
    return value;
  } catch {
    throw new CleRequestError(
      requestFailure("structure").message,
      { retryable: false, kind: "structure" },
    );
  }
}

async function fetchJson(url: string, tabId?: number, context?: CleRefreshContext) {
  const requestUrl = normalizePageUrl(url, url);
  const key = `${tabId ?? "auto"}:${requestUrl}`;
  const existing = jsonRequests.get(key);
  if (existing) return context ? withTimeout(existing, refreshRemaining(context), context) : existing;
  const request = (async () => {
    let requestTabId = tabId;
    for (let attempt = 0; ; attempt += 1) {
      ensureRefreshTime(context);
      try {
        return await cleRequests.run((holdUntil) => fetchJsonOnce(requestUrl, requestTabId, context, holdUntil), context);
      } catch (error) {
        if (error instanceof CleDeadlineError) throw error;
        const requestError = error instanceof CleRequestError
          ? error
          : new CleRequestError(
            error instanceof Error ? error.message : String(error),
            { retryable: !isCleAuthenticationError(error), cause: error },
          );
        if (
          !requestError.retryable ||
          isCleAuthenticationError(requestError) ||
          attempt >= REQUEST_RETRY_LIMIT
        ) {
          throw requestError;
        }
        if (!requestError.status && /timeout|timed out|unresponsive|応答.*(?:返りません|しません|できません)|取得開始期限/i.test(requestError.message)) {
          requestTabId = undefined;
        }
        if (requestError.retryAfterMs > RETRY_MAX_DELAY_MS || requestError.retryAfterMs >= refreshRemaining(context)) throw requestError;
        await waitForRetry(retryDelay(requestError, attempt), context);
      }
    }
  })();
  jsonRequests.set(key, request);
  try {
    return await request;
  } finally {
    if (jsonRequests.get(key) === request) jsonRequests.delete(key);
  }
}

type MaterialCache = Record<string, CleMaterialList>;

function isValidMaterial(value: unknown): value is CleMaterial {
  const record = asRecord(value);
  return (
    typeof record.id === "string" &&
    typeof record.contentId === "string" &&
    typeof record.attachmentId === "string" &&
    typeof record.title === "string" &&
    typeof record.fileName === "string" &&
    typeof record.mimeType === "string" &&
    typeof record.size === "number" &&
    Number.isFinite(record.size) &&
    typeof record.addedAt === "string" &&
    Array.isArray(record.folderPath) &&
    record.folderPath.every((part) => typeof part === "string") &&
    typeof record.downloadUrl === "string"
  );
}

function normalizeMaterialList(courseId: string, value: unknown): CleMaterialList | null {
  const record = asRecord(value);
  if (record.courseId !== courseId || typeof record.updatedAt !== "string") return null;
  if (!timestampValue(record.updatedAt)) return null;
  if (!Array.isArray(record.materials)) return null;
  const materials = record.materials.filter(isValidMaterial);
  // A list containing only malformed material rows is not a usable stale
  // fallback. Mixed lists retain the valid rows instead of losing the whole
  // course because one API item was corrupted.
  if (record.materials.length > 0 && materials.length === 0) return null;
  const complete = typeof record.complete === "boolean" ? record.complete : undefined;
  const warnings = Array.isArray(record.warnings)
    ? record.warnings.filter((warning): warning is string => typeof warning === "string")
    : [];
  return {
    courseId,
    materials,
    updatedAt: record.updatedAt,
    ...(complete === undefined ? {} : { complete }),
    ...(warnings.length ? { warnings } : {}),
    ...(typeof record.ownerHash === "string" ? { ownerHash: record.ownerHash } : {}),
    ...(record.resourceOwners ? { resourceOwners: asRecord(record.resourceOwners) as Record<string, string> } : {}),
    ...(record.pendingResources ? { pendingResources: asRecord(record.pendingResources) as CacheOwnership["pendingResources"] } : {}),
    ...(record.retainedResources ? { retainedResources: asRecord(record.retainedResources) as CacheOwnership["retainedResources"] } : {}),
    ...(asRecord(record.crawl).version === 1 && Array.isArray(asRecord(record.crawl).queue) ? { crawl: record.crawl as MaterialCrawl } : {}),
    ...(asRecord(record.unownedCrawl).version === 1 ? { unownedCrawl: record.unownedCrawl as MaterialCrawl } : {}),
    ...(Array.isArray(record.unownedHistory) ? { unownedHistory: record.unownedHistory as MaterialCrawl[] } : {}),
  };
}

/** @internal Exposed for cache-retention tests and diagnostics. */
export function retainMaterialCache(cache: unknown, preserveCourseId?: string): MaterialCache {
  const cutoff = Date.now() - MATERIALS_CACHE_MAX_AGE_MS;
  const entries = Object.entries(asRecord(cache))
    .map(([courseId, value]) => [courseId, normalizeMaterialList(courseId, value)] as const)
    .filter((entry): entry is readonly [string, CleMaterialList] => {
      const [courseId, value] = entry;
      return Boolean(
        value &&
        (courseId === preserveCourseId || hasMaterialCrawl(value) || timestampValue(value.updatedAt) >= cutoff),
      );
    })
    .sort((left, right) =>
      timestampValue(right[1].updatedAt) - timestampValue(left[1].updatedAt),
    );

  if (preserveCourseId) {
    const preservedIndex = entries.findIndex(([courseId]) => courseId === preserveCourseId);
    if (preservedIndex > 0) {
      const [preserved] = entries.splice(preservedIndex, 1);
      entries.unshift(preserved);
    }
  }
  return Object.fromEntries(entries.some(([, entry]) => hasMaterialCrawl(entry)) ? entries : entries.slice(0, MATERIALS_CACHE_MAX_COURSES));
}

function hasMaterialCrawl(entry: CleMaterialList) {
  return Boolean(entry.crawl || entry.unownedCrawl || Object.values(entry.pendingResources || {}).some(value => value.values?.crawl) ||
    Object.values(entry.retainedResources || {}).some(values => values.some(value => value.values?.crawl)));
}

function loadMaterialCache(preserveCourseId?: string): MaterialCache {
  return retainMaterialCache(loadCleMaterialsCache<unknown>(), preserveCourseId);
}

function saveMaterialCache(cache: unknown, preserveCourseId?: string) {
  return saveCleMaterialsCache(retainMaterialCache(cache, preserveCourseId));
}

function shrinkMaterialCache(cache: MaterialCache, preserveCourseId: string): MaterialCache {
  const entries = Object.entries(cache);
  const preserved = entries.find(([courseId]) => courseId === preserveCourseId);
  const others = entries.filter(([courseId]) => courseId !== preserveCourseId);
  const maxOthers = Math.max(
    0,
    MATERIALS_CACHE_RETRY_MAX_COURSES - (preserved ? 1 : 0),
  );
  return Object.fromEntries([
    ...(preserved ? [preserved] : []),
    ...others.slice(0, maxOthers),
  ]);
}

/** @internal Exposed for quota-retry tests; UI callers use fetchCourseMaterials. */
export function persistMaterialCache(
  cache: unknown,
  preserveCourseId: string,
  warnings: string[],
) {
  const result = saveMaterialCache(cache, preserveCourseId);
  if (result.ok) return true;

  const prefix = `${CLE_MATERIALS_CACHE_KEY}の保存に失敗しました`;
  if (result.error.kind !== "quota") {
    warnings.push(`${prefix}: ${result.error.message}`);
    return false;
  }

  warnings.push(`${prefix}（容量上限）。古い科目を減らして再試行します。`);
  const retry = saveCleMaterialsCache(shrinkMaterialCache(retainMaterialCache(cache, preserveCourseId), preserveCourseId));
  if (!retry.ok) {
    warnings.push(`${CLE_MATERIALS_CACHE_KEY}の縮小後保存にも失敗しました: ${retry.error.message}`);
  }
  return retry.ok;
}

/** @internal Keeps persistence failures visible to the materials UI. */
export function withMaterialCacheWarnings(
  result: CleMaterialList,
  warnings: string[],
): CleMaterialList {
  const combinedWarnings = [...new Set([...(result.warnings || []), ...warnings])];
  return {
    ...result,
    complete: result.complete !== false && combinedWarnings.length === 0,
    warnings: combinedWarnings,
  };
}

export function getCachedCourseMaterials(courseId: string) {
  const value = loadMaterialCache(courseId)[courseId];
  if (!value) return null;
  const owner = loadCleCache()?.ownerHash;
  if (!owner || !value.ownerHash || resourceOwner(value, "materials") === owner) return value;
  if (value.pendingResources?.materials?.ownerHash !== owner && !value.retainedResources?.materials?.some(entry => entry.ownerHash === owner)) return null;
  return ownerView(value, { courseId, materials: [], updatedAt: "", complete: false }, MATERIAL_OWNER_RESOURCES, owner);
}

export function isMaterialCacheFresh(value: CleMaterialList | null | undefined) {
  const crawl = value?.crawl || value?.unownedCrawl;
  if (crawl) return Boolean(crawl.retryAt && crawl.retryAt > Date.now());
  return Boolean(
    value?.updatedAt &&
    isFresh(value.updatedAt, MATERIALS_CACHE_TTL_MS),
  );
}

function contentHandlerId(item: JsonRecord) {
  return asString(asRecord(item.contentHandler).id) || asString(item.contentHandler);
}

// Blackboard exposes these documents through body, without an attachment list.
// The public API omits hasChildren on leaf items.
function isBodyDocument(item: JsonRecord) {
  return contentHandlerId(item) === "resource/x-bb-document";
}

function contentHasChildren(item: JsonRecord) {
  const handler = contentHandlerId(item);
  return asBoolean(item.hasChildren) || /folder|lesson/i.test(handler) ||
    (isDocumentContent(item) && !isBodyDocument(item));
}

function contentMayHaveFiles(item: JsonRecord) {
  return /file|document/i.test(contentHandlerId(item));
}

function isDocumentContent(item: JsonRecord) {
  const handler = contentHandlerId(item);
  return /document/i.test(handler) && !/block/i.test(handler);
}

function cleFileUrl(value: string) {
  if (!value) return "";
  try {
    const url = new URL(value, CLE_ORIGIN);
    return url.origin === CLE_ORIGIN ? url.toString() : "";
  } catch {
    return "";
  }
}

function fileNameFromUrl(value: string) {
  try {
    const url = new URL(value);
    for (const key of ["filename", "fileName", "name", "downloadName"]) {
      const candidate = url.searchParams.get(key);
      if (candidate) return decodeURIComponent(candidate);
    }
    return decodeURIComponent(url.pathname.split("/").pop() || "");
  } catch {
    return "";
  }
}

function isInternalMaterialName(value: string) {
  const normalized = value.trim();
  return !normalized ||
    /^ultraDocumentBody$/i.test(normalized) ||
    /^xid-\d+_\d+$/i.test(normalized) ||
    /^_[0-9]+_[0-9]+$/i.test(normalized);
}

function fileNameScore(value: string, key: string) {
  if (isInternalMaterialName(value)) return -1;
  let score = 0;
  if (/\.[a-z0-9]{1,8}$/i.test(value)) score += 100;
  if (/^(originalFileName|fileName|filename|downloadName)$/i.test(key)) score += 50;
  if (/^(displayName|title|name)$/i.test(key)) score += 20;
  return score;
}

type FileNameCandidate = { value: string; score: number };

function bestFileName(value: unknown, names = new WeakMap<object, FileNameCandidate | null>()) {
  const prefer = (left: FileNameCandidate | null, right: FileNameCandidate | null) => {
    if (!right) return left;
    if (!left || right.score > left.score || (right.score === left.score && right.value.length < left.value.length)) return right;
    return left;
  };
  const visit = (current: unknown, key = ""): FileNameCandidate | null => {
    if (typeof current === "string") {
      const score = fileNameScore(current, key);
      return score < 0 ? null : { value: current.trim(), score };
    }
    if (Array.isArray(current)) {
      return current.reduce<FileNameCandidate | null>((best, item) => prefer(best, visit(item, key)), null);
    }
    if (!current || typeof current !== "object") return null;
    const cached = names.get(current);
    if (cached !== undefined) return cached;
    let best: FileNameCandidate | null = null;
    for (const [childKey, child] of Object.entries(current)) {
      if (!/url|href|body|description/i.test(childKey)) best = prefer(best, visit(child, childKey));
    }
    names.set(current, best);
    return best;
  };
  return visit(value)?.value || "";
}

function materialFolderName(content: JsonRecord) {
  const title = asString(content.title);
  return isInternalMaterialName(title) ? "" : title;
}

function looksLikeFileUrl(value: string) {
  try {
    const url = new URL(value);
    return /\/download(?:\/|$|\?)/i.test(url.pathname) ||
      /\/bbcswebdav\//i.test(url.pathname) ||
      /\.[a-z0-9]{1,8}$/i.test(url.pathname);
  } catch {
    return false;
  }
}

function embeddedMaterial(
  courseId: string,
  content: JsonRecord,
  folderPath: string[],
  fileName: string,
  downloadUrl: string,
  metadata: JsonRecord = {},
): CleMaterial | null {
  const safeUrl = cleFileUrl(downloadUrl);
  const urlName = fileNameFromUrl(safeUrl);
  const resolvedName = !isInternalMaterialName(fileName)
    ? fileName.trim()
    : !isInternalMaterialName(urlName) ? urlName : fileName.trim() || urlName;
  if (!safeUrl || !looksLikeFileUrl(safeUrl)) return null;
  const contentId = asString(content.id);
  return {
    id: `${contentId}:embedded:${safeUrl}`,
    contentId,
    attachmentId: asString(metadata.id),
    title: materialFolderName(content) || resolvedName || "配布資料",
    fileName: resolvedName || "配布資料",
    mimeType: asString(metadata.mimeType) || "application/octet-stream",
    size: asNumber(metadata.size),
    // Ultra bulk course copies stamp every item with the same created date;
    // modified tracks when the item was actually published or updated.
    addedAt:
      asString(content.modified) ||
      asString(content.created),
    folderPath,
    downloadUrl: safeUrl,
  };
}

function contentDispositionFileName(value: string) {
  const encoded = value.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      return encoded;
    }
  }
  return value.match(/filename="?([^";]+)"?/i)?.[1] || "";
}

function extractFileIdentifier(value: string) {
  if (!value) return "";
  const xidMatch = value.match(/(?:rid|xid)-(\d+)(?:_\d+)?/i);
  if (xidMatch) return `xid:${xidMatch[1]}`;
  const attachMatch = value.match(/\/attachments\/_?(\d+)(?:_\d+)?\/(?:download|preview)/i);
  if (attachMatch) return `attach:${attachMatch[1]}`;
  try {
    const url = new URL(value, CLE_ORIGIN);
    return url.pathname.replace(/\/+$/, "");
  } catch {
    return value;
  }
}

async function fetchFileMetadataBatch(urls: string[], tabId?: number) {
  const metadataByUrl = new Map<string, { fileName: string; mimeType: string }>();
  if (!urls.length) return metadataByUrl;
  for (let start = 0; start < urls.length; start += 100) {
    const batch = urls.slice(start, start + 100);
    try {
      const result = await cleRequests.run((holdUntil) => {
        const request = chrome.runtime.sendMessage({
          type: "cle-head-batch",
          urls: batch,
          tabId,
        }) as Promise<CleTabMessage>;
        holdUntil(request);
        return withTimeout(request, Math.max(REQUEST_TIMEOUT_MS, batch.length * 4000));
      }, undefined, Math.min(MATERIAL_FETCH_CONCURRENCY, batch.length));
      if (!result?.ok && isCleAuthenticationError(result?.error)) {
        throw new Error(result?.error || "CLEの認証が切れました。");
      }
      const heads = result?.ok && Array.isArray(result.heads) ? result.heads : [];
      for (const head of heads) {
        if (!head.ok) continue;
        const id = extractFileIdentifier(head.url);
        if (id) {
          metadataByUrl.set(id, {
            fileName: contentDispositionFileName(head.contentDisposition || ""),
            mimeType: head.contentType || "",
          });
        }
      }
    } catch (error) {
      if (isCleAuthenticationError(error)) throw error;
      // Continue with the other batches and slower name resolution paths.
    }
  }
  return metadataByUrl;
}

async function fetchVisibleFileNames(tabId?: number) {
  try {
    const result = await withTimeout(
      chrome.runtime.sendMessage({
        type: "cle-visible-files",
        tabId,
      }) as Promise<CleTabMessage>,
      REQUEST_TIMEOUT_MS,
    );
    if (!result?.ok && isCleAuthenticationError(result?.error)) {
      throw new Error(result?.error || "CLEの認証が切れました。");
    }
    return result?.ok && Array.isArray(result.files) ? result.files : [];
  } catch (error) {
    if (isCleAuthenticationError(error)) throw error;
    return [];
  }
}

async function fetchDocumentFileNames(
  courseId: string,
  contentIds: string[],
  tabId?: number,
) {
  if (!contentIds.length) return [];
  const files: Array<{ url: string; fileName: string; contentId?: string }> = [];
  for (let start = 0; start < contentIds.length; start += 30) {
    const batch = contentIds.slice(start, start + 30);
    try {
      const result = await withTimeout(
        chrome.runtime.sendMessage({
          type: "cle-document-files",
          courseId,
          contentIds: batch,
          tabId,
        }) as Promise<CleTabMessage>,
        Math.max(REQUEST_TIMEOUT_MS, batch.length * 30 * 1000),
      );
      if (!result?.ok && isCleAuthenticationError(result?.error)) {
        throw new Error(result?.error || "CLEの認証が切れました。");
      }
      if (result?.ok && Array.isArray(result.files)) files.push(...result.files);
    } catch (error) {
      if (isCleAuthenticationError(error)) throw error;
      // Keep names from successful batches; unresolved files receive fallback names.
    }
  }
  return files;
}

function normalizedFileUrl(value: string) {
  try {
    const url = new URL(value, CLE_ORIGIN);
    return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

type CleDocumentStub = {
  contentId: string;
  // Ultra page documents render at their parent folder's URL, not their own.
  parentId: string;
};

async function resolveMaterialNames(
  courseId: string,
  materials: CleMaterial[],
  tabId?: number,
  documents: Map<string, CleDocumentStub> = new Map(),
) {
  const unresolved = new Map<number, string>();
  materials.forEach((material, index) => {
    if (isInternalMaterialName(material.fileName)) unresolved.set(index, extractFileIdentifier(material.downloadUrl));
  });
  if (!unresolved.size) return materials;
  const resolved = [...materials];
  const applyName = (index: number, fileName: string, mimeType = "") => {
    const material = resolved[index];
    resolved[index] = {
      ...material,
      title: isInternalMaterialName(material.title) ? fileName : material.title,
      fileName,
      mimeType: mimeType || material.mimeType,
    };
    unresolved.delete(index);
  };
  const applyNamesByUrl = (files: Array<{ url: string; fileName: string }>) => {
    const nameByIdentifier = new Map(files.map((file) => [extractFileIdentifier(file.url), file.fileName]));
    for (const [index, id] of unresolved) {
      const name = id ? nameByIdentifier.get(id) : undefined;
      if (name && !isInternalMaterialName(name)) applyName(index, name);
    }
  };

  applyNamesByUrl(await fetchVisibleFileNames(tabId));
  if (!unresolved.size) return resolved;

  const metadataByUrl = await fetchFileMetadataBatch(
    [...new Set([...unresolved.keys()].map((index) => resolved[index].downloadUrl))],
    tabId,
  );
  for (const [index, id] of unresolved) {
    const metadata = id ? metadataByUrl.get(id) : null;
    if (!metadata) continue;
    if (metadata.fileName && !isInternalMaterialName(metadata.fileName)) {
      applyName(index, metadata.fileName, metadata.mimeType);
    } else if (metadata.mimeType) {
      resolved[index] = { ...resolved[index], mimeType: metadata.mimeType };
    }
  }

  // Ultra page documents render at their parent folder URL.
  const byDocument = new Map<string, number[]>();
  for (const index of unresolved.keys()) {
    const contentId = resolved[index].contentId;
    const scanId = documents.get(contentId)?.parentId || contentId;
    if (!scanId) continue;
    const indexes = byDocument.get(scanId);
    if (indexes) indexes.push(index);
    else byDocument.set(scanId, [index]);
  }
  if (byDocument.size) {
    const documentFiles = await fetchDocumentFileNames(courseId, [...byDocument.keys()], tabId);
    applyNamesByUrl(documentFiles);
    const filesByContent = new Map<string, Array<{ fileName: string }>>();
    for (const file of documentFiles) {
      if (!file.contentId) continue;
      const files = filesByContent.get(file.contentId);
      if (files) files.push(file);
      else filesByContent.set(file.contentId, [file]);
    }
    for (const [scanId, indexes] of byDocument) {
      const candidates = filesByContent.get(scanId);
      const remaining = indexes.filter((index) => unresolved.has(index));
      if (remaining.length === 1 && candidates?.length === 1 && !isInternalMaterialName(candidates[0].fileName)) {
        applyName(remaining[0], candidates[0].fileName);
      }
    }
  }

  for (const index of unresolved.keys()) applyName(index, `配布資料 ${index + 1}`);
  return resolved;
}

function materialIdentity(material: CleMaterial) {
  const resourceId =
    material.downloadUrl.match(/(?:rid|xid)-(\d+)_\d+/i)?.[1] ||
    material.downloadUrl.match(/\/attachments\/_?(\d+)_\d+\/download/i)?.[1] ||
    material.attachmentId.match(/^_?(\d+)_\d+$/)?.[1];
  return resourceId
    ? `${material.contentId}:resource:${resourceId}`
    : `${material.contentId}:url:${normalizedFileUrl(material.downloadUrl)}`;
}

function preferNamedMaterial(left: CleMaterial, right: CleMaterial) {
  const leftInternal = isInternalMaterialName(left.fileName) || /^配布資料 \d+$/.test(left.fileName);
  const rightInternal = isInternalMaterialName(right.fileName) || /^配布資料 \d+$/.test(right.fileName);
  if (leftInternal !== rightInternal) return leftInternal ? right : left;
  return left.downloadUrl.includes("/bbcswebdav/") ? left : right;
}

function collectEmbeddedMaterials(
  courseId: string,
  content: JsonRecord,
  folderPath: string[],
  detail: unknown,
) {
  const materials: CleMaterial[] = [];
  const names = new WeakMap<object, FileNameCandidate | null>();
  const visitHtml = (body: string) => {
    if (!body.includes("href")) return;
    const document = new DOMParser().parseFromString(body, "text/html");
    document.querySelectorAll("a[href]").forEach((anchor) => {
      // Ultra documents render file anchors with an empty body; the file name
      // and MIME type live in the data-bbfile attribute as JSON (linkName).
      let bbFile: JsonRecord = {};
      try {
        bbFile = asRecord(JSON.parse(anchor.getAttribute("data-bbfile") || ""));
      } catch {
        bbFile = {};
      }
      const material = embeddedMaterial(
        courseId,
        content,
        folderPath,
        asString(bbFile.linkName) ||
          asString(bbFile.displayName) ||
          anchor.getAttribute("download") ||
          anchor.textContent?.trim() ||
          "",
        anchor.getAttribute("href") || "",
        { mimeType: asString(bbFile.mimeType) },
      );
      if (material) materials.push(material);
    });
  };
  const visitString = (value: string) => {
    const trimmed = value.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        visit(JSON.parse(trimmed));
        return;
      } catch {
        // Some document body strings contain HTML rather than serialized JSON.
      }
    }
    visitHtml(value);
  };
  const visit = (value: unknown) => {
    if (typeof value === "string") {
      visitString(value);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== "object") return;
    const record = value as JsonRecord;
    const url =
      asString(record.downloadUrl) ||
      asString(record.fileUrl) ||
      asString(record.url) ||
      asString(record.href);
    if (url && looksLikeFileUrl(cleFileUrl(url))) {
      const material = embeddedMaterial(courseId, content, folderPath, bestFileName(record, names), url, record);
      if (material) materials.push(material);
    }
    Object.values(record).forEach(visit);
  };
  visit(detail);
  return materials;
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  task: (item: T) => Promise<R>,
) {
  const output = new Array<R>(items.length);
  let index = 0;
  let stopped = false;
  async function worker() {
    while (!stopped && index < items.length) {
      const current = index++;
      try {
        output[current] = await task(items[current]);
      } catch (error) {
        stopped = true;
        throw error;
      }
    }
  }
  await allOrDrain(
    Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker),
  );
  return output;
}

async function allOrDrain<T extends readonly unknown[] | []>(requests: T) {
  try {
    return await Promise.all(requests);
  } catch (error) {
    await Promise.allSettled(requests);
    throw error;
  }
}

function normalizePageUrl(value: string, currentUrl: string) {
  const parsed = new URL(value, currentUrl);
  if (/\/users\/[^/]+\/courses$/.test(parsed.pathname)) {
    parsed.pathname = parsed.pathname.replace(/\/users\/[^/]+\/courses$/, "/users/me/courses");
    parsed.searchParams.delete("userId");
    parsed.searchParams.delete("username");
  }
  parsed.searchParams.sort();
  const nextUrl = parsed.toString();
  requireCleApiUrl(nextUrl);
  return nextUrl;
}

function listCheckpointResponse(value: unknown, url: string) {
  const response = asRecord(value);
  if (!Array.isArray(response.results)) return value;
  const pick = (row: JsonRecord, keys: string[]) => Object.fromEntries(keys.filter(key => key in row).map(key => [key, row[key]]));
  const path = new URL(url).pathname;
  const rows = response.results.map(asRecord).map(row => {
    if (path.endsWith("/users/me/courses")) return {
      ...pick(row, ["courseId", "childCourseId", "name", "availability"]),
      course: pick(asRecord(row.course), ["id", "courseId", "externalId", "name", "organization", "availability"]),
    };
    if (path.endsWith("/calendars/items")) return pick(row, ["id", "type", "calendarId", "calendarName", "title", "start", "end", "dynamicCalendarItemProps"]);
    if (path.endsWith("/gradebook/columns")) return pick(row, ["id", "name", "displayName", "externalGrade", "contentId", "grading", "score"]);
    if (path.endsWith("/announcements")) return pick(row, ["id", "title", "body", "created"]);
    return row;
  });
  return { ...response, results: rows };
}

function recordIdentity(record: JsonRecord) {
  const id = asString(record.id);
  if (id) return `id:${id}`;
  const courseId = asString(record.courseId);
  const contentId = asString(record.contentId);
  if (courseId && contentId) return `course:${courseId}:content:${contentId}`;
  return "";
}

function appendUniqueRecords(
  collected: JsonRecord[],
  items: JsonRecord[],
  identities: Set<string>,
) {
  for (const item of items) {
    const identity = recordIdentity(item);
    if (identity && identities.has(identity)) continue;
    if (identity) identities.add(identity);
    collected.push(item);
  }
}

export async function fetchAllResults(
  url: string,
  tabId?: number,
  label = "CLE一覧",
  context?: CleRefreshContext,
  options?: { strict?: boolean },
) {
  requireCleApiUrl(url);
  if (!context?.listStore && (options?.strict || context && !context.persistLists)) {
    return readTransientList(url, tabId, label, context, options);
  }
  const key = normalizePageUrl(url, url);
  const liveUsers = new Map<string, string>();
  const store = context?.listStore || (context?.persistLists ? {
    read: (name: string) => loadCleCache()?.listCrawls?.[name],
    save: (name: string, state: CleListCrawl) => {
      const saved = loadCleCache() || EMPTY_CLE_DATA;
      const old = saved.listCrawls?.[name];
      const displaced = old && (old.ownerHash !== state.ownerHash || old.visited.length > state.visited.length);
      return saveCleCache({ ...saved, listCrawls: { ...saved.listCrawls, [name]: state },
        listCrawlHistory: { ...saved.listCrawlHistory, [name]: [...(saved.listCrawlHistory?.[name] || []), ...(displaced ? [old] : [])] } }).ok;
    },
  } : undefined);
  try {
    const rows = await crawlCleList(key, {
      fetch: async page => {
        const data = await fetchJson(page, tabId, context);
        if (new URL(page).pathname.endsWith("/users/me/courses")) {
          for (const row of results(data)) if (row.userId) liveUsers.set(asString(row.courseId), asString(row.userId));
        }
        return listCheckpointResponse(data, page);
      },
      normalize: normalizePageUrl,
      save: state => {
        if (context?.ownerConflict) return false;
        if (context?.ownerHash) state.ownerHash = context.ownerHash;
        return store?.save(key, state) ?? true;
      },
      previous: context?.requiresOwner && !context.ownerHash && store?.read(key)?.complete ? undefined : store?.read(key),
      ownerHash: context?.ownerHash,
      owner: () => context?.ownerHash,
      maxPages: MAX_API_PAGES,
      check: () => ensureRefreshTime(context),
      label,
    });
    return liveUsers.size ? rows.map((row): JsonRecord => ({ ...row, userId: liveUsers.get(asString(row.courseId)) })) : rows;
  } catch (error) {
    if (isCleAuthenticationError(error)) throw error;
    context?.partialLists?.add(key);
    context?.listErrors?.set(key, error);
    const partial = error as { results?: JsonRecord[] };
    if (Array.isArray(partial.results)) {
      throw Object.assign(new ClePartialResultsError(
        error instanceof Error ? error.message : `${label}の取得を中断しました。`,
        partial.results,
      ), { cause: error, retryAfterMs: retryAfterFromError(error),
        ...(error instanceof CleRequestError ? { kind: error.kind, status: error.status, retryable: error.retryable } : {}) });
    }
    throw error;
  }
}

async function readTransientList(
  url: string,
  tabId?: number,
  label = "CLE一覧",
  context?: CleRefreshContext,
  options?: { strict?: boolean },
) {
  requireCleApiUrl(url);
  const collected: JsonRecord[] = [];
  const identities = new Set<string>();
  const initialUrl = normalizePageUrl(url, url);
  let nextUrl = initialUrl;
  const visited = new Set<string>();
  let previousPageSignature = "";
  for (let page = 0; page < MAX_API_PAGES && nextUrl; page += 1) {
    ensureRefreshTime(context);
    if (visited.has(nextUrl)) {
      throw new ClePartialResultsError(
        `${label}のページングが循環しました。以前のデータを保持します。`,
        collected,
      );
    }
    visited.add(nextUrl);
    const response = await fetchJson(nextUrl, tabId, context);
    const items = requiredResults(response, label);
    const rawPaging = asRecord(response).paging;
    const paging = asRecord(rawPaging);
    if (options?.strict && (
      !(asRecord(response).results as unknown[]).every(isJsonRecord) ||
      (rawPaging !== undefined && !isJsonRecord(rawPaging)) ||
      (paging.nextPage != null && typeof paging.nextPage !== "string")
    )) throw new ClePartialResultsError(`${label}の応答形式を確認できませんでした。`, collected);
    const pageSignature = JSON.stringify(items);
    if (page > 0 && items.length && pageSignature === previousPageSignature) {
      throw new ClePartialResultsError(
        `${label}が同じページを繰り返しました。以前のデータを保持します。`,
        collected,
      );
    }
    previousPageSignature = pageSignature;
    if (options?.strict) collected.push(...items);
    else appendUniqueRecords(collected, items, identities);
    const next = pagingNextUrl(response);
    if (next) {
      nextUrl = normalizePageUrl(next, nextUrl);
      if (options?.strict) {
        const initial = new URL(initialUrl);
        const page = new URL(nextUrl);
        if (page.pathname !== initial.pathname || [...page.searchParams].some(([key, value]) =>
          key !== "offset" && key !== "limit" && initial.searchParams.get(key) !== value)) {
          throw new ClePartialResultsError(`${label}の次ページが取得条件と一致しません。`, collected);
        }
        for (const [key, value] of initial.searchParams) {
          if (!page.searchParams.has(key)) page.searchParams.set(key, value);
        }
        nextUrl = normalizePageUrl(page.href, initialUrl);
      }
    } else if ("nextPage" in paging) {
      nextUrl = "";
    } else {
      const parsed = new URL(nextUrl);
      const limit = Number.parseInt(
        parsed.searchParams.get("limit") || String(MATERIALS_PAGE_SIZE),
        10,
      );
      if (items.length < limit || items.length === 0) {
        nextUrl = "";
        continue;
      }
      const offset = Number.parseInt(parsed.searchParams.get("offset") || "0", 10);
      parsed.searchParams.set("offset", String(offset + items.length));
      nextUrl = parsed.toString();
    }
  }
  if (nextUrl) {
    throw new ClePartialResultsError(
      `${label}は${MAX_API_PAGES}ページを超えたため中断しました。以前のデータを保持します。`,
      collected,
    );
  }
  return collected;
}

type MaterialPrefix = "/public/v1" | "/v1";
const materialPrefixes = new Map<string, MaterialPrefix>();
const CONTENT_FIELDS = "id,parentId,title,position,hasChildren,availability,contentHandler,body,created,modified";

function isMaterialAuthenticationError(error: unknown) {
  return !isRestrictedEndpoint(error) && isCleAuthenticationError(error);
}

function materialPrefixesFor(courseId: string): [MaterialPrefix, MaterialPrefix] {
  return materialPrefixes.get(courseId) === "/v1" ? ["/v1", "/public/v1"] : ["/public/v1", "/v1"];
}

async function fetchMaterialEndpoint<T>(
  courseId: string,
  read: (prefix: MaterialPrefix) => Promise<T>,
) {
  const [preferred, alternate] = materialPrefixesFor(courseId);
  try {
    return await read(preferred);
  } catch (error) {
    if (error instanceof ClePartialResultsError && error.results.length) throw error;
    if (shouldStopOptionalReads(error)) throw error;
    const result = await read(alternate);
    if (isRestrictedEndpoint(error)) materialPrefixes.set(courseId, alternate);
    return result;
  }
}

function materialContentsPath(courseId: string, contentId?: string) {
  const root = `/courses/${encodeURIComponent(courseId)}/contents`;
  return contentId ? `${root}/${encodeURIComponent(contentId)}` : root;
}

async function fetchContents(courseId: string, tabId?: number, parentId?: string, recursive = false, context?: CleRefreshContext) {
  const path = materialContentsPath(courseId, parentId) + (parentId ? "/children" : "");
  const params = new URLSearchParams({ limit: String(MATERIALS_PAGE_SIZE), fields: CONTENT_FIELDS });
  if (recursive) params.set("recursive", "true");
  return fetchMaterialEndpoint(courseId, (prefix) =>
    fetchAllResults(`${API_ORIGIN}${prefix}${path}?${params}`, tabId, "資料一覧", context, { strict: true }));
}

function validateMaterialTree(roots: JsonRecord[], contents: JsonRecord[]) {
  const malformed = () => new Error("CLEの再帰資料一覧と最上位の一覧が一致しません。");
  const byId = new Map<string, JsonRecord>();
  const children = new Map<string, JsonRecord[]>();
  const rootIds = new Set(roots.map((root) => asString(root.id)));
  const rootParents = new Set<string>();
  if (rootIds.size !== roots.length) throw malformed();
  for (const row of contents) {
    const id = asString(row.id);
    if (!id || !asString(row.title) || byId.has(id) || typeof row.hasChildren !== "boolean") throw malformed();
    byId.set(id, row);
  }
  for (const row of contents) {
    const id = asString(row.id);
    const parent = asString(row.parentId);
    if (rootIds.has(id)) {
      if (byId.has(parent)) throw malformed();
      rootParents.add(parent);
      continue;
    }
    if (!parent || byId.get(parent)?.hasChildren !== true) throw malformed();
    const siblings = children.get(parent);
    if (siblings) siblings.push(row);
    else children.set(parent, [row]);
  }
  if (rootParents.size > 1) throw malformed();
  const seen = new Set<string>();
  const visit = (id: string, depth: number) => {
    if (seen.has(id) || depth > MAX_MATERIAL_FOLDER_DEPTH) throw malformed();
    seen.add(id);
    const descendants = children.get(id) || [];
    if (byId.get(id)?.hasChildren !== Boolean(descendants.length)) throw malformed();
    for (const child of descendants) visit(asString(child.id), depth + 1);
  };
  for (const root of roots) {
    const id = asString(root.id);
    const row = byId.get(id);
    if (!row || row.title !== root.title || row.hasChildren !== root.hasChildren ||
      (root.parentId !== undefined && asString(row.parentId) !== asString(root.parentId)) ||
      contentHandlerId(row) !== contentHandlerId(root) ||
      asRecord(row.availability).available !== asRecord(root.availability).available) throw malformed();
    visit(id, 0);
  }
  if (seen.size !== contents.length) throw malformed();
  return children;
}

function hasDocumentBody(body: unknown) {
  if (typeof body === "string") return Boolean(body.trim());
  if (Array.isArray(body)) return body.length > 0;
  return Object.keys(asRecord(body)).length > 0;
}

async function fetchDocumentDetails(
  courseId: string,
  content: JsonRecord,
  folderPath: string[],
  scan: MaterialScan,
) {
  const fromParent = collectEmbeddedMaterials(courseId, content, folderPath, content.body);
  if (fromParent.length || hasDocumentBody(content.body)) return fromParent;
  const contentId = asString(content.id);
  const path = materialContentsPath(courseId, contentId);
  let deniedPublic = false;
  let failed = false;
  for (const prefix of materialPrefixesFor(courseId)) {
    try {
      const detail = await fetchJson(`${API_ORIGIN}${prefix}${path}`, scan.tabId);
      if (!isJsonRecord(detail)) {
        failed = true;
        continue;
      }
      if (deniedPublic && prefix === "/v1") materialPrefixes.set(courseId, prefix);
      const files = collectEmbeddedMaterials(courseId, content, folderPath, detail);
      if (files.length || hasDocumentBody(detail.body)) return files;
    } catch (error) {
      if (isMaterialAuthenticationError(error)) throw error;
      failed = true;
      if (shouldStopOptionalReads(error)) break;
      deniedPublic = prefix === "/public/v1" && isRestrictedEndpoint(error);
    }
  }
  if (failed) {
    scan.failedContents.add(contentId);
    scan.warnings.push(`${materialFolderName(content) || contentId}: 資料本文を取得できませんでした`);
  }
  return [];
}

type MaterialScan = {
  tabId?: number;
  documents: Map<string, CleDocumentStub>;
  warnings: string[];
  observedContents: Set<string>;
  failedContents: Set<string>;
  failedFolders: Set<string>;
  foldersByPath: Map<string, string | null>;
  rootFailed: boolean;
  tree?: Map<string, JsonRecord[]>;
};

type MaterialLocation = { folderPath: string[]; folderIds: string[] };

function childMaterialLocation(content: JsonRecord, contentId: string, parent: MaterialLocation, scan: MaterialScan): MaterialLocation {
  const title = materialFolderName(content);
  const folderPath = title ? [...parent.folderPath, title] : parent.folderPath;
  if (title) {
    const key = JSON.stringify(folderPath);
    const existing = scan.foldersByPath.get(key);
    scan.foldersByPath.set(key, existing === undefined || existing === contentId ? contentId : null);
  }
  return { folderPath, folderIds: [...parent.folderIds, contentId] };
}

function materialWasUnverified(material: CleMaterial, scan: MaterialScan) {
  if (scan.failedContents.has(material.contentId)) return true;
  if (scan.observedContents.has(material.contentId)) return false;
  if (Array.isArray(material.folderIds)) return material.folderIds.some((id) => scan.failedFolders.has(id));
  // Earlier cache records have only visible names. Reuse those records
  // if the failed path can be identified without a same-name collision.
  if (!scan.failedFolders.size) return false;
  for (let depth = 1; depth <= material.folderPath.length; depth += 1) {
    const folderId = scan.foldersByPath.get(JSON.stringify(material.folderPath.slice(0, depth)));
    if (folderId === null) return false;
    if (folderId !== undefined && scan.failedFolders.has(folderId)) return true;
  }
  return false;
}

async function fetchContentAttachments(
  courseId: string,
  content: JsonRecord,
  location: MaterialLocation,
  scan: MaterialScan,
): Promise<CleMaterial[]> {
  const contentId = asString(content.id);
  if (!contentId || !contentMayHaveFiles(content)) return [];
  const attachments = isBodyDocument(content) ? [] : await fetchAttachmentList(courseId, content, location, scan);
  if (!isDocumentContent(content)) return attachments;
  const documentPath = [...location.folderPath, materialFolderName(content)].filter(Boolean);
  return [
    ...attachments,
    ...(await fetchDocumentDetails(courseId, content, documentPath, scan)).map((file) => ({ ...file, folderIds: location.folderIds })),
  ];
}

async function fetchAttachmentList(
  courseId: string,
  content: JsonRecord,
  location: MaterialLocation,
  scan: MaterialScan,
): Promise<CleMaterial[]> {
  const contentId = asString(content.id);
  const suffix = `${materialContentsPath(courseId, contentId)}/attachments`;
  try {
    const { items, base } = await fetchMaterialEndpoint(courseId, async (prefix) => {
      const base = `${API_ORIGIN}${prefix}${suffix}`;
      const items = await fetchAllResults(`${base}?limit=${MATERIALS_PAGE_SIZE}`, scan.tabId, "添付資料");
      return { items, base };
    });
    return items.flatMap((attachment): CleMaterial[] => {
      const attachmentId = asString(attachment.id);
      if (!attachmentId) return [];
      const fileName = bestFileName(attachment) || asString(attachment.fileName) || asString(attachment.name);
      return [{
        id: `${contentId}:${attachmentId}`,
        contentId,
        attachmentId,
        title: materialFolderName(content) || fileName,
        fileName,
        mimeType: asString(attachment.mimeType) || "application/octet-stream",
        size: asNumber(attachment.size),
        addedAt: asString(content.modified) || asString(content.created),
        ...location,
        downloadUrl: `${base}/${encodeURIComponent(attachmentId)}/download`,
      }];
    });
  } catch (error) {
    if (isMaterialAuthenticationError(error)) throw error;
    scan.failedContents.add(contentId);
    scan.warnings.push(`${materialFolderName(content) || contentId}: 添付資料を取得できませんでした`);
    return [];
  }
}

async function fetchMaterialChildren(
  courseId: string,
  content: JsonRecord,
  location: MaterialLocation,
  depth: number,
  scan: MaterialScan,
) {
  const contentId = asString(content.id);
  if (!contentId) return [];
  try {
    return await fetchMaterialFolder(
      courseId,
      contentId,
      childMaterialLocation(content, contentId, location, scan),
      depth + 1,
      scan,
    );
  } catch (error) {
    if (isMaterialAuthenticationError(error)) throw error;
    scan.failedFolders.add(contentId);
    scan.warnings.push(`${materialFolderName(content) || contentId}: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

async function fetchMaterialFolder(
  courseId: string,
  parentId: string | null,
  location: MaterialLocation,
  depth: number,
  scan: MaterialScan,
): Promise<CleMaterial[]> {
  if (depth > MAX_MATERIAL_FOLDER_DEPTH) {
    if (parentId) scan.failedFolders.add(parentId);
    scan.warnings.push(`資料フォルダが${MAX_MATERIAL_FOLDER_DEPTH}階層を超えたため省略しました`);
    return [];
  }
  let contents: JsonRecord[];
  try {
    contents = parentId && scan.tree
      ? scan.tree.get(parentId) || []
      : await fetchContents(courseId, scan.tabId, parentId || undefined);
  } catch (error) {
    if (!parentId) scan.rootFailed = true;
    throw error;
  }
  for (const content of contents) {
    const contentId = asString(content.id);
    if (contentId) scan.observedContents.add(contentId);
  }
  if (!parentId && contents.some(contentHasChildren)) {
    try {
      scan.tree = validateMaterialTree(contents, await fetchContents(courseId, scan.tabId, undefined, true));
    } catch (error) {
      if (shouldStopOptionalReads(error)) {
        if (isMaterialAuthenticationError(error)) throw error;
        // The top-level list was verified. On a service error, leave only
        // the contents still present in that list pending without more reads.
        for (const content of contents) {
          const contentId = asString(content.id);
          if (!contentId) continue;
          if (contentMayHaveFiles(content)) scan.failedContents.add(contentId);
          if (contentHasChildren(content)) {
            childMaterialLocation(content, contentId, location, scan);
            scan.failedFolders.add(contentId);
          }
        }
        scan.warnings.push(`資料の詳細を取得できませんでした: ${error instanceof Error ? error.message : String(error)}`);
        return [];
      }
      // Reuse the independently verified roots when the recursive view is
      // unavailable or cannot prove that it contains every advertised child.
    }
  }
  if (parentId) {
    for (const content of contents) {
      const contentId = asString(content.id);
      if (contentId && isDocumentContent(content)) scan.documents.set(contentId, { contentId, parentId });
    }
  }
  const folders = contents.filter((content) => scan.tree ? content.hasChildren === true : contentHasChildren(content));
  // Both kinds of work join the same request queue throughout the tree.
  const [childMaterials, directMaterials] = await allOrDrain([
    mapWithConcurrency(folders, MATERIAL_FETCH_CONCURRENCY,
      (content) => fetchMaterialChildren(courseId, content, location, depth, scan)),
    mapWithConcurrency(contents, MATERIAL_FETCH_CONCURRENCY,
      (content) => fetchContentAttachments(courseId, content, location, scan)),
  ]);
  return [...directMaterials, ...childMaterials].flat();
}

async function fetchUnownedMaterials(
  courseId: string,
  tabId?: number,
  force = false,
): Promise<CleMaterialList> {
  const cached = getCachedCourseMaterials(courseId);
  if (cached && !force && isMaterialCacheFresh(cached)) return cached;
  const existing = materialRequests.get(courseId);
  if (existing) return existing;
  const documents = new Map<string, CleDocumentStub>();
  const warnings: string[] = [];
  const scan: MaterialScan = {
    tabId, documents, warnings, observedContents: new Set(), failedContents: new Set(), failedFolders: new Set(),
    foldersByPath: new Map(), rootFailed: false,
  };
  const request = (async () => {
    try {
      const materials = await fetchMaterialFolder(
        courseId,
        null,
        { folderPath: [], folderIds: [] },
        0,
        scan,
      );
      const namedMaterials = await resolveMaterialNames(courseId, materials, tabId, documents);
      const uniqueByResource = new Map<string, CleMaterial>();
      namedMaterials.forEach((material) => {
        const key = materialIdentity(material);
        const current = uniqueByResource.get(key);
        uniqueByResource.set(key, current ? preferNamedMaterial(current, material) : material);
      });
      if (cached && (scan.failedContents.size || scan.failedFolders.size)) {
        for (const material of cached.materials) {
          if (!materialWasUnverified(material, scan)) continue;
          const key = materialIdentity(material);
          if (!uniqueByResource.has(key)) uniqueByResource.set(key, material);
        }
      }
      const unique = [...uniqueByResource.values()]
        .sort((left, right) => {
          const dateOrder = timestampValue(right.addedAt) - timestampValue(left.addedAt);
          if (dateOrder) return dateOrder;
          const folderOrder = left.folderPath.join("/").localeCompare(right.folderPath.join("/"), "ja");
          return folderOrder || left.title.localeCompare(right.title, "ja");
        });
      const result = {
        courseId,
        materials: !unique.length && cached?.materials.length && !scan.observedContents.size ? cached.materials : unique,
        updatedAt: new Date().toISOString(),
        complete: warnings.length === 0,
        warnings: [...new Set(warnings)],
      };
      // Reload before writing so simultaneous refreshes for different courses
      // do not overwrite each other's newly saved lists.
      const nextCache = { ...asRecord(loadCleMaterialsCache<unknown>()), [courseId]: result };
      persistMaterialCache(nextCache, courseId, warnings);
      return withMaterialCacheWarnings(result, warnings);
    } catch (error) {
      if (isMaterialAuthenticationError(error)) throw error;
      if (!cached || !scan.rootFailed) throw error;
      const message = error instanceof Error ? error.message : String(error);
      return {
        ...cached,
        complete: false,
        warnings: [`最新の資料一覧を取得できませんでした: ${message}`],
      };
    }
  })();
  materialRequests.set(courseId, request);
  try {
    return await request;
  } finally {
    if (materialRequests.get(courseId) === request) materialRequests.delete(courseId);
  }
}

export async function fetchCourseMaterials(
  courseId: string, tabId?: number, force = false,
): Promise<CleMaterialList> {
  const cached = getCachedCourseMaterials(courseId);
  if (cached && !force && isMaterialCacheFresh(cached)) return cached;
  const existing = materialRequests.get(courseId);
  if (existing) return existing;
  const raw = loadMaterialCache(courseId)[courseId];
  const owner = loadCleCache()?.ownerHash || null;
  if (!owner && !raw?.ownerHash && !raw?.crawl) return fetchUnownedMaterials(courseId, tabId, force);
  const oldUnknown = raw?.unownedCrawl;
  const completedUnknown = !owner && oldUnknown?.stable && !oldUnknown.queue.length;
  const oldCrawl = owner ? cached?.crawl : completedUnknown ? undefined : oldUnknown || cached?.crawl;
  const resume = oldCrawl && Array.isArray(oldCrawl.doneContents) && Array.isArray(oldCrawl.doneFolders) &&
    Array.isArray(oldCrawl.materials) && Array.isArray(oldCrawl.documents) &&
    (oldCrawl.ownerHash || null) === owner && (oldCrawl.stable || oldCrawl.queue.length);
  const state: MaterialCrawl = resume ? structuredClone(oldCrawl) : {
    version: 1, ...(owner ? { ownerHash: owner } : {}),
    queue: [{ contentId: null, path: [], depth: 0 }], doneContents: [], doneFolders: [],
    materials: [], pages: {}, documents: [], stable: true,
  };
  delete state.retryAt;
  const warnings: string[] = [];
  const base: CleMaterialList = raw || { courseId, materials: [], updatedAt: new Date().toISOString() };
  let stopped = false;
  const unique = (items: CleMaterial[]) => {
    const byId = new Map<string, CleMaterial>();
    for (const item of items) {
      const key = materialIdentity(item), old = byId.get(key);
      byId.set(key, old ? preferNamedMaterial(old, item) : item);
    }
    return [...byId.values()].sort((left, right) => timestampValue(right.addedAt) - timestampValue(left.addedAt) ||
      left.folderPath.join("/").localeCompare(right.folderPath.join("/"), "ja") || left.title.localeCompare(right.title, "ja"));
  };
  let result = cached || base;
  const publish = (complete = false) => {
    const latestOwner = loadCleCache()?.ownerHash;
    if (stopped || (owner && latestOwner && owner !== latestOwner)) return false;
    const next: CleMaterialList = {
      courseId, materials: unique(complete ? state.materials : [...(cached?.materials || []), ...state.materials]),
      updatedAt: complete ? new Date().toISOString() : cached?.updatedAt || new Date().toISOString(),
      complete, warnings: [...new Set(warnings)], ...(complete ? {} : { crawl: state }),
    };
    result = applyCacheOwnership(base, next, owner, complete ? ["materials"] : [], MATERIAL_OWNER_RESOURCES, ["materials"]);
    if (!complete || !owner) {
      if (!owner && raw?.ownerHash) {
        if (complete) state.retryAt = Date.now() + MATERIALS_CACHE_TTL_MS;
        result.unownedCrawl = state;
      } else if (raw?.unownedCrawl) result.unownedCrawl = raw.unownedCrawl;
      result.unownedHistory = [...(raw?.unownedHistory || []), ...(completedUnknown && oldUnknown ? [oldUnknown] : [])];
    }
    const nextCache = { ...loadMaterialCache(courseId), [courseId]: result };
    const saved = complete ? persistMaterialCache(nextCache, courseId, warnings) : saveMaterialCache(nextCache, courseId).ok;
    if (!saved) stopped = true;
    return saved;
  };
  const context: CleRefreshContext = {
    deadlineAt: Date.now() + CLE_REFRESH_DEADLINE_MS, ownerHash: owner,
    listStore: {
      read: url => state.pages[url],
      save: (url, page) => { state.pages[url] = page; return publish(); },
    },
  };
  const request = (async () => {
    try {
      const scan: MaterialScan = {
        tabId, documents: new Map(state.documents), warnings, observedContents: new Set(), failedContents: new Set(),
        failedFolders: new Set(), foldersByPath: new Map(), rootFailed: false,
      };
      while (state.queue.length) {
        ensureRefreshTime(context);
        const folder = state.queue[0], folderKey = folder.contentId || "root";
        if (folder.depth > MAX_MATERIAL_FOLDER_DEPTH) {
          state.stable = false;
          warnings.push(`資料フォルダが${MAX_MATERIAL_FOLDER_DEPTH}階層を超えたため省略しました`);
          state.queue.shift();
          if (!publish()) throw new Error("資料の途中保存に失敗しました。");
          continue;
        }
        const contents = folder.contentId && scan.tree ? scan.tree.get(folder.contentId) || []
          : await fetchContents(courseId, tabId, folder.contentId || undefined, false, context);
        if (!folder.contentId && contents.some(item => contentHasChildren(item) && contentHandlerId(item)) && !resume) {
          try {
            scan.tree = validateMaterialTree(contents, await fetchContents(courseId, tabId, undefined, true));
          } catch (error) {
            if (shouldStopOptionalReads(error)) throw error;
          }
        }
        let failure: unknown;
        await mapWithConcurrency(contents, MATERIAL_FETCH_CONCURRENCY, async content => {
          const contentId = asString(content.id), key = `${folderKey}:${contentId}`;
          if (failure || state.doneContents.includes(key)) return;
          try {
            if (!contentId) throw new Error("資料項目の識別情報を確認できませんでした。");
            const itemWarnings: string[] = [];
            const files = await fetchContentAttachments(courseId, content,
              { folderPath: folder.path, folderIds: folder.ids || [] }, { ...scan, warnings: itemWarnings });
            if (itemWarnings.length) throw new Error(itemWarnings.join(" / "));
            state.materials = unique([...state.materials, ...files]);
            if (folder.contentId && isDocumentContent(content)) {
              state.documents.push([contentId, { contentId, parentId: folder.contentId }]);
            }
            if (contentHasChildren(content)) {
              if (state.doneFolders.includes(contentId) || state.queue.some(entry => entry.contentId === contentId)) {
                state.stable = false;
                warnings.push("資料フォルダの重複・循環を検出したため削除を保留します。");
              } else state.queue.push({ contentId, ids: [...(folder.ids || []), contentId], path: [...folder.path, materialFolderName(content)].filter(Boolean), depth: folder.depth + 1 });
            }
            state.doneContents.push(key);
            if (!publish()) throw new Error("資料の途中保存に失敗しました。");
          } catch (error) { failure ||= error; }
        });
        if (failure) throw failure;
        state.doneFolders.push(folderKey);
        state.queue.shift();
        if (!publish()) throw new Error("資料の途中保存に失敗しました。");
      }
      state.materials = unique(await resolveMaterialNames(courseId, state.materials, tabId, new Map(state.documents)));
      const complete = state.stable && !warnings.length;
      if (!complete) state.retryAt = Date.now() + MANUAL_REFRESH_TTL_MS;
      if (!publish(complete)) throw new Error("資料一覧の保存に失敗しました。");
      return withMaterialCacheWarnings(ownerView(result, { courseId, materials: [], updatedAt: "" }, MATERIAL_OWNER_RESOURCES, owner || undefined), warnings);
    } catch (error) {
      if (isCleAuthenticationError(error)) throw error;
      warnings.push(error instanceof Error ? error.message : "資料一覧を取得できませんでした。");
      state.retryAt = Date.now() + MANUAL_REFRESH_TTL_MS;
      if (!stopped) publish();
      const fallback = getCachedCourseMaterials(courseId) || { courseId, materials: [], updatedAt: "", complete: false };
      return withMaterialCacheWarnings({ ...(stopped || (owner && loadCleCache()?.ownerHash !== owner)
        ? fallback : ownerView(result, { courseId, materials: [], updatedAt: "" }, MATERIAL_OWNER_RESOURCES, owner || undefined)),
        complete: false }, warnings);
    }
  })();
  materialRequests.set(courseId, request);
  try { return await request; }
  finally { if (materialRequests.get(courseId) === request) materialRequests.delete(courseId); }
}

export async function downloadCourseMaterial(material: CleMaterial, filePath = material.fileName) {
  const downloadUrl = new URL(material.downloadUrl);
  if (downloadUrl.origin !== CLE_ORIGIN) {
    throw new Error("CLE以外からのダウンロードは許可されていません。");
  }
  const requestKey = `${material.id}:${filePath}`;
  const existing = downloadRequests.get(requestKey);
  if (existing) return existing;
  const request = (async () => {
    const result = await withTimeout(
      chrome.runtime.sendMessage({
        type: "cle-download",
        url: material.downloadUrl,
        fileName: filePath,
      }) as Promise<CleTabMessage>,
      REQUEST_TIMEOUT_MS,
    );
    if (!result?.ok || !Number.isInteger(result.downloadId)) {
      throw new Error(result?.error || `「${material.fileName}」のダウンロードに失敗しました。拡張機能を再読み込みしてください。`);
    }
    return result.downloadId as number;
  })();
  downloadRequests.set(requestKey, request);
  try {
    return await request;
  } finally {
    if (downloadRequests.get(requestKey) === request) downloadRequests.delete(requestKey);
  }
}

export type CleBatchDownloadResult = {
  started: number;
  failed: Array<{ fileName: string; error: string }>;
};

export async function downloadCourseMaterialBatch(
  entries: Array<{ material: CleMaterial; filePath: string }>,
): Promise<CleBatchDownloadResult> {
  for (const entry of entries) {
    if (new URL(entry.material.downloadUrl).origin !== CLE_ORIGIN) {
      throw new Error("CLE以外からのダウンロードは許可されていません。");
    }
  }
  if (!entries.length) return { started: 0, failed: [] };
  const result = await withTimeout(
    chrome.runtime.sendMessage({
      type: "cle-download-batch",
      files: entries.map((entry) => ({
        url: entry.material.downloadUrl,
        fileName: entry.filePath,
      })),
    }) as Promise<CleTabMessage & CleBatchDownloadResult>,
    Math.max(REQUEST_TIMEOUT_MS, entries.length * 2000),
  );
  if (!result?.ok) {
    throw new Error(result?.error || "一括ダウンロードを開始できませんでした。拡張機能を再読み込みしてください。");
  }
  return {
    started: asNumber(result.started),
    failed: Array.isArray(result.failed) ? result.failed : [],
  };
}

type TaskStatusEvidence = {
  status: CleTaskStatus;
  score: number | null;
  source: NonNullable<CleTask["statusSource"]>;
};

type TaskStatusResolution = (TaskStatusEvidence & { verified: true }) | {
  status: null;
  score: null;
  source: "unknown";
  verified: false;
};

function unsubmittedTaskStatus(dueAt: string | null): CleTaskStatus {
  return dueAt && new Date(dueAt).getTime() < Date.now() ? "期限切れ" : "未着手";
}

function taskStatusEvidence(
  attemptsResponse: unknown,
  gradeResponse: unknown,
  dueAt: string | null,
): TaskStatusEvidence {
  const grade = asRecord(gradeResponse);
  const gradeStatus = asString(grade.status).trim().toLowerCase();
  const score = finiteNumber(grade.score);
  const unknown: TaskStatusEvidence = { status: "状態不明", score: null, source: "unknown" };
  const state = (status: CleTaskStatus, source: TaskStatusEvidence["source"]): TaskStatusEvidence =>
    ({ status, score: null, source });
  const published = score !== null &&
    (grade.status === undefined || grade.status === null || typeof grade.status === "string") &&
    ["", "graded", "completed", "posted"].includes(gradeStatus);
  const draftGrade = gradeStatus === "inprogress";
  const pendingGrade = ["needsgrading", "submitted"].includes(gradeStatus);
  const unsubmittedGrade = gradeStatus === "notattempted";
  const rawAttempts = asRecord(attemptsResponse).results;

  if (Array.isArray(rawAttempts)) {
    // A bounded history is not proof of the current attempt when more pages
    // exist. Do not add requests just to resolve that uncertainty.
    const paging = asRecord(attemptsResponse).paging;
    const nextPage = asRecord(paging).nextPage;
    if (
      (paging !== undefined && paging !== null && (typeof paging !== "object" || Array.isArray(paging))) ||
      (nextPage !== undefined && nextPage !== null && typeof nextPage !== "string") ||
      pagingNextUrl(attemptsResponse) ||
      (rawAttempts.length >= 10 && nextPage === undefined)
    ) return unknown;
    let attempts = rawAttempts.map(asRecord);
    const created = attempts.map((attempt) => Date.parse(asString(attempt.created)));
    if (attempts.length > 1 && created.every(Number.isFinite)) {
      const latest = created.reduce((value, timestamp) => Math.max(value, timestamp), -Infinity);
      attempts = attempts.filter((_, index) => created[index] === latest);
    }
    const statuses = attempts.map((attempt) => asString(attempt.status).trim().toLowerCase());
    if (statuses.some((status) => !["inprogress", "notattempted", "needsgrading", "submitted", "completed"].includes(status))) {
      return unknown;
    }
    // With no reliable ordering, unfinished evidence wins over an older
    // completed attempt. Attempt scores never establish a published grade.
    if (draftGrade || statuses.includes("inprogress")) {
      return state("一時保存", draftGrade ? "grade-status" : "attempt");
    }
    if (statuses.includes("notattempted") && (pendingGrade || published || statuses.some((status) => status !== "notattempted"))) {
      return unknown;
    }
    if (unsubmittedGrade && statuses.some((status) => status !== "notattempted")) return unknown;
    if (pendingGrade || statuses.some((status) => ["needsgrading", "submitted"].includes(status))) {
      return state("提出済み", pendingGrade ? "grade-status" : "attempt");
    }
    if (published) return { status: "採点済み", score, source: "published-grade" };
    if (statuses.length && statuses.every((status) => status === "completed")) {
      return state("提出済み", "attempt");
    }
    return state(unsubmittedTaskStatus(dueAt), statuses.length ? "attempt" : "empty-attempts");
  }
  if (attemptsResponse !== null && attemptsResponse !== undefined) return unknown;
  if (draftGrade) return state("一時保存", "grade-status");
  if (pendingGrade) return state("提出済み", "grade-status");
  if (unsubmittedGrade) return state(unsubmittedTaskStatus(dueAt), "grade-status");
  return published ? { status: "採点済み", score, source: "published-grade" } : unknown;
}

export function resolveTaskStatus(
  attemptsResponse: unknown,
  gradeResponse: unknown,
  dueAt: string | null,
): CleTaskStatus {
  return taskStatusEvidence(attemptsResponse, gradeResponse, dueAt).status;
}

export function resolveTaskStatusEvidence(options: {
  attemptsResponse: unknown;
  attemptsSucceeded: boolean;
  dueAt: string | null;
  gradeResponse: unknown;
  gradeSucceeded: boolean;
}): TaskStatusResolution {
  // A failed read cannot revoke an earlier valid state. A successful grade
  // response can finish the check alone, as before, without another GET.
  const grade = asRecord(options.gradeResponse);
  const gradeCompletesCheck = options.gradeSucceeded &&
    (finiteNumber(grade.score) !== null || Boolean(asString(grade.status).trim()));
  if (!options.gradeSucceeded || (!options.attemptsSucceeded && !gradeCompletesCheck)) {
    return {
      score: null,
      status: null,
      source: "unknown",
      verified: false,
    };
  }
  return {
    ...taskStatusEvidence(
      options.attemptsSucceeded ? options.attemptsResponse : null,
      options.gradeResponse,
      options.dueAt,
    ),
    verified: true,
  };
}

function applyTaskStatus(
  task: CleTask,
  evidence: TaskStatusEvidence,
): CleTask {
  const next: CleTask = {
    ...task,
    status: evidence.status,
    statusSource: evidence.source,
    statusUpdatedAt: new Date().toISOString(),
    statusFailureCount: 0,
    statusNextRetryAt: 0,
  };
  // Clear unproven legacy scores only after a successful recheck. Failed
  // requests return the original task, including its score and timestamp.
  if (evidence.score !== null) next.score = evidence.score;
  else delete next.score;
  return next;
}

type TaskStatusFetchResult = {
  task: CleTask;
  verified: boolean;
  error?: unknown;
};

type StudentGrade = {
  task?: CleTask;
  grade?: JsonRecord;
  synthetic: boolean;
  shortcut?: "graded" | "unopened";
};

type CourseGradeEvidence = {
  student?: Map<string, StudentGrade>;
  bulk?: Map<string, JsonRecord | undefined>;
  studentScoresComplete?: boolean;
  error?: unknown;
};

const STUDENT_GRADE_FIELDS = [
  "userId", "columnId", "submissionStatus.status", "canStudentViewGradeResults", "isExempt", "displayGrade.score",
  "column.id", "column.columnName", "column.contentId", "column.dueDate", "column.possible", "column.visible",
  "column.groupContent", "column.anonymousGrading", "column.permanentAnonymous",
  "lastAttempt.id", "lastAttempt.userId", "lastAttempt.status", "lastAttempt.creationDate", "lastAttempt.attemptDate", "lastAttempt.modifiedDate",
].join(",");
const BULK_GRADE_FIELDS = "columnId,userId,score,displayGrade.score,exempt";
const STUDENT_GRADES_UNSUPPORTED_TTL_MS = 6 * HOUR_MS;
const unsupportedStudentGradesUntil = new Map<string, number>();
const unsupportedBulkGrades = new Set<string>();

function parseStudentGrade(row: JsonRecord, course: CleCourse, userId: string): StudentGrade {
  const column = asRecord(row.column);
  const columnId = asString(row.columnId);
  const last = asRecord(row.lastAttempt);
  const state = asString(asRecord(row.submissionStatus).status);
  const noAttempt = row.lastAttempt === undefined || row.lastAttempt === null;
  const synthesized = (state === "UNOPENED" || state === "NO_STATUS") && noAttempt;
  const unopened = state === "UNOPENED" && noAttempt;
  const rowUserId = row.userId === undefined && synthesized ? userId : asString(row.userId);
  if (!columnId || !rowUserId || rowUserId !== userId || asString(column.id) !== columnId || typeof column.visible !== "boolean") {
    throw new Error("CLEの学生用成績を本人の課題と照合できませんでした。");
  }
  const display = asRecord(row.displayGrade);
  const score = finiteNumber(display.score);
  const visible = row.canStudentViewGradeResults === true;
  const grade = visible && (row.displayGrade === null || display.score === null || score !== null)
    ? { score, exempt: isYes(row.isExempt) }
    : undefined;
  const result: StudentGrade = {
    grade,
    synthetic: row.displayGrade === undefined && row.userId === undefined && unopened && !isYes(row.isExempt),
  };
  if (!column.visible || !asString(column.contentId) || asBoolean(column.externalGrade)) return result;
  const title = asString(column.columnName);
  if (!title) return result;
  result.task = gradebookTask(course, columnId, title, asString(column.dueDate) || null, finiteNumber(column.possible));
  if (isYes(row.isExempt) ||
    [column.groupContent, column.anonymousGrading, column.permanentAnonymous].some((flag) => flag !== false)) {
    return result;
  }
  if (unopened && score === null) result.shortcut = "unopened";
  const attemptTime = asString(last.modifiedDate) || asString(last.attemptDate) || asString(last.creationDate);
  if (state === "GRADED" && visible && asString(last.id) && last.userId === userId &&
    asString(last.status).toLowerCase() === "completed" && Number.isFinite(Date.parse(attemptTime))) {
    result.shortcut = "graded";
  }
  return result;
}

function indexGradeRows<T>(rows: JsonRecord[], parse: (row: JsonRecord) => T) {
  const byColumn = new Map<string, T>();
  for (const row of rows) {
    const columnId = asString(row.columnId);
    if (!columnId || byColumn.has(columnId)) throw new Error("CLEの成績一覧に不正な課題IDがあります。");
    byColumn.set(columnId, parse(row));
  }
  return byColumn;
}

function isRestrictedEndpoint(error: unknown) {
  return error instanceof CleRequestError && [400, 403, 404].includes(error.status);
}

function isUnsupportedGradeEndpoint(error: unknown) {
  return error instanceof CleRequestError && [403, 404].includes(error.status);
}

function shouldStopOptionalReads(error: unknown) {
  if (retryAfterFromError(error) > 0) return true;
  if (isRestrictedEndpoint(error)) return false;
  return isCleAuthenticationError(error) || error instanceof CleDeadlineError ||
    (error instanceof CleRequestError && (error.status === 429 || error.status >= 500));
}

async function fetchStudentGradeEvidence(
  course: CleCourse,
  tabId?: number,
  context?: CleRefreshContext,
): Promise<CourseGradeEvidence> {
  const { courseId, userId } = course;
  if (!userId) return {};
  const coursePath = `/courses/${encodeURIComponent(courseId)}/gradebook`;
  const studentKey = `${coursePath}?${new URLSearchParams({ userId })}`;
  if ((unsupportedStudentGradesUntil.get(studentKey) || 0) > Date.now()) return {};
  unsupportedStudentGradesUntil.delete(studentKey);
  try {
    const params = new URLSearchParams({
      userId,
      includeNoGradeItems: "true",
      expand: "lastAttempt,submissionStatus,column,canStudentViewGradeResults",
      limit: String(MATERIALS_PAGE_SIZE),
      fields: STUDENT_GRADE_FIELDS,
    });
    const rows = await fetchAllResults(`${API_ORIGIN}/v1${coursePath}/grades?${params}`, tabId,
      "CLEの学生用成績", context, { strict: true });
    const student = indexGradeRows(rows, (row) => parseStudentGrade(row, course, userId));
    const grades = [...student.values()];
    const studentScoresComplete = grades.some((row) => row.grade) &&
      grades.every((row) => !row.task || row.synthetic || row.grade);
    return { student, studentScoresComplete };
  } catch (error) {
    if (!isRestrictedEndpoint(error) && isCleAuthenticationError(error)) throw error;
    if (isUnsupportedGradeEndpoint(error)) {
      unsupportedStudentGradesUntil.set(studentKey, Date.now() + STUDENT_GRADES_UNSUPPORTED_TTL_MS);
    }
    return shouldStopOptionalReads(error) ? { error } : {};
  }
}

async function fetchCourseGradeEvidence(
  courseId: string,
  tasks: CleTask[],
  course: CleCourse | undefined,
  discovered: CourseGradeEvidence | undefined,
  tabId?: number,
  context?: CleRefreshContext,
): Promise<CourseGradeEvidence> {
  const evidence = discovered ?? (course ? await fetchStudentGradeEvidence(course, tabId, context) : {});
  if (evidence.error) return evidence;
  if (evidence.studentScoresComplete && tasks.every((task) => evidence.student?.has(task.id))) return evidence;
  // Check public scores when the student response cannot confirm the projection or misses calendar tasks.
  if (unsupportedBulkGrades.has(courseId) ||
    (tasks.length < 2 && !tasks.some((task) => evidence.student?.get(task.id)?.synthetic))) return evidence;
  const coursePath = `/courses/${encodeURIComponent(courseId)}/gradebook`;
  try {
    const params = new URLSearchParams({ limit: String(MATERIALS_PAGE_SIZE), fields: BULK_GRADE_FIELDS });
    const rows = await fetchAllResults(`${API_ORIGIN}/public/v2${coursePath}/users/me?${params}`, tabId,
      "CLEのコース成績", context, { strict: true });
    let owner = course?.userId;
    evidence.bulk = indexGradeRows(rows, (row) => {
      if (row.userId != null && (!asString(row.userId) || (owner && row.userId !== owner))) {
        throw new Error("CLEのコース成績を本人と照合できませんでした。");
      }
      owner ||= asString(row.userId);
      const displayScore = asRecord(row.displayGrade).score;
      const score = finiteNumber(displayScore) ?? finiteNumber(row.score);
      const exempt = isYes(row.exempt);
      if (score !== null || displayScore === null || row.score === null || row.displayGrade === null || exempt) {
        return { score, exempt };
      }
      return undefined;
    });
  } catch (error) {
    if (!isRestrictedEndpoint(error) && isCleAuthenticationError(error)) throw error;
    if (shouldStopOptionalReads(error)) return { ...evidence, error };
    if (isUnsupportedGradeEndpoint(error)) unsupportedBulkGrades.add(courseId);
  }
  return evidence;
}

function taskGradeFromCourse(task: CleTask, course: CourseGradeEvidence) {
  const student = course.student?.get(task.id);
  const grade = course.studentScoresComplete && student ? student.grade : course.bulk?.get(task.id) ?? student?.grade;
  // Synthetic UNOPENED rows alone cannot confirm that CLE returned the score projection.
  if (!grade && student?.synthetic && (course.studentScoresComplete || (course.bulk && !course.bulk.has(task.id)))) return {};
  return grade;
}

function studentTaskStatus(task: CleTask, student: StudentGrade | undefined, grade: JsonRecord | undefined) {
  if (!grade || isYes(grade.exempt) || isYes(grade.isExempt)) return null;
  if (student?.shortcut === "graded") return "採点済み";
  if (student?.shortcut === "unopened" && !["採点済み", "提出済み", "一時保存"].includes(resolveTaskStatus(null, grade, null))) {
    return unsubmittedTaskStatus(task.dueAt);
  }
  return null;
}

function studentEvidence(status: CleTaskStatus, grade: JsonRecord | null | undefined): TaskStatusEvidence {
  return status === "採点済み" ? { status, score: finiteNumber(grade?.score), source: "published-grade" }
    : { status, score: null, source: "grade-status" };
}

async function fetchTaskStatus(
  task: CleTask,
  course: CourseGradeEvidence,
  tabId?: number,
  context?: CleRefreshContext,
): Promise<TaskStatusFetchResult> {
  const path = `${API_ORIGIN}/public/v2/courses/${encodeURIComponent(task.courseId)}/gradebook/columns/${encodeURIComponent(task.id)}`;
  const student = course.student?.get(task.id);
  const bulk = course.bulk?.get(task.id);
  let grade = taskGradeFromCourse(task, course);
  let gradeError: unknown;
  if (!grade) {
    try {
      const value = await fetchJson(`${path}/users/me`, tabId, context);
      if (!isJsonRecord(value) || Array.isArray(value.results)) throw new Error("CLEの課題成績の形式が不正です。");
      grade = {
        ...value,
        score: finiteNumber(asRecord(value.displayGrade).score) ?? finiteNumber(value.score),
      };
    } catch (error) {
      if (isCleAuthenticationError(error) || shouldStopOptionalReads(error)) throw error;
      gradeError = error;
    }
  }
  const finish = (evidence: TaskStatusEvidence): TaskStatusFetchResult => ({
    task: applyTaskStatus(task, evidence), verified: true,
  });
  if (context?.taskOwnerHash && context.ownerHash && context.taskOwnerHash !== context.ownerHash) return { task, verified: false };
  const shortcut = studentTaskStatus(task, student, grade);
  if (shortcut) return finish(studentEvidence(shortcut, grade));
  const requiresAttempts = Boolean(student || bulk || isYes(grade?.exempt) || isYes(grade?.isExempt));
  const gradeEvidence = resolveTaskStatusEvidence({
    attemptsResponse: null,
    attemptsSucceeded: false,
    dueAt: task.dueAt,
    gradeResponse: grade,
    gradeSucceeded: Boolean(grade),
  });
  if (!requiresAttempts && gradeEvidence.status) {
    return finish(gradeEvidence);
  }

  // The public attempts endpoint uses the current student implicitly. Passing
  // userId makes an otherwise valid empty attempt list return 404 on CLE.
  let attempts: JsonRecord[];
  try {
    attempts = await fetchAllResults(`${path}/attempts?limit=10`, tabId, "CLEの提出履歴", context, { strict: true });
  } catch (error) {
    if (isCleAuthenticationError(error) || error instanceof CleDeadlineError) throw error;
    return { task, verified: false, error };
  }
  const evidence = resolveTaskStatusEvidence({
    attemptsResponse: { results: attempts },
    attemptsSucceeded: true,
    dueAt: task.dueAt,
    gradeResponse: grade,
    gradeSucceeded: Boolean(grade),
  });
  if (evidence.verified && evidence.status) return finish(evidence);
  return { task, verified: false, error: gradeError };
}

function gradebookTask(
  course: Pick<CleCourse, "courseId" | "name">,
  id: string,
  title: string,
  dueAt: string | null,
  possibleScore: number | null,
): CleTask {
  return {
    id,
    courseId: course.courseId,
    courseName: course.name,
    title,
    dueAt,
    status: "状態不明",
    ...(possibleScore === null ? {} : { possibleScore }),
  };
}

export function gradebookColumnsToTasks(
  course: Pick<CleCourse, "courseId" | "name">,
  columns: JsonRecord[],
): CleTask[] {
  return columns
    .filter((item) => asString(item.contentId))
    .filter((item) => !asBoolean(item.externalGrade))
    .map((item) => gradebookTask(course, asString(item.id), asString(item.name) || asString(item.displayName),
      asString(asRecord(item.grading).due) || null, finiteNumber(asRecord(item.score).possible)))
    .filter((task) => task.id && task.courseId && task.title);
}

async function fetchGradebookTasks(
  courses: CleCourse[],
  courseGrades: Map<string, CourseGradeEvidence>,
  tabId?: number,
  context?: CleRefreshContext,
) {
  const candidates = courses.filter((course) => course.available !== false);
  const tasks: CleTask[] = [];
  const successfulCourseIds = new Set<string>();
  const failedCourseNames: string[] = [];
  let retryAfterMs = 0;
  await mapWithConcurrency(candidates, SYNC_CONCURRENCY, async (course) => {
    try {
      ensureRefreshTime(context);
      const evidence = await fetchStudentGradeEvidence(course, tabId, context);
      courseGrades.set(course.courseId, evidence);
      if (evidence.error) throw evidence.error;
      if (evidence.student) {
        for (const { task } of evidence.student.values()) {
          if (task) tasks.push(task);
        }
        successfulCourseIds.add(course.courseId);
        return;
      }
      const params = new URLSearchParams({
        limit: String(MATERIALS_PAGE_SIZE),
        fields: "id,name,displayName,externalGrade,contentId,grading.due,score.possible",
      });
      const columns = await fetchAllResults(
        `${API_ORIGIN}/public/v2/courses/${encodeURIComponent(course.courseId)}/gradebook/columns?${params}`,
        tabId,
        `${course.name}の課題`,
        context,
        { strict: true },
      );
      if (columns.some((column) => !asString(column.id) || (asString(column.contentId) && !asBoolean(column.externalGrade) &&
        !asString(column.name) && !asString(column.displayName)))) {
        throw new Error("CLEの課題列の形式を確認できませんでした。");
      }
      const courseTasks = gradebookColumnsToTasks(course, columns);
      // A validated { results: [] } envelope is an authoritative empty
      // result, including when paging metadata is omitted. Cache fallback
      // is reserved for a rejected, malformed, or partial request below.
      tasks.push(...courseTasks);
      successfulCourseIds.add(course.courseId);
    } catch (error) {
      if (isCleAuthenticationError(error)) throw error;
      retryAfterMs = Math.max(retryAfterMs, retryAfterFromError(error));
      // Keep the previous cached items for a course when its gradebook is temporarily unavailable.
      failedCourseNames.push(course.name);
    }
  });
  return { tasks, successfulCourseIds, failedCourseNames, retryAfterMs };
}

function compareTaskDueAt(left: CleTask, right: CleTask) {
  if (!left.dueAt && !right.dueAt) return left.title.localeCompare(right.title, "ja");
  if (!left.dueAt) return 1;
  if (!right.dueAt) return -1;
  return left.dueAt.localeCompare(right.dueAt);
}

async function fetchTasks(
  courses: CleCourse[],
  previousTasks: CleTask[],
  scope: { restrictToCourses: boolean; coursesVerified: boolean; knownCourses: CleCourse[] },
  courseGrades: Map<string, CourseGradeEvidence>,
  tabId?: number,
  context?: CleRefreshContext,
) {
  const { restrictToCourses, coursesVerified, knownCourses } = scope;
  const now = Date.now();
  const since = new Date(Math.floor((now - TASK_STATUS_WINDOW_MS) / HOUR_MS) * HOUR_MS).toISOString();
  const until = new Date(Math.ceil((now + 8 * 7 * 24 * 60 * 60 * 1000) / HOUR_MS) * HOUR_MS).toISOString();
  const params = new URLSearchParams({
    since,
    until,
    type: "GradebookColumn",
    fields: "id,type,calendarId,calendarName,title,start,end,dynamicCalendarItemProps",
  });
  params.set("limit", String(MATERIALS_PAGE_SIZE));
  const [calendarResult, gradebookResult] = await allOrDrain([
    fetchAllResults(
      `${API_ORIGIN}/public/v1/calendars/items?${params}`,
      tabId,
      "CLEカレンダー",
      context,
      { strict: true },
    )
      .then((value) => ({ ok: true as const, value }))
      .catch((error) => {
        if (isCleAuthenticationError(error)) throw error;
        return { ok: false as const, value: error instanceof ClePartialResultsError ? error.results : null, retryAfterMs: retryAfterFromError(error) };
      }),
    fetchGradebookTasks(courses, courseGrades, tabId, context),
  ]);
  const activeCourseIds = new Set(courses.map((course) => course.courseId));
  const knownCourseIds = new Set(knownCourses.map((course) => course.courseId));
  const canRetainUnscopedUndated = (task: CleTask) => !restrictToCourses && !task.dueAt &&
    (!coursesVerified || knownCourseIds.has(task.courseId));
  const calendarTasks = (calendarResult.value || [])
    .filter((item) => asString(item.type) === "GradebookColumn")
    .map((item): CleTask => ({
      id: asString(item.id),
      courseId: asString(item.calendarId),
      courseName: asString(item.calendarName),
      title: asString(item.title),
      dueAt: asString(item.end) || asString(item.start),
      status: "状態不明",
    }))
    .filter((task) => task.id && task.courseId && task.title && task.dueAt)
    .filter((task) => !restrictToCourses || activeCourseIds.has(task.courseId));
  const preservedCalendarTasks = !calendarResult.ok
    ? previousTasks.filter((task) => activeCourseIds.has(task.courseId) ||
      (!restrictToCourses && Boolean(task.dueAt)) || canRetainUnscopedUndated(task))
    : [];
  const cachedGradebookTasks = previousTasks.filter(
    (task) =>
      (activeCourseIds.has(task.courseId) || canRetainUnscopedUndated(task)) &&
      !gradebookResult.successfulCourseIds.has(task.courseId),
  );
  const tasksByKey = new Map<string, CleTask>();
  for (const task of [
    ...cachedGradebookTasks,
    ...preservedCalendarTasks,
    ...calendarTasks,
    ...gradebookResult.tasks,
  ]) {
    tasksByKey.set(cachedTaskKey(task), task);
  }
  return {
    tasks: [...tasksByKey.values()].sort(compareTaskDueAt),
    retryAfterMs: Math.max(gradebookResult.retryAfterMs, calendarResult.ok ? 0 : calendarResult.retryAfterMs),
    successful:
      calendarResult.ok ||
      gradebookResult.successfulCourseIds.size > 0,
    warnings: [
      ...(gradebookResult.failedCourseNames.length
        ? [`課題を取得できない科目が${gradebookResult.failedCourseNames.length}件あります`]
        : []),
      ...(!calendarResult.ok
        ? ["CLEカレンダーを取得できなかったため、以前の課題を保持しました"]
        : []),
    ],
  };
}

function cachedTaskKey(task: CleTask) {
  return `${task.courseId}:${task.id}`;
}

function mergeCachedTaskStatuses(tasks: CleTask[], previousTasks: CleTask[]) {
  const previousByKey = new Map(previousTasks.map((task) => [cachedTaskKey(task), task]));
  return tasks.map((task) => {
    const previous = previousByKey.get(cachedTaskKey(task));
    return previous
      ? {
        ...task,
        ...(previous.status !== "状態不明" ? {
          status: previous.status,
          score: previous.score,
          possibleScore: task.possibleScore ?? previous.possibleScore,
          statusUpdatedAt: previous.statusUpdatedAt,
        } : {}),
        statusFailureCount: previous.statusFailureCount,
        statusNextRetryAt: previous.statusNextRetryAt,
      }
      : task;
  });
}

function taskStatusTtl(task: CleTask) {
  if (task.status === "採点済み") return GRADED_STATUS_TTL_MS;
  if (task.status === "提出済み") return 6 * 60 * 60 * 1000;
  if (task.status === "期限切れ") return 24 * 60 * 60 * 1000;
  return CLE_TASK_STATUSES_TTL_MS;
}

function taskStatusPriority(task: CleTask, now: number) {
  const dueAt = task.dueAt ? new Date(task.dueAt).getTime() : null;
  if (dueAt === null) return 2 * TASK_STATUS_WINDOW_MS;
  const distance = dueAt - now;
  const unresolved = !["提出済み", "採点済み", "期限切れ"].includes(task.status);
  if (unresolved && distance >= 0 && distance <= 24 * 60 * 60 * 1000) {
    return distance;
  }
  if (unresolved && distance >= 0) return 24 * 60 * 60 * 1000 + distance;
  if (task.status === "提出済み") return 2 * TASK_STATUS_WINDOW_MS + Math.abs(distance);
  return 3 * TASK_STATUS_WINDOW_MS + Math.abs(distance);
}

type TaskStatusOptions = {
  force: boolean;
  cursor?: number;
  priorityCourseId?: string;
  now?: number;
};

function taskStatusCandidates(tasks: CleTask[], options: TaskStatusOptions) {
  const now = options.now ?? Date.now();
  const candidates = tasks
    .filter((task) => {
      if (!task.dueAt) return true;
      const dueAt = new Date(task.dueAt).getTime();
      if (!Number.isFinite(dueAt)) return true;
      if (task.status === "提出済み") return true;
      if (
        options.force &&
        options.priorityCourseId &&
        task.courseId === options.priorityCourseId
      ) {
        return true;
      }
      return dueAt >= now - TASK_STATUS_LOOKBACK_MS &&
        dueAt <= now + TASK_STATUS_WINDOW_MS;
    })
    .filter((task) =>
      options.force || !isFreshAt(task.statusUpdatedAt, taskStatusTtl(task), now),
    )
    .sort((left, right) => {
      const leftFocused = left.courseId === options.priorityCourseId ? 0 : 1;
      const rightFocused = right.courseId === options.priorityCourseId ? 0 : 1;
      return leftFocused - rightFocused ||
        taskStatusPriority(left, now) - taskStatusPriority(right, now) ||
        cachedTaskKey(left).localeCompare(cachedTaskKey(right));
    });
  const ready = options.force ? candidates : candidates.filter((task) => (task.statusNextRetryAt || 0) <= now);
  return { candidates, ready };
}

function selectReadyTaskStatusTargets(ready: CleTask[], { force, cursor = 0 }: TaskStatusOptions) {
  const limit = force ? MAX_STATUS_TASK_LIMIT : NORMAL_STATUS_TASK_LIMIT;
  if (!force || ready.length <= limit) {
    return {
      targets: ready.slice(0, limit),
      nextCursor: force ? 0 : Math.max(0, cursor || 0),
    };
  }
  const start = Math.max(0, cursor || 0) % ready.length;
  const rotated = [...ready.slice(start), ...ready.slice(0, start)];
  const targets = rotated.slice(0, limit);
  return {
    targets,
    nextCursor: (start + targets.length) % ready.length,
  };
}

export function selectTaskStatusTargets(tasks: CleTask[], options: TaskStatusOptions) {
  const { candidates, ready } = taskStatusCandidates(tasks, options);
  return { ...selectReadyTaskStatusTargets(ready, options), candidateCount: candidates.length };
}

async function refreshTaskStatuses(
  tasks: CleTask[],
  courses: CleCourse[],
  discoveredGrades: Map<string, CourseGradeEvidence>,
  tabId?: number,
  force = false,
  cursor = 0,
  priorityCourseId = "",
  context?: CleRefreshContext,
  firstLoad = false,
) {
  const { candidates, ready } = taskStatusCandidates(tasks, { force, priorityCourseId });
  const statuses = new Map<string, CleTask>();
  const byId = new Map(courses.map((course) => [course.courseId, course]));
  const byCourse = new Map<string, CleTask[]>();
  for (const task of ready) {
    const group = byCourse.get(task.courseId);
    if (group) group.push(task);
    else byCourse.set(task.courseId, [task]);
  }
  const courseGrades = new Map<string, CourseGradeEvidence>();
  await mapWithConcurrency([...byCourse].slice(0, MAX_STATUS_COURSES_PER_REFRESH), SYNC_CONCURRENCY, async ([courseId, group]) => {
    const evidence = await fetchCourseGradeEvidence(courseId, group, byId.get(courseId), discoveredGrades.get(courseId), tabId, context);
    courseGrades.set(courseId, evidence);
    for (const task of group) {
      const grade = taskGradeFromCourse(task, evidence);
      const status = studentTaskStatus(task, evidence.student?.get(task.id), grade);
      if (status) statuses.set(cachedTaskKey(task), applyTaskStatus(task, studentEvidence(status, grade)));
    }
  });

  let verifiedCount = statuses.size;
  let failedCount = 0;
  const unresolved = ready.filter((task) => !statuses.has(cachedTaskKey(task)));
  const selection = selectReadyTaskStatusTargets(unresolved, { force, cursor });
  const checkBatch = (targets: CleTask[]) => mapWithConcurrency(
    targets,
    SYNC_CONCURRENCY,
    async (task): Promise<TaskStatusFetchResult> => {
      try {
        ensureRefreshTime(context);
        if (context?.taskOwnerHash && context.ownerHash && context.taskOwnerHash !== context.ownerHash) return { task, verified: false };
        const grades = courseGrades.get(task.courseId) ?? {};
        const error = grades.error ?? discoveredGrades.get(task.courseId)?.error;
        if (error) return { task, verified: false, error };
        return await fetchTaskStatus(task, grades, tabId, context);
      } catch (error) {
        if (isCleAuthenticationError(error)) throw error;
        return { task, verified: false, error };
      }
    },
  );
  const results = await checkBatch(selection.targets);
  // Reuse the course evidence and deadline. Never rotate, repeat a failed read
  // or bypass the normal retry window to complete an initial batch.
  if (firstLoad && !force && unresolved.length > results.length &&
      results.every(entry => entry.verified) && !context?.ownerConflict &&
      refreshRemaining(context) > 0) {
    results.push(...await checkBatch(unresolved.slice(results.length, MAX_STATUS_TASK_LIMIT)));
  }
  for (const entry of results) {
    const { task, verified, error } = entry;
    if (verified) {
      statuses.set(cachedTaskKey(task), task);
      verifiedCount += 1;
    } else if (!(error instanceof CleDeadlineError)) {
      const statusFailureCount = (task.statusFailureCount || 0) + 1;
      const delay = Math.min(HOUR_MS, 60 * 1000 * (2 ** Math.min(statusFailureCount - 1, 6)));
      statuses.set(cachedTaskKey(task), {
        ...task,
        statusFailureCount,
        statusNextRetryAt: Date.now() + Math.max(delay, retryAfterFromError(error)),
      });
      failedCount += 1;
    }
  }
  return {
    tasks: tasks.map((task) => statuses.get(cachedTaskKey(task)) || task),
    nextCursor: selection.nextCursor,
    targetCount: ready.length,
    verifiedCount,
    failedCount,
    pendingCount: Math.max(0, candidates.length - verifiedCount),
  };
}

export type MessagePartialReason = "budget" | "rate-limit" | "error" | "pagination";

export type MessageFetchResult = {
  messages: CleMessageCourse[];
  complete: boolean;
  nextPage: string | null;
  pendingCount: number;
  reason: MessagePartialReason | null;
  seenCourseIds?: string[];
  retryAfterMs?: number;
  warning?: string;
};

function sortMessages(messages: CleMessageCourse[]) {
  return [...messages].sort(
    (left, right) => right.unreadCount - left.unreadCount ||
      left.courseId.localeCompare(right.courseId),
  );
}

function mergeMessages(
  previous: CleMessageCourse[],
  fetched: CleMessageCourse[],
  complete: boolean,
  seenCourseIds: Iterable<string> = [],
  preservePrevious = false,
) {
  if (complete && !preservePrevious) return sortMessages(fetched);
  const byCourse = new Map(previous.map((message) => [message.courseId, message]));
  for (const courseId of seenCourseIds) byCourse.delete(courseId);
  fetched.forEach((message) => byCourse.set(message.courseId, message));
  return sortMessages([...byCourse.values()]);
}

function messageSummaryUrl(offset = 0, limit = MESSAGE_PAGE_SIZE) {
  return validateMessageCursor(`${MESSAGE_SUMMARY_PATH}?offset=${offset}&limit=${limit}`)!;
}

function validateMessageCursor(value: string | null | undefined) {
  if (!value) return null;
  try {
    const normalized = normalizePageUrl(value, CLE_ORIGIN);
    const parsed = new URL(normalized);
    if (parsed.pathname !== MESSAGE_SUMMARY_PATH) return null;
    const offsetValue = parsed.searchParams.get("offset");
    const limitValue = parsed.searchParams.get("limit");
    if (offsetValue !== null) {
      if (!/^\d+$/.test(offsetValue)) return null;
      const offset = Number(offsetValue);
      if (!Number.isSafeInteger(offset)) return null;
    }
    if (limitValue !== null) {
      if (!/^\d+$/.test(limitValue)) return null;
      const limit = Number(limitValue);
      if (!Number.isSafeInteger(limit) || limit <= 0 || limit > MESSAGE_PAGE_SIZE) return null;
    }
    parsed.searchParams.set("fields", MESSAGE_SUMMARY_FIELDS);
    parsed.searchParams.sort();
    return parsed.toString();
  } catch {
    return null;
  }
}

function messageCursorOffset(value: string) {
  const parsed = new URL(value);
  const raw = parsed.searchParams.get("offset");
  if (raw === null) return null;
  if (!/^\d+$/.test(raw)) return null;
  const offset = Number(raw);
  return Number.isSafeInteger(offset) ? offset : null;
}

function messageRecoveryCursor(currentUrl: string, itemCount: number) {
  const currentOffset = messageCursorOffset(currentUrl);
  if (currentOffset === null || itemCount <= 0) return null;
  const nextOffset = currentOffset + itemCount;
  return Number.isSafeInteger(nextOffset) ? messageSummaryUrl(nextOffset) : null;
}

function isJsonRecord(value: unknown): value is JsonRecord {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function messagePageIdSignature(items: JsonRecord[]) {
  const ids = [...new Set(
    items
      .map((item) => asString(item.courseId))
      .filter(Boolean),
  )].sort();
  return ids.length ? JSON.stringify(ids) : null;
}

function messageUnreadCount(item: JsonRecord) {
  if (!Object.prototype.hasOwnProperty.call(item, "numUnreadMessages")) return 0;
  const raw = item.numUnreadMessages;
  const value = typeof raw === "number"
    ? raw
    : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function requiredMessageResults(value: unknown) {
  const items = asRecord(value).results;
  if (!Array.isArray(items)) {
    throw new Error("CLEメッセージの応答形式を確認できませんでした。以前のデータを保持します。");
  }
  const records: JsonRecord[] = [];
  for (const item of items) {
    if (!isJsonRecord(item) || !asString(item.courseId).trim()) {
      throw new Error("CLEメッセージの科目情報が不正だったため、以前のデータを保持します。");
    }
    if (messageUnreadCount(item) === null) {
      throw new Error("CLEメッセージの未読数が不正だったため、以前のデータを保持します。");
    }
    records.push(item);
  }
  return records;
}

export async function fetchMessages(
  tabId?: number,
  previous: CleMessageCourse[] = [],
  context?: CleRefreshContext,
  resumeCursor?: string | null,
): Promise<MessageFetchResult> {
  const messages = new Map<string, CleMessageCourse>();
  const seenCourseIds = new Set<string>();
  const firstUrl = messageSummaryUrl(0);
  const resumeUrl = validateMessageCursor(resumeCursor);
  const cursorWasInvalid = Boolean(resumeCursor && !resumeUrl);
  const cursorWarning = cursorWasInvalid
    ? "メッセージの続きカーソルが不正だったため、先頭から再開しました。"
    : "";
  const resumedFromCursor = Boolean(resumeUrl && resumeUrl !== firstUrl);
  let nextUrl = firstUrl;
  let nextAfterHead = resumeUrl && resumeUrl !== firstUrl ? resumeUrl : null;
  let scannedPages = 0;
  const visited = new Set<string>();
  const pageSignatures = new Set<string>();
  let awaitingRecovery = false;
  let recoverySourceUrl: string | null = null;
  // Some CLE deployments return nextPage=self even at the end. Confirm that
  // empty boundary with limit=1; never infer completion from a loop alone.
  let terminalProbeSource: string | null = null;

  const partial = (
    nextPage: string | null,
    reason: MessagePartialReason,
    warning: string,
    retryAfterMs = 0,
  ): MessageFetchResult => ({
    messages: mergeMessages(previous, [...messages.values()], false, seenCourseIds),
    complete: false,
    nextPage: validateMessageCursor(nextPage),
    pendingCount: 1,
    reason,
    seenCourseIds: [...seenCourseIds],
    retryAfterMs,
    warning: [cursorWarning, warning].filter(Boolean).join(" "),
  });
  const complete = (): MessageFetchResult => ({
    messages: mergeMessages(
      previous,
      [...messages.values()],
      true,
      seenCourseIds,
    resumedFromCursor && scannedPages > 1,
    ),
    complete: true,
    nextPage: null,
    pendingCount: 0,
    reason: null,
    seenCourseIds: [...seenCourseIds],
    warning: cursorWarning || undefined,
  });

  for (let page = 0; page < MAX_MESSAGE_PAGES && nextUrl; page += 1) {
    try {
      ensureRefreshTime(context);
    } catch (error) {
      // A bounded refresh deadline is expected during a large message list.
      // Return the next validated cursor so the caller can resume instead of
      // throwing away pages that were already verified in this run.
      if (scannedPages > 0 && error instanceof CleDeadlineError) {
        return partial(
          terminalProbeSource || (awaitingRecovery ? recoverySourceUrl : nextUrl),
          "budget",
          "CLEメッセージの取得時間上限に達したため、取得済み分だけを保持します。",
        );
      }
      throw error;
    }
    if (visited.has(nextUrl)) {
      return partial(
        null,
        "pagination",
        "メッセージのページングカーソルが循環したため、取得済み分だけを保持しました。",
      );
    }
    visited.add(nextUrl);
    let response: unknown;
    try {
      response = await fetchJson(nextUrl, tabId, context);
    } catch (error) {
      if (isCleAuthenticationError(error)) throw error;
      if (scannedPages > 0) {
        return partial(
          terminalProbeSource || (awaitingRecovery ? recoverySourceUrl : nextUrl),
          error instanceof CleDeadlineError
            ? "budget"
            : error instanceof CleRequestError && error.status === 429
              ? "rate-limit"
              : "error",
          error instanceof CleDeadlineError
            ? "CLEメッセージの取得時間上限に達したため、取得済み分だけを保持します。"
            : `メッセージの途中取得に失敗したため、取得済み分だけを保持しました: ${error instanceof Error ? error.message : String(error)}`,
          retryAfterFromError(error),
        );
      }
      throw error;
    }
    let items: JsonRecord[];
    try {
      items = requiredMessageResults(response);
    } catch (error) {
      if (scannedPages > 0) {
        return partial(
          terminalProbeSource || (awaitingRecovery ? recoverySourceUrl : nextUrl),
          "error",
          error instanceof Error ? error.message : String(error),
        );
      }
      throw error;
    }

    const responseRecord = asRecord(response);
    const hasPagingField = Object.prototype.hasOwnProperty.call(responseRecord, "paging");
    const rawPaging = hasPagingField ? responseRecord.paging : undefined;
    const pagingIsValid = !hasPagingField || isJsonRecord(rawPaging);
    const paging = pagingIsValid ? rawPaging as JsonRecord | undefined : undefined;
    const hasNextPageField = Boolean(
      paging && Object.prototype.hasOwnProperty.call(paging, "nextPage"),
    );
    const rawNextPage = hasNextPageField ? paging?.nextPage : undefined;
    const explicitEnd = rawNextPage === null || rawNextPage === "";
    const nextPageIsValid = !hasNextPageField || explicitEnd || (
      typeof rawNextPage === "string" && rawNextPage.trim().length > 0
    );

    const currentSignature = messagePageIdSignature(items);
    const repeatedPage = Boolean(currentSignature && pageSignatures.has(currentSignature));
    if (currentSignature) pageSignatures.add(currentSignature);
    const contributesNewCourse = awaitingRecovery && items.some((item) => {
      const courseId = asString(item.courseId);
      return Boolean(courseId && !seenCourseIds.has(courseId));
    });

    // The result rows are valid even when paging metadata is not. Apply them
    // before returning the partial result so a malformed cursor cannot erase
    // a page that was already fetched successfully.
    scannedPages += 1;
    for (const item of items) {
      const courseId = asString(item.courseId);
      if (!courseId) continue;
      seenCourseIds.add(courseId);
      const unreadCount = messageUnreadCount(item) || 0;
      if (unreadCount <= 0) {
        // A later zero count is authoritative for a course already observed
        // with unread messages. Leaving the old map entry would keep stale
        // unread badges after a valid page reports it as read.
        messages.delete(courseId);
        continue;
      }
      messages.set(courseId, {
        courseId,
        courseName: asString(item.courseName) || "CLE科目",
        unreadCount,
      });
    }

    if (!pagingIsValid) {
      return partial(
        nextUrl,
        "pagination",
        "CLEメッセージのページ情報が不正だったため、取得済み分だけを保持しました。",
      );
    }
    if (!nextPageIsValid) {
      return partial(
        nextUrl,
        "pagination",
        "CLEメッセージの次ページ情報が不正だったため、取得済み分だけを保持しました。",
      );
    }
    if (terminalProbeSource && !items.length) {
      const offset = messageCursorOffset(nextUrl);
      const returnedNext = typeof rawNextPage === "string" ? validateMessageCursor(rawNextPage) : null;
      const verifiedBoundary = offset !== null && paging?.offset === offset && paging?.limit === 1 &&
        (explicitEnd || (returnedNext !== null && messageCursorOffset(returnedNext) === offset));
      if (verifiedBoundary) return complete();
      return partial(terminalProbeSource, "pagination", "CLEメッセージの終端を確認できなかったため、取得済み分を保持しました。");
    }
    // A probe can reveal data that arrived during pagination. Process it and
    // continue normally rather than skipping it or reporting a false end.
    if (terminalProbeSource) terminalProbeSource = null;
    if (repeatedPage) {
      return partial(
        awaitingRecovery ? recoverySourceUrl : null,
        "pagination",
        "メッセージの同じ内容（科目一覧）が繰り返されたため、取得済み分だけを保持しました。",
      );
    }

    const currentOffset = messageCursorOffset(nextUrl);
    const returnedNext = typeof rawNextPage === "string" ? validateMessageCursor(rawNextPage) : null;
    const boundaryMatches = !items.length && currentOffset !== null &&
      returnedNext !== null && messageCursorOffset(returnedNext) === currentOffset &&
      paging?.offset === currentOffset && Number.isSafeInteger(paging?.limit) && Number(paging?.limit) > 0;
    const probeUrl = boundaryMatches ? messageSummaryUrl(currentOffset!, 1) : null;
    if (probeUrl && !visited.has(probeUrl)) {
      terminalProbeSource = nextUrl;
      nextUrl = probeUrl;
      continue;
    }

    if (awaitingRecovery) {
      // An empty page with an explicit end marker (or no paging metadata at
      // all) is a valid terminal response, including when it was reached via
      // a recovery cursor. A non-empty page must still prove progress.
      if (!items.length && (explicitEnd || !hasNextPageField)) {
        awaitingRecovery = false;
        recoverySourceUrl = null;
        return complete();
      }
      awaitingRecovery = false;
      if (!contributesNewCourse) {
        return partial(
          recoverySourceUrl || nextUrl,
          "pagination",
          "CLEメッセージの循環回復先に新しい科目がなかったため、取得済み分だけを保持しました。",
        );
      }
      recoverySourceUrl = null;
    }

    const rawNext = hasNextPageField && typeof rawNextPage === "string"
      ? rawNextPage
      : "";
    let pageNextUrl: string | null = null;
    if (rawNext) {
      pageNextUrl = validateMessageCursor(rawNext);
      if (!pageNextUrl) {
        return partial(
          nextUrl,
          "pagination",
          "CLEメッセージの次ページURLが不正だったため、そこで停止しました。",
        );
      }
      // Return to normal page size after a non-empty boundary probe.
      if (new URL(nextUrl).searchParams.get("limit") === "1") {
        const normalPage = new URL(pageNextUrl);
        normalPage.searchParams.set("limit", String(MESSAGE_PAGE_SIZE));
        pageNextUrl = validateMessageCursor(normalPage.toString())!;
      }
      const currentOffset = messageCursorOffset(nextUrl);
      const nextOffset = pageNextUrl === null ? null : messageCursorOffset(pageNextUrl);
      if (
        currentOffset !== null &&
        nextOffset !== null &&
        nextOffset <= currentOffset
      ) {
        // CLE has occasionally returned a stale/self-looping nextPage. The
        // offset derived from the received item count is safe to try, and a
        // recovery is accepted only after its response contributes a new
        // course ID. This allows more than one recovery in a bounded scan.
        const recoveryUrl = items.length > 0
          ? messageRecoveryCursor(nextUrl, items.length)
          : null;
        if (recoveryUrl && !visited.has(recoveryUrl)) {
          awaitingRecovery = true;
          recoverySourceUrl = nextUrl;
          pageNextUrl = recoveryUrl;
        } else {
          return partial(
            nextUrl,
            "pagination",
            "CLEメッセージの次ページカーソルが前進しなかったため、取得済み分だけを保持しました。",
          );
        }
      }
    } else if (hasNextPageField) {
      pageNextUrl = null;
    } else if (items.length > 0) {
      // The endpoint may honor a smaller page size while omitting paging.
      // Continue by the number of rows received; an empty response is the
      // only implicit terminal marker.
      pageNextUrl = messageRecoveryCursor(nextUrl, items.length);
      if (!pageNextUrl) {
        return partial(
          nextUrl,
          "pagination",
          "CLEメッセージの続き位置を確認できなかったため、取得済み分だけを保持しました。",
        );
      }
    }

    if (scannedPages === 1 && !pageNextUrl && explicitEnd) return complete();
    if (scannedPages === 1 && nextAfterHead) {
      // Always scan the head page, then spend the remaining budget at the
      // cursor saved by the previous partial run.
      if (awaitingRecovery) {
        // A known persisted cursor is preferable to a recovery cursor derived
        // from the head response. It was not requested, so do not treat it as
        // an awaited recovery result.
        awaitingRecovery = false;
        recoverySourceUrl = null;
      }
      nextUrl = nextAfterHead;
      nextAfterHead = null;
    } else {
      nextUrl = pageNextUrl || "";
    }
    if (!nextUrl) {
      return complete();
    }
  }

  return partial(
    terminalProbeSource || (awaitingRecovery ? recoverySourceUrl : nextUrl),
    "budget",
    `CLEメッセージの取得上限（${MAX_MESSAGE_PAGES}ページ）に達したため、次回は続きから再開します。`,
  );
}

async function fetchCourses(tabId?: number, context?: CleRefreshContext) {
  const params = new URLSearchParams({
    limit: String(MATERIALS_PAGE_SIZE),
    expand: "course",
    fields: "courseId,childCourseId,userId,name,availability.available,course.id,course.courseId,course.externalId,course.name,course.organization,course.availability",
  });
  const items = await fetchAllResults(
    `${API_ORIGIN}/public/v1/users/me/courses?${params}`,
    tabId,
    "CLEコース",
    context,
  ).catch(error => {
    if (isCleAuthenticationError(error) || !(error instanceof ClePartialResultsError)) throw error;
    return error.results;
  });
  const courses = new Map<string, CleCourse>();
  const parentByChild = new Map<string, string>();
  for (const item of items) {
    const course = asRecord(item.course);
    if (course.organization === true) continue;
    const courseId = asString(item.courseId) || asString(course.id);
    const displayId = asString(course.courseId) || asString(course.externalId) || asString(item.courseId);
    const name = asString(course.name) || asString(item.name) || displayId;
    if (!courseId || !name) continue;
    const itemAvailability = asRecord(item.availability).available;
    const courseAvailability = asRecord(course.availability).available;
    const available = (itemAvailability === undefined || isYes(itemAvailability)) &&
      (courseAvailability === undefined || isYes(courseAvailability));
    const userId = asString(item.userId);
    const previous = courses.get(courseId);
    if (!previous || (!previous.available && available) || (!previous.userId && userId && previous.available === available)) {
      courses.set(courseId, { courseId, displayId, timetableCode: courseCodeFromDisplayId(displayId), name, available, ...(userId ? { userId } : {}) });
    }
    const childId = asString(item.childCourseId);
    if (available && childId && childId !== courseId && !parentByChild.has(childId)) parentByChild.set(childId, courseId);
  }
  const mergedChildren = new Set<string>();
  for (const [childId, parentId] of parentByChild) {
    const parent = courses.get(parentId);
    const child = courses.get(childId);
    // Keep a separate identity for timetable matching while using one CLE
    // course for acquisition. Leave ambiguous chains and cycles intact.
    if (!parent || !child || parentByChild.has(parentId)) continue;
    const { displayId, timetableCode, name } = child;
    (parent.mergedCourses ??= []).push({ displayId, timetableCode, name });
    mergedChildren.add(childId);
  }
  return [...courses.values()]
    .filter((course) => !mergedChildren.has(course.courseId))
    .sort((left, right) => left.displayId.localeCompare(right.displayId));
}

async function fetchAnnouncements(
  course: CleCourse,
  tabId?: number,
  context?: CleRefreshContext,
): Promise<CleAnnouncement[]> {
  const params = new URLSearchParams({
    limit: String(MATERIALS_PAGE_SIZE),
    includeExpired: "false",
    fields: "id,title,body,created",
  });
  const items = await fetchAllResults(
    `${API_ORIGIN}/public/v1/courses/${encodeURIComponent(course.courseId)}/announcements?${params}`,
    tabId,
    `${course.name}の連絡事項`,
    context,
    { strict: true },
  );
  return items.map((item): CleAnnouncement => ({
    id: asString(item.id),
    courseId: asString(item.courseId) || course.courseId,
    courseName: course.name,
    title: asString(item.title),
    body: asString(item.body),
    created: asString(item.created),
  }));
}

async function refreshAnnouncements(
  courses: CleCourse[],
  previous: Record<string, CleAnnouncementCourseCache>,
  recentCourseIds: Set<string>,
  priorityCourseCode: string,
  tabId?: number,
  context?: CleRefreshContext,
) {
  const cache = { ...previous };
  const now = Date.now();
  const candidates = courses
    .filter((course) => {
      const entry = cache[course.courseId];
      if (entry?.nextRetryAt && entry.nextRetryAt > now) return false;
      return !isFresh(entry?.updatedAt, CLE_ANNOUNCEMENTS_TTL_MS);
    })
    .sort((left, right) => {
      const leftPriority = courseMatchesCode(left, priorityCourseCode)
        ? 0
        : recentCourseIds.has(left.courseId) ? 1 : 2;
      const rightPriority = courseMatchesCode(right, priorityCourseCode)
        ? 0
        : recentCourseIds.has(right.courseId) ? 1 : 2;
      return leftPriority - rightPriority || left.displayId.localeCompare(right.displayId);
    })
    .slice(0, MAX_ANNOUNCEMENT_COURSES_PER_REFRESH);
  await mapWithConcurrency(candidates, SYNC_CONCURRENCY, async (course) => {
    try {
      ensureRefreshTime(context);
      const announcements = await fetchAnnouncements(course, tabId, context);
      const old = cache[course.courseId];
      if (!announcements.length && (old?.announcements.length || 0) > 0) {
        throw new CleRequestError(
          `${course.name}の連絡事項が空応答だったため、以前のデータを保持します。`,
          { retryable: true },
        );
      }
      cache[course.courseId] = {
        announcements,
        updatedAt: new Date().toISOString(),
        failureCount: 0,
        nextRetryAt: 0,
      };
    } catch (error) {
      if (isCleAuthenticationError(error)) throw error;
      if (error instanceof CleDeadlineError) return;
      const old = cache[course.courseId];
      const failureCount = (old?.failureCount || 0) + 1;
      const base = 60 * 1000 * (2 ** Math.min(failureCount - 1, 6));
      const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(base / 4)));
      const delay = Math.min(
        60 * 60 * 1000,
        Math.max(base + jitter, retryAfterFromError(error)),
      );
      cache[course.courseId] = {
        announcements: old?.announcements || [],
        updatedAt: old?.updatedAt || null,
        failureCount,
        nextRetryAt: Date.now() + delay,
      };
    }
  });
  const activeIds = new Set(courses.map((course) => course.courseId));
  for (const courseId of Object.keys(cache)) {
    if (!activeIds.has(courseId)) delete cache[courseId];
  }
  const announcements = sortedAnnouncements(courses.flatMap((course) => cache[course.courseId]?.announcements || []));
  const updatedAt = latestTimestamp(
    courses.map((course) => cache[course.courseId]?.updatedAt),
  );
  const pendingCount = courses.filter((course) =>
    !isFresh(cache[course.courseId]?.updatedAt, CLE_ANNOUNCEMENTS_TTL_MS)
  ).length;
  return { announcements, cache, updatedAt, pendingCount };
}

const MESSAGE_PAGINATION_VERSION = 3;

export function needsMessageRecoveryUpgrade(data: CleData | null | undefined) {
  return Boolean(data?.messagesComplete === false &&
    data.messagesPaginationVersion !== MESSAGE_PAGINATION_VERSION &&
    data.warnings?.some(warning => /メッセージ.*(?:次ページカーソルが前進しなかった|再試行待機中)/.test(warning)));
}

export function getCleRetryAt() {
  return Math.max(
    readTimestamp(CLE_ATTEMPT_KEY) + MANUAL_REFRESH_TTL_MS,
    readFailureState(CLE_FAILURE_KEY).nextRetryAt,
    readTimestamp(CLE_LEASE_KEY),
  );
}

export async function refreshCle(
  previous?: CleData | null,
  tabId?: number,
  onProgress?: (value: string) => void,
  force = false,
  options: CleRefreshOptions = {},
): Promise<CleData> {
  if (!options.bypassBackoff && !force) requireRetryAvailable(CLE_FAILURE_KEY, "CLE更新");
  // A single retry after successful reauthentication must not be rejected by
  // the timestamp written by the unauthorized request itself.
  if (!force && !options.bypassBackoff) {
    requireCooldown(CLE_ATTEMPT_KEY, 60 * 1000, "CLE更新の再試行は1分後にできます。");
  }
  const release = acquireLease();
  writeCoordinationValue(CLE_ATTEMPT_KEY, String(Date.now()));
  const storedPrevious = previous || EMPTY_CLE_DATA;
  previous = visibleCleData(storedPrevious);
  const completedResources = new Set<string>();
  const partialResources = new Set<string>();
  const context: CleRefreshContext = {
    deadlineAt: Date.now() + CLE_REFRESH_DEADLINE_MS,
    persistLists: true,
    partialLists: new Set(),
    listErrors: new Map(),
    requiresOwner: Boolean(storedPrevious.ownerHash),
  };
  const resourceEvidence = new Map<string, string | null>();
  const markResource = (resource: string, complete: boolean) => {
    (complete ? completedResources : partialResources).add(resource);
    resourceEvidence.set(resource, context.ownerHash || null);
  };
  try {
    onProgress?.("CLEキャッシュを確認中");
    const completed = new Set<string>();
    const warnings: string[] = [];
    const markDone = (label: string) => {
      completed.add(label);
      onProgress?.(`${[...completed].join(" / ")} 取得済み`);
    };
    const now = new Date().toISOString();
    const coursesFresh = !force &&
      isFresh(clePartUpdatedAt(previous, "coursesUpdatedAt"), CLE_COURSES_TTL_MS);
    const tasksFresh = !force &&
      previous?.taskScopeVersion === CLE_TASK_SCOPE_VERSION &&
      isFresh(clePartUpdatedAt(previous, "tasksUpdatedAt"), options.refreshRecent ? MANUAL_REFRESH_TTL_MS : CLE_TASKS_TTL_MS);
    const messagesTtl = options.refreshRecent
      ? MANUAL_REFRESH_TTL_MS
      : options.messagesFocused
      ? CLE_MESSAGES_FOCUSED_TTL_MS
      : CLE_MESSAGES_TTL_MS;
    const previousMessagesComplete =
      previous?.messagesComplete !== false &&
      (previous?.messagesPendingCount || 0) === 0;
    // One bounded upgrade recovery for legacy pagination failures. Older
    // versions replaced the cause with a generic waiting message. The global
    // cooldown/lease still applies; a subsequent failure uses normal backoff.
    const recoverLegacyBoundary = needsMessageRecoveryUpgrade(previous);
    const messagesFresh = !force &&
      previousMessagesComplete &&
      isFresh(clePartUpdatedAt(previous, "messagesUpdatedAt"), messagesTtl);
    const willFetchMessages = !messagesFresh && (force || recoverLegacyBoundary || retryAvailable(CLE_MESSAGES_FAILURE_KEY));
    const taskStatusesFresh = !force &&
      isFresh(clePartUpdatedAt(previous, "taskStatusesUpdatedAt"), options.refreshRecent ? MANUAL_REFRESH_TTL_MS : CLE_TASK_STATUSES_TTL_MS);
    const activeCourses = options.activeCourses || [];
    const courseFailure = readFailureState(CLE_COURSES_FAILURE_KEY);
    // A cached membership and a gradebook queried by userId do not establish
    // who is signed in. Verify the current session before resuming its tasks.
    if (coursesFresh && previous.ownerHash && previous.taskStatusPendingCount &&
        courseFailure.nextRetryAt <= Date.now() && selectTaskStatusTargets(previous.tasks, { force: false }).targets.length) {
      await fetchJson(`${API_ORIGIN}/public/v1/users/me/courses?limit=1&fields=userId`, tabId, context);
      if (!context.ownerHash || context.ownerHash !== previous.ownerHash) {
        return { ...storedPrevious, warnings: ["利用者を確認できないため、以前のデータを保持しました。"] };
      }
    }
    const coursesPromise = coursesFresh || (!force && courseFailure.nextRetryAt > Date.now())
      ? Promise.resolve({
        courses: previous?.courses || [],
        updatedAt: clePartUpdatedAt(previous, "coursesUpdatedAt"),
        coursesVerified: coursesFresh && courseFailure.count === 0 && Boolean(previous?.courses.length),
      }).then((result) => {
        if (!coursesFresh) warnings.push("コース: 再試行待機中のため以前のデータを使用");
        markDone("コースキャッシュ");
        return result;
      })
      : fetchCourses(tabId, context)
        .then((courses) => {
          if (context.ownerHash) previous = ownerView(storedPrevious, EMPTY_CLE_DATA, CLE_OWNER_RESOURCES, context.ownerHash);
          const partial = [...context.partialLists!].some(url => new URL(url).pathname.endsWith("/users/me/courses"));
          if (partial) {
            const error = [...context.listErrors!.entries()].find(([url]) => new URL(url).pathname.endsWith("/users/me/courses"))?.[1];
            if (asRecord(error).reason === "budget" || error instanceof CleDeadlineError) removeCoordinationValue(CLE_COURSES_FAILURE_KEY);
            else recordFailure(CLE_COURSES_FAILURE_KEY, retryAfterFromError(error));
            markResource("courses", false);
            warnings.push("コース: 一部未取得です。続きは次回に確認します。");
            return { courses: [...new Map([...(previous?.courses || []), ...courses].map(course => [course.courseId, course])).values()],
              updatedAt: clePartUpdatedAt(previous, "coursesUpdatedAt") };
          }
          if (!courses.length && (previous?.courses.length || 0) > 0) {
            throw new CleRequestError(
              "CLEコースが空応答だったため、以前のデータを保持します。",
              { retryable: true },
            );
          }
          removeCoordinationValue(CLE_COURSES_FAILURE_KEY);
          markResource("courses", true);
          markDone("コース");
          return { courses, updatedAt: now, coursesVerified: courses.length > 0 };
        })
        .catch((error) => {
          if (isCleAuthenticationError(error)) throw error;
          recordFailure(CLE_COURSES_FAILURE_KEY, retryAfterFromError(error));
          warnings.push(`コース: ${error instanceof Error ? error.message : String(error)}`);
          markDone("コースキャッシュ");
          return {
            courses: previous?.courses || [],
            updatedAt: clePartUpdatedAt(previous, "coursesUpdatedAt"),
            coursesVerified: false,
          };
        });
    const scopePromise = coursesPromise.then((result) => ({
      ...result,
      resolvedCourses: resolveActiveCleCourses(result.courses, activeCourses),
    }));
    const discoveredGrades = new Map<string, CourseGradeEvidence>();
    const tasksPromise =
      tasksFresh || (!force && !retryAvailable(CLE_TASKS_FAILURE_KEY))
        ? scopePromise.then(({ courses, coursesVerified }) => {
          if (!tasksFresh) warnings.push("課題: 再試行待機中のため以前のデータを使用");
          markDone("課題キャッシュ");
          let tasks = previous?.tasks || [];
          if (!activeCourses.length && coursesVerified) {
            const knownCourseIds = new Set(courses.map((course) => course.courseId));
            tasks = tasks.filter((task) => task.dueAt || knownCourseIds.has(task.courseId));
          }
          return { tasks, updatedAt: clePartUpdatedAt(previous, "tasksUpdatedAt") };
        })
        : scopePromise
          .then(({ courses, coursesVerified, resolvedCourses }) => {
            if (activeCourses.length && !resolvedCourses.length) {
              throw new Error("KOANの履修科目とCLEコースを対応付けできませんでした。");
            }
            return fetchTasks(
              resolvedCourses,
              previous?.tasks || [],
              { restrictToCourses: activeCourses.length > 0, coursesVerified: Boolean(coursesVerified), knownCourses: courses },
              discoveredGrades,
              tabId,
              context,
            );
          })
          .then((result) => {
            warnings.push(...result.warnings);
            const partialCourses = [...context.partialLists!].some(url => new URL(url).pathname.endsWith("/users/me/courses"));
            if (partialCourses) result.warnings.push("コース一覧の続きが残っています");
            if (result.successful) {
              markResource("tasks", false);
              if (result.warnings.length) {
                recordFailure(CLE_TASKS_FAILURE_KEY, result.retryAfterMs);
                markDone("課題一部");
                return {
                  tasks: result.tasks,
                  updatedAt: clePartUpdatedAt(previous, "tasksUpdatedAt"),
                };
              }
              removeCoordinationValue(CLE_TASKS_FAILURE_KEY);
              markResource("tasks", true);
              markDone("課題");
              return { tasks: result.tasks, updatedAt: now };
            }
            recordFailure(CLE_TASKS_FAILURE_KEY, result.retryAfterMs);
            markDone("課題キャッシュ");
            return {
              tasks: result.tasks,
              updatedAt: clePartUpdatedAt(previous, "tasksUpdatedAt"),
            };
          })
          .catch((error) => {
            if (isCleAuthenticationError(error)) throw error;
            recordFailure(CLE_TASKS_FAILURE_KEY, retryAfterFromError(error));
            warnings.push(`課題: ${error instanceof Error ? error.message : String(error)}`);
            markDone("課題キャッシュ");
            return {
              tasks: previous?.tasks || [],
              updatedAt: clePartUpdatedAt(previous, "tasksUpdatedAt"),
            };
          });
    const messagesPromise =
      !willFetchMessages
        ? Promise.resolve({
          messages: previous?.messages || [],
          updatedAt: clePartUpdatedAt(previous, "messagesUpdatedAt"),
          nextPage: previous?.messagesNextPage || null,
          complete: previousMessagesComplete,
          pendingCount: previous?.messagesPendingCount || 0,
        }).then((result) => {
          if (!messagesFresh) {
            const cause = previous?.warnings?.filter(warning => warning.startsWith("メッセージ:")) || [];
            warnings.push(...(cause.length ? cause : ["メッセージ: 再試行待機中のため以前のデータを使用"]));
          }
          markDone("メッセージキャッシュ");
          return result;
        })
        : coursesPromise.then(() => fetchMessages(
          tabId,
          previous?.messages || [],
          context,
          previous?.messagesComplete === false ? previous.messagesNextPage : null,
        )).then((result) => {
          if (result.warning) warnings.push(`メッセージ: ${result.warning}`);
          if (!result.complete) {
            markResource("messages", false);
            if (result.reason === "budget") {
              // Reaching the bounded scan budget is normal progress, not a
              // transport failure. Keep the resume cursor without poisoning
              // the retry backoff used for rate limits and outages.
              removeCoordinationValue(CLE_MESSAGES_FAILURE_KEY);
            } else {
              recordFailure(CLE_MESSAGES_FAILURE_KEY, result.retryAfterMs);
            }
            markDone("メッセージ一部");
            return {
              messages: result.messages,
              updatedAt: clePartUpdatedAt(previous, "messagesUpdatedAt"),
              nextPage: result.nextPage,
              complete: false,
              pendingCount: result.pendingCount,
            };
          }
          removeCoordinationValue(CLE_MESSAGES_FAILURE_KEY);
          markResource("messages", true);
          markDone("メッセージ");
          return {
            messages: result.messages,
            updatedAt: now,
            nextPage: result.nextPage,
            complete: true,
            pendingCount: result.pendingCount,
          };
        }).catch((error) => {
          if (isCleAuthenticationError(error)) throw error;
          recordFailure(CLE_MESSAGES_FAILURE_KEY, retryAfterFromError(error));
          warnings.push(`メッセージ: ${error instanceof Error ? error.message : String(error)}`);
          markDone("メッセージキャッシュ");
          return {
            messages: previous?.messages || [],
            updatedAt: clePartUpdatedAt(previous, "messagesUpdatedAt"),
            nextPage: previous?.messagesNextPage || null,
            // A failed refresh must invalidate a previously complete cache;
            // otherwise its recent timestamp can make the next refresh look
            // fresh and suppress the retry that is needed to recover it.
            complete: false,
            pendingCount: Math.max(1, previous?.messagesPendingCount || 0),
          };
        });
    const scopeAndTasks = Promise.all([scopePromise, tasksPromise]).then(([scope, result]) => {
      if (context.ownerHash && resourceOwner(storedPrevious, "tasks") && resourceOwner(storedPrevious, "tasks") !== context.ownerHash &&
        !completedResources.has("tasks") && !partialResources.has("tasks")) result.tasks = previous?.tasks || [];
      context.taskOwnerHash = completedResources.has("tasks") || partialResources.has("tasks")
        ? context.ownerHash || undefined : resourceOwner(storedPrevious, "tasks");
      return {
        ...scope,
        taskResult: result,
        tasks: mergeCachedTaskStatuses(result.tasks, previous?.tasks || []),
      };
    });
    const statusPromise = scopeAndTasks.then(({ courses, resolvedCourses, tasks }) =>
      refreshTaskStatuses(
        tasks,
        courses,
        discoveredGrades,
        tabId,
        force,
        previous?.taskStatusCursor || 0,
        resolvedCourses.find((course) => courseMatchesCode(course, options.priorityCourseCode))?.courseId,
        context,
        !clePartUpdatedAt(previous, "tasksUpdatedAt"),
      ),
    );
    const announcementPromise = scopeAndTasks.then(async ({ courses, resolvedCourses, tasks }) => {
      // A grade may be the first response identifying the current account.
      if (storedPrevious.ownerHash && !context.ownerHash) await statusPromise;
      const previousCache = cachedAnnouncementCourses(previous);
      if ((context.ownerHash && storedPrevious.ownerHash && context.ownerHash !== storedPrevious.ownerHash && resourceEvidence.get("courses") !== context.ownerHash) || (activeCourses.length && !resolvedCourses.length) || (!courses.length && Object.keys(previousCache).length)) {
        return {
          announcements: previous ? restoreCleAnnouncements(previous).announcements || [] : [],
          cache: previousCache,
          updatedAt: clePartUpdatedAt(previous, "announcementsUpdatedAt"),
          pendingCount: Math.max(1, activeCourses.length),
        };
      }
      // Explicit scope can start while the message list is still paging. When
      // no scope is known, the latest messages still identify relevant courses.
      const recentMessages = activeCourses.length ? previous?.messages || [] : (await messagesPromise).messages;
      const recentCourseIds = new Set([...tasks.map((task) => task.courseId), ...recentMessages.map((message) => message.courseId)]);
      const candidates = activeCourses.length ? resolvedCourses : courses.filter((course) => recentCourseIds.has(course.courseId));
      onProgress?.("連絡事項を取得中");
      return refreshAnnouncements(candidates, previousCache, recentCourseIds, options.priorityCourseCode || "", tabId, context);
    });
    const [{ courses, updatedAt: coursesUpdatedAt, taskResult }, messagesResult, statusResult, announcementResult] =
      await allOrDrain([scopeAndTasks, messagesPromise, statusPromise, announcementPromise]);
    const { tasks } = statusResult;
    const { messages } = messagesResult;
    let taskStatusesUpdatedAt = clePartUpdatedAt(previous, "taskStatusesUpdatedAt");
    if (statusResult.targetCount === 0) {
      taskStatusesUpdatedAt = taskStatusesFresh
        ? taskStatusesUpdatedAt
        : now;
      markDone("状態キャッシュ");
    } else if (statusResult.verifiedCount > 0) {
      taskStatusesUpdatedAt = now;
      markDone("状態");
    } else {
      markDone("状態キャッシュ");
    }
    if (statusResult.pendingCount > 0) {
      warnings.push(`課題状態: 残り${statusResult.pendingCount}件`);
      taskStatusesUpdatedAt = clePartUpdatedAt(previous, "taskStatusesUpdatedAt");
    }
    if (statusResult.failedCount > 0) {
      warnings.push(`課題状態: ${statusResult.failedCount}件の取得に失敗しました`);
    }

    const announcements = announcementResult.announcements;
    const announcementsUpdatedAt = announcementResult.updatedAt;
    if (Object.values(announcementResult.cache).some(entry => entry.updatedAt === now)) markResource("announcements", false);
    if (courses.length && !announcementResult.pendingCount && ![...context.partialLists!].some(url => url.includes("/announcements"))) {
      markResource("announcements", true);
    }
    if (announcementResult.pendingCount > 0) {
      warnings.push(`連絡事項: 残り${announcementResult.pendingCount}科目`);
    }
    markDone("連絡事項");

    onProgress?.("取得結果を整理中");
    const tasksUpdatedAt = taskResult.updatedAt;
    const messagesUpdatedAt = messagesResult.updatedAt;
    removeCoordinationValue(CLE_FAILURE_KEY);
    const next: CleData = {
      courses,
      tasks,
      messages,
      unreadMessages: messages.reduce((sum, item) => sum + item.unreadCount, 0),
      announcements,
      updatedAt: latestTimestamp([coursesUpdatedAt, tasksUpdatedAt, messagesUpdatedAt, taskStatusesUpdatedAt, announcementsUpdatedAt]),
      coursesUpdatedAt,
      tasksUpdatedAt,
      messagesUpdatedAt,
      messagesNextPage: messagesResult.nextPage,
      messagesComplete: messagesResult.complete,
      messagesPendingCount: messagesResult.pendingCount,
      messagesPaginationVersion: willFetchMessages ? MESSAGE_PAGINATION_VERSION : previous?.messagesPaginationVersion,
      taskStatusesUpdatedAt,
      taskScopeVersion: CLE_TASK_SCOPE_VERSION,
      taskStatusCursor: statusResult.nextCursor,
      announcementsUpdatedAt,
      announcementCourses: announcementResult.cache,
      announcementsPendingCount: announcementResult.pendingCount,
      taskStatusPendingCount: statusResult.pendingCount,
      warnings,
      listCrawls: loadCleCache()?.listCrawls || {},
      listCrawlHistory: loadCleCache()?.listCrawlHistory || {},
    };
    if (context.ownerConflict) return { ...storedPrevious, listCrawls: loadCleCache()?.listCrawls,
      listCrawlHistory: loadCleCache()?.listCrawlHistory,
      warnings: ["取得中にアカウントが変わったため、以前のデータを保持します。"] };
    const identifiedSwitch = Boolean(context.ownerHash && storedPrevious.ownerHash && context.ownerHash !== storedPrevious.ownerHash);
    const confirmed = (resources: Set<string>) => [...resources].filter(resource =>
      !identifiedSwitch || resourceEvidence.get(resource) === context.ownerHash);
    const owned = applyCacheOwnership(storedPrevious, next, context.ownerHash || null,
      confirmed(completedResources), CLE_OWNER_RESOURCES, confirmed(partialResources));
    if (!context.ownerHash && storedPrevious.ownerHash) owned.warnings = [...(owned.warnings || []), "利用者を確認できないため、以前のデータを保持しました。"];
    owned.listCrawls = Object.fromEntries(Object.entries(next.listCrawls || {}).filter(([, state]) =>
      !state.complete || Boolean(storedPrevious.ownerHash &&
        (!context.ownerHash || (identifiedSwitch ? state.ownerHash !== context.ownerHash : state.ownerHash && state.ownerHash !== context.ownerHash)))));
    owned.listCrawlHistory = Object.fromEntries(Object.entries(next.listCrawlHistory || {}).filter(([key]) => key in (owned.listCrawls || {})));
    if (!context.ownerHash && !storedPrevious.ownerHash && (completedResources.has("tasks") || completedResources.has("courses"))) owned.tasks = next.tasks;
    owned.unreadMessages = owned.messages.reduce((sum, message) => sum + message.unreadCount, 0);
    if (owned.ownerHash && storedPrevious.ownerHash && owned.ownerHash !== storedPrevious.ownerHash) {
      owned.warnings = [...(owned.warnings || []), "アカウント切り替え後の未確認データは表示しません。"];
    }
    return owned;
  } catch (error) {
    recordFailure(CLE_FAILURE_KEY);
    throw error;
  } finally {
    onProgress?.("");
    release();
  }
}

export function cleTaskUrl(task: CleTask) {
  return `${CLE_ORIGIN}/ultra/courses/${encodeURIComponent(task.courseId)}/grades`;
}

export function cleMessageUrl(courseId: string) {
  return `${CLE_ORIGIN}/ultra/courses/${encodeURIComponent(courseId)}/messages`;
}

export function cleCourseUrl(courseId: string) {
  return `${CLE_ORIGIN}/ultra/courses/${encodeURIComponent(courseId)}/outline`;
}
