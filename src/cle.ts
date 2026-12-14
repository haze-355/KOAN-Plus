import { lacksSubmissionEvidence, TASK_STATUS_LOOKBACK_MS } from "./cle-status";
import { taskRelease, type TaskRelease } from "./task-release";
import { withoutInlineHandlers } from "./parser-html";
import { restoreCleAnnouncements, sortedAnnouncements } from "./cle-cache";
import { RETRY_BASE_MS, startSyncAttempt, SYNC_STATE_KEY, withStorageLock } from "./sync";
import { applyCacheOwnership, hashCacheOwner, ownerView, resourceOwner, type CacheOwnership } from "./cache-owner";
import { CHECKPOINT_INTERVAL_MS, crawlCleList, fingerprint, type CleListCrawl } from "./cle-crawl";
import { httpFailure, isAuthenticationError, pageFailure, requestFailure, responseFailure, type FailureKind, type FailureResponse } from "./request-error";
import {
  CLE_CACHE_KEY,
  CLE_MATERIALS_CACHE_KEY,
  loadCleMaterialsCache,
  loadCleCache,
  loadCleOwnerHash,
  saveCleCache,
  saveCleMaterialsCache,
} from "./storage";

export { compactCleCache, restoreCleAnnouncements } from "./cle-cache";

const jaCollator = new Intl.Collator("ja");
const CLE_ORIGIN = "https://www.cle.osaka-u.ac.jp";
const API_ORIGIN = `${CLE_ORIGIN}/learn/api`;
const REQUEST_TIMEOUT_MS = 30 * 1000;
const CLE_REFRESH_DEADLINE_MS = 120 * 1000;
const REQUEST_RETRY_LIMIT = 2;
const RETRY_BASE_DELAY_MS = 500;
const RETRY_MAX_DELAY_MS = 10 * 1000;
const MAX_RESPONSE_TEXT_LENGTH = 10 * 1024 * 1024;
const MESSAGE_PAGE_SIZE = 100;
const MESSAGE_SUMMARY_PATH = "/learn/api/v1/messages/summary";
const MESSAGE_SUMMARY_FIELDS = "courseId,courseName,numUnreadMessages";
const TASK_STATUS_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const GRADED_STATUS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const RELEASE_TTL_MS = 2 * HOUR_MS;
// Material lists are intentionally kept usable for longer than the dashboard
// summary. Opening a course should be cache-first; an explicit "再取得" is
// available when the user needs to verify the latest list immediately.
const MATERIALS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
// Recheck even unchanged parent timestamps daily. Manual refresh always reads the listing.
const ATTACHMENT_RECHECK_MS = 24 * 60 * 60 * 1000;
export const MATERIALS_CACHE_MAX_COURSES = 50;
export const MATERIALS_CACHE_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const MATERIALS_CACHE_RETRY_MAX_COURSES = 25;
const MATERIALS_PAGE_SIZE = 100;
const MAX_MATERIAL_FOLDER_DEPTH = 8;
const MAX_API_PAGES = 100;
const MATERIAL_FETCH_CONCURRENCY = 8;
const SYNC_CONCURRENCY = 8;
const CLE_LEASE_KEY = "koan-plus-cle-refresh-lease-v1";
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
  contentId?: string;
  release?: TaskRelease;
  statusReadIssue?: "permission" | "unavailable";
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
  // Only direct file attachments have a reusable, versioned listing.
  sourceModified?: string;
  attachmentCheckedAt?: string;
  isNew?: boolean;
  isUpdated?: boolean;
};

export type CleMaterialList = CacheOwnership & {
  courseId: string;
  materials: CleMaterial[];
  updatedAt: string;
  complete?: boolean;
  warnings?: string[];
  crawl?: MaterialCrawl;
  previousMaterialKeys?: string[];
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
  ultra?: boolean;
  stable: boolean;
  retryAt?: number;
};
const MATERIAL_OWNER_RESOURCES = { materials: ["materials", "updatedAt", "complete", "warnings", "crawl", "previousMaterialKeys"] } as const;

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
  taskStatusActiveCourseIds?: string[];
  warnings?: string[];
  listCrawls?: Record<string, CleListCrawl>;
  listCrawlHistory?: Record<string, CleListCrawl[]>;
};

export const CLE_OWNER_RESOURCES = {
  courses: ["courses", "coursesUpdatedAt"],
  tasks: ["tasks", "tasksUpdatedAt", "taskStatusesUpdatedAt", "taskStatusCursor", "taskStatusPendingCount", "taskStatusActiveCourseIds"],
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
  tabUnresponsive?: boolean;
  ok: boolean;
  response?: CleTabResponse;
  error?: string;
  downloadId?: number;
  files?: Array<{ url: string; fileName: string; contentId?: string }>;
  heads?: Array<{ url: string; ok: boolean; status?: number; contentDisposition: string; contentType: string }>;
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
  focus?: () => { tasks: boolean; courseCode?: string };
  onPreview?: (patch: Partial<CleData>) => void;
  messagesFocused?: boolean;
  refreshRecent?: boolean;
  bypassBackoff?: boolean;
};

const jsonRequests = new Map<string, Promise<unknown>>();
const materialRequests = new Map<string, Promise<CleMaterialList>>();
const downloadRequests = new Map<string, Promise<number>>();

type CleRefreshContext = {
  signal?: AbortSignal;
  serverStop?: CleRequestError;
  deadlineAt: number;
  prioritize?: (path: string) => boolean;
  ownerHash?: string | null;
  ownerConflict?: boolean;
  persistLists?: boolean;
  partialLists?: Set<string>;
  listErrors?: Map<string, unknown>;
  requiresOwner?: boolean;
  taskOwnerHash?: string;
  wroteListCheckpoint?: boolean;
  checkpointStore?: CleRefreshContext["listStore"];
  listStore?: { read: (url: string) => CleListCrawl | undefined; save: (url: string, state: CleListCrawl) => boolean };
};

class CleRequestSemaphore {
  private limit: number;
  private successes = 0;
  private active = 0;
  private queue: Array<{ slots: number; start: (slots: number) => void; priority: () => number }> = [];
  private overtakes = 0;

  constructor(private readonly maximum: number) {
    this.limit = Math.max(1, Math.floor(maximum) || 1);
  }

  private backoff() {
    this.successes = 0;
    this.limit = Math.max(2, Math.floor(this.limit / 2));
  }

  private drain() {
    while (this.queue.length && this.active < this.limit) {
      // Re-evaluate focus when a slot actually opens. After one window of
      // overtakes, the oldest waiter (including multi-slot HEAD) goes first.
      let index = 0;
      if (this.overtakes < this.limit) {
        let best = this.queue[0].priority();
        for (let i = 1; i < this.queue.length; i++) {
          const rank = this.queue[i].priority();
          if (rank > best) { best = rank; index = i; }
        }
      }
      const slots = Math.min(this.limit, this.queue[index].slots);
      if (this.active + slots > this.limit) break;
      this.overtakes = index ? this.overtakes + 1 : 0;
      const [{ start }] = this.queue.splice(index, 1);
      this.active += slots;
      start(slots);
    }
  }

  async run<T>(
    task: (holdUntil: (request: Promise<unknown>) => void, slots: number) => Promise<T>,
    context?: CleRefreshContext,
    requestedSlots = 1,
    priority: () => number = () => 0,
    throttled?: (result: T) => boolean,
  ): Promise<T> {
    ensureRefreshTime(context);
    const requested = Math.max(1, Math.min(this.maximum, Math.floor(requestedSlots) || 1));
    const slots = await new Promise<number>((resolve, reject) => {
      const ticket = {
        slots: requested, priority,
        start: (granted: number) => {
          if (timer !== undefined) globalThis.clearTimeout(timer);
          resolve(granted);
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
      const result = await task((request) => { inFlight = request; }, slots);
      if (throttled?.(result)) this.backoff();
      else if (this.limit < this.maximum && ++this.successes >= this.maximum) {
        this.limit++;
        this.successes = 0;
      }
      return result;
    } catch (error) {
      this.successes = 0;
      if (error instanceof CleRequestError && error !== context?.serverStop) {
        const overloaded = error.status === 429 || error.status === 503;
        if (overloaded) this.backoff();
        // Queued requests recheck the context after acquiring a slot.
        if (context && (overloaded || error.retryAfterMs > 0)) context.serverStop ??= error;
      }
      throw error;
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
  readonly tabUnresponsive: boolean;

  constructor(
    message: string,
    options: {
      status?: number;
      retryAfterMs?: number;
      retryable?: boolean;
      tabUnresponsive?: boolean;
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
    this.tabUnresponsive = Boolean(options.tabUnresponsive);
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
  if (context?.serverStop) throw context.serverStop;
  if (context?.signal?.aborted || (context && refreshRemaining(context) <= 0)) throw new CleDeadlineError();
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
  const statusSelection = pendingStatuses ? selectTaskStatusTargets(data.tasks, {
    force: false, activeCourseIds: Array.isArray(data.taskStatusActiveCourseIds) ? new Set(data.taskStatusActiveCourseIds) : undefined,
  }) : null;
  const pendingAnnouncements = data.announcementsPendingCount || 0;
  const now = Date.now();
  const announcementsFresh = pendingAnnouncements > 0
    ? Object.values(data.announcementCourses || {}).filter(entry => (entry?.nextRetryAt || 0) > now).length === pendingAnnouncements
    : !hasAnnouncementScope || isFresh(clePartUpdatedAt(data, "announcementsUpdatedAt"), CLE_ANNOUNCEMENTS_TTL_MS);
  return (
    isFresh(clePartUpdatedAt(data, "coursesUpdatedAt"), CLE_COURSES_TTL_MS) &&
    isFresh(clePartUpdatedAt(data, "tasksUpdatedAt"), refreshRecent ? 0 : CLE_TASKS_TTL_MS) &&
    isFresh(clePartUpdatedAt(data, "messagesUpdatedAt"), refreshRecent ? 0 : CLE_MESSAGES_TTL_MS) &&
    data.messagesComplete !== false &&
    (data.messagesPendingCount || 0) === 0 &&
    (statusSelection
      ? statusSelection.candidateCount > 0 && statusSelection.targets.length === 0
      : isFresh(clePartUpdatedAt(data, "taskStatusesUpdatedAt"), refreshRecent ? 0 : CLE_TASK_STATUSES_TTL_MS)) &&
    announcementsFresh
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
    globalThis.window?.removeEventListener?.("pagehide", release);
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
    globalThis.window?.addEventListener?.("pagehide", release);
  }
  return release;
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

// A merged child's timetable identity belongs to the accessible parent.
export function createCleCourseResolver(courses: CleCourse[]) {
  type YearCourses = { all: NamedCourse[]; byCode: Map<string, NamedCourse[]>; parents: Map<string, CleCourse> };
  const byYear = new Map<string, YearCourses>();
  for (const course of courses) {
    if (course.available === false) continue;
    for (const identity of [course, ...(course.mergedCourses || [])]) {
      const year = courseYearFromDisplayId(identity.displayId);
      let bucket = byYear.get(year);
      if (!bucket) {
        bucket = { all: [], byCode: new Map(), parents: new Map() };
        byYear.set(year, bucket);
      }
      const entry = { course, name: cleanCourseName(identity.name) };
      bucket.all.push(entry);
      const code = identity.timetableCode || courseCodeFromDisplayId(identity.displayId);
      if (!code) continue;
      if (identity !== course) bucket.parents.set(code, course);
      const sameCode = bucket.byCode.get(code);
      if (sameCode) sameCode.push(entry);
      else bucket.byCode.set(code, [entry]);
    }
  }
  const nameIndexes = new Map<NamedCourse[], ReturnType<typeof indexCourseNames>>();
  return (active: CleActiveCourse, mode: "sync" | "detail" | "registered" = "sync") => {
    const bucket = byYear.get(active.year);
    const parent = bucket?.parents.get(active.code);
    if (parent) return parent;
    let sameCode = bucket?.byCode.get(active.code);
    // Some cached display IDs lack a year. Only use them for display, never to expand a sync.
    if (!sameCode && mode !== "sync") {
      if (!active.year) {
        const candidates = [...byYear.values()].flatMap(year => year.byCode.get(active.code) ?? []);
        if (candidates.length) return candidates.length === 1 ? candidates[0].course : undefined;
      }
      const undated = byYear.get("");
      const undatedParent = undated?.parents.get(active.code);
      if (undatedParent) return undatedParent;
      sameCode = undated?.byCode.get(active.code);
    }
    if (sameCode?.length === 1) return sameCode[0].course;
    if (!sameCode && mode === "registered") return undefined;
    const candidates = sameCode ?? bucket?.all;
    if (!candidates?.length) return undefined;
    let findByName = nameIndexes.get(candidates);
    if (!findByName) {
      findByName = indexCourseNames(candidates);
      nameIndexes.set(candidates, findByName);
    }
    return findByName(cleanCourseName(active.title)) ?? sameCode?.[0].course;
  };
}

export function registeredCleIds(courses: CleCourse[], registrations: CleActiveCourse[]) {
  const resolve = createCleCourseResolver(courses);
  const ids = new Set<string>();
  for (const active of registrations) {
    const course = resolve(active, "registered");
    if (course) ids.add(course.courseId);
  }
  return ids;
}

// Name-only parent matches retain the ordinary date window.
function confirmedCourseIds(courses: CleCourse[], registrations: CleActiveCourse[]) {
  const registered = new Set(registrations.filter(item => item.year && item.code && !item.title.includes("取消"))
    .map(item => item.year + ":" + item.code));
  return new Set(courses.filter(course => [course, ...(course.mergedCourses ?? [])].some(identity =>
    registered.has(courseYearFromDisplayId(identity.displayId) + ":" +
      (identity.timetableCode || courseCodeFromDisplayId(identity.displayId)))
  )).map(course => course.courseId));
}

export function resolveActiveCleCourses(courses: CleCourse[], activeCourses: CleActiveCourse[]) {
  if (!activeCourses.length) return [];
  const resolve = createCleCourseResolver(courses);
  const resolved = new Map<string, CleCourse>();
  for (const active of activeCourses) {
    if (active.title.includes("取消")) continue;
    const match = resolve(active);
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
    const classified = responseFailure(result || {});
    throw new CleRequestError(
      classified.kind === "network" && /応答しませんでした/.test(result?.error || "") ? "CLEタブが応答しませんでした。" : classified.message,
      { cause: classified, tabUnresponsive: result?.tabUnresponsive },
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
  const path = new URL(requestUrl).pathname;
  const material = /\/courses\/[^/]+\/contents(?:\/|$)/.test(path);
  const existing = jsonRequests.get(key);
  if (existing) return context ? withTimeout(existing, refreshRemaining(context), context) : existing;
  const request = (async () => {
    let requestTabId = tabId;
    for (let attempt = 0; ; attempt += 1) {
      ensureRefreshTime(context);
      try {
        return await cleRequests.run((holdUntil) => fetchJsonOnce(requestUrl, requestTabId, context, holdUntil),
          context, 1, () => material ? 2 : context?.prioritize?.(path) ? 1 : 0);
      } catch (error) {
        if (context?.serverStop || error instanceof CleDeadlineError) throw error;
        const requestError = error instanceof CleRequestError
          ? error
          : new CleRequestError(
            error instanceof Error ? error.message : String(error),
            { retryable: !isCleAuthenticationError(error), cause: error },
          );
        const fallback = requestTabId != null && (requestError.tabUnresponsive ||
          (!requestError.status && requestError.kind === "network" && requestError.retryable));
        if (
          (!fallback && !requestError.retryable) ||
          isCleAuthenticationError(requestError) ||
          attempt >= REQUEST_RETRY_LIMIT
        ) {
          throw requestError;
        }
        if (fallback) {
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
    ...(Array.isArray(record.previousMaterialKeys) && record.previousMaterialKeys.every(key => typeof key === "string")
      ? { previousMaterialKeys: record.previousMaterialKeys } : {}),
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
  const value = readCourseMaterials(courseId);
  return value ? visibleCourseMaterials(courseId, value, loadCleOwnerHash() || undefined) : null;
}

// Retention always exempts the requested course. Validate only that entry on
// reads and leave pruning and sorting of the full cache to writes.
function readCourseMaterials(courseId: string) {
  return normalizeMaterialList(courseId, asRecord(loadCleMaterialsCache<unknown>())[courseId]) ?? undefined;
}

function visibleCourseMaterials(courseId: string, value?: CleMaterialList, owner?: string) {
  if (!value) return null;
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

async function fetchFileMetadataBatch(urls: string[], context: CleRefreshContext, tabId?: number) {
  const metadataByUrl = new Map<string, { fileName: string; mimeType: string }>();
  if (!urls.length) return metadataByUrl;
  while (urls.length) {
    try {
      const result = await cleRequests.run((holdUntil, slots) => {
        // Background HEAD workers run six at a time. Bound their input during backoff.
        const batch = urls.splice(0, slots < 6 ? slots : 100);
        const request = chrome.runtime.sendMessage({
          type: "cle-head-batch",
          urls: batch,
          tabId,
        }) as Promise<CleTabMessage>;
        holdUntil(request);
        return withTimeout(request, Math.max(REQUEST_TIMEOUT_MS, batch.length * 4000), context);
      }, context, Math.min(6, urls.length), () => 2,
        response => Array.isArray(response?.heads) && response.heads.some(head => head.status === 429 || head.status === 503));
      if (!result?.ok && isCleAuthenticationError(result)) {
        throw requestFailure("authentication", 401);
      }
      const heads = result?.ok && Array.isArray(result.heads) ? result.heads : [];
      for (const head of heads) {
        if (head.status === 401) throw requestFailure("authentication", 401);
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
      if (isCleAuthenticationError(error) || error instanceof CleDeadlineError) throw error;
      // Continue with the other batches and slower name resolution paths.
    }
  }
  return metadataByUrl;
}

async function fetchVisibleFileNames(context: CleRefreshContext, tabId?: number) {
  try {
    ensureRefreshTime(context);
    const result = await withTimeout(
      chrome.runtime.sendMessage({
        type: "cle-visible-files",
        tabId,
      }) as Promise<CleTabMessage>,
      REQUEST_TIMEOUT_MS, context,
    );
    if (!result?.ok && isCleAuthenticationError(result)) {
      throw requestFailure("authentication", 401);
    }
    return result?.ok && Array.isArray(result.files) ? result.files : [];
  } catch (error) {
    if (isCleAuthenticationError(error) || error instanceof CleDeadlineError) throw error;
    return [];
  }
}

async function fetchDocumentFileNames(
  courseId: string,
  contentIds: string[],
  context: CleRefreshContext,
  tabId?: number,
) {
  if (!contentIds.length) return [];
  const files: Array<{ url: string; fileName: string; contentId?: string }> = [];
  for (let start = 0; start < contentIds.length; start += 30) {
    ensureRefreshTime(context);
    const batch = contentIds.slice(start, start + 30);
    try {
      const result = await withTimeout(
        chrome.runtime.sendMessage({
          type: "cle-document-files",
          courseId,
          contentIds: batch,
          tabId,
        }) as Promise<CleTabMessage>,
        Math.max(REQUEST_TIMEOUT_MS, batch.length * 30 * 1000), context,
      );
      if (!result?.ok && isCleAuthenticationError(result)) {
        throw requestFailure("authentication", 401);
      }
      if (result?.ok && Array.isArray(result.files)) files.push(...result.files);
    } catch (error) {
      if (isCleAuthenticationError(error) || error instanceof CleDeadlineError) throw error;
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
  context: CleRefreshContext,
  tabId?: number,
  documents: Map<string, CleDocumentStub> = new Map(),
  previous: CleMaterial[] = [],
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

  // A document and a second reference can describe the same download. Use
  // only unambiguous names from this scan, including the full query in the key.
  const knownNames = new Map<string, string | null>();
  for (const { downloadUrl, fileName } of materials) {
    if (isInternalMaterialName(fileName) || /^配布資料(?: \d+)?$/.test(fileName)) continue;
    const old = knownNames.get(downloadUrl);
    knownNames.set(downloadUrl, old === undefined || old === fileName ? fileName : null);
  }
  for (const index of unresolved.keys()) {
    const name = knownNames.get(resolved[index].downloadUrl);
    if (name) applyName(index, name);
  }
  if (!unresolved.size) return resolved;

  const prior = new Map(previous.map(file => [materialIdentity(file), file]));
  for (const index of unresolved.keys()) {
    const file = resolved[index];
    const old = prior.get(materialIdentity(file));
    if (old && old.downloadUrl === file.downloadUrl && !knownNames.has(file.downloadUrl) &&
        !isInternalMaterialName(old.fileName) && !/^配布資料(?: \d+)?$/.test(old.fileName)) {
      applyName(index, old.fileName, old.mimeType);
    }
  }
  if (!unresolved.size) return resolved;

  applyNamesByUrl(await fetchVisibleFileNames(context, tabId));
  if (!unresolved.size) return resolved;

  const metadataByUrl = await fetchFileMetadataBatch(
    [...new Set([...unresolved.keys()].map((index) => resolved[index].downloadUrl))],
    context, tabId,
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
    const documentFiles = await fetchDocumentFileNames(courseId, [...byDocument.keys()], context, tabId);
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

// A checkpoint includes partially discovered files. Carry the last complete
// inventory through retries, distinguishing an empty inventory from a first scan.
function createMaterialComparison(cached: CleMaterialList | null) {
  const key = (item: CleMaterial) => fingerprint(materialIdentity(item));
  const previous = cached?.complete === false ? cached.previousMaterialKeys : cached?.materials.map(key);
  const prior = new Map(cached?.materials.map(item => [key(item), item]));
  const priorNew = new Set(cached?.materials.filter(item => item.isNew).map(key));
  return (items: CleMaterial[], complete: boolean) => {
    const known = complete && previous ? new Set(previous) : undefined;
    const materials = items.map(item => {
      const isNew = complete ? !!known && !known.has(key(item)) : priorNew.has(key(item));
      const old = prior.get(key(item));
      const isUpdated = !isNew && !!old && (
        (!!old.sourceModified && !!item.sourceModified && Date.parse(item.sourceModified) > Date.parse(old.sourceModified)) ||
        (old.size != null && item.size != null && old.size !== item.size) ||
        ((!complete || cached?.complete === false) && !!old.isUpdated)
      );
      if (!!item.isNew === isNew && !!item.isUpdated === isUpdated) return item;
      const copy = { ...item };
      if (isNew) copy.isNew = true;
      else delete copy.isNew;
      if (isUpdated) copy.isUpdated = true;
      else delete copy.isUpdated;
      return copy;
    });
    return { materials, ...(!complete && previous ? { previousMaterialKeys: previous } : {}) };
  };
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
    const document = new DOMParser().parseFromString(withoutInlineHandlers(body), "text/html");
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

// CLE can return offset-only links. Keep the same course, projection and tree mode
// for both transient reads and pages restored from a material checkpoint.
function normalizeMaterialPage(value: string, current: string, initial: string, next = false) {
  const page = new URL(normalizePageUrl(value, current));
  const start = new URL(initial);
  const invalid = () => new Error("資料の次ページが取得条件と一致しません。");
  if (page.pathname !== start.pathname || page.hash || page.username || page.password) throw invalid();
  for (const [name, raw] of page.searchParams) {
    if (page.searchParams.getAll(name).length !== 1) throw invalid();
    if (name === "offset" || name === "limit") {
      const n = Number(raw);
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) ||
          (name === "limit" && (n < 1 || n > MATERIALS_PAGE_SIZE))) throw invalid();
      start.searchParams.set(name, String(n));
    } else if (start.searchParams.get(name) !== raw) throw invalid();
  }
  if (next && Number(start.searchParams.get("offset")) <= Number(new URL(current).searchParams.get("offset"))) throw invalid();
  return normalizePageUrl(start.href, initial);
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

function createCheckpointStore(context: CleRefreshContext) {
  let raw = readCoordinationValue(CLE_CACHE_KEY);
  let saved = loadCleCache(raw) || EMPTY_CLE_DATA;
  return {
    read: (name: string) => saved.listCrawls?.[name],
    save(name: string, state: CleListCrawl) {
      // Merge intervening writes from other tabs without reparsing unchanged data.
      const latest = readCoordinationValue(CLE_CACHE_KEY);
      if (latest !== raw) {
        const current = loadCleCache(latest);
        if (!current || current.ownerHash !== saved.ownerHash) return false;
        saved = current;
        raw = latest;
      }
      const old = saved.listCrawls?.[name];
      const listCrawlHistory = { ...saved.listCrawlHistory };
      if (old && (old.ownerHash !== state.ownerHash || old.visited.length > state.visited.length)) {
        listCrawlHistory[name] = [...(listCrawlHistory[name] || []), old];
      }
      const next = { ...saved, listCrawls: { ...saved.listCrawls, [name]: state }, listCrawlHistory };
      const write = saveCleCache(next);
      if (!write.ok) return false;
      if (write.serialized !== latest) context.wroteListCheckpoint = true;
      saved = next;
      raw = write.serialized;
      return true;
    },
  };
}

export async function fetchAllResults(
  url: string,
  tabId?: number,
  label = "CLE一覧",
  context?: CleRefreshContext,
  options?: { strict?: boolean; material?: boolean },
) {
  requireCleApiUrl(url);
  if (!context?.listStore && (options?.strict || context && !context.persistLists)) {
    return readTransientList(url, tabId, label, context, options);
  }
  const key = normalizePageUrl(url, url);
  const liveUsers = new Map<string, string>();
  const store = context?.listStore ?? (context?.persistLists
    ? context.checkpointStore ??= createCheckpointStore(context)
    : undefined);
  const previous = store?.read(key);
  try {
    const rows = await crawlCleList(key, {
      fetch: async page => {
        const data = await fetchJson(page, tabId, context);
        if (new URL(page).pathname.endsWith("/users/me/courses")) {
          for (const row of results(data)) if (row.userId) liveUsers.set(asString(row.courseId), asString(row.userId));
        }
        return listCheckpointResponse(data, page);
      },
      normalize: options?.material ? (value, current) => normalizeMaterialPage(value, current, key) : normalizePageUrl,
      normalizeNext: options?.material ? (value, current) => normalizeMaterialPage(value, current, key, true) : undefined,
      save: state => {
        if (context?.ownerConflict) return false;
        if (context?.ownerHash) state.ownerHash = context.ownerHash;
        return store?.save(key, state) ?? true;
      },
      previous: context?.requiresOwner && !context.ownerHash && previous?.complete ? undefined : previous,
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
  options?: { strict?: boolean; material?: boolean },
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
      if (options?.material) {
        try {
          nextUrl = normalizeMaterialPage(next, nextUrl, initialUrl, true);
        } catch {
          throw new ClePartialResultsError(`${label}の次ページが取得条件と一致しません。`, collected);
        }
        continue;
      }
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
const MATERIAL_PREFIX_KEY = "koan-plus-cle-material-prefixes-v1";
const materialPrefixes = new Map<string, MaterialPrefix>();
let prefixOwner: string | null | undefined;

function loadMaterialPrefixes(owner: string | null) {
  if (prefixOwner === owner) return;
  prefixOwner = owner;
  materialPrefixes.clear();
  const raw = readCoordinationValue(MATERIAL_PREFIX_KEY);
  if (!raw) return;
  try {
    const saved = JSON.parse(raw);
    if (owner && saved.owner === owner && Array.isArray(saved.courses)) {
      for (const id of saved.courses) if (typeof id === "string") materialPrefixes.set(id, "/v1");
      return;
    }
  } catch { /* Ignore corrupt hints. */ }
  removeCoordinationValue(MATERIAL_PREFIX_KEY);
}

function rememberMaterialPrefix(courseId: string, prefix: MaterialPrefix) {
  if ((materialPrefixes.get(courseId) || "/public/v1") === prefix) return;
  if (prefix === "/v1") materialPrefixes.set(courseId, prefix);
  else materialPrefixes.delete(courseId);
  if (prefixOwner && prefixOwner === loadCleOwnerHash()) {
    writeCoordinationValue(MATERIAL_PREFIX_KEY, JSON.stringify({ owner: prefixOwner, courses: [...materialPrefixes.keys()] }));
  }
}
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
  const owner = prefixOwner;
  const [preferred, alternate] = materialPrefixesFor(courseId);
  try {
    return await read(preferred);
  } catch (error) {
    if (error instanceof ClePartialResultsError && error.results.length) throw error;
    const cause = error instanceof ClePartialResultsError ? asRecord(error).cause : error;
    if (shouldStopOptionalReads(cause)) throw error;
    const result = await read(alternate);
    if (owner === prefixOwner && isRestrictedEndpoint(cause)) rememberMaterialPrefix(courseId, alternate);
    return result;
  }
}

function materialContentsPath(courseId: string, contentId?: string) {
  const root = `/courses/${encodeURIComponent(courseId)}/contents`;
  return contentId ? `${root}/${encodeURIComponent(contentId)}` : root;
}

async function fetchContents(courseId: string, scan: MaterialScan, parentId?: string, recursive = false) {
  const path = materialContentsPath(courseId, parentId) + (parentId ? "/children" : "");
  const params = new URLSearchParams({ limit: String(MATERIALS_PAGE_SIZE), fields: CONTENT_FIELDS });
  if (recursive) params.set("recursive", "true");
  const list = (url: string) => fetchAllResults(url, scan.tabId, "資料一覧", scan.context, { strict: true, material: true });
  const ultra = async () => {
    // Ultra uses a literal ROOT and string handlers. Never follow activity,
    // assessment or tracking links from the outline.
    const rows = await list(`${API_ORIGIN}/v1${path}${parentId ? "" : "/ROOT/children"}?limit=${MATERIALS_PAGE_SIZE}`);
    if (rows.some(row => !asString(row.id) || !asString(row.title) || !contentHandlerId(row))) {
      throw new Error("CLEの資料項目を確認できませんでした。");
    }
    scan.ultra = true;
    return rows.map(row => ({ ...row, modified: asString(row.modifiedDate) || asString(row.modified),
      created: asString(row.createdDate) || asString(row.created) }));
  };
  if (scan.ultra) return ultra();
  return fetchMaterialEndpoint(courseId, async prefix => {
    try {
      return await list(`${API_ORIGIN}${prefix}${path}?${params}`);
    } catch (error) {
      if (prefix !== "/v1" || parentId || recursive || asRecord(error).status !== 404 ||
          shouldStopOptionalReads(error) || (error instanceof ClePartialResultsError && error.results.length)) throw error;
      return ultra();
    }
  });
}

const LEAF_HANDLERS = new Set([
  "resource/x-bb-file", "resource/x-bb-document", "resource/x-bb-externallink",
  "resource/x-bb-courselink", "resource/x-bb-asmt-test-link",
]);

function treeChildFlag(row: JsonRecord) {
  if (typeof row.hasChildren === "boolean") return row.hasChildren;
  // Only known leaf handlers may omit this field. Unknown containers still
  // require an independent children read.
  if (row.hasChildren === undefined && LEAF_HANDLERS.has(contentHandlerId(row))) return false;
  return undefined;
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
    if (!id || !asString(row.title) || byId.has(id) || treeChildFlag(row) === undefined) throw malformed();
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
    // Parent references were validated above. A folder may have no visible children.
    for (const child of descendants) visit(asString(child.id), depth + 1);
  };
  for (const root of roots) {
    const id = asString(root.id);
    const row = byId.get(id);
    if (!row || row.title !== root.title || treeChildFlag(row) !== treeChildFlag(root) ||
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
  const owner = prefixOwner;
  let deniedPublic = false;
  let failed = false;
  for (const prefix of materialPrefixesFor(courseId)) {
    try {
      const detail = await fetchJson(`${API_ORIGIN}${prefix}${path}`, scan.tabId, scan.context);
      if (!isJsonRecord(detail)) {
        failed = true;
        continue;
      }
      if (owner === prefixOwner && deniedPublic && prefix === "/v1") rememberMaterialPrefix(courseId, prefix);
      return collectEmbeddedMaterials(courseId, content, folderPath, detail);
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

type MaterialPreview = (files: CleMaterial[]) => void;

// Keep the first usable rows stable while slower folders and file names resolve.
// Preview rows are never used as a completed list or stored separately.
function materialPreview(owner: string | null, notify?: MaterialPreview): MaterialPreview | undefined {
  if (!notify) return;
  const ready = new Map<string, CleMaterial>();
  let lastUpdate = -Infinity;
  return files => {
    if (!files.length) return;
    const before = ready.size;
    for (const file of files) {
      if (isInternalMaterialName(file.fileName) || file.fileName === "配布資料") continue;
      ready.set(materialIdentity(file), file);
    }
    if (ready.size === before || Date.now() - lastUpdate < 150) return;
    if (loadCleOwnerHash() !== owner) return;
    lastUpdate = Date.now();
    notify([...ready.values()]);
  };
}

type MaterialScan = {
  context: CleRefreshContext;
  preview?: MaterialPreview;
  ultra?: boolean;
  priorFiles?: Map<string, CleMaterial[]>;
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
  const modified = contentHandlerId(content) === "resource/x-bb-file" ? asString(content.modified) : "";
  const prior = scan.priorFiles?.get(contentId);
  if (timestampValue(modified) && prior?.length && prior.every(file =>
    file.sourceModified === modified && isFresh(file.attachmentCheckedAt, ATTACHMENT_RECHECK_MS) &&
    materialPrefixesFor(courseId).some(prefix =>
      file.downloadUrl === `${API_ORIGIN}${prefix}${suffix}/${encodeURIComponent(file.attachmentId)}/download`))) {
    return prior.map(file => ({ ...file, ...location, title: materialFolderName(content) || file.fileName }));
  }
  try {
    const { items, base } = await fetchMaterialEndpoint(courseId, async (prefix) => {
      const base = `${API_ORIGIN}${prefix}${suffix}`;
      const items = await fetchAllResults(`${base}?limit=${MATERIALS_PAGE_SIZE}`, scan.tabId, "添付資料", scan.context, { strict: true, material: true });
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
        ...(timestampValue(modified) ? { sourceModified: modified, attachmentCheckedAt: new Date().toISOString() } : {}),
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
      : await fetchContents(courseId, scan, parentId || undefined);
  } catch (error) {
    if (!parentId) scan.rootFailed = true;
    throw error;
  }
  for (const content of contents) {
    const contentId = asString(content.id);
    if (contentId) scan.observedContents.add(contentId);
  }
  if (!parentId && !scan.ultra && contents.some(contentHasChildren)) {
    try {
      scan.tree = validateMaterialTree(contents, await fetchContents(courseId, scan, undefined, true));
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
      async (content) => {
        const files = await fetchContentAttachments(courseId, content, location, scan);
        scan.preview?.(files);
        return files;
      }),
  ]);
  return [...directMaterials, ...childMaterials].flat();
}

async function fetchUnownedMaterials(
  courseId: string,
  tabId: number | undefined,
  cached: CleMaterialList | null,
  preview?: MaterialPreview,
): Promise<CleMaterialList> {
  const documents = new Map<string, CleDocumentStub>();
  const warnings: string[] = [];
  const scan: MaterialScan = {
    context: { deadlineAt: Date.now() + CLE_REFRESH_DEADLINE_MS },
    tabId, preview, documents, warnings, observedContents: new Set(), failedContents: new Set(), failedFolders: new Set(),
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
      const namedMaterials = await resolveMaterialNames(courseId, materials, scan.context, tabId, documents, cached?.materials);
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
          const folderOrder = jaCollator.compare(left.folderPath.join("/"), right.folderPath.join("/"));
          return folderOrder || jaCollator.compare(left.title, right.title);
        });
      const compareMaterials = createMaterialComparison(cached);
      const items = !unique.length && cached?.materials.length && !scan.observedContents.size ? cached.materials : unique;
      const result = {
        courseId,
        ...compareMaterials(items, warnings.length === 0),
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
  courseId: string, tabId?: number, force = false, onPreview?: MaterialPreview,
): Promise<CleMaterialList> {
  let cacheRaw = readCoordinationValue(CLE_MATERIALS_CACHE_KEY);
  let cache = asRecord(loadCleMaterialsCache<unknown>());
  const raw = normalizeMaterialList(courseId, cache[courseId]) ?? undefined;
  const owner = loadCleOwnerHash();
  loadMaterialPrefixes(owner);
  const cached = visibleCourseMaterials(courseId, raw, owner || undefined);
  const previousNames = owner && resourceOwner(cached || {}, "materials") === owner ? cached?.materials : undefined;
  if (cached && !force && isMaterialCacheFresh(cached)) return cached;
  const existing = materialRequests.get(courseId);
  if (existing) return existing;
  const preview = cached?.materials.length || (!owner && raw?.ownerHash) ? undefined : materialPreview(owner, onPreview);
  if (!owner && !raw?.ownerHash && !raw?.crawl) return fetchUnownedMaterials(courseId, tabId, cached, preview);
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
      jaCollator.compare(left.folderPath.join("/"), right.folderPath.join("/")) || jaCollator.compare(left.title, right.title));
  };
  const compareMaterials = createMaterialComparison(cached);
  let result = cached || base;
  let lastSave = Date.now();
  const publish = (complete = false, flush = false) => {
    if (stopped) return false;
    if (!flush && Date.now() - lastSave < CHECKPOINT_INTERVAL_MS) return true;
    if (loadCleOwnerHash() !== owner) return false;
    lastSave = Date.now();
    const next: CleMaterialList = {
      courseId,
      ...compareMaterials(!complete && cached?.materials.length
        ? unique([...cached.materials, ...state.materials])
        : state.materials, complete),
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
    // Another course can finish during this scan. Reload only on a changed snapshot.
    const latest = readCoordinationValue(CLE_MATERIALS_CACHE_KEY);
    if (latest !== cacheRaw) cache = asRecord(loadCleMaterialsCache<unknown>());
    const nextCache = { ...cache, [courseId]: result };
    if (complete) {
      stopped = !persistMaterialCache(nextCache, courseId, warnings);
    } else {
      cache = retainMaterialCache(nextCache, courseId);
      const write = saveCleMaterialsCache(cache);
      stopped = !write.ok;
      if (write.ok) cacheRaw = write.serialized;
    }
    return !stopped;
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
        context, tabId, ultra: state.ultra, documents: new Map(state.documents), warnings, observedContents: new Set(), failedContents: new Set(),
        failedFolders: new Set(), foldersByPath: new Map(), rootFailed: false,
      };
      if (!force && !resume && owner && cached?.complete && resourceOwner(cached, "materials") === owner) {
        scan.priorFiles = new Map();
        for (const file of cached.materials) {
          const group = scan.priorFiles.get(file.contentId) || [];
          group.push(file);
          scan.priorFiles.set(file.contentId, group);
        }
      }
      while (state.queue.length) {
        ensureRefreshTime(context);
        // Keep running folders in the durable queue until all their items succeed.
        const depth = state.queue[0].depth;
        const batch = state.queue.filter(folder => folder.depth === depth).slice(0, MATERIAL_FETCH_CONCURRENCY);
        await mapWithConcurrency(batch, MATERIAL_FETCH_CONCURRENCY, async folder => {
          const folderKey = folder.contentId || "root";
          if (folder.depth > MAX_MATERIAL_FOLDER_DEPTH) {
            state.stable = false;
            warnings.push(`資料フォルダが${MAX_MATERIAL_FOLDER_DEPTH}階層を超えたため省略しました`);
            state.queue.splice(state.queue.indexOf(folder), 1);
            if (!publish()) throw new Error("資料の途中保存に失敗しました。");
            return;
          }
          const contents = folder.contentId && scan.tree ? scan.tree.get(folder.contentId) || []
            : await fetchContents(courseId, scan, folder.contentId || undefined);
          if (scan.ultra) state.ultra = true;
          if (!folder.contentId && !scan.ultra && contents.some(item => contentHasChildren(item) && contentHandlerId(item)) && !resume) {
            try {
              scan.tree = validateMaterialTree(contents, await fetchContents(courseId, scan, undefined, true));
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
              state.materials.push(...files);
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
              // Folder and link entries need no extra request to reconstruct.
              // Save them with the next attachment or folder boundary.
              if (contentMayHaveFiles(content)) {
                if (!publish()) throw new Error("資料の途中保存に失敗しました。");
                preview?.(files);
              }
            } catch (error) { failure ||= error; }
          });
          if (failure) throw failure;
          state.doneFolders.push(folderKey);
          state.queue.splice(state.queue.indexOf(folder), 1);
          if (!publish()) throw new Error("資料の途中保存に失敗しました。");
        });
      }
      state.materials = unique(await resolveMaterialNames(courseId, state.materials, context, tabId, new Map(state.documents), previousNames));
      const complete = state.stable && !warnings.length;
      if (!complete) state.retryAt = Date.now() + RETRY_BASE_MS;
      if (!publish(complete, true)) throw new Error("資料一覧の保存に失敗しました。");
      return withMaterialCacheWarnings(ownerView(result, { courseId, materials: [], updatedAt: "" }, MATERIAL_OWNER_RESOURCES, owner || undefined), warnings);
    } catch (error) {
      if (isCleAuthenticationError(error)) { publish(false, true); throw error; }
      warnings.push(error instanceof Error ? error.message : "資料一覧を取得できませんでした。");
      state.retryAt = Date.now() + RETRY_BASE_MS;
      if (!stopped) publish(false, true);
      const fallback = getCachedCourseMaterials(courseId) || { courseId, materials: [], updatedAt: "", complete: false };
      return withMaterialCacheWarnings({ ...(stopped || (owner && loadCleOwnerHash() !== owner)
        ? fallback : ownerView(result, { courseId, materials: [], updatedAt: "" }, MATERIAL_OWNER_RESOURCES, owner || undefined)),
        complete: false }, warnings);
    }
  })();
  materialRequests.set(courseId, request);
  try { return await request; }
  finally { if (materialRequests.get(courseId) === request) materialRequests.delete(courseId); }
}

export class DownloadStatusUnknown extends Error {}

export async function downloadCourseMaterial(material: CleMaterial, filePath = material.fileName) {
  const downloadUrl = new URL(material.downloadUrl);
  if (downloadUrl.origin !== CLE_ORIGIN) {
    throw new Error("CLE以外からのダウンロードは許可されていません。");
  }
  const requestKey = `${material.id}:${filePath}`;
  const existing = downloadRequests.get(requestKey);
  if (existing) return existing;
  const request = (async () => {
    let result: CleTabMessage;
    try {
      result = await withTimeout(
        chrome.runtime.sendMessage({
          type: "cle-download",
          url: material.downloadUrl,
          fileName: filePath,
        }) as Promise<CleTabMessage>,
        REQUEST_TIMEOUT_MS,
      );
    } catch {
      throw new DownloadStatusUnknown();
    }
    if (result?.ok === false) {
      throw new Error(result.error || `「${material.fileName}」のダウンロードに失敗しました。拡張機能を再読み込みしてください。`);
    }
    if (!result?.ok || !Number.isInteger(result.downloadId)) throw new DownloadStatusUnknown();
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

// CLE uses both InProgress and IN_PROGRESS across grade and attempt endpoints.
function submissionCode(value: unknown) {
  return asString(value).trim().toLowerCase().replace(/[\s_-]/g, "");
}

function isStudentDraft(code: string) {
  return ["inprogress", "inprogressagain", "draftsavedstudent", "draft"].includes(code);
}

function isPendingGrade(code: string) {
  return ["needsgrading", "needsgradingagain", "submitted"].includes(code);
}

function taskStatusEvidence(
  attemptsResponse: unknown,
  gradeResponse: unknown,
  dueAt: string | null,
): TaskStatusEvidence {
  const grade = asRecord(gradeResponse);
  const gradeStatus = submissionCode(grade.status);
  const score = finiteNumber(grade.score);
  const unknown: TaskStatusEvidence = { status: "状態不明", score: null, source: "unknown" };
  const state = (status: CleTaskStatus, source: TaskStatusEvidence["source"]): TaskStatusEvidence =>
    ({ status, score: null, source });
  const published = score !== null &&
    (grade.status === undefined || grade.status === null || typeof grade.status === "string") &&
    ["", "graded", "completed", "posted"].includes(gradeStatus);
  const draftGrade = isStudentDraft(gradeStatus);
  const pendingGrade = isPendingGrade(gradeStatus);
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
    const timestamps = attempts.map(attempt => Date.parse(
      asString(attempt.modified) || asString(attempt.attemptDate) || asString(attempt.created),
    ));
    if (attempts.length > 1 && timestamps.every(Number.isFinite)) {
      const latest = timestamps.reduce((value, timestamp) => Math.max(value, timestamp), -Infinity);
      attempts = attempts.filter((_, index) => timestamps[index] === latest);
    }
    const statuses = attempts.map((attempt) => submissionCode(attempt.status));
    if (statuses.some((status) => !isStudentDraft(status) && !isPendingGrade(status) && !["notattempted", "completed"].includes(status))) {
      return unknown;
    }
    // With no reliable ordering, unfinished evidence wins over an older
    // completed attempt. Attempt scores never establish a published grade.
    if (draftGrade || statuses.some(isStudentDraft)) {
      return state("一時保存", draftGrade ? "grade-status" : "attempt");
    }
    if (statuses.includes("notattempted") && (pendingGrade || published || statuses.some((status) => status !== "notattempted"))) {
      return unknown;
    }
    if (unsubmittedGrade && statuses.some((status) => status !== "notattempted")) return unknown;
    if (statuses.some(isPendingGrade)) {
      return state("提出済み", "attempt");
    }
    if (pendingGrade && !statuses.length) return unknown;
    if (published) return { status: "採点済み", score, source: "published-grade" };
    if (statuses.length && statuses.every((status) => status === "completed")) {
      return state("提出済み", "attempt");
    }
    return state(unsubmittedTaskStatus(dueAt), statuses.length ? "attempt" : "empty-attempts");
  }
  if (attemptsResponse !== null && attemptsResponse !== undefined) return unknown;
  if (draftGrade) return state("一時保存", "grade-status");
  if (pendingGrade) return unknown;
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
  delete next.statusReadIssue;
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
  shortcut?: "graded" | "unopened" | "draft";
  pendingGrade?: boolean;
};

type CourseGradeEvidence = {
  student?: Map<string, StudentGrade>;
  bulk?: Map<string, JsonRecord | undefined>;
  error?: unknown;
};

const STUDENT_GRADE_FIELDS = [
  "userId", "columnId", "status", "submissionStatus.status", "canStudentViewGradeResults", "isExempt", "displayGrade.score",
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
    grade: grade ?? (row.canStudentViewGradeResults === false ? { exempt: isYes(row.isExempt) } : undefined),
  };
  if (!column.visible || !asString(column.contentId) || asBoolean(column.externalGrade)) return result;
  const title = asString(column.columnName);
  if (!title) return result;
  result.task = gradebookTask(course, columnId, asString(column.contentId), title, asString(column.dueDate) || null, finiteNumber(column.possible));
  if (isYes(row.isExempt) ||
    [column.groupContent, column.anonymousGrading, column.permanentAnonymous].some((flag) => flag !== false)) {
    return result;
  }
  if (last.userId !== undefined && last.userId !== userId) return result;
  const attemptStatus = submissionCode(last.status);
  const rowStatus = submissionCode(row.status);
  // An earlier submission can still be awaiting grading during a new draft.
  if ([submissionCode(state), attemptStatus, rowStatus].some(isStudentDraft)) {
    result.shortcut = "draft";
    return result;
  }
  // Gradebook summaries can describe a previous submission. Only the
  // current attempt history may establish an ungraded submission.
  if ([submissionCode(state), attemptStatus, rowStatus].some(isPendingGrade)) {
    result.pendingGrade = true;
    return result;
  }
  if (unopened && (score === null || row.canStudentViewGradeResults === false)) {
    result.shortcut = "unopened";
    if (row.userId === undefined && row.displayGrade === undefined) result.grade ??= {};
  }
  const attemptTime = asString(last.modifiedDate) || asString(last.attemptDate) || asString(last.creationDate);
  if (state === "GRADED" && visible && asString(last.id) && last.userId === userId &&
    attemptStatus === "completed" && Number.isFinite(Date.parse(attemptTime))) {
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
    return { student };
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
  // Coverage is about target columns, independent of score visibility.
  if (tasks.every(task => evidence.student?.has(task.id))) return evidence;
  if (unsupportedBulkGrades.has(courseId) || (!evidence.student && tasks.length < 2)) return evidence;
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
  return student ? student.grade : course.bulk?.get(task.id);
}

function studentTaskStatus(task: CleTask, student: StudentGrade | undefined, grade: JsonRecord | undefined) {
  if (isYes(grade?.exempt) || isYes(grade?.isExempt)) return null;
  if (student?.shortcut === "draft") return "一時保存";
  if (!grade) return null;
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
      return { task, verified: false, error };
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
  if (!requiresAttempts && gradeEvidence.status && !isPendingGrade(submissionCode(grade.status))) {
    return finish(gradeEvidence);
  }

  // The public attempts endpoint uses the current student implicitly. Passing
  // userId makes an otherwise valid empty attempt list return 404 on CLE.
  let attempts: JsonRecord[];
  try {
    attempts = await fetchAllResults(`${path}/attempts?limit=100`, tabId, "CLEの提出履歴", context, { strict: true });
  } catch (error) {
    if (isCleAuthenticationError(error) || error instanceof CleDeadlineError) throw error;
    return { task, verified: false, error };
  }
  if (student?.pendingGrade && !attempts.length) {
    return finish({ status: "状態不明", score: null, source: "unknown" });
  }
  const evidence = resolveTaskStatusEvidence({
    attemptsResponse: { results: attempts, paging: { nextPage: null } },
    attemptsSucceeded: true,
    dueAt: task.dueAt,
    gradeResponse: grade,
    gradeSucceeded: Boolean(grade),
  });
  if (evidence.verified && evidence.status) return finish(evidence);
  return { task, verified: false };
}

function gradebookTask(
  course: Pick<CleCourse, "courseId" | "name">,
  id: string,
  contentId: string,
  title: string,
  dueAt: string | null,
  possibleScore: number | null,
): CleTask {
  return {
    id,
    contentId,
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
    .map((item) => gradebookTask(course, asString(item.id), asString(item.contentId), asString(item.name) || asString(item.displayName),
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
    if (context?.serverStop) return;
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
  if (!left.dueAt && !right.dueAt) return jaCollator.compare(left.title, right.title);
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
    if (previous === task) return task;
    return previous
      ? {
        ...task,
        ...(previous.status !== "状態不明" || previous.statusUpdatedAt ? {
          statusSource: previous.statusSource,
          status: previous.status,
          score: previous.score,
          possibleScore: task.possibleScore ?? previous.possibleScore,
          statusUpdatedAt: previous.statusUpdatedAt,
        } : {}),
        release: task.contentId && task.contentId === previous.contentId ? previous.release : undefined,
        statusReadIssue: previous.statusReadIssue,
        statusFailureCount: previous.statusFailureCount,
        statusNextRetryAt: previous.statusNextRetryAt,
      }
      : task;
  });
}

function inTaskWindow(task: CleTask, now: number, activeCourseIds?: ReadonlySet<string>) {
  if (activeCourseIds?.has(task.courseId) || !task.dueAt || task.status === "提出済み") return true;
  const due = Date.parse(task.dueAt);
  return !Number.isFinite(due) || inStatusDateRange(due, now);
}

function inStatusDateRange(due: number, now: number) {
  return due >= now - TASK_STATUS_LOOKBACK_MS && due <= now + TASK_STATUS_WINDOW_MS;
}

async function refreshTaskReleases(tasks: CleTask[], activeCourseIds: ReadonlySet<string>, force: boolean, tabId: number | undefined, context: CleRefreshContext) {
  const now = Date.now();
  const groups = new Map<string, CleTask[]>();
  for (const task of tasks) {
    if (!task.contentId || ["提出済み", "採点済み", "一時保存"].includes(task.status)) continue;
    if (!inTaskWindow(task, now, activeCourseIds)) continue;
    const group = groups.get(task.courseId) ?? [];
    group.push(task);
    groups.set(task.courseId, group);
  }
  const pending = [...groups].filter(([, group]) =>
    group.some(task => (task.dueAt || task.status === "状態不明") &&
      (force || !isFreshAt(task.release?.checkedAt, RELEASE_TTL_MS, now))));
  if (!pending.length) return tasks;
  const updates = new Map<CleTask, TaskRelease>();
  const params = new URLSearchParams({
    "@view": "Summary",
    recursive: "true",
    // CLE omits adaptiveReleaseRules unless the projection also requests contentDetail.
    fields: "id,visibility,adaptiveReleaseRules,contentDetail.id,parentId",
    limit: String(MATERIALS_PAGE_SIZE),
  });
  let stopped = false;
  await mapWithConcurrency(pending, SYNC_CONCURRENCY, async ([courseId, group]) => {
    if (stopped || context.serverStop || context.ownerConflict || refreshRemaining(context) < 1000) return;
    try {
      const url = `${API_ORIGIN}/v1${materialContentsPath(courseId)}/ROOT/children?${params}`;
      // Keep the outline transient. Only matched release bounds enter the task cache.
      const rows = await readTransientList(url, tabId, "課題の公開条件", context, { strict: true, material: true });
      const byId = new Map(rows.map(row => [asString(row.id), row]));
      const checkedAt = new Date().toISOString();
      for (const task of group) updates.set(task, taskRelease(byId.get(task.contentId!), checkedAt));
    } catch (error) {
      if (isCleAuthenticationError(error)) throw error;
      if (shouldStopOptionalReads(error)) stopped = true;
    }
  });
  return tasks.map(task => updates.has(task) ? { ...task, release: updates.get(task) } : task);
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
  manual?: boolean;
  activeCourseIds?: ReadonlySet<string>;
  force: boolean;
  cursor?: number;
  priorityCourseId?: string;
  now?: number;
};

function taskStatusCandidates(
  tasks: CleTask[], options: TaskStatusOptions, discoveredGrades?: ReadonlyMap<string, CourseGradeEvidence>,
) {
  const now = options.now ?? Date.now();
  // Reuse newly published grades without forcing individual reads for incomplete rows.
  const hasPublishedGrade = (task: CleTask) => {
    if (task.status !== "提出済み") return false;
    const student = discoveredGrades?.get(task.courseId)?.student?.get(task.id);
    return studentTaskStatus(task, student, student?.grade) === "採点済み";
  };
  const candidates = tasks
    .filter(task => inTaskWindow(task, now, options.activeCourseIds))
    .filter(task => options.force || !isFreshAt(task.statusUpdatedAt, taskStatusTtl(task), now) ||
      hasPublishedGrade(task) ||
      (options.manual && (options.activeCourseIds?.has(task.courseId) ||
        (task.dueAt && inStatusDateRange(Date.parse(task.dueAt), now))) &&
        (task.statusFailureCount || task.statusNextRetryAt || task.statusReadIssue ||
        (task.status !== "採点済み" && task.status !== "期限切れ"))))
    .sort((left, right) => {
      const leftFocused = left.courseId === options.priorityCourseId ? 0 : 1;
      const rightFocused = right.courseId === options.priorityCourseId ? 0 : 1;
      return leftFocused - rightFocused ||
        taskStatusPriority(left, now) - taskStatusPriority(right, now) ||
        cachedTaskKey(left).localeCompare(cachedTaskKey(right));
    });
  const ready = options.force || options.manual ? candidates : candidates.filter((task) => {
    const start = task.release?.start;
    if (task.status === "状態不明" && start != null && start > now &&
        isFreshAt(task.release?.checkedAt, RELEASE_TTL_MS, now)) return false;
    return (task.statusNextRetryAt || 0) <= now;
  });
  return { candidates, ready };
}

export function selectTaskStatusTargets(tasks: CleTask[], options: TaskStatusOptions) {
  const { candidates, ready } = taskStatusCandidates(tasks, options);
  return { targets: ready, nextCursor: 0, candidateCount: candidates.length };
}

async function refreshTaskStatuses(
  tasks: CleTask[],
  courses: CleCourse[],
  discoveredGrades: Map<string, CourseGradeEvidence>,
  tabId: number | undefined,
  context: CleRefreshContext,
  scope: { kind: "course"; priorityCourseId: string } | {
    kind: "dashboard"; force: boolean; manual: boolean; priorityCourseId?: string;
    activeCourseIds: ReadonlySet<string>;
  },
) {
  const { priorityCourseId } = scope;
  const force = scope.kind === "course" || scope.force;
  const now = Date.now();
  const released = tasks.filter(task => (task.release?.start ?? 0) <= now);
  const activeCourseIds = scope.kind === "course" ? new Set([scope.priorityCourseId]) : scope.activeCourseIds;
  const { candidates, ready } = taskStatusCandidates(released, {
    force, priorityCourseId, now, activeCourseIds, manual: scope.kind === "dashboard" && scope.manual,
  }, discoveredGrades);
  const statuses = new Map<string, CleTask>();
  const byId = new Map(courses.map((course) => [course.courseId, course]));
  const byCourse = new Map<string, CleTask[]>();
  for (const task of ready) {
    const group = byCourse.get(task.courseId);
    if (group) group.push(task);
    else byCourse.set(task.courseId, [task]);
  }
  // Reuse rows already verified during task discovery.
  const courseGrades = new Map(discoveredGrades);
  await mapWithConcurrency([...byCourse], SYNC_CONCURRENCY, async ([courseId, group]) => {
    if (context.serverStop || context.ownerConflict || !refreshRemaining(context)) return;
    const evidence = await fetchCourseGradeEvidence(courseId, group, byId.get(courseId), discoveredGrades.get(courseId), tabId, context);
    courseGrades.set(courseId, evidence);
  });
  for (const task of ready) {
    const evidence = courseGrades.get(task.courseId);
    if (!evidence) continue;
    const grade = taskGradeFromCourse(task, evidence);
    const status = studentTaskStatus(task, evidence.student?.get(task.id), grade);
    if (status) statuses.set(cachedTaskKey(task), applyTaskStatus(task, studentEvidence(status, grade)));
  }

  const unresolved = ready.filter((task) => !statuses.has(cachedTaskKey(task)));
  let verifiedCount = ready.length - unresolved.length;
  let failedCount = 0;
  const checkOne = async (task: CleTask): Promise<TaskStatusFetchResult> => {
    if (task.statusReadIssue) task = { ...task, statusReadIssue: undefined };
    try {
      ensureRefreshTime(context);
      if (context?.taskOwnerHash && context.ownerHash && context.taskOwnerHash !== context.ownerHash) return { task, verified: false };
      const grades = courseGrades.get(task.courseId) ?? {};
      const error = grades.error;
      if (error) return { task, verified: false, error };
      const result = await fetchTaskStatus(task, grades, tabId, context);
      // Only a task-specific read can establish an access issue for this row.
      const kind = result.error instanceof CleRequestError ? result.error.kind : undefined;
      if (!result.verified && (kind === "permission" || kind === "unavailable")) {
        return { ...result, task: { ...task, statusReadIssue: kind } };
      }
      return result;
    } catch (error) {
      if (isCleAuthenticationError(error)) throw error;
      return { task, verified: false, error };
    }
  };
  let stopped = false;
  const checkBatch = async (targets: CleTask[]) => {
    const checked = await mapWithConcurrency(targets, SYNC_CONCURRENCY, async task => {
      if (stopped || context.serverStop || context.ownerConflict || context.signal?.aborted || !refreshRemaining(context)) return;
      const entry = await checkOne(task);
      if (shouldStopOptionalReads(entry.error)) stopped = true;
      return entry;
    });
    return checked.filter(entry => entry !== undefined);
  };
  const results = await checkBatch(unresolved);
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
    nextCursor: 0,
    targetCount: ready.length,
    verifiedCount,
    failedCount,
    pendingCount: Math.max(0, candidates.length - verifiedCount),
  };
}

const courseTaskFailureKeys = [CLE_FAILURE_KEY, CLE_COURSES_FAILURE_KEY, CLE_TASKS_FAILURE_KEY];

export function getCourseTaskRetryAt(manual = false) {
  if (manual) return getCleRetryAt(true);
  return Math.max(getCleRetryAt(), ...courseTaskFailureKeys.map(key => readFailureState(key).nextRetryAt));
}

// Keep dashboard timestamps and pending counts tied to the dashboard's own scope.
export async function refreshCourseTaskStatuses(
  data: CleData, registration: CleActiveCourse, getTab: () => Promise<number | undefined>, signal: AbortSignal, manual = false,
) {
  const owner = data.ownerHash;
  if (!owner || resourceOwner(data, "courses") !== owner || resourceOwner(data, "tasks") !== owner) return;
  const [course] = resolveActiveCleCourses(data.courses, [registration]);
  if (!course || signal.aborted || !confirmedCourseIds([course], [registration]).has(course.courseId)) return;
  const now = Date.now();
  const targets = data.tasks.filter(task => {
    const submitted = task.status === "提出済み";
    if (task.courseId !== course.courseId || (!submitted && !lacksSubmissionEvidence(task)) ||
        (task.release?.start ?? 0) > now || (!manual && (task.statusNextRetryAt || 0) > now)) return false;
    const old = !submitted && task.dueAt && Date.parse(task.dueAt) < now - TASK_STATUS_LOOKBACK_MS;
    return manual || !isFreshAt(task.statusUpdatedAt, old ? GRADED_STATUS_TTL_MS : CLE_TASK_STATUSES_TTL_MS, now);
  });
  if (!targets.length) return;
  if (!manual) for (const key of courseTaskFailureKeys) {
    requireRetryAvailable(key, "CLE更新");
  }
  const release = acquireLease();
  try {
    if (manual) {
      const started = await withStorageLock(SYNC_STATE_KEY, () => !signal.aborted && startSyncAttempt("dashboard", true));
      if (!started) return;
    }
    if (signal.aborted) return;
    const context: CleRefreshContext = { signal, deadlineAt: now + CLE_REFRESH_DEADLINE_MS, taskOwnerHash: owner };
    const tabId = await getTab();
    ensureRefreshTime(context);
    const membership = await fetchJson(`${API_ORIGIN}/public/v1/users/me/courses?limit=1&fields=userId`, tabId, context);
    const userId = asString(results(membership)[0]?.userId);
    if (!userId || (course.userId && course.userId !== userId) || await hashCacheOwner("cle", userId) !== owner) {
      throw new Error("CLEの利用者を確認できませんでした。");
    }
    context.ownerHash = owner;
    ensureRefreshTime(context);
    const result = await refreshTaskStatuses(targets, [{ ...course, userId }], new Map(), tabId, context,
      { kind: "course", priorityCourseId: course.courseId });
    if (signal.aborted) return;
    if (context.ownerConflict) throw new Error("CLEの利用者を確認できませんでした。");
    const updates = new Map(result.tasks.map(task => [cachedTaskKey(task), task]));
    return {
      data: { ...data, tasks: data.tasks.map(task => updates.get(cachedTaskKey(task)) ?? task) },
      failed: result.pendingCount > 0,
    };
  } finally {
    release();
  }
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
  let nextUrl = resumeUrl || firstUrl;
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
      resumedFromCursor,
    ),
    complete: true,
    nextPage: null,
    pendingCount: 0,
    reason: null,
    seenCourseIds: [...seenCourseIds],
    warning: cursorWarning || undefined,
  });

  for (let page = 0; page < MAX_API_PAGES && nextUrl; page += 1) {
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
    const currentOffset = messageCursorOffset(nextUrl);
    const returnedNext = typeof rawNextPage === "string" ? validateMessageCursor(rawNextPage) : null;
    if (terminalProbeSource && !items.length) {
      const verifiedBoundary = currentOffset !== null && paging?.offset === currentOffset && paging?.limit === 1 &&
        (explicitEnd || (returnedNext !== null && messageCursorOffset(returnedNext) === currentOffset));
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
      pageNextUrl = returnedNext;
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

    nextUrl = pageNextUrl || "";
    if (!nextUrl) {
      return complete();
    }
  }

  return partial(
    terminalProbeSource || (awaitingRecovery ? recoverySourceUrl : nextUrl),
    "budget",
    `CLEメッセージの取得上限（${MAX_API_PAGES}ページ）に達したため、次回は続きから再開します。`,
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
  bypassBackoff: boolean,
  tabId?: number,
  context?: CleRefreshContext,
) {
  let updatedCount = 0;
  const cache = { ...previous };
  const now = Date.now();
  const candidates = courses
    .filter((course) => {
      const entry = cache[course.courseId];
      if (!bypassBackoff && entry?.nextRetryAt && entry.nextRetryAt > now) return false;
      return Boolean(entry?.failureCount) || !isFresh(entry?.updatedAt, CLE_ANNOUNCEMENTS_TTL_MS);
    })
    .sort((left, right) => {
      const leftPriority = courseMatchesCode(left, priorityCourseCode)
        ? 0
        : recentCourseIds.has(left.courseId) ? 1 : 2;
      const rightPriority = courseMatchesCode(right, priorityCourseCode)
        ? 0
        : recentCourseIds.has(right.courseId) ? 1 : 2;
      return leftPriority - rightPriority || left.displayId.localeCompare(right.displayId);
    });
  await mapWithConcurrency(candidates, SYNC_CONCURRENCY, async (course) => {
    if (context?.serverStop) return;
    try {
      ensureRefreshTime(context);
      const announcements = await fetchAnnouncements(course, tabId, context);
      updatedCount++;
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
      if (error instanceof CleRequestError && (error.status === 403 || error.status === 404)) {
        cache[course.courseId] = {
          announcements: old?.announcements || [], updatedAt: new Date().toISOString(), failureCount: 0, nextRetryAt: 0,
        };
        updatedCount++;
        return;
      }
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
    cache[course.courseId]?.failureCount || !isFresh(cache[course.courseId]?.updatedAt, CLE_ANNOUNCEMENTS_TTL_MS)
  ).length;
  return { announcements, cache, updatedAt, pendingCount, updatedCount };
}

const MESSAGE_PAGINATION_VERSION = 3;

export function needsMessageRecoveryUpgrade(data: CleData | null | undefined) {
  return Boolean(data?.messagesComplete === false &&
    data.messagesPaginationVersion !== MESSAGE_PAGINATION_VERSION &&
    data.warnings?.some(warning => /メッセージ.*(?:次ページカーソルが前進しなかった|再試行待機中)/.test(warning)));
}

export function getCleRetryAt(manual = false) {
  return Math.max(
    manual ? 0 : readFailureState(CLE_FAILURE_KEY).nextRetryAt,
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
  const bypassBackoff = force || Boolean(options.bypassBackoff || options.refreshRecent);
  if (!bypassBackoff) requireRetryAvailable(CLE_FAILURE_KEY, "CLE更新");
  const release = acquireLease();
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
  const preview = (patch: Partial<CleData>) => {
    if (context.ownerConflict || (storedPrevious.ownerHash && storedPrevious.ownerHash !== context.ownerHash)) return;
    options.onPreview?.(patch);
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
    const courseFailure = readFailureState(CLE_COURSES_FAILURE_KEY);
    const coursesFresh = !force && !courseFailure.count &&
      isFresh(clePartUpdatedAt(previous, "coursesUpdatedAt"), CLE_COURSES_TTL_MS);
    let tasksFresh = !force &&
      previous?.taskScopeVersion === CLE_TASK_SCOPE_VERSION &&
      isFresh(clePartUpdatedAt(previous, "tasksUpdatedAt"), options.refreshRecent ? 0 : CLE_TASKS_TTL_MS);
    const messagesTtl = options.refreshRecent
      ? 0
      : options.messagesFocused
      ? CLE_MESSAGES_FOCUSED_TTL_MS
      : CLE_MESSAGES_TTL_MS;
    let previousMessagesComplete =
      previous?.messagesComplete !== false &&
      (previous?.messagesPendingCount || 0) === 0;
    // One bounded upgrade recovery for legacy pagination failures. Older
    // versions replaced the cause with a generic waiting message.
    const recoverLegacyBoundary = needsMessageRecoveryUpgrade(previous);
    let messagesFresh = !force &&
      previousMessagesComplete &&
      isFresh(clePartUpdatedAt(previous, "messagesUpdatedAt"), messagesTtl);
    let willFetchMessages = !messagesFresh && (bypassBackoff || recoverLegacyBoundary || retryAvailable(CLE_MESSAGES_FAILURE_KEY));
    let taskStatusesFresh = !force &&
      isFresh(clePartUpdatedAt(previous, "taskStatusesUpdatedAt"), options.refreshRecent ? 0 : CLE_TASK_STATUSES_TTL_MS);
    const activeCourses = options.activeCourses || [];
    const verifySession = () => fetchJson(`${API_ORIGIN}/public/v1/users/me/courses?limit=1&fields=userId`, tabId, context);
    // A cached membership and a gradebook queried by userId do not establish
    // who is signed in. Verify before using an account-specific continuation.
    let resumeMessages = willFetchMessages && previous.messagesComplete === false
      ? validateMessageCursor(previous.messagesNextPage) : null;
    const courseRetryAllowed = bypassBackoff || courseFailure.nextRetryAt <= Date.now();
    if (coursesFresh && previous.ownerHash && courseRetryAllowed &&
        (resumeMessages || (previous.taskStatusPendingCount && selectTaskStatusTargets(previous.tasks, {
          force, manual: bypassBackoff,
          activeCourseIds: confirmedCourseIds(resolveActiveCleCourses(previous.courses, activeCourses), activeCourses),
        }).targets.length))) {
      await verifySession();
      if (!context.ownerHash || context.ownerHash !== previous.ownerHash) {
        return { ...storedPrevious, warnings: ["利用者を確認できないため、以前のデータを保持しました。"] };
      }
    }
    const coursesPromise = coursesFresh || !courseRetryAllowed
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
          if (context.ownerHash) {
            previous = ownerView(storedPrevious, EMPTY_CLE_DATA, CLE_OWNER_RESOURCES, context.ownerHash);
            if (storedPrevious.ownerHash && context.ownerHash !== storedPrevious.ownerHash) {
              tasksFresh = messagesFresh = taskStatusesFresh = previousMessagesComplete = false;
              resumeMessages = null;
              willFetchMessages = true;
            }
          }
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
          preview({ courses });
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
    // Resolve membership before reusing account-specific freshness or backoff.
    const tasksDeferred = !bypassBackoff && !retryAvailable(CLE_TASKS_FAILURE_KEY);
    if (storedPrevious.ownerHash && !coursesFresh && (tasksFresh || !willFetchMessages || tasksDeferred)) {
      await coursesPromise;
    }
    const scopePromise = coursesPromise.then((result) => {
      const resolvedCourses = resolveActiveCleCourses(result.courses, activeCourses);
      const getFocus = options.focus;
      if (getFocus) {
        const code = getFocus().courseCode;
        const index = resolvedCourses.findIndex(course => courseMatchesCode(course, code));
        if (index > 0) resolvedCourses.unshift(...resolvedCourses.splice(index, 1));
        const ids = new Map(result.courses.map(course => [encodeURIComponent(course.courseId), course]));
        context.prioritize = path => {
          const focus = getFocus();
          if (focus.tasks && /\/(gradebook|calendars)\//.test(path)) return true;
          const id = path.match(/\/courses\/([^/]+)\//)?.[1];
          const course = id && ids.get(id);
          return Boolean(course && focus.courseCode && courseMatchesCode(course, focus.courseCode));
        };
      }
      return { ...result, resolvedCourses, activeCourseIds: confirmedCourseIds(resolvedCourses, activeCourses) };
    });
    const discoveredGrades = new Map<string, CourseGradeEvidence>();
    const tasksPromise =
      tasksFresh || (tasksDeferred && !(context.ownerHash && context.ownerHash !== storedPrevious.ownerHash))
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
    const readMessages = async () => {
      // Only a saved cursor is account-specific. Fresh scans can start immediately.
      if (resumeMessages && storedPrevious.ownerHash && !context.ownerHash) await coursesPromise;
      const resume = previous?.messagesComplete === false &&
        (!storedPrevious.ownerHash || context.ownerHash === storedPrevious.ownerHash) ? previous.messagesNextPage : null;
      if (resume || !storedPrevious.ownerHash) return fetchMessages(tabId, previous?.messages, context, resume);
      // A membership response may switch the owner view while the scan is running.
      const result = await fetchMessages(tabId, [], context);
      await coursesPromise;
      if (!result.complete) {
        result.messages = mergeMessages(previous?.messages || [], result.messages, false, result.seenCourseIds);
      }
      return result;
    };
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
        : readMessages().then((result) => {
          preview({ messages: result.messages, unreadMessages: result.messages.reduce((sum, item) => sum + item.unreadCount, 0) });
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
      const tasks = mergeCachedTaskStatuses(result.tasks, previous?.tasks || []);
      if (completedResources.has("tasks") || partialResources.has("tasks")) preview({ tasks });
      return { ...scope, taskResult: result, tasks };
    });
    const statusPromise = scopeAndTasks.then(({ courses, resolvedCourses, activeCourseIds, tasks }) =>
      refreshTaskStatuses(
        tasks,
        courses,
        discoveredGrades,
        tabId,
        context,
        {
          kind: "dashboard", force, manual: bypassBackoff, activeCourseIds,
          priorityCourseId: resolvedCourses.find(course => courseMatchesCode(course, options.focus?.().courseCode ?? options.priorityCourseCode))?.courseId,
        },
      ),
    ).then(result => {
      if (result.verifiedCount) preview({ tasks: result.tasks });
      return result;
    });
    const announcementScope = activeCourses.length
      ? scopePromise.then(scope => ({ ...scope, tasks: previous?.tasks || [] }))
      : scopeAndTasks;
    const announcementPromise = announcementScope.then(async ({ courses, resolvedCourses, tasks }) => {
      // A grade may be the first response identifying the current account.
      if (storedPrevious.ownerHash && !context.ownerHash) await statusPromise;
      const previousCache = cachedAnnouncementCourses(previous);
      if ((context.ownerHash && storedPrevious.ownerHash && context.ownerHash !== storedPrevious.ownerHash && resourceEvidence.get("courses") !== context.ownerHash) || (activeCourses.length && !resolvedCourses.length) || (!courses.length && Object.keys(previousCache).length)) {
        return {
          announcements: previous ? restoreCleAnnouncements(previous).announcements || [] : [],
          cache: previousCache,
          updatedAt: clePartUpdatedAt(previous, "announcementsUpdatedAt"),
          updatedCount: 0, pendingCount: Math.max(1, activeCourses.length),
        };
      }
      // Explicit scope can start while the message list is still paging. When
      // no scope is known, the latest messages still identify relevant courses.
      const recentMessages = activeCourses.length ? previous?.messages || [] : (await messagesPromise).messages;
      const recentCourseIds = new Set([...tasks.map((task) => task.courseId), ...recentMessages.map((message) => message.courseId)]);
      const candidates = activeCourses.length ? resolvedCourses : courses.filter((course) => course.available !== false && recentCourseIds.has(course.courseId));
      onProgress?.("連絡事項を取得中");
      const result = await refreshAnnouncements(candidates, previousCache, recentCourseIds,
        options.focus?.().courseCode ?? options.priorityCourseCode ?? "", bypassBackoff, tabId, context);
      preview({ announcements: result.announcements });
      return result;
    });
    const releasesPromise = Promise.all([statusPromise, scopePromise]).then(async ([statusResult, { activeCourseIds }]) => {
      // Cached courses and message-only responses can leave the session unidentified.
      // Reuse grade evidence when available, and respect the membership retry window.
      if (context.serverStop) return statusResult.tasks;
      if (coursesFresh && storedPrevious.ownerHash && !context.ownerHash && !context.ownerConflict &&
          courseRetryAllowed) {
        await verifySession();
      }
      return (discoveredGrades.size || activeCourseIds.size) && !context.ownerConflict
        ? await refreshTaskReleases(statusResult.tasks, activeCourseIds, force, tabId, context)
        : statusResult.tasks;
    });
    const [{ courses, updatedAt: coursesUpdatedAt, taskResult, activeCourseIds }, messagesResult, statusResult, announcementResult, tasks] =
      await allOrDrain([scopeAndTasks, messagesPromise, statusPromise, announcementPromise, releasesPromise]);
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
    if (announcementResult.updatedCount) markResource("announcements", false);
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
    const checkpoints = context.wroteListCheckpoint ? loadCleCache() : storedPrevious;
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
      taskStatusActiveCourseIds: [...activeCourseIds],
      warnings,
      listCrawls: checkpoints?.listCrawls || {},
      listCrawlHistory: checkpoints?.listCrawlHistory || {},
    };
    if (context.ownerConflict) return { ...storedPrevious, listCrawls: checkpoints?.listCrawls,
      listCrawlHistory: checkpoints?.listCrawlHistory,
      warnings: ["取得中にアカウントが変わったため、以前のデータを保持します。"] };
    const identifiedSwitch = Boolean(context.ownerHash && storedPrevious.ownerHash && context.ownerHash !== storedPrevious.ownerHash);
    // Retained data must retain its freshness timestamps too.
    const confirmed = (resources: Set<string>) => [...resources].filter(resource =>
      (!storedPrevious.ownerHash || context.ownerHash) &&
      (!identifiedSwitch || resourceEvidence.get(resource) === context.ownerHash));
    const owned = applyCacheOwnership(storedPrevious, next, context.ownerHash || null,
      confirmed(completedResources), CLE_OWNER_RESOURCES, confirmed(partialResources));
    if (!context.ownerHash && storedPrevious.ownerHash) {
      owned.updatedAt = storedPrevious.updatedAt;
      owned.warnings = [...(owned.warnings || []), "利用者を確認できないため、以前のデータを保持しました。"];
    }
    owned.listCrawls = Object.fromEntries(Object.entries(next.listCrawls || {}).filter(([, state]) =>
      !state.complete || Boolean(storedPrevious.ownerHash &&
        (!context.ownerHash || (identifiedSwitch ? state.ownerHash !== context.ownerHash : state.ownerHash && state.ownerHash !== context.ownerHash)))));
    owned.listCrawlHistory = Object.fromEntries(Object.entries(next.listCrawlHistory || {}).filter(([key]) => key in (owned.listCrawls || {})));
    if (!context.ownerHash && !storedPrevious.ownerHash && announcementResult.updatedCount) owned.announcements = announcements;
    if (!context.ownerHash && !storedPrevious.ownerHash && (completedResources.has("tasks") || completedResources.has("courses"))) owned.tasks = next.tasks;
    owned.unreadMessages = owned.messages.reduce((sum, message) => sum + message.unreadCount, 0);
    if (owned.ownerHash && storedPrevious.ownerHash && owned.ownerHash !== storedPrevious.ownerHash) {
      loadMaterialPrefixes(owned.ownerHash);
      owned.warnings = [...(owned.warnings || []), "アカウント切り替え後の未確認データは表示しません。"];
    }
    return owned;
  } catch (error) {
    if (!isCleAuthenticationError(error)) recordFailure(CLE_FAILURE_KEY);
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
