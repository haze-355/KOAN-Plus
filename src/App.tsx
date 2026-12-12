import { isAuthenticationError } from "./request-error";
import { AppBrand } from "./AppBrand";
import { useCredentialCheck } from "./useCredentialCheck";
import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type CSSProperties,
  type ReactNode,
  type MouseEvent,
} from "react";
import {
  BOARD_URL,
  COURSES_REFRESH_TTL_MS,
  GENRES,
  NOTICE_SNAPSHOT_VERSION,
  PORTAL_URL,
  SURVEYS_URL,
  SNAPSHOT_TTL_MS,
  type ChangeItem,
  type CourseRegistration,
  type GradeData,
  type KoanData,
  type KoanSurvey,
  type Notice,
  type ScheduleItem,
  attentionScore,
  getSnapshotAvailability,
  getKnownNoticeUrls,
  getKnownNoticeUrl,
  getLightRetryAt,
  getGradesRetryAt,
  isKoanCacheFresh,
  noticeKey,
  refreshGrades,
  refreshLight,
  refreshSnapshot,
  resolveNoticeUrl,
  visibleKoanData,
  mergeKoanLightUpdate,
} from "./koan";
import {
  CLE_MESSAGES_URL,
  EMPTY_CLE_DATA,
  visibleCleData,
  type CleData,
  type CleCourse,
  type CleTask,
  type CleAnnouncement,
  type CleMaterial,
  type CleMaterialList,
  cleMessageUrl,
  cleCourseUrl,
  cleTaskUrl,
  downloadCourseMaterial,
  downloadCourseMaterialBatch,
  fetchCourseMaterials,
  getCachedCourseMaterials,
  isMaterialCacheFresh,
  isCleCacheFresh,
  getCleRetryAt,
  refreshCle,
} from "./cle";
import {
  clearCacheStorage,
  exportCacheJson,
  getStorageUsage,
  recordStorageDiagnostic,
  KOAN_CACHE_KEY,
  CLE_CACHE_KEY,
  loadTaskFirstSeen,
  saveTaskFirstSeen,
  GRADES_CACHE_KEY,
  loadCache,
  loadCleCache,
  loadGradesCache,
  saveCache,
  saveCleCache,
  saveGradesCache,
  type StorageWriteResult,
} from "./storage";
import {
  type AuthSettings,
  claimDashboardRefresh,
  deleteAuthSettings,
  deleteMfaSettings,
  ensureCleLogin,
  ensureKoanLogin,
  reconnectAfterMfa,
  academicLinkUrl,
  isFirefoxDataConsentEnv,
  loadAuthSettings,
  refreshCleLogin,
  hasDataCollectionPermission,
  requestAuthenticationInfoPermission,
  saveAuthSettings,
  getSavedMfaSecrets,
  checkLoginStatus,
} from "./auth";
import { buildGpaTrendPoints, sortTermGpaRows, type GpaTrendPoint } from "./grades";
import ThemeToggleControl, { loadTheme, saveTheme } from "./ThemeToggle";
import { useEscapeKey } from "./useEscapeKey";
import { activityDateLabel } from "./activity";
import { isUniversityImportant, noticeAttentionReason, upcomingChanges } from "./dashboard";
import { needsMessageRecoveryUpgrade } from "./cle";
import { cleCacheIssue, cleCollectionIssue } from "./cle-status";
import { noticeBenefit } from "./notice-benefits";
import { communicationItems, homeCommunicationFeed, type CommunicationItem } from "./communications";
import {
  taskList, taskGroup, taskKey, isNewUndated, updateFirstSeen, selectTasks, taskDeadline, taskStatus,
  type FirstSeen, type TaskFilter, type TaskOrder,
} from "./task-list";
import { searchTerms } from "./search";
import {
  coordinateSync, finishSyncAttempt, GRADES_REFRESH_TTL_MS, isSyncFresh,
  MANUAL_REFRESH_TTL_MS, startSyncAttempt, SYNC_STATE_KEY, syncRetryAt, withStorageLock, type SyncTarget,
} from "./sync";
import { useAutoSync } from "./useAutoSync";
import { version as APP_VERSION } from "../package.json";


const ThemeToggle = memo(ThemeToggleControl);
const CACHE_KEYS = [KOAN_CACHE_KEY, CLE_CACHE_KEY, GRADES_CACHE_KEY] as const;
type CacheKey = typeof CACHE_KEYS[number];

function isCacheKey(key: string | null): key is CacheKey {
  return CACHE_KEYS.some((cacheKey) => cacheKey === key);
}

function readCacheRaw(key: CacheKey) {
  try {
    return localStorage.getItem(key);
  } catch (error) {
    recordStorageDiagnostic(key, "read", error);
    return undefined;
  }
}

const EMPTY: KoanData = {
  schedule: [],
  courses: [],
  changes: [],
  surveys: [],
  notices: [],
  lightUpdatedAt: null,
  snapshotUpdatedAt: null,
  scheduleUpdatedAt: null,
  futureScheduleUpdatedAt: null,
  coursesUpdatedAt: null,
  changesUpdatedAt: null,
  futureChangesUpdatedAt: null,
  surveysUpdatedAt: null,
  noticesUpdatedAt: null,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasRecordArrayFields(value: Record<string, unknown>, fields: string[]) {
  return fields.every((field) =>
    Array.isArray(value[field]) && (value[field] as unknown[]).every(isRecord),
  );
}

const KOAN_ORIGIN = "https://koan.osaka-u.ac.jp";
const URL_WHITESPACE_OR_CONTROL = /[\s\x00-\x1f\x7f]/;

function isSafeKoanHref(value: unknown) {
  if (typeof value !== "string") return false;
  // The slash terminates the authority. Other spellings still use the URL parser.
  if (value.startsWith(`${KOAN_ORIGIN}/`) && !URL_WHITESPACE_OR_CONTROL.test(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === KOAN_ORIGIN;
  } catch {
    return false;
  }
}

function validateKoanCache(cached: unknown): KoanData | null {
  if (
    !isRecord(cached) ||
    !hasRecordArrayFields(cached, ["schedule", "courses", "changes", "surveys", "notices"]) ||
    !(cached.notices as unknown[]).every((notice) => isRecord(notice) && isSafeKoanHref(notice.href))
  ) {
    return null;
  }
  return { ...EMPTY, ...cached } as KoanData;
}

function validateCleCache(cached: unknown): CleData | null {
  if (
    !isRecord(cached) ||
    !hasRecordArrayFields(cached, ["courses", "tasks", "messages"]) ||
    typeof cached.unreadMessages !== "number" ||
    !Number.isFinite(cached.unreadMessages) ||
    (cached.announcements !== undefined && !Array.isArray(cached.announcements)) ||
    (cached.announcementCourses !== undefined && (
      !isRecord(cached.announcementCourses) ||
      !Object.values(cached.announcementCourses).every(isRecord)
    ))
  ) {
    return null;
  }
  return { ...EMPTY_CLE_DATA, ...cached } as CleData;
}

function isGradeData(value: unknown): value is GradeData {
  if (!isRecord(value)) return false;
  return (
    (value.creditsTotal === null || typeof value.creditsTotal === "number") &&
    typeof value.cumulativeGpa === "string" &&
    typeof value.updatedAt === "string" &&
    Array.isArray(value.termGpas) &&
    (value.termGpas as unknown[]).every(isRecord) &&
    Array.isArray(value.groups) &&
    (value.groups as unknown[]).every((group) =>
      isRecord(group) && Array.isArray(group.courses) &&
      (group.courses as unknown[]).every(isRecord),
    ) &&
    Array.isArray(value.courses) &&
    (value.courses as unknown[]).every(isRecord) &&
    Array.isArray(value.history) &&
    (value.history as unknown[]).every(isRecord)
  );
}

function validateGradesCache(cached: unknown): GradeData | null {
  return isGradeData(cached) ? cached : null;
}

const timeFormatter = new Intl.DateTimeFormat("ja-JP", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
});
const dueFormatter = new Intl.DateTimeFormat("ja-JP", {
  month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit",
});
const fmtTime = (value: string | null) =>
  value ? timeFormatter.format(new Date(value)) : "未取得";

function storageWriteFailure(result: StorageWriteResult) {
  return result.ok
    ? ""
    : `保存に失敗しました（${result.error.kind}）。表示中のデータは保持されています。`;
}

function formatStorageBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function latestTimestamp(...values: Array<string | null | undefined>) {
  let latest: string | null = null;
  for (const value of values) {
    if (value && (latest === null || value > latest)) latest = value;
  }
  return latest;
}

function isPartialStatus(value: string) {
  return /一部|以前のデータ|保存済み|未取得/.test(value);
}

const isExpired = (value: string | null, ttl: number) => {
  if (!value) return true;
  const timestamp = new Date(value).getTime();
  const age = Date.now() - timestamp;
  return !Number.isFinite(timestamp) || age < 0 || age >= ttl;
};


function safeDownloadName(value: string) {
  return value
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/g, "")
    .trim();
}

function uniqueDownloadPath(path: string, usedPaths: Set<string>) {
  if (!usedPaths.has(path)) return path;
  const slashIndex = path.lastIndexOf("/");
  const directory = slashIndex >= 0 ? path.slice(0, slashIndex + 1) : "";
  const fileName = slashIndex >= 0 ? path.slice(slashIndex + 1) : path;
  const dotIndex = fileName.lastIndexOf(".");
  const stem = dotIndex > 0 ? fileName.slice(0, dotIndex) : fileName;
  const extension = dotIndex > 0 ? fileName.slice(dotIndex) : "";
  let suffix = 2;
  while (usedPaths.has(`${directory}${stem} (${suffix})${extension}`)) suffix += 1;
  return `${directory}${stem} (${suffix})${extension}`;
}

function formatFileSize(bytes: number) {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

function materialDisplayName(material: CleMaterial) {
  return material.title || material.fileName || "資料";
}

function materialDownloadLabel(material: CleMaterial) {
  return `${materialDisplayName(material)}をダウンロード`;
}

type AppView = "dashboard" | "courses" | "tasks" | "reference" | "grades" | "settings";

const appViews = {
  dashboard: "ホーム",
  courses: "授業",
  tasks: "課題",
  reference: "掲示",
  grades: "成績",
  settings: "設定",
} satisfies Record<AppView, string>;

/**
 * Progress and success messages. Everything else that lands in a status slot is
 * treated as an error and shown in the same top-bar status slot.
 * Keep the wording here in sync with the setStatus/setCleStatus/... call sites.
 */
const BENIGN_STATUSES = new Set([
  "ログイン状態を確認しています",
  "データを取得しています",
  "自動ログイン完了 / データを取得しています",
  "セッションを再認証しています",
  "KOANログイン完了後に更新します",
  "手動ログインの完了を待っています",
  "更新しています",
  "更新しました",
  "更新をキャンセルしました",
]);

/**
 * KOAN and CLE report separately but usually say the same thing. Label the two
 * sources only when they actually differ - otherwise the user reads one sentence
 * twice for no reason.
 */
function mergeStatuses(koan: string, cle: string) {
  if (!koan) return cle;
  if (!cle || koan === cle) return koan;
  return `KOAN: ${koan} / CLE: ${cle}`;
}

/**
 * Every dialog in the app. Handles the three ways out that a dialog owes the
 * user - Escape, a click on the backdrop, and the button inside - and puts focus
 * in the dialog on open, returning it where it came from on close.
 *
 * Pass `onDismiss={undefined}` for a step that must not be abandoned halfway
 * (registration in flight); the dialog then only closes through its own buttons.
 */
function Modal({
  children,
  className = "",
  labelledBy,
  onDismiss,
  overlayClassName = "",
  style,
}: {
  children: ReactNode;
  className?: string;
  labelledBy?: string;
  onDismiss?: () => void;
  overlayClassName?: string;
  style?: CSSProperties;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    if (!dialog) return;

    const focusableElements = () =>
      [...dialog.querySelectorAll<HTMLElement>(
        [
          "a[href]",
          "button:not([disabled])",
          "input:not([disabled])",
          "select:not([disabled])",
          "textarea:not([disabled])",
          '[tabindex]:not([tabindex="-1"])',
        ].join(","),
      )].filter((element) =>
        element.getClientRects().length > 0 &&
        element.getAttribute("aria-hidden") !== "true",
      );

    const initialFocus = focusableElements()[0] || dialog;
    initialFocus.focus();

    const trapFocus = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const focusable = focusableElements();
      if (!focusable.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    dialog.addEventListener("keydown", trapFocus);
    return () => {
      dialog.removeEventListener("keydown", trapFocus);
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  useEscapeKey(onDismiss);

  return (
    <div
      className={["settings-modal-overlay", overlayClassName].filter(Boolean).join(" ")}
      onClick={onDismiss}
    >
      <div
        aria-labelledby={labelledBy}
        aria-modal="true"
        className={["settings-modal", className].filter(Boolean).join(" ")}
        onClick={(event) => event.stopPropagation()}
        ref={dialogRef}
        role="dialog"
        style={style}
        tabIndex={-1}
      >
        {children}
      </div>
    </div>
  );
}

type DashboardSources = { koan: boolean; cle: boolean };
type KoanLogin = Pick<Awaited<ReturnType<typeof ensureKoanLogin>>, "loginStarted" | "portalHtml" | "portalUrl">;
type LoginStatus = Awaited<ReturnType<typeof checkLoginStatus>>;
type DashboardSource = keyof DashboardSources;
type DashboardFailure = { count: number; failedAt: number };
type DashboardFailures = Partial<Record<DashboardSource, DashboardFailure>>;
type DashboardResult = Partial<Record<DashboardSource, boolean>>;
const DASHBOARD_SOURCES = ["koan", "cle"] as const;
const ONBOARDING_LOGIN_FAILED = "自動ログインできませんでした。設定でログイン情報を確認してください。";
const CLE_WAITING_FOR_KOAN = "KOANログイン完了後に更新します";

function readDashboardSyncState() {
  try {
    const state: unknown = JSON.parse(localStorage.getItem(SYNC_STATE_KEY) ?? "{}");
    return isRecord(state) ? state : null;
  } catch {
    return null;
  }
}

function readDashboardFailures(state: Record<string, unknown> | null): DashboardFailures | null {
  if (!isRecord(state?.dashboardSources)) return null;
  const failures: DashboardFailures = {};
  for (const source of DASHBOARD_SOURCES) {
    const value = state.dashboardSources[source];
    if (isRecord(value) && typeof value.count === "number" && Number.isSafeInteger(value.count) &&
      value.count > 0 && typeof value.failedAt === "number" && Number.isFinite(value.failedAt)) {
      failures[source] = { count: value.count, failedAt: value.failedAt };
    }
  }
  return failures;
}

function failedDashboardSources(sources: DashboardSources): DashboardResult {
  return {
    koan: sources.koan ? false : undefined,
    cle: sources.cle ? false : undefined,
  };
}

function App({ initialView = "dashboard", unverifiedStart = false }: { initialView?: AppView; unverifiedStart?: boolean }) {
  const [theme, setTheme] = useState(loadTheme);

  const toggleTheme = useCallback(() => {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    document.documentElement.setAttribute("data-theme", next);
    saveTheme(next);
  }, [theme]);

  const cacheRaw = useRef<Partial<Record<CacheKey, string | null>>>({});
  const initialCache = (key: CacheKey) => {
    const raw = readCacheRaw(key);
    cacheRaw.current[key] = raw;
    return raw ?? null;
  };
  const [storedData, setData] = useState(() => validateKoanCache(loadCache(initialCache(KOAN_CACHE_KEY))) ?? EMPTY);
  const data = useMemo(() => visibleKoanData(storedData), [storedData]);
  const dataRef = useRef(storedData);
  dataRef.current = storedData;
  const [loading, setLoading] = useState(false);
  const [storedCleData, setCleData] = useState(() => validateCleCache(loadCleCache(initialCache(CLE_CACHE_KEY))) ?? EMPTY_CLE_DATA);
  const cleData = useMemo(() => visibleCleData(storedCleData), [storedCleData]);
  const cleDataRef = useRef(storedCleData);
  cleDataRef.current = storedCleData;
  const [cleLoading, setCleLoading] = useState(false);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [snapshotStatus, setSnapshotStatus] = useState("");
  const [status, setStatus] = useState("");
  const [cleLiveStatus, setCleStatus] = useState("");
  const cachedCleStatus = useMemo(() => cleCacheIssue(cleData), [cleData]);
  const cleStatus = cleLiveStatus || cachedCleStatus;
  const [progress, setProgress] = useState("");
  const [view, setView] = useState<AppView>(initialView);
  const referenceFilters = useRef<ReferenceFilters>({ query: "", genre: "", scope: "all" });
  const [seen, setSeen] = useState<FirstSeen>({});
  useEffect(() => {
    const partial = !cleData.tasksUpdatedAt || Boolean(cleCollectionIssue(cleData, "tasks"));
    if (partial && !cleData.tasks.length) return;
    const previous = loadTaskFirstSeen(cleData.ownerHash);
    const current = updateFirstSeen(cleData.tasks, previous, Date.now());
    const next = partial ? { ...previous, ...current } : current;
    saveTaskFirstSeen(next, cleData.ownerHash);
    setSeen(next);
  }, [cleData]);
  const taskFiltersRef = useRef(defaultTaskOptions);
  const [isOffline, setIsOffline] = useState(() =>
    typeof navigator !== "undefined" && navigator.onLine === false,
  );
  const pageTitleRef = useRef<HTMLHeadingElement>(null);
  const syncDetailsRef = useRef<HTMLDetailsElement>(null);
  const [openSyncDetails, setOpenSyncDetails] = useState<HTMLDetailsElement | null>(null);
  useEffect(() => {
    if (!openSyncDetails || openSyncDetails !== syncDetailsRef.current) return;
    const closeOutside = (event: PointerEvent) => {
      const details = syncDetailsRef.current;
      if (details?.open && !details.contains(event.target as Node)) details.open = false;
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [openSyncDetails, view]);
  const [selectedCourseCode, setSelectedCourseCode] = useState("");
  const priorityCourseCode = useRef(selectedCourseCode);
  priorityCourseCode.current = selectedCourseCode;
  const courseTrigger = useRef<HTMLButtonElement>(null);
  const selectCourse = useCallback((code: string, trigger: HTMLButtonElement) => {
    courseTrigger.current = trigger;
    setSelectedCourseCode(code);
  }, []);
  const closeCourse = useCallback(() => {
    const trigger = courseTrigger.current;
    setSelectedCourseCode("");
    requestAnimationFrame(() => {
      if (trigger?.isConnected) trigger.focus();
      else pageTitleRef.current?.focus();
    });
  }, []);
  const changeView = useCallback((next: AppView) => {
    if (next === view) return;
    setSelectedCourseCode("");
    setView(next);
  }, [view]);
  const showUndated = useCallback(() => {
    taskFiltersRef.current = { ...defaultTaskOptions, filter: "undated" };
    changeView("tasks");
  }, [changeView]);
  const showNotices = useCallback(() => changeView("reference"), [changeView]);
  const showTasks = useCallback(() => changeView("tasks"), [changeView]);
  const closeAnnouncement = useCallback(() => setSelectedAnnouncement(null), []);
  const [storedGradesData, setGradesData] = useState(() => validateGradesCache(loadGradesCache(initialCache(GRADES_CACHE_KEY))));
  const gradesData = useMemo(() => storedGradesData?.ownerHash && data.ownerHash && storedGradesData.ownerHash !== data.ownerHash ? null : storedGradesData, [storedGradesData, data.ownerHash]);
  const gradesDataRef = useRef(storedGradesData);
  gradesDataRef.current = storedGradesData;
  const requestedSyncs = useRef(new Set<SyncTarget>());
  const [syncFeedback, setSyncFeedback] = useState<Partial<Record<SyncTarget, string>>>({});
  const [activeSyncs, setActiveSyncs] = useState<SyncTarget[]>([]);
  const [gradesLoading, setGradesLoading] = useState(false);
  const [gradesStatus, setGradesStatus] = useState("");
  const updateLock = useRef(false);
  const dashboardFailureFallback = useRef<DashboardFailures | null>(null);
  const authCheckLock = useRef(false);
  const snapshotLock = useRef(false);
  const gradesLock = useRef(false);
  const [authChecking, setAuthChecking] = useState(false);
  const [showManualLoginModal, setShowManualLoginModal] = useState(false);
  const [pendingAction, setPendingAction] = useState<"dashboard" | "grades" | null>(null);
  const [authSettings, setAuthSettings] = useState<AuthSettings | null>();
  const [authSettingsError, setAuthSettingsError] = useState("");
  // Only the explicit onboarding handoff needs this guard. If the first
  // normal login fails, grades and notices must not immediately try again.
  const initialLogin = useRef<"pending" | "failed" | null>(unverifiedStart ? "pending" : null);
  const autoSyncEnabled = useRef(false);
  autoSyncEnabled.current = Boolean(authSettings?.configured && authSettings.enabled);
  const [freshnessClock, setFreshnessClock] = useState(Date.now);
  const refreshSnapshotAvailability = useCallback(() => setFreshnessClock(Date.now()), []);
  const [selectedAnnouncement, setSelectedAnnouncement] = useState<CleAnnouncement | null>(null);
  const [materialCourse, setMaterialCourse] = useState<CourseSummary | null>(null);
  const [materialList, setMaterialList] = useState<CleMaterialList | null>(null);
  const [materialLoading, setMaterialLoading] = useState(false);
  const [materialError, setMaterialError] = useState("");
  const [materialDownloadError, setMaterialDownloadError] = useState<{ courseId: string; message: string } | null>(null);
  const [materialDownloadingId, setMaterialDownloadingId] = useState("");
  const [materialBatchProgress, setMaterialBatchProgress] = useState("");
  const materialRequestId = useRef(0);
  const unsavedResources = useRef(new Set<CacheKey>());
  const recordCacheWrite = useCallback((key: CacheKey, result: StorageWriteResult) => {
    if (result.ok) {
      cacheRaw.current[key] = result.serialized;
      unsavedResources.current.delete(key);
    } else {
      unsavedResources.current.add(key);
    }
    return storageWriteFailure(result);
  }, []);

  const commitKoanCache = useCallback((merge: (current: KoanData) => KoanData) =>
    withStorageLock(KOAN_CACHE_KEY, () => {
      const raw = readCacheRaw(KOAN_CACHE_KEY);
      const shared = raw != null && raw !== cacheRaw.current[KOAN_CACHE_KEY]
        ? validateKoanCache(loadCache(raw))
        : null;
      const next = merge(shared ?? dataRef.current);
      if (shared != null && raw != null) cacheRaw.current[KOAN_CACHE_KEY] = raw;
      const writeFailure = recordCacheWrite(KOAN_CACHE_KEY, saveCache(next));
      dataRef.current = next;
      setData(next);
      return { next, writeFailure };
    }), [recordCacheWrite]);

  useEffect(() => {
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  useLayoutEffect(() => {
    pageTitleRef.current?.focus();
  }, [view]);

  useEffect(() => {
    const refreshAuthSettings = () => {
      void loadAuthSettings().then((settings) => {
        setAuthSettings(settings);
        setAuthSettingsError("");
      }).catch((error: unknown) => {
        setAuthSettings(null);
        setAuthSettingsError(error instanceof Error ? error.message : String(error));
      });
    };
    refreshAuthSettings();
    window.addEventListener("focus", refreshAuthSettings);
    return () => window.removeEventListener("focus", refreshAuthSettings);
  }, []);

  const updateKoan = useCallback(async (
    refreshRecent: boolean,
    authTask: Promise<KoanLogin> | undefined,
  ): Promise<KoanData | null> => {
    setLoading(true);
    setStatus("ログイン状態を確認しています");
    try {
      const auth = await authTask;
      if (auth?.loginStarted) setStatus("自動ログイン完了 / データを取得しています");
      else setStatus("データを取得しています");
      const data = dataRef.current;
      const result = await refreshLight(data, {
        refreshRecent,
        portalHtml: auth?.portalHtml,
        portalUrl: auth?.portalUrl,
        onProgress: (value) => {
          if (value) setStatus(value);
        },
      });
      const { next, writeFailure } = await commitKoanCache(current => mergeKoanLightUpdate(current, result, data));
      setStatus(
        [
          next.warnings?.length
            ? `一部を以前のデータで表示しています: ${next.warnings.join(" / ")}`
            : "",
          writeFailure,
        ].filter(Boolean).join(" / ") || "更新しました",
      );
      return visibleKoanData(next);
    } catch (error) {
      setStatus(initialLogin.current === "failed"
        ? ONBOARDING_LOGIN_FAILED
        : error instanceof Error ? error.message : String(error));
      return null;
    } finally {
      setLoading(false);
    }
  }, [commitKoanCache]);

  const updateCle = useCallback(async (
    refreshRecent: boolean,
    activeCoursesTask: Promise<CourseRegistration[]>,
    koanAuthBeforeCle: Promise<KoanLogin> | undefined,
    verifiedTabId?: number,
  ) => {
    setCleLoading(true);
    setCleStatus(koanAuthBeforeCle ? CLE_WAITING_FOR_KOAN : "ログイン状態を確認しています");
    try {
      const cleData = cleDataRef.current;
      if (koanAuthBeforeCle) {
        try {
          await koanAuthBeforeCle;
        } catch {
          setCleStatus("KOANログインが完了しなかったため、CLE更新を中止しました");
          return undefined;
        }
        setCleStatus("ログイン状態を確認しています");
      }
      const [auth, activeCourses] = await Promise.all([
        verifiedTabId === undefined ? ensureCleLogin() : { tabId: verifiedTabId, loginStarted: false },
        activeCoursesTask,
      ]);
      if (auth.loginStarted) setCleStatus("自動ログイン完了 / データを取得しています");
      else setCleStatus("データを取得しています");
      let next;
      try {
        next = await refreshCle(cleData, auth.tabId, (value) => {
          if (value) setCleStatus(value);
        }, false, {
          refreshRecent,
          activeCourses: activeCourses.map((course) => ({
            code: course.code,
            title: course.title,
            year: course.year,
          })),
          priorityCourseCode: priorityCourseCode.current,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/別の画面|1分後|待機中|再試行できます/.test(message)) throw error;
        if (!isAuthenticationError(error)) throw error;
        setCleStatus("セッションを再認証しています");
        const refreshedAuth = await refreshCleLogin();
        next = await refreshCle(cleData, refreshedAuth.tabId, (value) => {
          if (value) setCleStatus(value);
        }, false, {
          refreshRecent,
          activeCourses: activeCourses.map((course) => ({
            code: course.code,
            title: course.title,
            year: course.year,
          })),
          priorityCourseCode: priorityCourseCode.current,
          bypassBackoff: true,
        });
      }
      const writeFailure = recordCacheWrite(CLE_CACHE_KEY, saveCleCache(next));
      cleDataRef.current = next;
      setCleData(next);
      setCleStatus(
        [
          next.warnings?.length
            ? `一部未取得です: ${next.warnings.join(" / ")}`
            : "",
          writeFailure,
        ].filter(Boolean).join(" / ") || "更新しました",
      );
      // Progressive pagination is useful work, not a failed attempt. Continue
      // the remaining courses promptly; back off when no progress is possible.
      return !next.warnings?.length || next.updatedAt !== cleData.updatedAt ||
        Object.keys(next.announcementCourses || {}).length > Object.keys(cleData.announcementCourses || {}).length ||
        (next.taskStatusPendingCount || 0) < (cleData.taskStatusPendingCount || 0) ||
        (next.messagesPendingCount || 0) < (cleData.messagesPendingCount || 0) ||
        Boolean(next.messagesNextPage && next.messagesNextPage !== cleData.messagesNextPage);
    } catch (error) {
      setCleStatus(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setCleLoading(false);
    }
  }, [recordCacheWrite]);

  const openMaterials = async (course: CourseSummary, force = false) => {
    if (!course.cleCourse || materialDownloadingId || materialBatchProgress) return;
    if (materialLoading && materialCourse?.cleCourse?.courseId === course.cleCourse.courseId) return;
    const requestId = materialRequestId.current + 1;
    materialRequestId.current = requestId;
    const cached = getCachedCourseMaterials(course.cleCourse.courseId);
    setMaterialCourse(course);
    setMaterialList(cached);
    setMaterialError(
      cached?.complete === false
        ? cached.warnings?.join(" / ") || "資料一覧の一部を取得できていません。"
        : "",
    );
    setMaterialBatchProgress("");
    const cacheCanBeShownWithoutRefresh = Boolean(
      !force && cached && isMaterialCacheFresh(cached),
    );
    setMaterialLoading(!cacheCanBeShownWithoutRefresh);
    if (cacheCanBeShownWithoutRefresh) return;

    try {
      // A cached list is useful even when CLE needs to reconnect. Show it
      // immediately and let the refresh continue behind the list.
      const auth = await ensureCleLogin();
      if (requestId !== materialRequestId.current) return;
      const result = await fetchCourseMaterials(course.cleCourse.courseId, auth.tabId, force);
      if (requestId !== materialRequestId.current) return;
      setMaterialList(result);
      setMaterialError(
        result.complete === false
          ? result.warnings?.join(" / ") || "資料一覧の一部を取得できませんでした。"
          : "",
      );
    } catch (error) {
      if (requestId === materialRequestId.current) {
        setMaterialError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestId === materialRequestId.current) setMaterialLoading(false);
    }
  };

  const materialsBusy = Boolean(materialDownloadingId || materialBatchProgress);

  const downloadMaterial = async (courseId: string, material: CleMaterial) => {
    if (materialsBusy) return;
    setMaterialDownloadError(null);
    setMaterialDownloadingId(material.id);
    try {
      await downloadCourseMaterial(material);
    } catch (error) {
      setMaterialDownloadError({ courseId, message: error instanceof Error ? error.message : String(error) });
    } finally {
      setMaterialDownloadingId("");
    }
  };

  const downloadAllMaterials = async (course: CourseSummary, list: CleMaterialList) => {
    if (!list.materials.length || materialsBusy) return;
    setMaterialDownloadError(null);
    setMaterialBatchProgress(`${list.materials.length}件を保存中…`);
    try {
      const usedPaths = new Set<string>();
      const courseFolder = safeDownloadName(course.koan.title) || "CLE資料";
      const entries = list.materials.map((material, index) => {
        const basePath = [courseFolder, ...material.folderPath, material.fileName]
          .map(safeDownloadName)
          .filter(Boolean)
          .join("/") || `material-${index + 1}`;
        const path = uniqueDownloadPath(basePath, usedPaths);
        usedPaths.add(path);
        return { material, filePath: path };
      });
      const result = await downloadCourseMaterialBatch(entries);
      if (result.failed.length) {
        setMaterialDownloadError({ courseId: list.courseId, message:
          `${result.failed.length}件のダウンロードに失敗しました: ${result.failed
            .slice(0, 3)
            .map((failure) => failure.fileName.split("/").pop())
            .join("、")}${result.failed.length > 3 ? " ほか" : ""}`,
        });
      }
    } catch (error) {
      setMaterialDownloadError({ courseId: list.courseId, message: error instanceof Error ? error.message : String(error) });
    } finally {
      setMaterialBatchProgress("");
    }
  };

  const executeUpdate = useCallback(async (
    refreshRecent: boolean,
    sources: DashboardSources,
    sequentialLogin: boolean,
    loginStatus?: LoginStatus,
  ) => {
    if (updateLock.current) return;
    updateLock.current = true;
    try {
      const claim = await claimDashboardRefresh();
      if (!claim.allowed) {
        requestedSyncs.current.add("dashboard");
        setSyncFeedback((previous) => ({ ...previous, dashboard: "保存済みデータを表示中 · 更新は自動で再試行します" }));
        return;
      }

      const cachedKoan = visibleKoanData(dataRef.current);
      const koanAuth = !sources.koan ? undefined
        : loginStatus?.koanLoggedIn ? Promise.resolve(loginStatus) : ensureKoanLogin();
      if (koanAuth && initialLogin.current) {
        void koanAuth.then(
          () => { initialLogin.current = null; },
          () => { initialLogin.current = "failed"; },
        );
      }
      const koanAuthBeforeCle = sequentialLogin && !loginStatus?.koanLoggedIn ? koanAuth : undefined;
      const koanTask = sources.koan ? updateKoan(refreshRecent, koanAuth) : Promise.resolve(null);
      const activeCoursesTask = !sources.koan || isSyncFresh(cachedKoan.coursesUpdatedAt, COURSES_REFRESH_TTL_MS)
        ? Promise.resolve(cachedKoan.courses)
        : koanTask.then((refreshed) => refreshed?.courses ?? cachedKoan.courses);

      const [koan, cle] = await Promise.all([
        koanTask,
        sources.cle ? updateCle(refreshRecent, activeCoursesTask, koanAuthBeforeCle, loginStatus?.cleTabId) : undefined,
      ]);
      return { koan: sources.koan ? Boolean(koan && !koan.warnings?.length) : undefined, cle };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (sources.koan) setStatus(message);
      if (sources.cle) setCleStatus(message);
      return failedDashboardSources(sources);
    } finally {
      updateLock.current = false;
    }
  }, [updateKoan, updateCle]);

  const prepareAuthenticatedAction = useCallback(async (
    action: "dashboard" | "grades",
    sources?: DashboardSources,
  ): Promise<{ mfaEnabled: boolean; loginStatus?: LoginStatus } | null> => {
    const currentAuthSettings = await loadAuthSettings();
    setAuthSettings(currentAuthSettings);
    if (currentAuthSettings.configured && currentAuthSettings.enabled) {
      return { mfaEnabled: currentAuthSettings.mfaEnabled };
    }

    const loginStatus = await checkLoginStatus(action === "grades"
      ? { koan: true, cle: false, includePortalHtml: false, requireKoanTab: true }
      : sources);
    const loggedIn = action === "dashboard" && sources
      ? (!sources.koan || loginStatus.koanLoggedIn) && (!sources.cle || loginStatus.cleLoggedIn)
      : loginStatus.koanLoggedIn;
    if (loggedIn) return { mfaEnabled: currentAuthSettings.mfaEnabled, loginStatus };

    if (action === "dashboard") {
      if (sources?.koan) setStatus("手動ログインの完了を待っています");
      if (sources?.cle) setCleStatus("手動ログインの完了を待っています");
    } else {
      setGradesStatus("手動ログインの完了を待っています");
    }
    setPendingAction(action);
    setShowManualLoginModal(true);
    return null;
  }, []);

  const cancelManualLogin = () => {
    setShowManualLoginModal(false);
    if (pendingAction === "grades") {
      setGradesStatus("更新をキャンセルしました");
    } else {
      setStatus("更新をキャンセルしました");
      setCleStatus("更新をキャンセルしました");
    }
    setPendingAction(null);
  };

  const runUpdate = useCallback(async (refreshRecent: boolean, sources: DashboardSources) => {
    if (authCheckLock.current || updateLock.current) return;
    authCheckLock.current = true;
    setAuthChecking(true);
    if (sources.koan) setStatus("ログイン状態を確認しています");
    if (sources.cle) setCleStatus("ログイン状態を確認しています");
    let prepared;
    try {
      prepared = await prepareAuthenticatedAction("dashboard", sources);
      if (!prepared) return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (sources.koan) setStatus(`ログイン状態を確認できませんでした: ${message}`);
      if (sources.cle) setCleStatus(`ログイン状態を確認できませんでした: ${message}`);
      return failedDashboardSources(sources);
    } finally {
      authCheckLock.current = false;
      setAuthChecking(false);
    }
    return executeUpdate(refreshRecent, sources, !prepared.mfaEnabled, prepared.loginStatus);
  }, [executeUpdate, prepareAuthenticatedAction]);

  const syncSnapshot = useCallback(async () => {
    if (snapshotLock.current) return;
    snapshotLock.current = true;
    setSnapshotLoading(true);
    setSnapshotStatus("更新しています");
    try {
      setProgress("KOANログイン状態を確認中");
      await ensureKoanLogin({ includePortalHtml: false });
      const snapshot = await refreshSnapshot(dataRef.current, setProgress, (checkpoint) => {
        const next = { ...dataRef.current, ...checkpoint };
        dataRef.current = next;
        setData(next);
      });
      const { next, writeFailure } = await commitKoanCache(current => ({ ...current, ...snapshot }));
      setSnapshotStatus(
        [
          visibleKoanData(next).snapshotComplete === false
            ? `一部未取得です: ${snapshot.warnings?.join(" / ") || "次回の同期で続きを取得します"}`
            : "",
          writeFailure,
        ].filter(Boolean).join(" / ") || "更新しました",
      );
      return visibleKoanData(next).snapshotComplete !== false;
    } catch (error) {
      setSnapshotStatus(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setProgress("");
      setSnapshotLoading(false);
      snapshotLock.current = false;
    }
  }, [commitKoanCache]);

  const executeGradesUpdate = useCallback(async (verifiedTabId?: number) => {
    if (gradesLock.current) return;
    gradesLock.current = true;
    setGradesLoading(true);
    setGradesStatus("ログイン状態を確認しています");
    try {
      const tabId = verifiedTabId ?? (await ensureKoanLogin({ requireTab: true, includePortalHtml: false })).tabId;
      if (!tabId) {
        throw new Error("成績取得に使用するKOANタブを準備できませんでした。");
      }
      setGradesStatus("更新しています");
      const next = await refreshGrades(setGradesStatus, tabId);
      const writeFailure = recordCacheWrite(GRADES_CACHE_KEY, saveGradesCache(next));
      gradesDataRef.current = next;
      setGradesData(next);
      setGradesStatus(writeFailure || "更新しました");
      return true;
    } catch (error) {
      setGradesStatus(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setGradesLoading(false);
      gradesLock.current = false;
    }
  }, [recordCacheWrite]);

  const updateGrades = useCallback(async () => {
    if (authCheckLock.current || gradesLock.current) return;
    authCheckLock.current = true;
    setAuthChecking(true);
    setGradesStatus("ログイン状態を確認しています");
    let prepared;
    try {
      prepared = await prepareAuthenticatedAction("grades");
      if (!prepared) return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setGradesStatus(`ログイン状態を確認できませんでした: ${message}`);
      return;
    } finally {
      authCheckLock.current = false;
      setAuthChecking(false);
    }
    return executeGradesUpdate(prepared.loginStatus?.koanTabId);
  }, [executeGradesUpdate, prepareAuthenticatedAction]);

  // Reuse the raw fingerprint used to hydrate each resource. Invalid writes
  // and removals from another tab do not discard the last usable data in memory.
  const adoptSharedCache = useCallback((targetKey?: CacheKey) => {
    for (const key of targetKey ? [targetKey] : CACHE_KEYS) {
      if (unsavedResources.current.has(key)) continue;
      const raw = readCacheRaw(key);
      if (raw === undefined || raw === cacheRaw.current[key]) continue;
      cacheRaw.current[key] = raw;
      if (key === KOAN_CACHE_KEY) {
        const next = validateKoanCache(loadCache(raw));
        if (!next) continue;
        if (next.lightUpdatedAt !== dataRef.current.lightUpdatedAt) {
          setStatus(next.warnings?.length ? `一部未取得です: ${next.warnings.join(" / ")}` : "");
        }
        if (next.snapshotUpdatedAt !== dataRef.current.snapshotUpdatedAt) setSnapshotStatus("");
        dataRef.current = next;
        setData(next);
      } else if (key === CLE_CACHE_KEY) {
        const next = validateCleCache(loadCleCache(raw));
        if (!next) continue;
        cleDataRef.current = next;
        setCleData(next);
        setCleStatus(next.warnings?.length ? `一部未取得です: ${next.warnings.join(" / ")}` : "");
      } else {
        const next = validateGradesCache(loadGradesCache(raw));
        if (!next) continue;
        gradesDataRef.current = next;
        setGradesData(next);
        setGradesStatus("");
      }
    }
  }, []);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (!isCacheKey(event.key)) return;
      if (event.key === KOAN_CACHE_KEY && (updateLock.current || snapshotLock.current)) return;
      if (event.key === CLE_CACHE_KEY && updateLock.current) return;
      if (event.key === GRADES_CACHE_KEY && gradesLock.current) return;
      adoptSharedCache(event.key);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [adoptSharedCache]);

  const syncIsDue = useCallback((target: SyncTarget, manual: boolean) => {
    if (target === "dashboard") return !isKoanCacheFresh(dataRef.current, manual) || !isCleCacheFresh(cleDataRef.current, manual);
    const current = visibleKoanData(dataRef.current);
    if (target === "grades") return Boolean(current.ownerHash && gradesDataRef.current?.ownerHash && current.ownerHash !== gradesDataRef.current.ownerHash) ||
      !isSyncFresh(gradesDataRef.current?.updatedAt, manual ? MANUAL_REFRESH_TTL_MS : GRADES_REFRESH_TTL_MS);
    return current.snapshotVersion !== NOTICE_SNAPSHOT_VERSION ||
      current.snapshotComplete === false || !isSyncFresh(current.snapshotUpdatedAt, SNAPSHOT_TTL_MS);
  }, []);

  const recordDashboardResult = useCallback((result: DashboardResult) => {
    const state = readDashboardSyncState();
    const failures = { ...(dashboardFailureFallback.current ?? readDashboardFailures(state)) };
    const failedAt = Date.now();
    for (const source of DASHBOARD_SOURCES) {
      if (result[source] === true) delete failures[source];
      if (result[source] === false) {
        failures[source] = { count: Math.min((failures[source]?.count ?? 0) + 1, 6), failedAt };
      }
    }
    // The shared state lock covers this write and the attempt update.
    // Keep both in the same storage record so cache cleanup clears both.
    dashboardFailureFallback.current = failures;
    if (!state) return;
    try {
      localStorage.setItem(SYNC_STATE_KEY, JSON.stringify({ ...state, dashboardSources: failures }));
      dashboardFailureFallback.current = null;
    } catch { /* Keep enforcing backoff in the current tab if storage is unavailable. */ }
  }, []);

  const requestSync = useCallback(async (target: SyncTarget, manual = false, loginApproved = false, scheduled = false) => {
    if (manual) requestedSyncs.current.add(target);
    const feedback = (message: string) => setSyncFeedback((previous) => ({ ...previous, [target]: message }));
    if (navigator.onLine === false) {
      if (manual) feedback("保存済みデータを表示中 · 接続後に自動で確認します");
      return;
    }
    let attemptStarted = false;
    const acquired = await coordinateSync(async () => {
      adoptSharedCache();
      if (!syncIsDue(target, manual)) {
        requestedSyncs.current.delete(target);
        if (manual) feedback("直近の確認結果を、通信せずに表示しています");
        return;
      }
      const now = Date.now();
      const explicitRetry = manual && !scheduled;
      const retryAt = syncRetryAt(target, explicitRetry);
      let sources: DashboardSources | null = null;
      let blocked: boolean;
      if (target === "dashboard") {
        const failures = dashboardFailureFallback.current ?? readDashboardFailures(readDashboardSyncState());
        const sharedCooldown = explicitRetry ? retryAt : syncRetryAt(target, true);
        const sourceReady = (source: DashboardSource, resourceRetryAt: number) => {
          const failure = failures?.[source];
          const ownRetryAt = failure
            ? failure.failedAt + MANUAL_REFRESH_TTL_MS * (explicitRetry ? 1 : 2 ** Math.min(failure.count, 6))
            : 0;
          const recoveryUpgrade = source === "cle" && !failure && needsMessageRecoveryUpgrade(cleDataRef.current);
          // Keep the full scheduler floor for failing sources and old records
          // without source attribution. A healthy peer keeps the shared cooldown.
          const sharedRetryAt = loginApproved || recoveryUpgrade ? 0
            : failure || !failures ? retryAt : sharedCooldown;
          return Math.max(resourceRetryAt, ownRetryAt, sharedRetryAt) <= now;
        };
        sources = {
          koan: !isKoanCacheFresh(dataRef.current, manual) && sourceReady("koan", getLightRetryAt()),
          cle: !isCleCacheFresh(cleDataRef.current, manual) && sourceReady("cle", getCleRetryAt()),
        };
        blocked = !sources.koan && !sources.cle;
      } else {
        const resourceRetryAt = target === "grades" ? getGradesRetryAt() : getSnapshotAvailability().blockedUntil;
        blocked = Math.max(resourceRetryAt, retryAt) > now && !loginApproved;
      }
      if (blocked) {
        if (manual) feedback("保存済みデータを表示中 · 更新は自動で再試行します");
        return;
      }
      requestedSyncs.current.delete(target);
      feedback("");
      await withStorageLock(SYNC_STATE_KEY, () => startSyncAttempt(target));
      attemptStarted = true;
      setActiveSyncs((active) => [...active, target]);
      try {
        const result = sources
          ? await (loginApproved ? executeUpdate(manual, sources, true) : runUpdate(manual, sources))
          : target === "reference" ? await syncSnapshot()
          : await (loginApproved ? executeGradesUpdate() : updateGrades());
        // A denied lease or a login prompt did not attempt a resource fetch.
        if (result === undefined) return;
        const failed = typeof result === "object" ? result.koan === false || result.cle === false : !result;
        await withStorageLock(SYNC_STATE_KEY, () => {
          if (typeof result === "object") {
            recordDashboardResult(result);
            finishSyncAttempt(target, result.koan === true || result.cle === true);
          } else {
            finishSyncAttempt(target, result);
          }
        });
        if (manual && (failed || syncIsDue(target, target === "dashboard"))) {
          requestedSyncs.current.add(target);
        }
      } finally {
        setActiveSyncs((active) => active.filter((sync) => sync !== target));
      }
    }, target).catch(async (error: unknown) => {
      feedback("");
      const message = error instanceof Error ? error.message : String(error);
      if (target === "grades") setGradesStatus(message);
      else if (target === "reference") setSnapshotStatus(message);
      else setStatus(message);
      // Authentication or extension messaging may fail before a resource starts.
      if (manual) requestedSyncs.current.add(target);
      if (!attemptStarted) await withStorageLock(SYNC_STATE_KEY, () => finishSyncAttempt(target, false));
      return true;
    });
    if (!acquired && manual) feedback("別の更新が進行中です · 完了後に自動で確認します");
  }, [adoptSharedCache, executeGradesUpdate, executeUpdate, recordDashboardResult, runUpdate, syncIsDue, syncSnapshot, updateGrades]);

  const update = useCallback(() => void requestSync("dashboard", true), [requestSync]);

  const currentSyncTarget: SyncTarget = view === "reference" ? "reference" : view === "grades" ? "grades" : "dashboard";
  useAutoSync(async () => {
    if (showManualLoginModal || authCheckLock.current) return;
    const targets = [...new Set<SyncTarget>([...requestedSyncs.current, currentSyncTarget, "dashboard", "grades", "reference"])];
    for (const target of targets) {
      if (initialLogin.current === "failed") break;
      if (document.visibilityState === "hidden" || navigator.onLine === false) break;
      const manual = requestedSyncs.current.has(target);
      if (!manual && (!autoSyncEnabled.current || !syncIsDue(target, false))) continue;
      await requestSync(target, manual, false, true);
    }
  }, `${currentSyncTarget}:${Boolean(authSettings?.configured && authSettings.enabled)}`);

  const snapshotExpired =
    data.snapshotVersion !== NOTICE_SNAPSHOT_VERSION ||
    isExpired(data.snapshotUpdatedAt, SNAPSHOT_TTL_MS);
  const snapshotAvailability = useMemo(
    () => view === "reference" ? getSnapshotAvailability() : null,
    [view, freshnessClock, snapshotLoading, data.snapshotUpdatedAt],
  );
  const snapshotNow = Math.max(freshnessClock, Date.now());
  const snapshotBlockedUntil = snapshotAvailability?.blockedUntil ?? 0;
  const snapshotBlocked = snapshotBlockedUntil > snapshotNow;
  useEffect(() => {
    if (view !== "reference") return;
    let interval: number | undefined;
    const resetTimer = () => {
      window.clearInterval(interval);
      if (snapshotBlocked && document.visibilityState !== "hidden") {
        interval = window.setInterval(refreshSnapshotAvailability, 15_000);
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState !== "hidden") refreshSnapshotAvailability();
      resetTimer();
    };
    const onStorage = (event: StorageEvent) => {
      if (document.visibilityState !== "hidden" &&
        /^koan-plus-(?:snapshot-|notice-resolve-lease-)/.test(event.key ?? "")) refreshSnapshotAvailability();
    };
    resetTimer();
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("storage", onStorage);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("storage", onStorage);
      window.clearInterval(interval);
    };
  }, [view, snapshotBlocked, refreshSnapshotAvailability]);
  const snapshotWaitMinutes = Math.max(
    1,
    Math.ceil((snapshotBlockedUntil - snapshotNow) / (60 * 1000)),
  );
  const snapshotBlockedStatus = snapshotAvailability?.reason === "syncing"
    ? "別の画面で掲示を同期中です"
    : snapshotAvailability?.reason === "resolving"
      ? "掲示を検索中です"
      : snapshotAvailability?.reason === "completed"
        ? `掲示同期 ${fmtTime(data.snapshotUpdatedAt)}`
        : `掲示同期の再試行まで約${snapshotWaitMinutes}分`;
  const markNoticeRead = useCallback(async (openedNotice: Notice) => {
    const openedKey = noticeKey(openedNotice);
    if (!openedNotice.unread && !dataRef.current.notices.some((notice) => notice.unread && noticeKey(notice) === openedKey)) return;
    const { writeFailure } = await commitKoanCache((current) => ({
      ...current,
      notices: current.notices.map((notice) =>
        notice.unread && noticeKey(notice) === openedKey ? { ...notice, unread: false } : notice,
      ),
    }));
    if (writeFailure) setStatus(writeFailure);
  }, [commitKoanCache]);

  const updateTimes = [
    data.scheduleUpdatedAt,
    data.futureScheduleUpdatedAt,
    data.coursesUpdatedAt,
    data.changesUpdatedAt,
    data.futureChangesUpdatedAt,
    data.surveysUpdatedAt,
    data.noticesUpdatedAt,
    cleData.coursesUpdatedAt,
    cleData.tasksUpdatedAt,
    cleData.messagesUpdatedAt,
    cleData.taskStatusesUpdatedAt,
  ];
  const latestUpdatedAt = updateTimes.every(Boolean) ? latestTimestamp(...updateTimes) : null;
  // Status strings come from several refresh layers. Partial/cache-retained
  // results are warnings, not hard failures: they must remain visible without
  // turning the top bar into an assertive error alert.
  const isBenign = (value: string) =>
    !value || value.includes("キャッシュ表示中") || isPartialStatus(value) || BENIGN_STATUSES.has(value);
  const showGradesError = !gradesLoading && !authChecking && !isBenign(gradesStatus);
  const hasKoanError = !loading && !authChecking && !isBenign(status);
  const hasCleError = !cleLoading && !authChecking && !isBenign(cleStatus);
  const showGradesPartial = !showGradesError && isPartialStatus(gradesStatus);
  const hasKoanPartial = !hasKoanError && isPartialStatus(status);
  const hasClePartial = !hasCleError && isPartialStatus(cleStatus);
  const showUpdateError = hasKoanError || hasCleError;
  const showUpdatePartial = hasKoanPartial || hasClePartial;
  const snapshotError = !isBenign(snapshotStatus) && !snapshotLoading;
  const snapshotPartial = !snapshotError && !snapshotLoading &&
    (isPartialStatus(snapshotStatus) || data.snapshotComplete === false);
  const snapshotPartialStatus = isPartialStatus(snapshotStatus) ? snapshotStatus : "掲示を一部取得できませんでした";

  const autoLoginActive = Boolean(authSettings?.configured && authSettings.enabled);

  // The same cache-first action is available on every screen. Fresh data never
  // triggers authentication, and deferred work remains visible without an error.
  const topbarState = view === "reference" ? {
    action: () => requestSync("reference", true),
    busy: snapshotLoading,
    label: snapshotLoading ? "更新中…" : "更新",
    status: snapshotLoading
      ? (progress || "掲示を同期しています")
      : snapshotError
      ? snapshotStatus
        : snapshotBlocked
          ? snapshotBlockedStatus
          : snapshotPartial
            ? snapshotPartialStatus
          : `最終更新 ${fmtTime(data.snapshotUpdatedAt)}${snapshotExpired ? " / 更新できます" : ""}`,
  } : view === "grades" ? {
    action: () => requestSync("grades", true),
    busy: gradesLoading || authChecking,
    label: gradesLoading || authChecking ? "更新中…" : "更新",
    status: gradesLoading || authChecking
      ? (gradesStatus || "成績を取得しています")
      : showGradesError
        ? gradesStatus
        : showGradesPartial
          ? gradesStatus
        : `最終更新 ${fmtTime(gradesData?.updatedAt ?? null)}`,
  } : {
    action: () => requestSync("dashboard", true),
    busy: loading || cleLoading || authChecking,
    label: loading || cleLoading || authChecking ? "更新中…" : "更新",
    status: loading || cleLoading || authChecking
      ? mergeStatuses(status, cleStatus) || "更新しています"
      : showUpdateError
        ? mergeStatuses(hasKoanError ? status : "", hasCleError ? cleStatus : "")
        : showUpdatePartial
          ? mergeStatuses(hasKoanPartial ? status : "", hasClePartial ? cleStatus : "")
        : `最終更新 ${fmtTime(latestUpdatedAt)}`,
  };
  const activeSync = activeSyncs.includes(currentSyncTarget) ? currentSyncTarget : activeSyncs[0];
  const currentFeedback = topbarState.busy ? "" : syncFeedback[currentSyncTarget];
  const topbarStatus = currentFeedback || (
    topbarState.busy && currentSyncTarget === "dashboard"
      ? authChecking ? "ログイン状態を確認しています" : "授業・課題・連絡を確認しています"
      : topbarState.status
  );
  const syncHasIssue = showUpdateError || showUpdatePartial || snapshotError || snapshotPartial || showGradesError || showGradesPartial;
  const koanLoaded = Boolean(
    data.lightUpdatedAt ||
    data.snapshotUpdatedAt ||
    data.surveysUpdatedAt ||
    data.noticesUpdatedAt,
  );
  const cleLoaded = Boolean(
    cleData.updatedAt ||
    cleData.messagesUpdatedAt ||
    cleData.tasksUpdatedAt ||
    cleData.taskStatusesUpdatedAt,
  );
  const showCourseContext = view === "dashboard" || view === "courses" || view === "tasks";
  const courses = useMemo(() => showCourseContext ? buildCourseSummaries(data, cleData) : [],
    [data, cleData, showCourseContext]);
  const selectedCourse = courses.find((course) => course.code === selectedCourseCode);
  const selectedCleId = selectedCourse?.cleCourse?.courseId;
  const activeMaterials = Boolean(selectedCleId && materialCourse?.cleCourse?.courseId === selectedCleId);
  const selectedMaterials = activeMaterials ? materialList : selectedCleId ? getCachedCourseMaterials(selectedCleId) : null;
  const selectedMaterialError = activeMaterials ? materialError : selectedMaterials?.complete === false
    ? selectedMaterials.warnings?.join(" / ") || "資料一覧の一部を取得できていません。"
    : "";
  const cleIssue = hasCleError || hasClePartial ? cleStatus : "";
  const koanState = (name: string, timestamp: string | null, resource: RegExp): CollectionState => ({
    name, loaded: Boolean(timestamp), loading: loading || authChecking,
    issue: hasKoanError ? status : (data.warnings || []).filter((warning) => resource.test(warning)).join(" / "),
  });
  const tasksState: CollectionState = {
    name: "課題", loaded: Boolean(cleData.tasksUpdatedAt), loading: cleLoading || authChecking,
    issue: cleCollectionIssue(cleData, "tasks", cleIssue),
  };
  const communicationStates: CollectionState[] = [
    {
      name: "連絡",
      loaded: Boolean(cleData.messagesUpdatedAt && cleData.announcementsUpdatedAt),
      loading: cleLoading || authChecking,
      issue: cleCollectionIssue(cleData, "messages", cleIssue),
    },
    koanState("掲示", data.noticesUpdatedAt || data.snapshotUpdatedAt, /掲示/),
  ];
  const detail = selectedCourse && <CourseDetail
    key={selectedCourse.code}
    course={selectedCourse}
    weekly={view === "courses"}
    snapshotNotices={data.notices}
    tasksState={tasksState}
    communicationStates={communicationStates}
    onRetry={update}
    onClose={closeCourse}
    onOpenNotice={markNoticeRead}
    onOpenAnnouncement={setSelectedAnnouncement}
    materials={selectedMaterials}
    materialsPanel={selectedCleId && (activeMaterials || selectedMaterials) ? <CourseMaterialsContent
      list={selectedMaterials} loading={activeMaterials && materialLoading}
      error={[selectedMaterialError, materialDownloadError?.courseId === selectedCleId && materialDownloadError.message].filter(Boolean).join(" / ")}
      downloadingId={materialDownloadingId} batchProgress={materialBatchProgress}
      onDownload={(material) => void downloadMaterial(selectedCleId, material)}
      onDownloadAll={() => selectedMaterials && void downloadAllMaterials(selectedCourse, selectedMaterials)}
      onRefresh={() => void openMaterials(selectedCourse, true)}
    /> : null}
    materialsBusy={materialsBusy}
    onOpenMaterials={() => void openMaterials(selectedCourse)}
  />;

  return (
    <div className="app-shell">
      <a
        className="skip-link"
        href="#main-content"
        onClick={() => document.getElementById("main-content")?.focus()}
      >
        本文へ移動
      </a>
      <header className={`app-topbar${activeSync ? " is-syncing" : ""}`}>
        {activeSync && <span className="sync-sweep-track" aria-hidden="true" />}
        <h1 className="sr-only" ref={pageTitleRef} tabIndex={-1}>{appViews[view]}</h1>
        <Navigation onViewChange={changeView} view={view} />
        <div className="topbar-actions">
          <div className="update-group">
            <details ref={syncDetailsRef} key={view} className="sync-details" onToggle={(event) => {
              setOpenSyncDetails(event.currentTarget.open ? event.currentTarget : null);
            }} onBlur={(event) => {
              if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
            }} onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.currentTarget.open = false;
                event.currentTarget.querySelector("summary")?.focus();
              }
            }}>
              <summary className={syncHasIssue ? "has-issue" : ""}>
                <span className={`sync-indicator${activeSync ? " is-active" : ""}`} aria-hidden="true" />
                <span role="status" aria-live="polite">{isOffline ? "オフライン · 保存済みを表示" : activeSync
                  ? `${({ dashboard: "ホーム", reference: "掲示", grades: "成績" })[activeSync]}を同期中`
                  : status === ONBOARDING_LOGIN_FAILED ? "自動ログイン失敗・設定で修正"
                  : currentFeedback || (syncHasIssue ? "一部の情報を更新できませんでした" : topbarStatus)}</span>
                <span className="sr-only">同期の詳細</span>
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="lucide-icon sync-chevron"
                  aria-hidden="true"
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </summary>
              <div className="sync-popover" aria-label="同期の詳細">
                <div className="sync-popover-heading"><strong>同期の状態</strong><span>保存済みの情報は引き続き閲覧できます</span></div>
                {isOffline && <p className="sync-offline-note">{autoLoginActive || requestedSyncs.current.size > 0 ? "接続後に自動同期を再開します。" : "接続後に更新できます。"}</p>}
                <SourceStatus source="KOAN" loaded={koanLoaded} loading={loading || authChecking} error={hasKoanError} status={status} updatedAt={latestTimestamp(data.lightUpdatedAt, data.surveysUpdatedAt, data.noticesUpdatedAt)} onRetry={() => void requestSync("dashboard", true)} />
                <SourceStatus source="CLE" loaded={cleLoaded} loading={cleLoading} error={hasCleError} status={cleStatus} updatedAt={latestTimestamp(cleData.updatedAt, cleData.messagesUpdatedAt, cleData.tasksUpdatedAt)} onRetry={() => void requestSync("dashboard", true)} />
                <SourceStatus source="掲示" loaded={Boolean(data.snapshotUpdatedAt)} loading={snapshotLoading} error={snapshotError} status={snapshotPartial ? snapshotPartialStatus : snapshotStatus} updatedAt={data.snapshotUpdatedAt} stale={snapshotExpired} onRetry={() => void requestSync("reference", true)} />
                <SourceStatus source="成績" loaded={Boolean(gradesData)} loading={gradesLoading} error={showGradesError} status={gradesStatus} updatedAt={gradesData?.updatedAt ?? null} onRetry={() => void requestSync("grades", true)} />
              </div>
            </details>
            <button
              className={topbarState.busy ? "is-loading" : ""}
              type="button"
              disabled={topbarState.busy}
              onClick={topbarState.action}
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className={`lucide-icon refresh-icon${topbarState.busy ? " spinner" : ""}`}
                aria-hidden="true"
              >
                <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
                <path d="M21 3v5h-5" />
                <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
                <path d="M8 16H3v5" />
              </svg>
              {topbarState.label}
            </button>
          </div>
          <ThemeToggle onToggle={toggleTheme} theme={theme} />
        </div>
      </header>

      <main
        className={view === "dashboard" ? "dashboard-layout" : "page-layout"}
        id="main-content"
        tabIndex={-1}
      >
        {view === "dashboard" ? (
          <Dashboard
            cleData={cleData}
            tasksState={tasksState}
            surveyState={koanState("アンケート", data.surveysUpdatedAt, /アンケート/)}
            scheduleState={koanState("時間割", data.scheduleUpdatedAt, /時間割/)}
            futureScheduleState={koanState("時間割", data.futureScheduleUpdatedAt, /時間割/)}
            communicationStates={communicationStates}
            courses={courses}
            detail={detail}
            selectedCode={selectedCourse?.code}
            onRetry={update}
            onShowNotices={showNotices}
            onShowTasks={showTasks}
            seen={seen}
            onShowUndated={showUndated}
            data={data}
            onOpenNotice={markNoticeRead}
            onSelectCourse={selectCourse}
            onOpenAnnouncement={setSelectedAnnouncement}
          />
        ) : view === "courses" ? (
          <CoursesPage
            courses={courses}
            state={koanState("授業情報", data.coursesUpdatedAt, /履修授業/)}
            selectedCode={selectedCourse?.code}
            onSelectCode={selectCourse}
            detail={detail}
          />
        ) : view === "tasks" ? (
          <TasksPage tasks={cleData.tasks} state={tasksState} onRetry={update}
            filters={taskFiltersRef} seen={seen} courses={courses}
            onSelectCourse={(code, trigger) => {
              changeView("courses");
              selectCourse(code, trigger);
            }} />
        ) : view === "reference" ? (
          <ReferenceDesk
            filters={referenceFilters}
            allNotices={data.notices}
            loading={snapshotLoading}
            error={snapshotError ? snapshotStatus : ""}
            partial={snapshotPartial}
            loaded={Boolean(data.snapshotUpdatedAt || data.noticesUpdatedAt)}
            onOpen={markNoticeRead}
            onAvailabilityChange={refreshSnapshotAvailability}
          />
        ) : view === "grades" ? (
          <Grades
            data={gradesData}
            loading={gradesLoading || authChecking}
            status={gradesStatus}
          />
        ) : view === "settings" ? (
          <Settings
            initialSettings={authSettings}
            initialSettingsError={authSettings === null ? authSettingsError : ""}
            onAuthSettingsChange={(next) => {
              initialLogin.current = null;
              setAuthSettings(next);
            }}
          />
        ) : null}
      </main>

      {showManualLoginModal && (
        <Modal labelledBy="manual-login-title" onDismiss={cancelManualLogin}>
          <h3 className="modal-title" id="manual-login-title">手動でログインを行いますか</h3>
          <p className="modal-text">
            自動ログインが無効、またはログイン情報が設定されていないため、大阪大学の公式ログイン画面（新しいタブ）を開いて手動でログインする必要があります。
          </p>
          <p className="modal-note">
            ※ログインが完了すると、自動的にこのダッシュボードに戻り、データが取得されます。（IDやパスワードは保存されません）
          </p>
          <div className="modal-actions">
            <button className="modal-btn cancel" onClick={cancelManualLogin} type="button">
              キャンセル
            </button>
            <button className="modal-btn confirm" onClick={() => {
              setShowManualLoginModal(false);
              const action = pendingAction;
              setPendingAction(null);
              if (action === "grades") {
                void requestSync("grades", true, true);
              } else {
                void requestSync("dashboard", true, true);
              }
            }} type="button">
              ログイン画面を開く
            </button>
          </div>
        </Modal>
      )}

      {selectedAnnouncement && (
        <AnnouncementModal announcement={selectedAnnouncement} onClose={closeAnnouncement} />
      )}

    </div>
  );
}

const AnnouncementModal = memo(function AnnouncementModal({
  announcement, onClose,
}: {
  announcement: CleAnnouncement;
  onClose: () => void;
}) {
  const [sanitization, setSanitization] = useState<{ body: string; html: string | null } | null>(null);
  const { body } = announcement;
  const result = sanitization?.body === body ? sanitization : null;
  useEffect(() => {
    let active = true;
    void import("dompurify").then(({ default: purifier }) => {
      if (active) setSanitization({ body, html: purifier.sanitize(body) });
    }).catch(() => {
      if (active) setSanitization({ body, html: null });
    });
    return () => { active = false; };
  }, [body]);

  return (
    <Modal className="announcement-modal" labelledBy="announcement-modal-title" onDismiss={onClose}>
      <h3 className="modal-title" id="announcement-modal-title">{announcement.title}</h3>
      <p className="modal-meta">{courseDisplayName(announcement.courseName)} / {fmtDue(announcement.created)}</p>
      {result?.html === null ? (
        <div className="announcement-modal-body markdown-body">{body}</div>
      ) : (
        <div className="announcement-modal-body markdown-body" dangerouslySetInnerHTML={{ __html: result?.html ?? "" }} />
      )}
      <div className="modal-actions">
        <button className="modal-btn cancel" onClick={onClose} type="button">閉じる</button>
      </div>
    </Modal>
  );
});

function getContactUrl(includeUserAgent = true) {
  const baseUrl = "https://docs.google.com/forms/d/e/1FAIpQLSdo3KmL2KnbDLtqgQfjtqO2NG7W6M0rTVeEJ4I5aPyJ2HsQyA/viewform";
  const chromeObj = typeof window !== "undefined" ? (window as any).chrome : undefined;
  const version = chromeObj && chromeObj.runtime?.getManifest
    ? chromeObj.runtime.getManifest().version
    : APP_VERSION;

  const params = new URLSearchParams();
  params.append("entry.206461699", version);
  if (includeUserAgent) {
    const ua = typeof navigator !== "undefined" ? navigator.userAgent : "unknown";
    params.append("entry.673140482", ua);
  }

  return `${baseUrl}?${params.toString()}`;
}

const navigationIcons = {
  dashboard: <path d="M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-8H9v8H4a1 1 0 0 1-1-1Z" />,
  courses: <>
    <rect x="3" y="5" width="18" height="16" rx="2" />
    <path d="M7 3v4m10-4v4M3 10h18m-12 0v11m6-11v11M3 15.5h18" />
  </>,
  tasks: <>
    <rect x="3" y="3" width="18" height="18" rx="4" />
    <path d="m7 12 3.5 3.5L17 9" />
  </>,
  reference: <path d="M6 16H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h3l11-5v18L7 16H6Zm1-8v8l1 5h3l-1-3.5M21 10v4" />,
  grades: <path d="M4 20V10h4v10m2 0V4h4v16m2 0v-7h4v7M2 20h20" />,
  settings: <>
    <path d="M3 7h3m6 0h9M3 17h9m6 0h3" />
    <circle cx="9" cy="7" r="3" /><circle cx="15" cy="17" r="3" />
  </>,
} satisfies Record<AppView, ReactNode>;

const Navigation = memo(function Navigation({
  onViewChange,
  view,
}: {
  onViewChange: (view: AppView) => void;
  view: AppView;
}) {
  return (
    <div className="app-navigation">
      <AppBrand />
      <nav className="app-nav" aria-label="画面切替">
        {(Object.keys(appViews) as AppView[]).map((key) => (
          <button aria-current={view === key ? "page" : undefined}
            key={key} onClick={() => onViewChange(key)} type="button">
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              {navigationIcons[key]}
            </svg>
            {appViews[key]}
          </button>
        ))}
      </nav>
    </div>
  );
});

const OfficialLinks = memo(function OfficialLinks() {
  const firefox = useMemo(isFirefoxDataConsentEnv, []);
  const contactUrl = useMemo(() => getContactUrl(!firefox), [firefox]);
  const handleContactClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!firefox) return;
    event.preventDefault();
    // permission確認後ではpopupが遮断され得るため、Firefoxのuser activation中に空タブを確保する。
    const contactWindow = window.open("about:blank", "_blank");
    if (contactWindow) contactWindow.opener = null;
    void hasDataCollectionPermission("technicalAndInteraction").then((includeUserAgent) => {
      const url = getContactUrl(includeUserAgent);
      if (contactWindow && !contactWindow.closed) {
        contactWindow.location.href = url;
      } else {
        window.location.href = url;
      }
    });
  };

  return (
    <section className="official-links">
      <h2>外部リンク</h2>
      <AuthenticatedLink href={PORTAL_URL}>KOAN ↗</AuthenticatedLink>
      <AuthenticatedLink href={CLE_MESSAGES_URL}>CLE ↗</AuthenticatedLink>
      <ExternalLink href={contactUrl} onClick={firefox ? handleContactClick : undefined}>お問い合わせ<span aria-hidden="true"> ↗</span></ExternalLink>
    </section>
  );
});

// Normal navigation starts immediately. If the session expired, the official
// page redirects to login and auth-content.js applies the user's saved settings.
function AuthenticatedLink(props: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { href: string }) {
  const href = academicLinkUrl(props.href);
  if (!href) return <span className={props.className}>{props.children}<span className="inline-error" role="alert">リンク先を確認できませんでした。</span></span>;
  return <ExternalLink {...props} href={href} />;
}

function NewTabNotice() {
  return <span className="sr-only">（新しいタブで開きます）</span>;
}

function ExternalLink({
  children,
  rel = "noopener noreferrer",
  target = "_blank",
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a {...props} rel={rel} target={target}>
      {children}
      {target === "_blank" && <NewTabNotice />}
    </a>
  );
}

const EMPTY_AUTH_SETTINGS: AuthSettings = {
  configured: false,
  enabled: false,
  autoSubmit: true,
  mfaEnabled: false,
  idHint: "",
};

const Settings = memo(function Settings({
  initialSettings,
  initialSettingsError,
  onAuthSettingsChange,
}: {
  initialSettings: AuthSettings | null | undefined;
  initialSettingsError: string;
  onAuthSettingsChange: (settings: AuthSettings) => void;
}) {
  const [settings, setSettings] = useState(initialSettings ?? EMPTY_AUTH_SETTINGS);
  const [id, setId] = useState("");
  const [password, setPassword] = useState("");
  const [totpSecret, setTotpSecret] = useState("");
  const [mfaConsent, setMfaConsent] = useState(initialSettings?.mfaEnabled ?? false);
  const [mfaEnabled, setMfaEnabled] = useState(initialSettings?.mfaEnabled ?? false);
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const [editingCredentials, setEditingCredentials] = useState(false);
  const [setupStarted, setSetupStarted] = useState(false);
  const [setupStep, setSetupStep] = useState<1 | 2 | 3>(1);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showMfaDeleteModal, setShowMfaDeleteModal] = useState(false);
  const [savedSecrets, setSavedSecrets] = useState<{
    totpSecret: string;
    temporaryCancelCode: string;
  } | null>(null);
  const [showCancelCode, setShowCancelCode] = useState(false);
  const [showMfaSecret, setShowMfaSecret] = useState(false);
  const [mfaCopyStatus, setMfaCopyStatus] = useState("");
  const [showMfaWizardModal, setShowMfaWizardModal] = useState(false);
  const [mfaWizardStep, setMfaWizardStep] = useState<"consent" | "registering" | "qr">("consent");
  const [mfaConsentChecked1, setMfaConsentChecked1] = useState(false);
  const [mfaConsentChecked2, setMfaConsentChecked2] = useState(false);
  const [mfaRegistrationTimedOut, setMfaRegistrationTimedOut] = useState(false);
  const mfaRegistrationTimeoutRef = useRef<number | null>(null);
  const mfaRegistrationTabIdRef = useRef<number | null>(null);
  const mfaRegistrationCleanupRef = useRef<(() => void) | null>(null);
  const settingsMountedRef = useRef(true);
  const [storageUsage, setStorageUsage] = useState<ReturnType<typeof getStorageUsage> | null>(null);
  const [showCacheDeleteModal, setShowCacheDeleteModal] = useState(false);
  const [cacheClearing, setCacheClearing] = useState(false);

  const readSavedMfaSecrets = useCallback(async () => {
    try {
      const secrets = await getSavedMfaSecrets();
      if (secrets.configured && secrets.totpSecret) {
        return { totpSecret: secrets.totpSecret, temporaryCancelCode: secrets.temporaryCancelCode || "" };
      }
    } catch (error) {
      console.error("Failed to load saved MFA secrets:", error);
    }
    return null;
  }, []);

  const reloadSettings = async () => {
    try {
      const next = await loadAuthSettings();
      const secrets = await readSavedMfaSecrets();
      applyAuthSettings(next);
      setSavedSecrets(secrets);
      onAuthSettingsChange(next);
      return secrets;
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
      return null;
    }
  };

  const appliedAuthSettings = useRef<AuthSettings | null>(null);
  const applyAuthSettings = useCallback((next: AuthSettings) => {
    appliedAuthSettings.current = next;
    setSettings(next);
    setMfaEnabled(next.mfaEnabled);
    setMfaConsent(next.mfaEnabled);
    if (next.configured) setSetupStarted(false);
  }, []);

  useEffect(() => {
    if (!initialSettings) return;
    if (appliedAuthSettings.current === initialSettings) return;
    applyAuthSettings(initialSettings);
    let active = true;
    void readSavedMfaSecrets().then((secrets) => {
      if (active && appliedAuthSettings.current === initialSettings) setSavedSecrets(secrets);
    });
    return () => {
      active = false;
      // StrictMode's effect replay still needs to load the secrets.
      if (appliedAuthSettings.current === initialSettings) appliedAuthSettings.current = null;
    };
  }, [initialSettings, applyAuthSettings, readSavedMfaSecrets]);

  useEffect(() => {
    if (!showMfaWizardModal) return;
    const titleId = `mfa-wizard-title-${mfaWizardStep}`;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(titleId)?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [mfaWizardStep, showMfaWizardModal]);

  useEffect(() => {
    settingsMountedRef.current = true;
    return () => {
      settingsMountedRef.current = false;
      mfaRegistrationCleanupRef.current?.();
      if (mfaRegistrationTimeoutRef.current !== null) {
        window.clearTimeout(mfaRegistrationTimeoutRef.current);
        mfaRegistrationTimeoutRef.current = null;
      }
    };
  }, []);

  const hasSavedMfa = Boolean(savedSecrets?.totpSecret);
  const maskedTotpSecret = savedSecrets?.totpSecret ? "••••••••" : "";
  const maskedCancelCode = savedSecrets?.temporaryCancelCode ? "••••••••" : "";
  const check = useCredentialCheck(settings.configured ? "保存" : "次へ");
  const { ready, confirmLabel } = check;
  const canConfirm = !saving && !check.active && Boolean(id.trim() && password);
  const canFinishSetup = ready && canConfirm && (!mfaEnabled || (mfaConsent && Boolean(hasSavedMfa || totpSecret.trim())));
  const credentialFields = (
    <>
      <div className="settings-grid">
        <label>
          <span>大阪大学個人ID</span>
          <input autoComplete="username" disabled={saving || check.active}
            placeholder={settings.configured ? "保存済み: " + settings.idHint : ""}
            onChange={event => { check.reset(); setId(event.target.value); }} value={id} />
        </label>
        <label>
          <span>パスワード</span>
          <input autoComplete="current-password" type="password" disabled={saving || check.active}
            onChange={event => { check.reset(); setPassword(event.target.value); }} value={password} />
        </label>
      </div>
      <div role="status" className="credential-check">{check.message}{check.diagnostic && <code> {check.diagnostic}</code>}</div>
    </>
  );
  const canSaveManualTotp = !saving && settings.mfaEnabled && Boolean(totpSecret.trim());

  const refreshStorageUsage = () => setStorageUsage(getStorageUsage());
  const managedStorageBytes = storageUsage?.entries.reduce(
    (total, entry) => entry.managed ? total + entry.utf8Bytes : total, 0,
  ) ?? 0;

  const exportCache = () => {
    const result = exportCacheJson();
    if (!result.ok) {
      setStatus(`キャッシュを書き出せませんでした: ${result.error.message}`);
      return;
    }
    try {
      const blob = new Blob([result.json], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `koan-plus-cache-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      refreshStorageUsage();
      setStatus(`キャッシュを書き出しました（${formatStorageBytes(result.bytes)}）。認証情報は含まれていません。`);
    } catch (error) {
      setStatus(`キャッシュを書き出せませんでした: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const clearCache = () => {
    setCacheClearing(true);
    const result = clearCacheStorage();
    refreshStorageUsage();
    setShowCacheDeleteModal(false);
    setCacheClearing(false);
    if (!result.ok) {
      setStatus(`キャッシュの削除に一部失敗しました（${result.failed.length}件）。表示中のデータは保持されています。`);
      return;
    }
    setStatus(`キャッシュを${result.removed.length}件削除しました。認証情報・テーマ・同意は保持されます。`);
    window.setTimeout(() => window.location.reload(), 150);
  };

  const startAutoCollect = async () => {
    const chromeObj = typeof window !== "undefined" ? (window as any).chrome : undefined;
    if (chromeObj && chromeObj.tabs?.create) {
      setSaving(true);
      try {
        const pending = await chromeObj.runtime.sendMessage({ type: "auth-focus-pending-mfa" });
        if (pending?.found) {
          setSaving(false);
          setStatus("先に前面へ移動した二段階認証を完了してください。完了後にMFA登録を開始できます。");
          setShowMfaWizardModal(false);
          return;
        }
      } catch (error) {
        setSaving(false);
        setStatus(error instanceof Error ? error.message : "認証待ちタブを確認できませんでした。");
        setShowMfaWizardModal(false);
        return;
      }
      
      chromeObj.tabs.create({
        url: "about:blank",
        active: false
      }, (tab: any) => {
        if (!tab || !tab.id) {
          setSaving(false);
          setStatus("バックグラウンドタブの作成に失敗しました。");
          setShowMfaWizardModal(false);
          return;
        }
        if (!settingsMountedRef.current) {
          void Promise.resolve(chromeObj.tabs.remove(tab.id)).catch(() => {});
          return;
        }

        mfaRegistrationTabIdRef.current = tab.id;
        setMfaRegistrationTimedOut(false);
        // 12秒のセーフティタイマー（ログイン要求やエラー等で進まない場合に前面に出す）
        const timeoutId = window.setTimeout(() => {
          setMfaRegistrationTimedOut(true);
          if (chromeObj.tabs?.update) {
            chromeObj.tabs.update(tab.id, { active: true });
            setStatus("自動ログインが長引いているため、タブを前面に表示しました。完了しない場合は登録を閉じて再試行できます。");
          }
        }, 12000);
        mfaRegistrationTimeoutRef.current = timeoutId;

        let listener: (tabId: number) => void = () => {};
        const cleanupRegistration = () => {
          if (chromeObj.tabs?.onRemoved?.removeListener) {
            chromeObj.tabs.onRemoved.removeListener(listener);
          }
          if (mfaRegistrationTimeoutRef.current === timeoutId) {
            window.clearTimeout(timeoutId);
            mfaRegistrationTimeoutRef.current = null;
          }
          if (mfaRegistrationTabIdRef.current === tab.id) {
            mfaRegistrationTabIdRef.current = null;
          }
          if (mfaRegistrationCleanupRef.current === cleanupRegistration) {
            mfaRegistrationCleanupRef.current = null;
          }
        };

        // タブが閉じられたことを検知してリロード
        listener = (tabId: number) => {
          if (tabId === tab.id) {
            cleanupRegistration();
            
            void chromeObj.runtime.sendMessage({
              type: "auth-mfa-registration-result",
              tabId,
            }).then(async (result: any) => {
              const secrets = await reloadSettings();
              setSaving(false);
              if (result?.status === "saved" && secrets?.totpSecret) {
                setStatus("二段階認証の登録を保存しました。今後はこの端末で6桁コードを生成できます。");
                setMfaWizardStep("qr");
                void reconnectAfterMfa().catch((e: Error) => {
                  setStatus(`二段階認証の登録は保存しました。ログイン状態の確認を完了できませんでした: ${e.message}`);
                });
                return;
              }
              setMfaWizardStep("consent");
              setShowMfaWizardModal(false);
              setStatus(result?.error || "MFA登録を完了できませんでした。登録画面を閉じずに、もう一度実行してください。");
            }).catch((e: Error) => {
              setSaving(false);
              setMfaWizardStep("consent");
              setShowMfaWizardModal(false);
              setStatus(`MFA登録の完了状態を確認できませんでした: ${e.message}`);
            });
          }
        };
        chromeObj.tabs.onRemoved.addListener(listener);
        mfaRegistrationCleanupRef.current = cleanupRegistration;

        // バックグラウンドに自動取得対象タブとして登録
        chromeObj.runtime.sendMessage({
          type: "auth-mfa-register-auto-tab",
          tabId: tab.id
        }, (response: any) => {
          if (!response?.ok) {
            cleanupRegistration();
            void Promise.resolve(chromeObj.tabs.remove(tab.id)).catch(() => {});
            setSaving(false);
            setMfaWizardStep("consent");
            setStatus(response?.error || "自動取得タブの登録に失敗しました。");
            setShowMfaWizardModal(false);
            return;
          }
          chromeObj.tabs.update(tab.id, {
            url: "https://auth-mfa.auth.osaka-u.ac.jp/AttributeRegistSite/MfaInfoServlet#auto-collect"
          });
        });
      });
    } else {
      setStatus("自動取得は拡張機能のポップアップまたはオプション画面から実行してください。");
      setShowMfaWizardModal(false);
    }
  };

  const cancelMfaRegistration = () => {
    const tabId = mfaRegistrationTabIdRef.current;
    const chromeObj = typeof window !== "undefined" ? (window as any).chrome : undefined;
    mfaRegistrationCleanupRef.current?.();
    if (tabId === null || !chromeObj) return;
    try {
      // Newer background workers can clear their registration bookkeeping
      // before the tab is removed. Older workers simply ignore this message.
      void Promise.resolve(
        chromeObj.runtime?.sendMessage?.({ type: "auth-mfa-cancel-auto-tab", tabId }),
      ).catch(() => {});
    } catch {
      // The tab removal below is still enough to release the UI-side state.
    }
    try {
      void Promise.resolve(chromeObj.tabs?.remove?.(tabId)).catch(() => {});
    } catch {
      // The tab may already have been closed by the user.
    }
  };

  const handleStartRegister = async () => {
    if (!await requestAuthenticationInfoPermission()) {
      setStatus("MFA自動登録を使用するには認証情報の利用許可が必要です。Firefoxの許可を確認してください。");
      setShowMfaWizardModal(false);
      return;
    }
    setMfaRegistrationTimedOut(false);
    setMfaWizardStep("registering");
    await startAutoCollect();
  };

  const closeMfaWizard = () => {
    cancelMfaRegistration();
    setSaving(false);
    setMfaRegistrationTimedOut(false);
    setShowMfaWizardModal(false);
    setShowMfaSecret(false);
    setShowCancelCode(false);
    setMfaCopyStatus("");
    setMfaWizardStep("consent");
  };

  const qrCanvasRef = useRef<HTMLCanvasElement>(null);
  const savedTotpSecret = savedSecrets?.totpSecret;
  useEffect(() => {
    if (!showMfaWizardModal || mfaWizardStep !== "qr" || !savedTotpSecret) return;
    const canvas = qrCanvasRef.current;
    if (!canvas) return;
    let active = true;
    void import("qrcode").then(({ default: qrCode }) => {
      if (!active) return;
      const uri = `otpauth://totp/osaka-u?secret=${savedTotpSecret}&issuer=osaka-u`;
      return qrCode.toCanvas(canvas, uri, { width: 200, margin: 2 });
    }).catch((error) => {
      if (active) console.error("Failed to generate QR code:", error);
    });
    return () => { active = false; };
  }, [showMfaWizardModal, mfaWizardStep, savedTotpSecret]);

  const run = async (task: () => Promise<AuthSettings>, success: string) => {
    setSaving(true);
    try {
      const next = await task();
      applyAuthSettings(next);
      onAuthSettingsChange(next);
      check.reset();
      setId("");
      setPassword("");
      setTotpSecret("");
      setEditingCredentials(false);
      setSetupStarted(false);
      setSavedSecrets(await readSavedMfaSecrets());
      setStatus(success);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    // The check requested consent. The vault verifies it again before writing.
    if (!ready || !canConfirm) return;
    await run(
      () => saveAuthSettings({
        enabled: true,
        id: id.trim(),
        password,
        totpSecret,
        mfaConsent,
        mfaEnabled: mfaEnabled && Boolean(hasSavedMfa || totpSecret.trim()),
      }),
      "端末内に暗号化して保存しました。",
    );
  };

  const toggleAutoLogin = async (enabled: boolean) => {
    if (!settings.configured) {
      setSetupStarted(true);
      setSettings({ ...settings, enabled: true });
      setStatus("ログイン情報を保存してから自動ログインを有効にできます。");
      return;
    }
    if (enabled && !await requestAuthenticationInfoPermission()) {
      setStatus("自動ログインを使用するには認証情報の利用許可が必要です。Firefoxの許可を確認してください。");
      return;
    }
    setSettings({ ...settings, enabled });
    void run(
      () => saveAuthSettings({
        enabled,
        id: "",
        password: "",
        totpSecret: "",
        mfaConsent: settings.mfaEnabled,
        mfaEnabled: settings.mfaEnabled,
      }),
      enabled ? "自動ログインを有効にしました。" : "自動ログインを停止しました。",
    );
  };

  const toggleMfa = (enabled: boolean) => {
    setSettings({ ...settings, mfaEnabled: enabled });
    setMfaEnabled(enabled);
    setMfaConsent(enabled);
    if (!enabled) {
      setTotpSecret("");
      void run(
        () => saveAuthSettings({
          enabled: settings.enabled,
          id: "",
          password: "",
          totpSecret: "",
          mfaConsent: settings.mfaEnabled,
          mfaEnabled: false,
        }),
        "二段階認証を停止しました。",
      );
    } else {
      setStatus(hasSavedMfa ? "二段階認証を使用できます。" : "二段階認証情報を登録してください。");
    }
  };

  const saveManualTotp = async () => {
    if (!await requestAuthenticationInfoPermission()) {
      setStatus("MFAを使用するには認証情報の利用許可が必要です。Firefoxの許可を確認してください。");
      return;
    }
    await run(
      () => saveAuthSettings({
        enabled: settings.enabled,
        id: "",
        password: "",
        totpSecret,
        mfaConsent: true,
        mfaEnabled: true,
      }),
      "TOTP シークレットを保存しました。",
    );
  };

  const cancelCredentialEdit = () => {
    check.reset();
    setSetupStarted(false);
    setSetupStep(1);
    setTotpSecret("");
    setMfaConsent(settings.mfaEnabled);
    setMfaEnabled(settings.mfaEnabled);
    setEditingCredentials(false);
    setId("");
    setPassword("");
    setStatus("");
  };

  const copyValue = async (value: string, message: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setMfaCopyStatus(message);
    } catch {
      setMfaCopyStatus("コピーできませんでした。キーを表示して手動でコピーしてください。");
    }
  };

  const confirmDelete = () => {
    setShowDeleteModal(true);
  };

  const removeSavedCredentials = () => {
    setShowDeleteModal(false);
    void run(async () => {
      const next = await deleteAuthSettings();
      check.reset();
      setId("");
      setPassword("");
      setTotpSecret("");
      setMfaConsent(false);
      setMfaEnabled(false);
      setEditingCredentials(false);
      setSetupStarted(false);
      setSetupStep(1);
      return next;
    }, "保存済みの認証情報を削除しました。");
  };

  const confirmMfaDelete = () => {
    setShowMfaDeleteModal(true);
  };

  const removeSavedMfa = () => {
    setShowMfaDeleteModal(false);
    void run(async () => {
      const next = await deleteMfaSettings();
      setTotpSecret("");
      setMfaConsent(false);
      setMfaEnabled(false);
      return next;
    }, "保存済みの二段階認証情報を削除しました。");
  };

  return (
    <div className="settings-page">
      <div className="settings-container">
        {/* 左カラム：操作系 */}
        <div className="settings-main">
          {initialSettings === undefined ? null : !settings.configured ? (
            !setupStarted ? <>
              <section className="section settings-card settings-entry">
                <div className="setting-title"><h2>自動ログイン</h2><span className="setting-state">未設定</span></div>
                <button className="desktop-outline-button" onClick={() => setSetupStarted(true)} type="button">設定する</button>
              </section>
              <section className="section settings-card settings-entry">
                <div className="setting-title"><h2>二段階認証</h2><span className="setting-state">{hasSavedMfa ? "登録済み" : "未登録"}</span></div>
                <button className="desktop-outline-button" onClick={() => setSetupStarted(true)} type="button">ログイン情報から設定</button>
              </section>
            </> : (
              <section className="section settings-card setup-card">
                  <div className="wizard-steps" aria-label="初回設定の進行状況">
                    {["ログイン情報", "二段階認証", "確認"].map((label, index) => (
                      <span
                        aria-current={setupStep === index + 1 ? "step" : undefined}
                        className={setupStep === index + 1 ? "active" : ""}
                        key={label}
                      >
                        {index + 1}. {label}
                      </span>
                    ))}
                  </div>

                  {setupStep === 1 && (
                    <form
                      className="settings-form-block"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (!canConfirm) return;
                        if (ready) setSetupStep(2);
                        else void check.start(id, password);
                      }}
                    >
                      <div className="section-heading compact">
                        <div>
                          <h2>ログイン情報</h2>
                          <p>大阪大学個人IDとパスワードを入力してください。</p>
                        </div>
                      </div>
                      {credentialFields}
                      <div className="settings-actions">
                        <button className="primary-action credential-submit" disabled={!canConfirm} type="submit">
                          {confirmLabel}
                        </button>
                        <button className="secondary-action" disabled={saving} onClick={cancelCredentialEdit} type="button">
                          キャンセル
                        </button>
                      </div>
                    </form>
                  )}

                  {setupStep === 2 && (
                    <div className="settings-form-block">
                      <div className="section-heading compact">
                        <div>
                          <h2>二段階認証</h2>
                          <p>6桁コードをこの端末で自動生成する場合のみ登録します。</p>
                        </div>
                      </div>
                      <label className="mfa-consent">
                        <input checked={mfaEnabled} onChange={(event) => {
                          setMfaEnabled(event.target.checked);
                          setMfaConsent(event.target.checked);
                          if (!event.target.checked) setTotpSecret("");
                        }} type="checkbox" />
                        <span>この端末への保存と二段階認証の自動入力に同意する</span>
                      </label>
                      {mfaEnabled && (
                        <details className="settings-details-accordion setup-details-accordion">
                          <summary>詳細オプション</summary>
                          <div className="manual-totp-panel setup-manual-totp">
                            <label>
                              <span>手動入力用キー</span>
                              <input
                                autoComplete="one-time-code"
                                onChange={(event) => setTotpSecret(event.target.value)}
                                placeholder="例: JBSWY3DPEHPK3PXP"
                                type="password"
                                value={totpSecret}
                              />
                            </label>
                          </div>
                        </details>
                      )}
                      <div className="settings-actions">
                        <button className="secondary-action" disabled={!mfaConsent || saving} onClick={() => {
                          setMfaConsentChecked1(false);
                          setMfaConsentChecked2(false);
                          setMfaWizardStep("consent");
                          setShowMfaWizardModal(true);
                        }} type="button">
                          二段階認証を自動登録する
                        </button>
                        <button className="primary-action" onClick={() => setSetupStep(3)} type="button">
                          {hasSavedMfa ? "確認へ" : "スキップして確認へ"}
                        </button>
                        <button className="secondary-action" onClick={() => setSetupStep(1)} type="button">
                          戻る
                        </button>
                      </div>
                    </div>
                  )}

                  {setupStep === 3 && (
                    <div className="settings-form-block">
                      <div className="section-heading compact">
                        <div>
                          <h2>確認</h2>
                          <p>保存すると、自動ログインが有効になります。</p>
                        </div>
                      </div>
                      <dl className="settings-state-list">
                        <div>
                          <dt>大阪大学個人ID</dt>
                          <dd>{id ? `${id.slice(0, 2)}${"*".repeat(Math.max(2, id.length - 4))}${id.slice(-2)}` : "未入力"}</dd>
                        </div>
                        <div>
                          <dt>パスワード</dt>
                          <dd>{check.phase === "complete" ? "確認済み" : "未確認"}</dd>
                        </div>
                        <div>
                          <dt>二段階認証</dt>
                          <dd>{hasSavedMfa ? "登録済み" : "未登録"}</dd>
                        </div>
                      </dl>
                      <div className="settings-actions">
                        <button className="primary-action" disabled={!canFinishSetup} onClick={save} type="button">
                          {saving ? "保存中..." : "保存して有効化"}
                        </button>
                        <button className="secondary-action" disabled={saving} onClick={() => setSetupStep(2)} type="button">
                          戻る
                        </button>
                      </div>
                    </div>
                  )}
              </section>
            )
          ) : (
            <>
              {/* 自動ログインセクション */}
              <section className="section settings-card">
                <label className="section-heading toggle-heading">
                  <div>
                    <div className="setting-title"><h2>自動ログイン</h2><span className="setting-state">{settings.enabled ? "有効" : "無効"}</span></div>
                    <p>画面を開いている間、自動で同期します。</p>
                  </div>
                  <div className="switch">
                    <input
                      aria-label="自動ログインを有効にする"
                      checked={settings.enabled}
                      disabled={saving || check.active}
                      onChange={(event) => toggleAutoLogin(event.target.checked)}
                      type="checkbox"
                    />
                    <span className="slider"></span>
                  </div>
                </label>

                <div className="settings-toggle-details">
                  <hr className="settings-divider" />
                  {!editingCredentials ? (
                    <div className="saved-id-row">
                      <span className="setting-state">ログイン情報：保存済み</span>
                      <button className="secondary-action" onClick={() => setEditingCredentials(true)} type="button">
                        ログイン情報を変更
                      </button>
                    </div>
                  ) : (
                    <form
                      className="settings-form-block"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (!canConfirm) return;
                        if (ready) void save();
                        else void check.start(id, password);
                      }}
                    >
                      {credentialFields}
                      <div className="settings-actions-row">
                        <div className="settings-actions">
                          <button className="primary-action credential-submit" disabled={!canConfirm} type="submit">
                            {saving ? "保存中…" : confirmLabel}
                          </button>
                          <button className="secondary-action" disabled={saving} onClick={cancelCredentialEdit} type="button">
                            キャンセル
                          </button>
                        </div>
                        <button className="danger-text-action" disabled={saving || check.active} onClick={confirmDelete} type="button">
                          認証情報を削除
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              </section>

              {/* 二段階認証セクション */}
              <section className="section settings-card">
                <label className="section-heading toggle-heading">
                  <div>
                    <div className="setting-title"><h2>二段階認証</h2><span className="setting-state">{settings.mfaEnabled ? (hasSavedMfa ? "有効・登録済み" : "未登録") : (hasSavedMfa ? "無効・登録済み" : "無効・未登録")}</span></div>
                    <p>ログインに使う6桁コードをこの端末で生成します。</p>
                  </div>
                  <div className="switch">
                    <input
                      aria-label="二段階認証を有効にする"
                      checked={settings.mfaEnabled}
                      disabled={saving || check.active}
                      onChange={(event) => toggleMfa(event.target.checked)}
                      type="checkbox"
                    />
                    <span className="slider"></span>
                  </div>
                </label>

                {settings.mfaEnabled && <div className="settings-toggle-details">
                  <hr className="settings-divider" />
                  
                  {!hasSavedMfa && (
                    <div className="mfa-status-info unconfigured">
                      <span className="mfa-badge disabled">未登録</span>
                      <p className="mfa-status-desc">自動ログインで使うには、二段階認証の登録が必要です。</p>
                    </div>
                  )}

                  <div className="settings-actions-row">
                    <div className="settings-actions">
                      <button className={hasSavedMfa ? "secondary-action" : "primary-action"} disabled={saving || !settings.mfaEnabled} onClick={() => {
                        setMfaConsentChecked1(false);
                        setMfaConsentChecked2(false);
                        setMfaWizardStep("consent");
                        setShowMfaWizardModal(true);
                      }} type="button">
                        {hasSavedMfa ? "再設定" : "二段階認証を自動登録する"}
                      </button>
                      {hasSavedMfa && (
                        <button className="secondary-action" onClick={() => {
                          setMfaWizardStep("qr");
                          setShowMfaWizardModal(true);
                        }} type="button">
                          登録情報・QRコードを表示
                        </button>
                      )}
                    </div>
                    {hasSavedMfa && (
                      <button className="danger-text-action" disabled={saving} onClick={confirmMfaDelete} type="button">
                        登録情報を削除
                      </button>
                    )}
                  </div>

                  <details className="settings-details-accordion">
                    <summary>詳細オプション</summary>
                    <div className="manual-totp-panel">
                      <label>
                        <span>手動入力用キー</span>
                        <input
                          autoComplete="one-time-code"
                          onChange={(event) => setTotpSecret(event.target.value)}
                          placeholder={hasSavedMfa ? "登録済み（変更時のみ入力）" : "例: JBSWY3DPEHPK3PXP"}
                          type="password"
                          value={totpSecret}
                        />
                      </label>
                      <button className="secondary-action" disabled={!canSaveManualTotp} onClick={saveManualTotp} type="button">
                        手動入力で保存
                      </button>
                    </div>
                  </details>
                </div>}
              </section>
            </>
          )}
          <details className="section settings-card storage-management-card" onToggle={(event) => {
            if (event.currentTarget.open) refreshStorageUsage();
          }}>
            <summary className="storage-management-summary"><h2>データ管理</h2><span>キャッシュ・バックアップ</span></summary>
            <div className="storage-management-body">
              <dl className="storage-usage-summary">
                <div>
                  <dt>管理対象の使用量</dt>
                  <dd>{formatStorageBytes(managedStorageBytes)}</dd>
                </div>
                <div>
                  <dt>全体の使用量</dt>
                  <dd>{storageUsage?.ok ? formatStorageBytes(storageUsage.totalUtf8Bytes) : "確認できません"}</dd>
                </div>
              </dl>
              {storageUsage?.ok === false && (
                <p className="storage-management-error" role="alert">
                  保存領域を確認できません。{storageUsage.error?.message || "ブラウザの設定を確認してください。"}
                </p>
              )}
              <p className="storage-management-note">
                書き出しにはKOAN/CLEのキャッシュだけが含まれ、認証情報・テーマ・同意情報は含まれません。キャッシュ削除後もそれらは保持されます。
              </p>
              <div className="storage-management-actions">
                <button className="secondary-action" disabled={!storageUsage?.ok} onClick={exportCache} type="button">
                  キャッシュを書き出す
                </button>
                <button className="danger-text-action" disabled={cacheClearing} onClick={() => setShowCacheDeleteModal(true)} type="button">
                  キャッシュを削除
                </button>
              </div>
              <button className="subtle-action storage-refresh-action" onClick={refreshStorageUsage} type="button">
                使用量を再確認
              </button>
            </div>
          </details>
          {(status || initialSettingsError) && (
            <p className="settings-status" aria-live="polite" role="status">
              {status || initialSettingsError}
            </p>
          )}
        </div>

        {/* 右カラム：必要なときに確認する補足 */}
        <div className="settings-sidebar">
          <section className="section settings-card how-it-works-card">
            <div className="section-heading">
              <div>
                <h2>認証情報の扱い</h2>
              </div>
            </div>
            <p className="settings-privacy-summary">認証情報はこのPC内のみに保存します。</p>
            <details className="settings-details-accordion credential-details">
              <summary>保存と利用について</summary>
              <div className="credential-safety-body">
              <dl className="credential-safety-list">
                <div>
                  <dt>保存場所</dt>
                  <dd>個人ID・パスワード・二段階認証情報は、このPC内のみに保存します。</dd>
                </div>
                <div>
                  <dt>使用範囲</dt>
                  <dd>阪大のログイン入力と6桁コード生成のみに使用します。</dd>
                </div>
                <div>
                  <dt>利用する端末</dt>
                  <dd>個人のPCのみで利用し、共用PCでは登録しないでください。</dd>
                </div>
              </dl>
              <p className="credential-safety-note">
                PCを手放す前に登録情報を削除してください。
              </p>
              </div>
            </details>
          </section>
          <OfficialLinks />
        </div>
      </div>

      {/* Delete Confirmation Modal */}
      {showDeleteModal && (
        <Modal labelledBy="delete-credentials-title" onDismiss={() => setShowDeleteModal(false)}>
          <h3 className="modal-title" id="delete-credentials-title">認証情報を削除しますか</h3>
          <p className="modal-text">次の情報をこの端末から削除します。この操作は取り消せません。</p>
          <ul className="modal-delete-list">
            <li>大阪大学個人ID</li>
            <li>パスワード</li>
          </ul>
          <p className="modal-note">※登録済みの二段階認証情報は維持されます。</p>
          <div className="modal-actions">
            <button className="modal-btn cancel" onClick={() => setShowDeleteModal(false)} type="button">
              キャンセル
            </button>
            <button className="modal-btn confirm" onClick={removeSavedCredentials} type="button">
              削除する
            </button>
          </div>
        </Modal>
      )}

      {/* MFA Delete Confirmation Modal */}
      {showMfaDeleteModal && (
        <Modal labelledBy="delete-mfa-title" onDismiss={() => setShowMfaDeleteModal(false)}>
          <h3 className="modal-title" id="delete-mfa-title">二段階認証情報を削除しますか</h3>
          <p className="modal-text">登録されている二段階認証情報（手動入力キー、一時解除コード）をこの端末から削除します。この操作は取り消せません。</p>
          <div className="modal-actions">
            <button className="modal-btn cancel" onClick={() => setShowMfaDeleteModal(false)} type="button">
              キャンセル
            </button>
            <button className="modal-btn confirm" onClick={removeSavedMfa} type="button">
              削除する
            </button>
          </div>
        </Modal>
      )}

      {showCacheDeleteModal && (
        <Modal labelledBy="delete-cache-title" onDismiss={() => setShowCacheDeleteModal(false)}>
          <h3 className="modal-title" id="delete-cache-title">キャッシュを削除して再読み込みしますか</h3>
          <p className="modal-text">
            KOAN/CLEの取得データ、成績、資料一覧、更新履歴をこの端末から削除し、画面を再読み込みします。必要なデータは次回更新時に再取得できます。
          </p>
          <p className="modal-note">認証情報・二段階認証情報・テーマ・利用規約への同意は削除されません。</p>
          <div className="modal-actions">
            <button className="modal-btn cancel" onClick={() => setShowCacheDeleteModal(false)} type="button">
              キャンセル
            </button>
            <button className="modal-btn confirm" disabled={cacheClearing} onClick={clearCache} type="button">
              {cacheClearing ? "削除中…" : "削除して再読み込み"}
            </button>
          </div>
        </Modal>
      )}

      {/* MFA Wizard Modal */}
      {showMfaWizardModal && (mfaWizardStep !== "qr" || Boolean(savedSecrets?.totpSecret)) && (
        <Modal
          className="mfa-wizard-modal"
          labelledBy={`mfa-wizard-title-${mfaWizardStep}`}
          onDismiss={mfaWizardStep === "registering" && !mfaRegistrationTimedOut ? undefined : closeMfaWizard}
          overlayClassName="mfa-wizard-overlay"
        >
            <div className="mfa-wizard-viewport">
              <div className={`mfa-wizard-track step-${mfaWizardStep}`}>
                
                {/* Step 1: Consent */}
                <div className="mfa-wizard-slide mfa-consent-slide">
                  <header className="mfa-consent-header">
                    <h3 className="modal-title" id="mfa-wizard-title-consent" tabIndex={-1}>二段階認証を自動登録します</h3>
                    <p>開始前に2点ご確認ください。</p>
                  </header>

                  <div className="mfa-consent-body">
                    <div className="consent-notice">
                      <span className="consent-notice-number">1</span>
                      <div>
                        <h4>現在の認証コードは使えなくなります</h4>
                        <p>登録すると既存の認証アプリの設定が更新されます。完了後に表示されるQRコードを再読み込みしてください。</p>
                      </div>
                    </div>

                    <div className="consent-notice">
                      <span className="consent-notice-number">2</span>
                      <div>
                        <h4>認証情報をこの端末に保存します</h4>
                        <p>外部には送信せずこの端末内のみに保存します。共用PCでは登録しないでください。</p>
                      </div>
                    </div>

                    <div className="consent-checkboxes">
                      <label className="consent-checkbox-label">
                        <input
                          type="checkbox"
                          checked={mfaConsentChecked1}
                          onChange={(e) => setMfaConsentChecked1(e.target.checked)}
                        />
                        <span>認証アプリの再登録が必要であることを理解しました</span>
                      </label>
                      <label className="consent-checkbox-label">
                        <input
                          type="checkbox"
                          checked={mfaConsentChecked2}
                          onChange={(e) => setMfaConsentChecked2(e.target.checked)}
                        />
                        <span>端末内保存のリスクを理解しました</span>
                      </label>
                    </div>
                  </div>

                  <footer className="modal-actions mfa-consent-footer">
                    <button className="modal-btn cancel" onClick={closeMfaWizard} type="button">
                      キャンセル
                    </button>
                    <button
                      className="modal-btn primary"
                      disabled={!mfaConsentChecked1 || !mfaConsentChecked2}
                      onClick={handleStartRegister}
                      type="button"
                    >
                      登録を開始
                    </button>
                  </footer>
                </div>

                {/* Step 2: Registering (Loading) */}
                <div className="mfa-wizard-slide">
                  <div className="mfa-wizard-loading-content" role="status" aria-live="polite">
                    <div className="spinner-wrapper">
                      <svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide-icon spinner">
                        <path d="M21 12a9 9 0 1 1-6.219-8.56"/>
                      </svg>
                    </div>
                    <h3 className="modal-title loading-title" id="mfa-wizard-title-registering" tabIndex={-1}>二段階認証を登録中…</h3>
                    <p className="modal-text loading-text">
                      {mfaRegistrationTimedOut
                        ? "処理が長引いています。前面のタブを確認するか、閉じて再試行してください。"
                        : "自動で登録を進めています。完了まで数秒お待ちください。"}
                    </p>
                    {mfaRegistrationTimedOut && (
                      <button className="modal-btn cancel" onClick={closeMfaWizard} type="button">
                        閉じて再試行
                      </button>
                    )}
                  </div>
                </div>

                {/* Step 3: QR Code & Secrets */}
                <div className="mfa-wizard-slide step-qr-slide">
                  <h3 className="modal-title" id="mfa-wizard-title-qr" tabIndex={-1}>登録情報・QRコード</h3>
                  <p className="modal-text qr-instruction-text">
                    認証アプリでQRコードを読み込んでください（手動登録は右のキーを使用）。
                  </p>
                  <div className="mfa-qr-layout-container">
                    <div className="mfa-qr-left-col">
                      <div className="qr-box">
                        <canvas
                          aria-label="二段階認証登録用QRコード。読み取れない場合は手動入力用キーを使用してください。"
                          role="img"
                          ref={qrCanvasRef}
                        />
                      </div>
                    </div>
                    <div className="mfa-qr-right-col">
                      <div className="mfa-secret-panel modal-secret-panel">
                        <div className="secret-row">
                          <span className="secret-label">手動入力用キー</span>
                          <code className="secret-code">{showMfaSecret ? savedSecrets?.totpSecret : maskedTotpSecret}</code>
                          <div className="secret-actions">
                            <button
                              aria-label={showMfaSecret ? "手動入力用キーを隠す" : "手動入力用キーを表示"}
                              className="icon-action"
                              onClick={() => setShowMfaSecret(!showMfaSecret)}
                              title={showMfaSecret ? "隠す" : "表示"}
                              type="button"
                            >
                              {showMfaSecret ? (
                                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide-icon">
                                  <path d="m15 18-.722-3.25"/>
                                  <path d="M2 8a10.645 10.645 0 0 0 20 0"/>
                                  <path d="m20 15-1.726-2.05"/>
                                  <path d="m4 15 1.726-2.05"/>
                                  <path d="m9 18 .722-3.25"/>
                                </svg>
                              ) : (
                                <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide-icon">
                                  <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/>
                                  <circle cx="12" cy="12" r="3"/>
                                </svg>
                              )}
                            </button>
                            <button aria-label="手動入力用キーをコピー" className="subtle-action" disabled={!savedSecrets?.totpSecret} onClick={() => savedSecrets?.totpSecret && void copyValue(savedSecrets.totpSecret, "手動入力用キーをコピーしました。")} type="button">
                              コピー
                            </button>
                          </div>
                        </div>

                        {savedSecrets?.temporaryCancelCode && (
                          <div className="secret-row">
                            <span className="secret-label">一時解除コード</span>
                            <code className="secret-code">{showCancelCode ? savedSecrets.temporaryCancelCode : maskedCancelCode}</code>
                            <div className="secret-actions">
                              <button
                                aria-label={showCancelCode ? "一時解除コードを隠す" : "一時解除コードを表示"}
                                className="icon-action"
                                onClick={() => setShowCancelCode(!showCancelCode)}
                                title={showCancelCode ? "隠す" : "表示"}
                                type="button"
                              >
                                {showCancelCode ? (
                                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide-icon">
                                    <path d="m15 18-.722-3.25"/>
                                    <path d="M2 8a10.645 10.645 0 0 0 20 0"/>
                                    <path d="m20 15-1.726-2.05"/>
                                    <path d="m4 15 1.726-2.05"/>
                                    <path d="m9 18 .722-3.25"/>
                                  </svg>
                                ) : (
                                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide-icon">
                                    <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/>
                                    <circle cx="12" cy="12" r="3"/>
                                  </svg>
                                )}
                              </button>
                              <button aria-label="一時解除コードをコピー" className="subtle-action" onClick={() => void copyValue(savedSecrets.temporaryCancelCode, "一時解除コードをコピーしました。")} type="button">
                                コピー
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="modal-actions qr-actions">
                    <p className="mfa-copy-status" role="status" aria-live="polite">{mfaCopyStatus}</p>
                    <button
                      className="modal-btn cancel"
                      onClick={closeMfaWizard}
                      type="button"
                    >
                      閉じる
                    </button>
                  </div>
                </div>

              </div>
            </div>
        </Modal>
      )}
    </div>

  );
});

function fmtDue(value: string | null) {
  return value ? dueFormatter.format(new Date(value)) : "期限なし";
}

const taskDateFormat = new Intl.DateTimeFormat("ja-JP", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
});

function TaskDue({ task, now }: { task: CleTask; now: number }) {
  const due = taskDeadline(task);
  if (due === null) return <span className="task-due">{task.dueAt ? "期限不明" : "期限なし"}</span>;
  // Submitted work needs no deadline warning.
  const timing = taskGroup(task, now) === "done" ? ""
    : due < now ? "期限超過" : dateKey(new Date(due)) === dateKey(new Date(now)) ? "今日" : "";
  return <time className={`task-due${timing ? " task-due-attention" : ""}`} dateTime={task.dueAt!}>
    {taskDateFormat.format(due)}
    {timing && <small>{timing}</small>}
  </time>;
}

function TaskStatus({ task }: { task: CleTask }) {
  return <span className="task-submission">
    {taskStatus(task)}
    {task.status === "採点済み" && task.score !== undefined &&
      <small>{task.possibleScore !== undefined ? `${task.score}/${task.possibleScore}` : `${task.score}点`}</small>}
  </span>;
}

const COURSE_CODE_PREFIX = /^[^:]+:\s*\d+\s*/;
const COURSE_NAME_SEPARATOR = /\s*\/\s*/;
const COURSE_NAME_ANNOTATION = /\s*【[^】]*】/g;
const COURSE_NAME_SLOT = /\s+[月火水木金土日]\d+\s*$/;
const CANCELLED_COURSE = /【取消】|取消/;
const CANCELLED_PREFIX = /^【取消】/;
const COURSE_NAME_SPACES = /[ 　]+/g;
const CLE_TIMETABLE_CODE = /^\d{4}-\d{2}-(\d{6})-/;
const COURSE_SLOT = /([月火水木金土日])\s*(\d+)/g;

function courseDisplayName(value: string) {
  const withoutCode = value.replace(COURSE_CODE_PREFIX, "");
  const japanese = withoutCode.split(COURSE_NAME_SEPARATOR)[0];
  return japanese
    .replace(COURSE_NAME_ANNOTATION, "")
    .replace(COURSE_NAME_SLOT, "")
    .trim() || value;
}

function normalizeCourseTitle(value: string) {
  return courseDisplayName(value)
    .replace(CANCELLED_PREFIX, "")
    .replace(COURSE_NAME_ANNOTATION, "")
    .replace(COURSE_NAME_SPACES, "")
    .toLowerCase();
}

function timetableCodeFromCleDisplay(value: string) {
  return value.match(CLE_TIMETABLE_CODE)?.[1] || "";
}

type CourseSummary = {
  code: string;
  koan: CourseRegistration;
  cleCourse?: CleCourse;
  tasks: CleTask[];
  messages: CleData["messages"];
  announcements: CleAnnouncement[];
  notices: Notice[];
  changes: ChangeItem[];
};

function addToBucket<K, V>(buckets: Map<K, V[]>, key: K, value: V) {
  const bucket = buckets.get(key);
  if (bucket) bucket.push(value);
  else buckets.set(key, [value]);
}

// Match both directions of the existing substring rule. A prefix hit finds
// titles contained in the text, and a trigram hit finds titles containing it.
function createCourseTitleMatcher<T>(items: T[], titleOf: (item: T) => string) {
  const titles = items.map((item) => normalizeCourseTitle(titleOf(item)));
  const prefixes = new Map<string, number[]>();
  const trigrams = new Map<string, number[]>();
  const shortTitles: number[] = [];
  const matches = new Map<string, T[]>();
  titles.forEach((title, index) => {
    if (!title) return;
    if (title.length < 3) {
      shortTitles.push(index);
      return;
    }
    addToBucket(prefixes, title.slice(0, 3), index);
    const grams = new Set<string>();
    for (let start = 0; start <= title.length - 3; start += 1) {
      grams.add(title.slice(start, start + 3));
    }
    for (const gram of grams) addToBucket(trigrams, gram, index);
  });

  return (value: string): T[] => {
    const cached = matches.get(value);
    if (cached) return cached;
    const text = normalizeCourseTitle(value);
    if (!text) return [];
    const candidates = new Set<number>(text.length < 3 ? items.keys() : shortTitles);
    if (text.length >= 3) {
      for (const index of trigrams.get(text.slice(0, 3)) ?? []) candidates.add(index);
      for (let start = 0; start <= text.length - 3; start += 1) {
        for (const index of prefixes.get(text.slice(start, start + 3)) ?? []) candidates.add(index);
      }
    }
    const result = [...candidates].filter((index) => {
      const title = titles[index];
      return title && (text.includes(title) || title.includes(text));
    }).sort((left, right) => left - right).map((index) => items[index]);
    matches.set(value, result);
    return result;
  };
}

function buildCourseSummaries(data: KoanData, cleData: CleData): CourseSummary[] {
  const cleByCode = new Map<string, CleCourse>();
  const cleCodeByCourseId = new Map<string, string>();
  const findCleCourses = createCourseTitleMatcher(cleData.courses, (course) => course.name);
  for (const course of cleData.courses) {
    const code = course.timetableCode || timetableCodeFromCleDisplay(course.displayId);
    if (!code) continue;
    cleByCode.set(code, course);
    cleCodeByCourseId.set(course.courseId, code);
  }

  const summaries: CourseSummary[] = [];
  const summariesByCode = new Map<string, CourseSummary[]>();
  const summariesByCleId = new Map<string, CourseSummary[]>();
  for (const koan of data.courses) {
    if (CANCELLED_COURSE.test(koan.title)) continue;
    const matched = cleByCode.get(koan.code);
    const cleCourse = matched?.available === true ? matched : findCleCourses(koan.title).find(
      (course) => matched
        ? course.available === true && course.courseId !== matched.courseId
        : course.available !== false,
    ) ?? matched;
    const summary: CourseSummary = {
      code: koan.code, koan, cleCourse,
      tasks: [], messages: [], announcements: [], notices: [], changes: [],
    };
    summaries.push(summary);
    addToBucket(summariesByCode, summary.code, summary);
    if (cleCourse) addToBucket(summariesByCleId, cleCourse.courseId, summary);
  }
  const findSummaries = createCourseTitleMatcher(summaries, (summary) => summary.koan.title);
  const assignCleItems = <T extends { courseId: string; courseName: string }>(
    items: T[],
    collection: (summary: CourseSummary) => T[],
  ) => {
    for (const item of items) {
      const byId = summariesByCleId.get(item.courseId);
      const code = cleCodeByCourseId.get(item.courseId) || timetableCodeFromCleDisplay(item.courseName);
      const byCodeOrTitle = code ? summariesByCode.get(code) : findSummaries(item.courseName);
      for (const summary of byId ?? []) collection(summary).push(item);
      for (const summary of byCodeOrTitle ?? []) {
        if (summary.cleCourse?.courseId !== item.courseId) collection(summary).push(item);
      }
    }
  };
  assignCleItems(cleData.tasks, (summary) => summary.tasks);
  assignCleItems(cleData.messages, (summary) => summary.messages);
  assignCleItems(cleData.announcements ?? [], (summary) => summary.announcements);
  for (const change of data.changes) {
    for (const summary of findSummaries(change.course)) summary.changes.push(change);
  }
  for (const notice of data.notices) {
    for (const summary of findSummaries(notice.title)) summary.notices.push(notice);
  }

  for (const summary of summaries) {
    summary.announcements.sort((left, right) => right.created.localeCompare(left.created));
    summary.notices = summary.notices.map((notice) => ({ notice, score: attentionScore(notice) }))
      .sort((left, right) => right.score - left.score).map(({ notice }) => notice);
  }
  return summaries;
}

const timetableDays = ["月", "火", "水", "木", "金", "土"] as const;
const timetablePeriods = ["1", "2", "3", "4", "5", "6"];

function courseSlots(course: CourseRegistration) {
  const slots = [...course.period.matchAll(COURSE_SLOT)]
    .map((match) => ({ day: match[1], period: match[2] }));
  if (slots.length) return slots;
  const period = periodNumber(course.period);
  return course.day && period ? [{ day: course.day, period }] : [];
}

function courseSlotLabel(course: CourseRegistration) {
  const slots = courseSlots(course);
  if (slots.length) return slots.map((slot) => `${slot.day}曜${slot.period}限`).join("・");
  return [course.day, course.period].filter(Boolean).join(" ");
}

function courseTeacherRoom(value: string) {
  const normalized = value.replace(/\s*\/\s*/g, " / ").replace(/\s+/g, " ").trim();
  if (!normalized) return { teacher: "未取得", room: "未取得" };
  const slashParts = normalized.split(" / ").map((part) => part.trim()).filter(Boolean);
  if (slashParts.length >= 2) {
    return { teacher: slashParts[0], room: slashParts.slice(1).join(" / ") };
  }
  const roomKeyword = /(法経|講義室|教室|研究室|演習室|セミナー室|レバレジーズ|オンライン|未定|豊中|吹田|箕面)/;
  const keywordIndex = normalized.search(roomKeyword);
  if (keywordIndex > 0) {
    return {
      teacher: normalized.slice(0, keywordIndex).trim(),
      room: normalized.slice(keywordIndex).trim(),
    };
  }
  return { teacher: normalized, room: "未取得" };
}

type EmptyStateIconName =
  | "calendar"
  | "book-open"
  | "check-circle"
  | "message-square"
  | "info"
  | "sparkles"
  | "mail-open"
  | "inbox"
  | "calendar-check"
  | "search"
  | "graduation-cap"
  | "spinner";

function EmptyStateIcon({ name }: { name: EmptyStateIconName }) {
  const attrs = {
    xmlns: "http://www.w3.org/2000/svg",
    width: "24",
    height: "24",
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "2",
    strokeLinecap: "round",
    strokeLinejoin: "round",
    className: `lucide-icon ${name === "spinner" ? "spinner" : ""}`,
  } as const;

  switch (name) {
    case "calendar":
      return (
        <svg {...attrs}>
          <path d="M8 2v4" />
          <path d="M16 2v4" />
          <rect width="18" height="18" x="3" y="4" rx="2" />
          <path d="M3 10h18" />
        </svg>
      );
    case "book-open":
      return (
        <svg {...attrs}>
          <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
          <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
        </svg>
      );
    case "check-circle":
      return (
        <svg {...attrs}>
          <circle cx="12" cy="12" r="10" />
          <path d="m9 12 2 2 4-4" />
        </svg>
      );
    case "message-square":
      return (
        <svg {...attrs}>
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
      );
    case "info":
      return (
        <svg {...attrs}>
          <circle cx="12" cy="12" r="10" />
          <path d="M12 16v-4" />
          <path d="M12 8h.01" />
        </svg>
      );
    case "sparkles":
      return (
        <svg {...attrs}>
          <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275Z" />
          <path d="m5 3 1 2.5L8.5 6 6 7 5 9.5 4 7 1.5 6 4 5Z" />
          <path d="m19 17 1 2.5 2.5.5-2.5 1-1 2.5-1-2.5-2.5-1 2.5-1Z" />
        </svg>
      );
    case "mail-open":
      return (
        <svg {...attrs}>
          <path d="M21.2 8.4c.5.38.8.97.8 1.6v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V10a2 2 0 0 1 .8-1.6l8-6a2 2 0 0 1 2.4 0l8 6Z" />
          <path d="m22 10-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 10" />
        </svg>
      );
    case "inbox":
      return (
        <svg {...attrs}>
          <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
          <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
        </svg>
      );
    case "calendar-check":
      return (
        <svg {...attrs}>
          <path d="M8 2v4" />
          <path d="M16 2v4" />
          <rect width="18" height="18" x="3" y="4" rx="2" />
          <path d="M3 10h18" />
          <path d="m9 16 2 2 4-4" />
        </svg>
      );
    case "search":
      return (
        <svg {...attrs}>
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </svg>
      );
    case "graduation-cap":
      return (
        <svg {...attrs}>
          <path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z" />
          <path d="M6 12v5c0 2 2 3 6 3s6-1 6-3v-5" />
          <path d="M21.5 12v6" />
        </svg>
      );
    case "spinner":
      return (
        <svg {...attrs}>
          <path d="M21 12a9 9 0 1 1-6.219-8.56" />
        </svg>
      );
    default:
      return null;
  }
}

function EmptyState({
  icon,
  title,
  description,
  variant = "normal",
  className = "",
  action,
  headingLevel = 3,
}: {
  icon: EmptyStateIconName;
  title: string;
  description?: string;
  variant?: "normal" | "subtle" | "rail" | "dashboard";
  className?: string;
  action?: ReactNode;
  headingLevel?: 2 | 3 | 4;
}) {
  const TitleTag = headingLevel === 2 ? "h2" : headingLevel === 4 ? "h4" : "h3";
  if (icon === "spinner") return (
    <div className={`loading-placeholder ${variant} ${className}`} role="status" aria-live="polite">
      <TitleTag className="empty-state-title">{title}</TitleTag>
      <p className="empty-state-desc">{description || "画面を切り替えても取得は続きます。"}</p>
      <div className="skeleton-list" aria-hidden="true">
        {[0, 1, 2].map((row) => <div className="skeleton-row" key={row}><i /><div><i /><i /></div></div>)}
      </div>
    </div>
  );
  return (
    <div className={`empty-state ${variant} ${className}`}>
      <div className="empty-state-icon" aria-hidden="true">
        <EmptyStateIcon name={icon} />
      </div>
      <div className="empty-state-content">
        <TitleTag className="empty-state-title">{title}</TitleTag>
        {description && <p className="empty-state-desc">{description}</p>}
        {action && <div className="empty-state-action">{action}</div>}
      </div>
    </div>
  );
}

function SourceStatus({
  source,
  status,
  updatedAt,
  loaded,
  loading,
  error,
  stale = false,
  onRetry,
}: {
  source: string;
  status: string;
  updatedAt: string | null;
  loaded: boolean;
  loading: boolean;
  error: boolean;
  stale?: boolean;
  onRetry?: () => void;
}) {
  const partial = isPartialStatus(status);
  const state = loading
    ? "loading"
    : error
      ? "error"
      : partial
        ? "partial"
        : !loaded
          ? "idle"
          : stale
            ? "stale"
            : "fresh";
  const message = loading
    ? status === CLE_WAITING_FOR_KOAN ? status
      : loaded ? "保存済みを表示中 · 最新情報を確認しています" : "初回のデータを取得しています"
    : error
      ? status || "取得に失敗しました"
      : partial
        ? status
        : !loaded
          ? "未取得"
          : stale
            ? `保存済み / 最終成功 ${fmtTime(updatedAt)}`
            : `最終成功 ${fmtTime(updatedAt)}`;
  return (
    <div className={`source-status source-status-${state}`}>
      <span className="source-status-name">{source}</span>
      <span className="source-status-message" role={error ? "alert" : "status"}>{message}</span>
      {(error || partial || !loaded) && onRetry && (
        <button type="button" onClick={onRetry} disabled={loading}>
          {error || partial ? "再試行" : "取得"}
        </button>
      )}
    </div>
  );
}

type SelectCourse = (code: string, trigger: HTMLButtonElement) => void;

const CoursesPage = memo(function CoursesPage({
  courses, state, onSelectCode, selectedCode, detail,
}: {
  courses: CourseSummary[];
  state: CollectionState;
  onSelectCode: SelectCourse;
  selectedCode?: string;
  detail: ReactNode;
}) {
  const { scheduled, irregular } = useMemo(() => {
    const scheduled: CourseSummary[] = [];
    const irregular: CourseSummary[] = [];
    for (const course of courses) {
      const onTimetable = !course.koan.isIntensive && courseSlots(course.koan).some(({ day, period }) =>
        timetableDays.some((weekday) => weekday === day) && timetablePeriods.includes(period));
      (onTimetable ? scheduled : irregular).push(course);
    }
    return { scheduled, irregular };
  }, [courses]);
  if (!courses.length) return <EmptyState
    icon={state.loading ? "spinner" : state.issue ? "info" : "calendar"}
    title={state.loading ? "授業情報を取得しています" : state.issue ? "授業情報を確認できていません" :
      state.loaded ? "授業情報がありません" : "授業情報はまだ取得していません"}
    description={state.issue ? "ヘッダーの同期の詳細を確認してください。" :
      !state.loaded && !state.loading ? "右上の更新ボタンから授業情報を取得できます。" : undefined}
    headingLevel={2}
  />;
  return (
    <div className={`weekly-layout${detail ? " has-course" : ""}`}>
      <div className="weekly-grid-pane" aria-label="週間時間割の表示領域" tabIndex={0}>
        <CourseTimetable courses={scheduled} onSelect={onSelectCode} selectedCode={selectedCode} />
      </div>
      <div className="weekly-side">
        {detail}
        {(!detail || irregular.length > 0) && (
          <section className="outside-courses" aria-label="時間割外の科目">
            <h2>{detail ? "時間割外" : "集中講義・曜日未定"}</h2>
            {!irregular.length && <EmptyState icon="book-open" title="時間割外の科目はありません" variant="subtle" />}
            {irregular.map((course) => (
              <button key={course.code} type="button" className="outside-course row-action"
                aria-pressed={selectedCode === course.code}
                onClick={(event) => onSelectCode(course.code, event.currentTarget)}>
                <span><strong>{course.koan.title}</strong><small>{courseSlotLabel(course.koan) || "曜日時限未定"}</small></span>
                <span aria-hidden="true">›</span>
              </button>
            ))}
          </section>
        )}
      </div>
    </div>
  );
});

const CourseTimetable = memo(function CourseTimetable({
  courses, onSelect, selectedCode,
}: {
  courses: CourseSummary[];
  onSelect: SelectCourse;
  selectedCode?: string;
}) {
  const slots = useMemo(() => {
    const result = new Map<string, CourseSummary[]>();
    for (const course of courses) {
      for (const { day, period } of courseSlots(course.koan)) {
        const key = day + period;
        const entries = result.get(key);
        if (!entries?.includes(course)) addToBucket(result, key, course);
      }
    }
    return result;
  }, [courses]);
  return (
    <div className="weekly-grid" role="table" aria-label="授業時間割">
      <div className="weekly-grid-heading" role="row">
        <div role="columnheader" aria-label="時限" />
        {timetableDays.map((day) => <div role="columnheader" key={day}>{day}</div>)}
      </div>
      {timetablePeriods.map((period) => (
        <div className="weekly-grid-period" role="row" key={period}>
          <div role="rowheader">{period}限</div>
          {timetableDays.map((day) => (
            <div className="weekly-grid-cell" role="cell" key={day}>
              {slots.get(day + period)?.map((course) => {
                const room = courseTeacherRoom(course.koan.teacherAndRoom).room;
                return <button key={course.code} type="button" className="weekly-course-button"
                  aria-label={`${course.koan.title}、${day}曜${period}限、教室${room}`}
                  aria-pressed={course.code === selectedCode} title={course.koan.title}
                  onClick={(event) => onSelect(course.code, event.currentTarget)}>
                  <strong>{courseDisplayName(course.koan.title)}</strong>
                  {room !== "未取得" && <small>{room}</small>}
                </button>;
              })}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
});

const courseTabs = [
  { id: "tasks", label: "課題" }, { id: "communications", label: "連絡" }, { id: "materials", label: "資料" },
] as const;

function PaneTabs<Id extends string>({ prefix, tabs, selected, onSelect, label }: {
  prefix: string;
  tabs: ReadonlyArray<{ id: Id; label: string; count?: number | string }>;
  selected: Id;
  onSelect: (id: Id) => void;
  label: string;
}) {
  return <div className="pane-tabs" role="tablist" aria-label={label}>
    {tabs.map((tab, index) => <button key={tab.id} id={`${prefix}-tab-${tab.id}`}
      role="tab" type="button" aria-selected={selected === tab.id} tabIndex={selected === tab.id ? 0 : -1}
      aria-label={tab.count === undefined ? undefined : `${tab.label} ${tab.count === "—" ? "件数未確認" : tab.count}`}
      aria-controls={`${prefix}-panel-${tab.id}`} onClick={() => onSelect(tab.id)}
      onKeyDown={(event) => {
        let next = index;
        if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
        else if (event.key === "ArrowLeft") next = (index + tabs.length - 1) % tabs.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = tabs.length - 1;
        else return;
        event.preventDefault();
        onSelect(tabs[next].id);
        document.getElementById(`${prefix}-tab-${tabs[next].id}`)?.focus();
      }}
    >{tab.label}{tab.count !== undefined && <small>{tab.count}</small>}</button>)}
  </div>;
}

const CourseDetail = memo(function CourseDetail({
  course, weekly, snapshotNotices, tasksState, communicationStates, onRetry, onClose, onOpenNotice, onOpenAnnouncement,
  onOpenMaterials, materials, materialsPanel, materialsBusy,
}: {
  course: CourseSummary;
  weekly: boolean;
  snapshotNotices: Notice[];
  tasksState: CollectionState;
  communicationStates: CollectionState[];
  onRetry: () => void;
  onClose: () => void;
  onOpenNotice: (notice: Notice) => void;
  onOpenAnnouncement: (ann: CleAnnouncement) => void;
  onOpenMaterials: () => void;
  materials: CleMaterialList | null;
  materialsPanel: ReactNode;
  materialsBusy: boolean;
}) {
  const now = useVisibleClock();
  const teacherRoom = useMemo(() => courseTeacherRoom(course.koan.teacherAndRoom), [course.koan.teacherAndRoom]);
  const items = useMemo(() => communicationItems(course.notices, course.announcements, course.messages),
    [course.notices, course.announcements, course.messages]);
  const [tab, setTab] = useState<typeof courseTabs[number]["id"]>(() => {
    if (course.tasks.length) return "tasks";
    if (items.length) return "communications";
    return materials?.materials.length ? "materials" : "tasks";
  });
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const currentChanges = useMemo(() => upcomingChanges(course.changes, now), [course.changes, now]);
  const otherChanges = course.changes.filter((change) => !currentChanges.includes(change));
  const orderedTasks = useMemo(() => selectTasks(course.tasks, { now }), [course.tasks, now]);
  const tasksKnown = collectionReady(tasksState) && Boolean(course.cleCourse);
  const communicationsKnown = communicationStates.every(collectionReady) && Boolean(course.cleCourse);
  const counts = {
    tasks: course.tasks.length || (tasksKnown ? 0 : "—"),
    communications: items.length || (communicationsKnown ? 0 : "—"),
    materials: materials && (materials.complete !== false || materials.materials.length) ? materials.materials.length : "—",
  };
  const links = (
    <div className="desktop-course-links">
      {course.cleCourse && <AuthenticatedLink href={cleCourseUrl(course.cleCourse.courseId)}>CLE ↗</AuthenticatedLink>}
      {course.koan.syllabusUrl && <AuthenticatedLink href={course.koan.syllabusUrl}>シラバス ↗</AuthenticatedLink>}
    </div>
  );
  return (
    <section className="desktop-course-detail" aria-labelledby="selected-course-title">
      <div className="desktop-course-header">
        {weekly && <div className="course-toolbar">
          <button type="button" className="course-back" aria-label="授業詳細を閉じる" title="授業詳細を閉じる" onClick={onClose}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M20 12H4m7-7-7 7 7 7" />
            </svg>
          </button>
          {links}
        </div>}
        <div className="pane-heading">
          <h2 id="selected-course-title" tabIndex={-1} ref={heading}>{courseDisplayName(course.koan.title)}</h2>
          {!weekly && <button type="button" className="desktop-outline-button" onClick={onClose}>閉じる</button>}
        </div>
        <div className="desktop-course-meta">
          <dl>
            <div><dt>教室</dt><dd>{teacherRoom.room}</dd></div>
            <div><dt>曜日・時限</dt><dd>{courseSlotLabel(course.koan) || "未定"}</dd></div>
            <div><dt>教員</dt><dd>{teacherRoom.teacher}</dd></div>
          </dl>
          {!weekly && links}
        </div>
        {!!currentChanges.length && <div className="course-current-changes" aria-label="直近の休講・変更">
          {currentChanges.map((change, i) => <p key={i}><strong>{change.type}</strong><span>{changeDescription(change)}</span></p>)}
        </div>}
        {!!otherChanges.length && <details className="course-change-history">
          <summary>その他の変更・履歴 {otherChanges.length}件</summary>
          {otherChanges.map((change, i) => <p key={i}><strong>{change.type}</strong> {changeDescription(change)}</p>)}
        </details>}
      </div>
      <PaneTabs prefix="course" label="授業情報" selected={tab}
        tabs={courseTabs.map((item) => ({ ...item, count: counts[item.id] }))}
        onSelect={(next) => {
          setTab(next);
          if (next === "materials" && next !== tab && !materialsBusy &&
            (!materialsPanel || (materials && !isMaterialCacheFresh(materials)))) onOpenMaterials();
        }} />
      {courseTabs.map((item) => <div key={item.id} role="tabpanel" id={`course-panel-${item.id}`}
        aria-labelledby={`course-tab-${item.id}`} className="course-scroll-panel" hidden={tab !== item.id} tabIndex={0}>
        {tab === item.id && (item.id === "tasks" ? <>
          <CollectionFeedback states={[tasksState]} onRetry={onRetry} hasContent={!!orderedTasks.length} />
          {orderedTasks.map((task) => <CleTaskRow task={task} now={now} key={`${task.courseId}:${task.id}`} />)}
          {!orderedTasks.length && (tasksKnown || collectionReady(tasksState)) &&
            <EmptyState icon={tasksKnown ? "check-circle" : "info"} variant="subtle" title={tasksKnown ? "課題はありません" : "CLEの対応する授業が未確認です"} />}
        </> : item.id === "communications" ? <>
          <CollectionFeedback states={communicationStates} onRetry={onRetry} hasContent={!!items.length} />
          <CommunicationList items={items} snapshotNotices={snapshotNotices}
            onOpenNotice={onOpenNotice} onOpenAnnouncement={onOpenAnnouncement} />
          {!items.length && communicationStates.every(collectionReady) &&
            <EmptyState icon={communicationsKnown ? "mail-open" : "info"} variant="subtle" title={communicationsKnown ? "連絡はありません" : "CLEの対応する授業が未確認です"} />}
        </> : course.cleCourse ? materialsPanel || <EmptyState icon="book-open" variant="subtle" className="materials-idle"
          title={materialsBusy ? "別の授業の資料を保存中です。" : "資料はまだ取得していません。"}
          action={<button type="button" disabled={materialsBusy} onClick={onOpenMaterials}>資料を取得</button>}
        /> : <EmptyState icon="info" title="CLEの対応する授業が未確認です" variant="subtle" />)}
      </div>)}
    </section>
  );
});

function changeDescription(change: ChangeItem) {
  const date = change.date === "今週" ? "今週（日付未確定）" : change.date || "日付未確認";
  return [date, change.period && `${change.period.replace(/限$/, "")}限`].filter(Boolean).join(" ");
}

function CourseMaterialsContent({ list, loading, error, downloadingId, batchProgress, onDownload, onDownloadAll, onRefresh }: {
  list: CleMaterialList | null;
  loading: boolean;
  error: string;
  downloadingId: string;
  batchProgress: string;
  onDownload: (material: CleMaterial) => void;
  onDownloadAll: () => void;
  onRefresh: () => void;
}) {
  const busy = !!(downloadingId || batchProgress);
  return <div className="course-materials">
    <div className="materials-toolbar">
      <small>{list ? `${list.materials.length}件 / 取得 ${fmtTime(list.updatedAt)}` : "この授業の資料だけを取得します"}</small>
      <button type="button" disabled={loading || busy} onClick={onRefresh}>再取得</button>
    </div>
    {loading && (list ? <p className="materials-refresh-status" role="status">保存済みの一覧を表示しながら更新しています…</p>
      : <EmptyState icon="spinner" title="CLEから資料を読み込んでいます…" variant="subtle" />)}
    {error && <p className="materials-error" role="alert">{error}</p>}
    {list?.materials.map((material) => <div className="material-row" key={material.id}>
      <div className="material-info"><strong>{material.title}</strong><span>{material.fileName}</span><small>{[material.folderPath.join(" / "), material.addedAt ? `追加 ${fmtTime(material.addedAt)}` : "", formatFileSize(material.size)].filter(Boolean).join(" / ")}</small></div>
      <button type="button" aria-label={materialDownloadLabel(material)} disabled={busy} onClick={() => onDownload(material)}>{downloadingId === material.id ? "取得中…" : "保存"}</button>
    </div>)}
    {!loading && !error && list && !list.materials.length && <EmptyState icon="book-open" title="ダウンロードできる資料はありません" variant="subtle" />}
    {!!list?.materials.length && <div className="materials-batch-actions"><button type="button" aria-label={`${list.materials.length}件の資料をすべてダウンロード`} disabled={loading || busy} onClick={onDownloadAll}>{batchProgress ? `一括取得中 ${batchProgress}` : "すべてダウンロード"}</button></div>}
  </div>;
}

type CollectionState = { name: string; loaded: boolean; loading: boolean; issue: string };

function collectionReady(state: CollectionState) {
  return state.loaded && !state.loading && !state.issue;
}

function CollectionFeedback({ states, onRetry, hasContent = false }: { states: CollectionState[]; onRetry: () => void; hasContent?: boolean }) {
  // The header owns refresh status when cached content is already visible.
  if (hasContent && states.every((state) => state.loaded)) return null;
  const pending = states.filter((state) => !collectionReady(state));
  if (!pending.length) return null;
  const busy = pending.some((state) => state.loading);
  const failed = pending.some((state) => state.issue && !state.loading);
  const names = pending.map(state => state.name).join("・");
  const title = names + (busy ? "を確認しています" : failed ? "を確認できていません" : "はまだ取得していません");
  if (busy && !hasContent) return <EmptyState icon="spinner" variant="subtle" title={title}
    description="完了すると、この場所に表示します。" />;
  return (
    <div className="collection-feedback" role="status">
      <EmptyState icon="info" variant="subtle" title={title}
        description={hasContent
          ? busy ? "取得済みの情報を表示しながら更新しています。" : "取得済みの情報を表示しています。最新の状態は確認できていません。"
          : "情報を取得して、最新の状態を確認してください。"}
        action={!busy && <button type="button" onClick={onRetry} aria-label={names + (failed ? "を再取得" : "を取得")}>
          {failed ? "再試行" : "取得する"}
        </button>} />
    </div>
  );
}

function useVisibleClock(seen?: FirstSeen) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timer: number | undefined;
    const tick = () => {
      const time = Date.now();
      setNow(time);
      timer = window.setTimeout(tick, 60_000 - time % 60_000);
    };
    const update = () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      tick();
    };
    update();
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [seen]);
  return now;
}

function japanTime(timestamp: number) {
  return new Date(timestamp + 9 * 60 * 60_000).toISOString();
}

// 大阪大学 2026年度学生便覧「授業時間帯」では3〜6限が通常より30分遅い。
const regularEnds = ["10:20", "12:00", "14:30", "16:10", "17:50", "19:30"];
const ends2026 = ["10:20", "12:00", "15:00", "16:40", "18:20", "20:00"];

function periodFinished(period: string, today: string, time: string) {
  const slot = period.normalize("NFKC").trim().match(/^(?:第)?([1-6])(?:時限|限)?$/);
  if (!slot) return false;
  const ends = today >= "2026-04-01" && today < "2027-04-01" ? ends2026 : regularEnds;
  return time >= ends[Number(slot[1]) - 1];
}

const Dashboard = memo(function Dashboard({
  cleData, data, tasksState, surveyState, scheduleState, futureScheduleState, communicationStates, courses,
  onRetry, onShowNotices, onShowTasks, onShowUndated, seen, onOpenNotice, onOpenAnnouncement, onSelectCourse,
  selectedCode, detail,
}: {
  cleData: CleData;
  data: KoanData;
  tasksState: CollectionState;
  surveyState: CollectionState;
  scheduleState: CollectionState;
  futureScheduleState: CollectionState;
  communicationStates: CollectionState[];
  courses: CourseSummary[];
  onRetry: () => void;
  onShowNotices: () => void;
  onShowTasks: () => void;
  onShowUndated: () => void;
  seen: FirstSeen;
  onOpenNotice: (notice: Notice) => void;
  onOpenAnnouncement: (ann: CleAnnouncement) => void;
  onSelectCourse: SelectCourse;
  selectedCode?: string;
  detail: ReactNode;
}) {
  const now = useVisibleClock(seen);
  const localTime = japanTime(now);
  const today = localTime.slice(0, 10);
  const time = localTime.slice(11, 16);
  const [choice, setChoice] = useState<{ today: string; date: string }>();
  const scheduleTimestamp = Date.parse(data.scheduleUpdatedAt || data.lightUpdatedAt || "");
  const portalDate = Number.isFinite(scheduleTimestamp) ? japanTime(scheduleTimestamp).slice(0, 10) : "";
  const nextClass = useMemo(() => {
    const dated = /^\d{4}-\d{2}-\d{2}$/;
    let next = "";
    const candidate = (date: string, period: string) =>
      dated.test(date) && date >= today && (!next || date < next) &&
      (date !== today || !periodFinished(period, today, time));
    for (const item of data.schedule) {
      const date = item.date || portalDate;
      if ((item.kind && item.kind !== "course") || !candidate(date, item.period)) continue;
      if (data.changes.some(change => change.type === "休講" && changeMatchesDate(change, date)
        && matchesScheduleChange(item, change))) continue;
      next = date;
    }
    for (const { type, date, period } of data.changes) {
      if (type === "補講" && candidate(date, period)) next = date;
    }
    return next;
  }, [today, time, portalDate, data.schedule, data.changes]);
  const selectedDate = choice?.today === today ? choice.date : nextClass || today;
  const selected = dateFromKey(selectedDate);
  const weekStart = addDays(selected, -((selected.getDay() + 6) % 7));
  const week = Array.from({ length: 7 }, (_, index) => addDays(weekStart, index));
  const outsideWeek = (key: string) => key < dateKey(weekStart) || key > dateKey(week[6]);
  const chooseToday = () => setChoice({ today, date: today });
  const jumpDate = outsideWeek(today) ? today : nextClass && outsideWeek(nextClass) ? nextClass : "";
  const schedule = data.schedule.filter((item) => (item.date || portalDate) === selectedDate);
  const onlyPortalSchedule = data.schedule.length > 0 && data.schedule.every((item) => !item.date);
  const month = selectedDate.slice(0, 7);
  const currentMonth = today.slice(0, 7);
  const beforeCurrentMonth = month < currentMonth;
  const dayState = month > currentMonth ? futureScheduleState : scheduleState;
  const dayKnown = dayState.loaded && !beforeCurrentMonth &&
    (!onlyPortalSchedule || selectedDate === portalDate);
  const changes = data.changes.filter((item) => changeMatchesDate(item, selectedDate));
  const tentativeChanges = selectedDate === today ? data.changes.filter((item) => item.date === "今週") : [];
  const [showCommunications, setShowCommunications] = useState(false);
  const communicationsTrigger = useRef<HTMLButtonElement>(null);
  const communicationsHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (showCommunications) communicationsHeading.current?.focus();
  }, [showCommunications]);
  const closeCommunications = () => {
    setShowCommunications(false);
    requestAnimationFrame(() => communicationsTrigger.current?.focus());
  };
  const { items, preview: communicationPreview } = useMemo(
    () => homeCommunicationFeed(data.notices, cleData.announcements || [], cleData.messages),
    [data.notices, cleData.announcements, cleData.messages],
  );
  const undated = useMemo(() => cleData.tasks.filter(task => taskGroup(task, now) === "undated"), [cleData.tasks, now]);
  const fresh = undated.filter(task => isNewUndated(task, seen, now)).length;
  const previewTasks = useMemo(() => selectTasks(cleData.tasks.filter((task) =>
    taskGroup(task, now) !== "done"), { now }).slice(0, 3), [cleData.tasks, now]);
  const surveys = useMemo(() => actionableSurveys(data.surveys, now), [data.surveys, now]);
  return (
    <>
      <aside className="home-schedule" aria-label="日別時間割">
        {jumpDate && <div className="schedule-week-label">
          <strong>{selected.getFullYear()}年{selected.getMonth() + 1}月</strong>
          <button className="text-action" type="button" onClick={jumpDate === today ? chooseToday : () => setChoice(undefined)}>
            {jumpDate === today ? "今日に戻る" : "次の授業日へ"}
          </button>
        </div>}
        <div className="home-week" role="group" aria-label="表示する日">
          {week.map((day) => {
            const key = dateKey(day);
            return <button key={key} type="button" aria-pressed={key === selectedDate}
              aria-label={fullDateFormat.format(day)} onClick={() => setChoice({ today, date: key })}>
              <span>{weekdays[day.getDay()]}</span><strong>{day.getDate()}</strong>
            </button>;
          })}
        </div>
        <div className="daily-schedule">
          {beforeCurrentMonth
            ? !schedule.length && <div role="status"><EmptyState icon="calendar" title="この日の時間割は保存されていません" variant="rail" /></div>
            : <CollectionFeedback states={[{ ...dayState, loaded: dayKnown }]} onRetry={onRetry} hasContent={!!schedule.length} />}
          <DailyClasses schedule={schedule} changes={changes} courses={courses}
            selectedCode={selectedCode} onSelectCourse={onSelectCourse} />
          {!schedule.length && !changes.length && collectionReady({ ...dayState, loaded: dayKnown }) &&
            <EmptyState icon="calendar" title="選択した日の授業はありません" variant="rail"
              description={nextClass ? undefined : "日付を選ぶと、その日の時間割を確認できます。"}
              action={nextClass && !outsideWeek(nextClass) && <button className="text-action" type="button"
                onClick={() => setChoice(undefined)}>次の授業日へ（{fullDateFormat.format(dateFromKey(nextClass))}）</button>} />}
          {!!tentativeChanges.length && <div className="daily-tentative">
            <h2>今週（日付未確定）</h2>
            {tentativeChanges.map((item, index) => <p key={index}><strong>{item.type}</strong> {item.course}</p>)}
          </div>}
        </div>
      </aside>
      <div className="home-content">
        {detail || (showCommunications ? <section className="home-communications-all" aria-labelledby="all-communications-title">
          <div className="pane-heading home-pane-heading">
            <h2 tabIndex={-1} id="all-communications-title" ref={communicationsHeading}>連絡一覧</h2>
            <div className="pane-actions">
              <button className="text-action" type="button" onClick={onShowNotices}>掲示タブ ›</button>
              <button className="desktop-outline-button" type="button" onClick={closeCommunications}>閉じる</button>
            </div>
          </div>
          <CollectionFeedback states={communicationStates} onRetry={onRetry} hasContent={!!items.length} />
          <CommunicationList items={items} snapshotNotices={data.notices}
            onOpenNotice={onOpenNotice} onOpenAnnouncement={onOpenAnnouncement} />
          {!items.length && communicationStates.every(collectionReady) && <EmptyState icon="mail-open" title="連絡はありません" variant="dashboard" />}
        </section> : <>
          <section className="next-actions" aria-labelledby="home-tasks-title">
            <div className="pane-heading home-pane-heading">
              <div><h2 id="home-tasks-title">課題</h2><span>全科目</span></div>
              <button className="text-action" type="button" onClick={onShowTasks}>課題一覧 ›</button>
            </div>
            <CollectionFeedback states={[tasksState]} onRetry={onRetry} hasContent={!!previewTasks.length} />
            {previewTasks.map((task) => <CleTaskRow task={task} now={now} showCourse key={`${task.courseId}:${task.id}`} />)}
            {undated.length > 0 && <button className="row-action undated-link" type="button" onClick={onShowUndated}>
              期限なし {undated.length}件{fresh > 0 && `（新着${fresh}）`} ›
            </button>}
            {!previewTasks.length && collectionReady(tasksState) && <EmptyState icon="check-circle" variant="dashboard"
              title={cleData.tasks.length ? "提出が必要な課題はありません" : "課題はありません"}
              description={cleData.tasks.length ? "提出済み・採点済みの課題は課題一覧で確認できます" : undefined} />}
          </section>
          <section aria-labelledby="home-communications-title">
            <div className="pane-heading home-pane-heading">
              <div><h2 id="home-communications-title">連絡</h2><span>全科目・大学</span></div>
              <button className="text-action" type="button" ref={communicationsTrigger}
                onClick={() => setShowCommunications(true)}>連絡一覧 ›</button>
            </div>
            <CollectionFeedback states={communicationStates} onRetry={onRetry} hasContent={!!items.length} />
            <CommunicationList items={communicationPreview} snapshotNotices={data.notices}
              onOpenNotice={onOpenNotice} onOpenAnnouncement={onOpenAnnouncement} />
            {!items.length && communicationStates.every(collectionReady) && <EmptyState icon="mail-open" title="連絡はありません" variant="dashboard" />}
          </section>
          {(surveys.length > 0 || !collectionReady(surveyState)) && <section aria-labelledby="home-surveys-title">
            <div className="pane-heading home-pane-heading"><h2 id="home-surveys-title">アンケート</h2></div>
            <CollectionFeedback states={[surveyState]} onRetry={onRetry} hasContent={!!surveys.length} />
            {surveys.map((survey, index) => <AuthenticatedLink className="desktop-list-row compact-task-row" href={SURVEYS_URL}
              key={`${survey.title}-${survey.courseName}-${index}`}>
              <span className="row-subject"><strong>{survey.title}</strong><small>{survey.courseName || "全学"}</small></span>
              <time dateTime={survey.endAt || undefined}>{fmtDue(survey.endAt)}</time>
              <DestinationIcon label="アンケート一覧" />
            </AuthenticatedLink>)}
          </section>}
        </>)}
      </div>
    </>
  );
});

const weekdays = ["日", "月", "火", "水", "木", "金", "土"];
const fullDateFormat = new Intl.DateTimeFormat("ja-JP", { month: "long", day: "numeric", weekday: "long" });
const compactDateFormat = new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric" });
const SURVEY_ACTION_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;

function actionableSurveys(surveys: KoanSurvey[], now: number) {
  return surveys
    .filter((survey) => {
      if (survey.completed || !survey.endAt) return false;
      if (survey.status && !/受付|回答|実施/.test(survey.status)) return false;
      const endAt = Date.parse(survey.endAt);
      return endAt >= now && endAt - now <= SURVEY_ACTION_WINDOW_MS;
    })
    .sort((left, right) => Date.parse(left.endAt!) - Date.parse(right.endAt!));
}

function DailyClasses({ schedule, changes, courses, selectedCode, onSelectCourse }: {
  schedule: ScheduleItem[];
  changes: ChangeItem[];
  courses: CourseSummary[];
  selectedCode?: string;
  onSelectCourse: SelectCourse;
}) {
  const findCourses = useMemo(() => createCourseTitleMatcher(courses, (course) => course.koan.title), [courses]);
  const ordered = [...schedule].sort((a, b) => Number(periodNumber(a.period) || 0) - Number(periodNumber(b.period) || 0));
  const entries = ordered.map((item) => ({
    title: item.title,
    period: item.period,
    room: item.room,
    changes: changes.filter((change) => matchesScheduleChange(item, change)).map((change) => change.type),
    tag: item.kind === "holiday" ? "休日" : "予定",
    course: !item.kind || item.kind === "course" ? findCourses(item.title)[0] : undefined,
  }));
  for (const change of changes.filter((item) => !schedule.some((entry) => matchesScheduleChange(entry, item)))) {
    entries.push({ title: change.course, period: change.period, room: "", changes: [change.type], tag: "",
      course: findCourses(change.course)[0] });
  }
  return entries.map(({ title, period, room, changes, tag, course }, index) => {
    const label = periodNumber(period);
    const content = <>
      <strong className="daily-period">{label ? `${label}限` : period || tag}</strong>
      <span className="row-subject"><strong>{title}</strong>
        {(room || changes.length > 0) && <small>{room}{changes.map((change, i) => <em key={i}>{change}</em>)}</small>}
      </span>
      {course && <span className="daily-chevron" aria-hidden="true">›</span>}
    </>;
    return course ? <button type="button" className="daily-row row-action" key={index}
      aria-pressed={selectedCode === course.code} onClick={(event) => onSelectCourse(course.code, event.currentTarget)}>{content}</button>
      : <div className="daily-row" key={index}>{content}</div>;
  });
}

function CleTaskRow({ task, now, showCourse = false }: { task: CleTask; now: number; showCourse?: boolean }) {
  return <AuthenticatedLink className="desktop-list-row compact-task-row" href={cleTaskUrl(task)}>
    <span className="row-subject"><strong>{task.title}</strong><small>
      {showCourse && <>{courseDisplayName(task.courseName)} <span aria-hidden="true"> · </span></>}
      <TaskStatus task={task} />
    </small></span>
    <TaskDue task={task} now={now} />
    <DestinationIcon label="CLEの科目別の成績・課題" />
  </AuthenticatedLink>;
}

function DestinationIcon({ label, external = true }: { label: string; external?: boolean }) {
  return <span className="destination-icon" title={label}>
    <span aria-hidden="true">{external ? "↗" : "›"}</span>
    <span className="sr-only"> · {label}</span>
  </span>;
}

function SearchField({ label, query, onChange }: {
  label: string;
  query: string;
  onChange: (value: string) => void;
}) {
  const search = useRef<HTMLInputElement>(null);
  const clear = () => {
    onChange("");
    search.current?.focus();
  };
  return <div className="desktop-search">
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5" />
    </svg>
    <input ref={search} aria-label={label} placeholder={label} value={query}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && query) {
          event.preventDefault();
          clear();
        }
      }} />
    {query && <button type="button" aria-label="検索語を消去" onClick={clear}>×</button>}
  </div>;
}

const taskOrders: ReadonlyArray<readonly [TaskOrder, string]> = [
  ["priority", "優先順"], ["earliest", "締切の早い順"], ["latest", "締切の遅い順"],
];
const taskLabels = {
  all: "すべて（未提出）", upcoming: "期限前", overdue: "期限切れ", undated: "期限なし", done: "提出済み・採点済み",
};
const defaultTaskOptions = { query: "", order: "priority" as TaskOrder, filter: "all" as TaskFilter };

function shortDeadline(time: number, now: number) {
  if (!Number.isFinite(time)) return "";
  const date = new Date(time);
  return dateKey(date) === dateKey(new Date(now)) ? "今日" : `${date.getMonth() + 1}/${date.getDate()}`;
}

function TasksPage({ tasks, state, onRetry, filters, seen, courses, onSelectCourse }: {
  tasks: CleTask[]; state: CollectionState; onRetry: () => void;
  filters: { current: typeof defaultTaskOptions };
  seen: FirstSeen; courses: CourseSummary[]; onSelectCourse: SelectCourse;
}) {
  const [options, setOptions] = useState(filters.current);
  const now = useVisibleClock(seen);
  const { query, order, filter } = options;
  const filtered = searchTerms(query).length > 0 || filter !== "all";
  const deferredQuery = useDeferredValue(query);
  const { summary, courses: items, course, selected, results, sections } = useMemo(() =>
    taskList(tasks, { query: deferredQuery, order, filter, now, seen }, courseDisplayName),
    [tasks, deferredQuery, order, filter, now, seen]);
  const courseId = course && typeof filter === "object" ? filter.courseId : undefined;
  const detail = courseId && (courses.find(item => item.cleCourse?.courseId === courseId)
    ?? courses.find(item => item.tasks.some(task => task.courseId === courseId)));
  const columns = course ? 3 : 4;
  const known = collectionReady(state) || tasks.length > 0;
  const noMatches = !results.length && filtered && (state.loaded || tasks.length > 0);
  const onOptionsChange = (next: typeof defaultTaskOptions) => {
    filters.current = next;
    setOptions(next);
  };
  const scroller = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [query, order, filter]);
  const reset = () => {
    onOptionsChange(defaultTaskOptions);
    if (scroller.current) scroller.current.scrollTop = 0;
    toolbar.current?.querySelector("input")?.focus();
  };
  return (
    <section className="all-tasks" aria-label="全科目の課題">
      <div className="desktop-toolbar" ref={toolbar}>
        <SearchField label="課題名・科目名で検索" query={query}
          onChange={(value) => onOptionsChange({ ...options, query: value })} />
        <div className="toolbar-actions">
          <label className="toolbar-select">並べ替え
            <select aria-label="並べ替え" value={order}
              onChange={(event) => onOptionsChange({ ...options, order: event.target.value as TaskOrder })}>
              {taskOrders.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          {(collectionReady(state) || results.length > 0) && <output aria-live="polite">{results.length} 件</output>}
          <button type="button" className="text-action" onClick={reset}>条件をリセット</button>
        </div>
      </div>
      <div className="group-panes">
        <div className="group-list task-sidebar">
          <section aria-labelledby="task-status-title">
            <h2 id="task-status-title">状況</h2>
            {(Object.keys(taskLabels) as (keyof typeof taskLabels)[]).map(key => {
              const count = key === "all" ? summary.count : summary.groups[key].length;
              const hint = key === "upcoming" ? shortDeadline(summary.next, now)
                : key === "overdue" ? shortDeadline(summary.recent, now)
                : key === "undated" && summary.fresh ? `● 新着${summary.fresh}` : "";
              return <button key={key} type="button" className="row-action task-option"
                aria-pressed={!course && selected === key} aria-controls="task-detail" data-empty={!count}
                onClick={() => onOptionsChange({ ...options, filter: key })}>
                <strong>{taskLabels[key]}</strong>
                <small className={key === "undated" ? "fresh" : ""}>{hint}</small>
                <b>{known ? count : "—"}</b>
              </button>;
            })}
          </section>
          <h2 id="task-course-title">授業</h2>
          <section className="task-courses" aria-labelledby="task-course-title">
            {items.map(item => <button key={item.courseId} type="button" className="row-action task-option"
              aria-pressed={courseId === item.courseId} aria-controls="task-detail" data-empty={!item.count}
              onClick={() => onOptionsChange({ ...options, filter: { courseId: item.courseId } })}>
              <span className="row-subject"><strong>{item.name}</strong>
                <small>{item.fresh > 0 && <em aria-label="新着あり">● </em>}
                  {shortDeadline(item.next, now) || (item.groups.overdue.length ? "超過" : "なし")}</small>
              </span>
              <b>{item.count}</b><span aria-hidden="true">›</span>
            </button>)}
          </section>
        </div>
        <div className="task-detail" id="task-detail">
          <div className="pane-heading grade-detail-heading">
            <div><h2>{course?.name ?? taskLabels[selected]}</h2><span>{!known ? "—件" : course ? `未提出 ${course.count}件${course.groups.done.length ? `・提出済み ${course.groups.done.length}件` : ""}` : `${results.length}件`}</span></div>
            {detail && <button type="button" className="text-action"
              onClick={event => onSelectCourse(detail.code, event.currentTarget)}>授業詳細を開く ›</button>}
          </div>
          <div className="task-table-scroll" ref={scroller} tabIndex={0} aria-label="課題一覧の表示領域">
            <table className="desktop-task-table">
              <caption className="sr-only">課題一覧</caption>
              <colgroup><col />{!course && <col className="task-course-col" />}<col className="task-due-col" />
                <col className="task-state-col" /></colgroup>
              <thead><tr><th scope="col">課題名</th>{!course && <th scope="col">科目</th>}<th scope="col">締切</th>
                <th scope="col">提出状況</th></tr></thead>
              {(!collectionReady(state) && !(state.loaded && results.length > 0)) && <tbody><tr><td colSpan={columns}>
                <CollectionFeedback states={[state]} onRetry={onRetry} hasContent={!!results.length} />
              </td></tr></tbody>}
              {sections.map(({ group, rows }) => <tbody key={group ?? "flat"}>
                {group && <tr><th scope="rowgroup" colSpan={columns}>{taskLabels[group]} {rows.length}</th></tr>}
                {rows.map((task) => {
                  const href = cleTaskUrl(task);
                  return <tr key={taskKey(task)} className={taskGroup(task, now) === "overdue" ? "overdue" : ""}>
                    <th scope="row"><AuthenticatedLink className="task-title-link" href={href}>
                      {isNewUndated(task, seen, now) && <span className="fresh" aria-label="新着">● </span>}{task.title}<DestinationIcon label="CLEの科目別の成績・課題" />
                    </AuthenticatedLink></th>
                    {!course && <td>{courseDisplayName(task.courseName)}</td>}
                    <td><TaskDue task={task} now={now} /></td>
                    <td><TaskStatus task={task} /></td>
                  </tr>;
                })}
              </tbody>)}
            </table>
            {!results.length && (noMatches || collectionReady(state)) && <EmptyState
              icon={noMatches ? "search" : "check-circle"} headingLevel={2}
              title={noMatches ? "条件に一致する課題はありません" : tasks.length ? "提出が必要な課題はありません" : "課題はありません"}
              description={noMatches && !collectionReady(state) ? "取得済みの課題を検索しました。" : undefined}
              action={noMatches && <button className="desktop-outline-button" type="button" onClick={reset}>条件をリセット</button>}
            />}
          </div>
        </div>
      </div>
    </section>
  );
}

function isImportantNotice(notice: Notice) {
  return isUniversityImportant(notice);
}


const gradeTabs = [
  { id: "categories", label: "科目区分" }, { id: "gpa", label: "学期 GPA" }, { id: "history", label: "履修成績" },
] as const;

const Grades = memo(function Grades({ data, loading, status }: { data: GradeData | null; loading: boolean; status: string }) {
  const [tab, setTab] = useState<typeof gradeTabs[number]["id"]>("categories");
  const [selectedGroup, setSelectedGroup] = useState("");
  const detailPane = useRef<HTMLDivElement>(null);
  const termGpas = data?.termGpas;
  const { gpaRows, gpaPoints, hasAmbiguousZero } = useMemo(() => {
    const rows = sortTermGpaRows(termGpas ?? []);
    return {
      gpaRows: rows,
      gpaPoints: buildGpaTrendPoints(termGpas ?? []),
      hasAmbiguousZero: rows.some(({ gpa }) => /^0+(?:\.0+)?$/.test(gpa.normalize("NFKC").trim())),
    };
  }, [termGpas]);
  const error = Boolean(status && !loading && !status.includes("更新しました") &&
    !status.includes("キャッシュ表示中") && !isPartialStatus(status));
  if (!data) return (
    <EmptyState
      icon={loading ? "spinner" : error ? "info" : "graduation-cap"}
      title={loading ? "成績を取得しています" : error ? "成績を読み込めませんでした" : "成績はまだ取得していません"}
      description={loading ? undefined : error ? "ヘッダーの同期の詳細を確認してください。" : "右上の更新ボタンからKOANの履修成績を読み込めます。"}
      headingLevel={2}
      variant="normal"
    />
  );

  const group = data.groups.find((item) => item.name === selectedGroup) || data.groups[0];
  return (
    <div className="desktop-grades">
      <section className="grade-metrics" aria-label="成績概要">
        <div><span>修得単位数</span><strong>{data.creditsTotal ?? "不明"}</strong></div>
        <div><span>通算 GPA</span><strong>{data.cumulativeGpa || "不明"}</strong></div>
        <div><span>修得科目</span><strong>{data.courses.length}</strong></div>
        <div><span>履修履歴</span><strong>{data.history.length}</strong></div>
      </section>
      <PaneTabs prefix="grades" tabs={gradeTabs} selected={tab} onSelect={setTab} label="成績の表示" />
      <div role="tabpanel" id="grades-panel-categories" aria-labelledby="grades-tab-categories"
        tabIndex={0} hidden={tab !== "categories"} className="grade-categories group-panes">
        <section className="grade-group-list group-list" aria-labelledby="grade-group-title">
          <h2 id="grade-group-title">科目小区分</h2>
          {!data.groups.length && <EmptyState icon="graduation-cap" title="表示できる科目区分はありません" variant="subtle" />}
          {data.groups.map((item) => (
            <button className="row-action grade-group-button" key={item.name}
              aria-pressed={item === group} aria-controls="grade-group-detail" type="button"
              onClick={() => {
                setSelectedGroup(item.name);
                if (detailPane.current) detailPane.current.scrollTop = 0;
              }}>
              <span className="row-subject"><strong>{item.name}</strong><small>{item.courses.length}科目</small></span>
              <span className="grade-group-credits"><b>{item.credits}</b> 単位</span>
              <span aria-hidden="true">›</span>
            </button>
          ))}
        </section>
        <div className="grade-group-detail" id="grade-group-detail" ref={detailPane}>
          {group && <>
            <div className="pane-heading grade-detail-heading">
              <h2>{group.name}</h2><span>修得 {group.courses.length}科目</span>
            </div>
            {group.courses.length ? <GradeTable courses={group.courses} /> : <EmptyState icon="graduation-cap" title="所属科目はありません" variant="subtle" />}
          </>}
        </div>
      </div>
      <div role="tabpanel" id="grades-panel-gpa" aria-labelledby="grades-tab-gpa" tabIndex={0}
        hidden={tab !== "gpa"} className="grades-secondary-panel">
        {gpaRows.length ? <div className="grade-gpa-grid">
              <div className="section grade-section compact-section">
                <div className="section-heading"><h2>学期 GPA</h2></div>
                <table className="record-table">
                  <caption className="sr-only">学期ごとの GPA</caption>
                  <thead><tr><th scope="col">年度</th><th scope="col">学期</th><th scope="col">GPA</th></tr></thead>
                  <tbody>
                    {gpaRows.map((item) => (
                      <tr key={item.key}>
                        <td>{item.year}</td><td>{item.term}</td><td>{item.gpa.trim() || "未取得"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <GpaTrend points={gpaPoints} hasAmbiguousZero={hasAmbiguousZero} />
        </div> : <EmptyState icon="graduation-cap" title="学期 GPA はありません" variant="subtle" />}
      </div>
      <div role="tabpanel" id="grades-panel-history" aria-labelledby="grades-tab-history" tabIndex={0}
        hidden={tab !== "history"} className="grades-secondary-panel">
            {!data.history.length ? <EmptyState icon="graduation-cap" title="履修成績はありません" variant="subtle" /> : <div className="table-scroll">
              <table className="record-table">
                <caption className="sr-only">履修成績</caption>
                <thead><tr><th scope="col">科目名</th><th scope="col">教員</th><th scope="col">年度</th><th scope="col">評語</th><th scope="col">合否</th></tr></thead>
                <tbody>
                  {data.history.map((item, index) => (
                    <tr key={`${item.code}-${index}`}>
                      <td>{item.course}</td><td>{item.teacher}</td><td>{item.year}</td><td>{item.grade}</td><td>{item.pass}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>}
      </div>
    </div>
  );
});

const GpaTrend = memo(function GpaTrend({ points, hasAmbiguousZero }: { points: GpaTrendPoint[]; hasAmbiguousZero: boolean }) {
  const hasPoints = points.some((point) => point.value !== null);

  const width = Math.max(540, points.length * 86 + 84);
  const height = 280;
  const margin = { top: 35, right: 42, bottom: 58, left: 42 };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  const x = (index: number) =>
    margin.left + (points.length === 1 ? plotWidth / 2 : (plotWidth * index) / (points.length - 1));
  const y = (value: number) => margin.top + plotHeight - (plotHeight * value) / 4;

  return <section className="gpa-trend" aria-labelledby="gpa-trend-title">
    <h2 id="gpa-trend-title">学期 GPA の推移</h2>
    {hasAmbiguousZero && <p className="gpa-trend-note">0.00 は未算出と区別できないため、表にのみ表示します。</p>}
    {hasPoints ? <div className="gpa-chart" tabIndex={0}>
      <svg aria-label="学期ごとの公式 GPA の推移。各学期の値は表でも確認できます。" role="img"
        viewBox={`0 0 ${width} ${height}`} style={{ minWidth: points.length > 5 ? width : 430 }}>
        {[0, 1, 2, 3, 4].map((tick) => (
          <g className="gpa-grid-line" key={tick}>
            <line x1={margin.left} x2={width - margin.right} y1={y(tick)} y2={y(tick)} />
            <text x={margin.left - 11} y={y(tick) + 4}>{tick.toFixed(1)}</text>
          </g>
        ))}
        {points.map((point, index) => {
          const previous = points[index - 1];
          return <g key={point.key} className="gpa-point">
            {point.value !== null && <>
              {previous && previous.value !== null && previous.semester + 1 === point.semester && <line className="gpa-term-line"
                x1={x(index - 1)} y1={y(previous.value)} x2={x(index)} y2={y(point.value)} />}
              <circle cx={x(index)} cy={y(point.value)} r="4"><title>{point.year} {point.term} {point.gpa}</title></circle>
              <text className="gpa-value" x={x(index)} y={y(point.value) - 12}>{point.gpa}</text>
            </>}
            <text className="gpa-label" x={x(index)} y={height - 30}>
              <tspan x={x(index)} dy="0">{point.year}</tspan>
              <tspan x={x(index)} dy="15">{point.term}</tspan>
            </text>
          </g>;
        })}
      </svg>
    </div> : <EmptyState icon="graduation-cap" title="推移を表示できる値はありません。" variant="subtle" />}
  </section>;
});

const GradeTable = memo(function GradeTable({ courses }: { courses: GradeData["courses"] }) {
  const categories = new Map<string, GradeData["courses"]>();
  for (const course of courses) {
    const category = course.majorCategory || "詳細区分未取得";
    const entries = categories.get(category) || [];
    entries.push(course);
    categories.set(category, entries);
  }
  return <table className="desktop-grade-table">
    <caption className="sr-only">科目小区分の成績一覧</caption>
    <colgroup><col /><col className="grade-term-col" /><col className="grade-units-col" /><col className="grade-grade-col" /></colgroup>
    <thead><tr><th scope="col">科目詳細区分・科目名</th><th scope="col">年度・学期</th>
      <th scope="col">修得単位</th><th scope="col">評語</th></tr></thead>
    {[...categories].map(([name, entries]) => (
      <tbody key={name}>
        <tr className="grade-subcategory">
          <th scope="rowgroup" colSpan={2}>{name} <small>{entries.length}科目</small></th>
          <td><small>小計</small> <b>{entries.reduce((sum, course) => sum + course.credits, 0)}</b></td><td />
        </tr>
        {entries.map((course, index) => (
          <tr key={`${course.course}-${course.year}-${index}`}>
            <th scope="row">{course.course}</th><td>{course.year} {course.term}</td>
            <td>{course.credits}</td><td>{course.grade || course.pass}</td>
          </tr>
        ))}
      </tbody>
    ))}
  </table>;
});

const dateKey = (date: Date) =>
  [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(date.getDate() + days);
  return next;
}

function dateFromKey(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function periodNumber(value: string) {
  return value.match(/\d+/)?.[0] || "";
}

function changeMatchesDate(change: ChangeItem, date: string) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(change.date)) {
    return change.date === date;
  }
  const match = change.date.match(/(\d{1,2})[\/月](\d{1,2})/);
  if (!match) return false;
  const [, month, day] = date.split("-");
  return Number(month) === Number(match[1]) && Number(day) === Number(match[2]);
}

function matchesScheduleChange(schedule: ScheduleItem, change: ChangeItem) {
  const sameDate = !schedule.date || changeMatchesDate(change, schedule.date);
  const period = periodNumber(schedule.period);
  const samePeriod = period && periodNumber(change.period) === period;
  const sameCourse = change.course && (change.course.includes(schedule.title) || schedule.title.includes(change.course));
  return sameDate && samePeriod && sameCourse;
}

const CommunicationList = memo(function CommunicationList({ items, snapshotNotices, onOpenNotice, onOpenAnnouncement }: {
  items: CommunicationItem[];
  snapshotNotices: Notice[];
  onOpenNotice: (notice: Notice) => void;
  onOpenAnnouncement: (ann: CleAnnouncement) => void;
}) {
  const noticeUrls = useMemo(() => getKnownNoticeUrls(
    items.flatMap((item) => item.kind === "notice" ? [item.notice] : []),
    snapshotNotices,
  ), [items, snapshotNotices]);
  return <div className="desktop-communications">{items.map((item) => {
    if (item.kind === "notice") {
      const notice = item.notice;
      const important = isImportantNotice(notice);
      const url = noticeUrls.get(noticeKey(notice));
      return <NoticeButton key={item.key} notice={notice} snapshotNotices={snapshotNotices} onOpen={onOpenNotice}
        className="desktop-list-row communication-item row-action">
        <span className="row-subject"><strong>{notice.title}</strong>
          <small>{important && <em title="大学の重要指定">重要</em>}{notice.department || notice.author || notice.genre}
            {notice.unread && <span className="notice-flag">未読</span>}
          </small>
        </span>
        <span className="communication-date">{item.timestamp > 0 && compactDateFormat.format(item.timestamp)}</span>
        <NoticeDestination url={url} />
      </NoticeButton>;
    }
    if (item.kind === "announcement") {
      const ann = item.announcement;
      return <button className="desktop-list-row communication-item row-action" key={item.key} type="button" onClick={() => onOpenAnnouncement(ann)}>
        <span className="row-subject"><strong>{ann.title}</strong><small>{courseDisplayName(ann.courseName)}</small></span>
        <time className="communication-date" dateTime={ann.created}>{activityDateLabel(ann.created)}</time>
        <DestinationIcon label="保存済みの本文を読む" external={false} />
      </button>;
    }
    const message = item.message;
    return <AuthenticatedLink className="desktop-list-row communication-item" key={item.key} href={cleMessageUrl(message.courseId)}>
      <span className="row-subject"><strong>{courseDisplayName(message.courseName)}</strong>
        <small><em>未読メッセージ {message.unreadCount}件</em></small></span>
      <span />
      <DestinationIcon label="CLEメッセージ" />
    </AuthenticatedLink>;
  })}</div>;
});

function NoticeDestination({ url }: { url?: string }) {
  return <><DestinationIcon label={url ? "KOANの個別掲示" : "KOANで掲示を検索"} /><NewTabNotice /></>;
}

function NoticeButton({ notice, snapshotNotices, onOpen, onAvailabilityChange, className, children }: {
  notice: Notice;
  snapshotNotices: Notice[];
  onOpen: (notice: Notice) => void;
  className: string;
  children: ReactNode;
  onAvailabilityChange?: () => void;
}) {
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  const pending = useRef(false);
  const open = async () => {
    if (pending.current) return;
    setError("");
    const known = getKnownNoticeUrl(notice, snapshotNotices);
    const direct = known && known !== BOARD_URL ? known : null;
    // Keep browser activation for the popup while the requested notice is looked up.
    const tab = window.open(direct || "about:blank", "_blank");
    if (!tab) {
      setError("新しいタブを開けませんでした。ブラウザのポップアップ設定を確認してください。");
      return;
    }
    tab.opener = null;
    if (direct) {
      onOpen(notice);
      return;
    }

    pending.current = true;
    setOpening(true);
    try {
      tab.document.title = "掲示を開いています";
      tab.document.body.textContent = "掲示のリンクを確認しています…";
      await ensureKoanLogin();
      if (tab.closed) return;
      const resolving = resolveNoticeUrl(notice, snapshotNotices);
      onAvailabilityChange?.();
      const resolved = await resolving;
      if (tab.closed) return;
      tab.location.replace(resolved || BOARD_URL);
      if (resolved && resolved !== BOARD_URL) onOpen(notice);
    } catch {
      if (!tab.closed) {
        tab.location.replace(BOARD_URL);
        setError("個別掲示を確認できなかったため、掲示一覧を開きました。");
      }
    } finally {
      pending.current = false;
      setOpening(false);
      onAvailabilityChange?.();
    }
  };
  return <>
    <button className={className} type="button" aria-disabled={opening || undefined} onClick={open}>{children}</button>
    {opening && <span className="sr-only" role="status">掲示のリンクを確認しています</span>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </>;
}

type ReferenceFilters = { query: string; genre: string; scope: string };

type ReferenceNotice = {
  notice: Notice;
  key: string;
  score: number;
  important: boolean;
  benefit: ReturnType<typeof noticeBenefit>;
};

const ReferenceDesk = memo(function ReferenceDesk({
  allNotices,
  filters,
  loading,
  error,
  partial,
  loaded,
  onOpen,
  onAvailabilityChange,
}: {
  allNotices: Notice[];
  filters: { current: ReferenceFilters };
  loading: boolean;
  error: string;
  partial: boolean;
  loaded: boolean;
  onOpen: (notice: Notice) => void;
  onAvailabilityChange: () => void;
}) {
  const [query, setQuery] = useState(filters.current.query);
  const [genre, setGenre] = useState(filters.current.genre);
  const [scope, setScope] = useState(filters.current.scope);
  const deferredQuery = useDeferredValue(query);
  const onQueryChange = (value: string) => { filters.current.query = value; setQuery(value); };
  const onGenreChange = (value: string) => { filters.current.genre = value; setGenre(value); };
  const onScopeChange = (value: string) => { filters.current.scope = value; setScope(value); };
  const rankedNotices = useMemo(() => allNotices.map((notice) => ({
    notice,
    key: noticeKey(notice),
    score: attentionScore(notice),
    important: isImportantNotice(notice),
    benefit: noticeBenefit(notice),
    search: searchTerms([notice.title, notice.department, notice.author].join(" ")).join(" "),
  })).sort((a, b) => Number(b.important) - Number(a.important) || b.score - a.score), [allNotices]);
  const notices = useMemo(() => {
    const terms = searchTerms(deferredQuery);
    return rankedNotices.filter(({ notice, score, important, benefit, search }) => {
      if (genre && notice.genre !== genre) return false;
      if (scope === "unread" && !notice.unread) return false;
      if (scope === "important" && !important) return false;
      if (scope === "attention" && score < 120) return false;
      if (scope === "benefits" && !benefit) return false;
      return terms.every((term) => search.includes(term));
    });
  }, [rankedNotices, deferredQuery, genre, scope]);
  const filterMenu = useRef<HTMLDetailsElement>(null);
  const scrollPane = useRef<HTMLElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const filterCount = Number(scope !== "all") + Number(Boolean(genre));
  useEffect(() => {
    if (scrollPane.current) scrollPane.current.scrollTop = 0;
  }, [scope, genre, query]);
  const clearFilters = () => {
    onGenreChange("");
    onScopeChange("all");
  };
  const reset = () => {
    clearFilters();
    onQueryChange("");
    toolbar.current?.querySelector("input")?.focus();
  };
  return (
    <div className="reference-page">
      <div className="desktop-toolbar" ref={toolbar}>
        <SearchField label="掲示を検索" query={query} onChange={onQueryChange} />
        <div className="toolbar-actions">
          <details className="notice-filter" ref={filterMenu}
            onBlur={(event) => {
              if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
            }}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !event.currentTarget.open) return;
              event.preventDefault();
              event.currentTarget.open = false;
              event.currentTarget.querySelector("summary")?.focus();
            }}>
            <summary className={filterCount ? "has-filter" : undefined}>
              絞り込み{filterCount > 0 && <span> {filterCount}件適用中</span>}
            </summary>
            <div className="notice-filter-panel">
              <label className="toolbar-select">状態
                <select aria-label="状態" value={scope} onChange={(event) => onScopeChange(event.target.value)}>
                  <option value="all">すべて</option>
                  <option value="important">重要</option>
                  <option value="attention">要確認</option>
                  <option value="unread">未読</option>
                  <option value="benefits">特典・謝礼</option>
                </select>
              </label>
              <label className="toolbar-select">ジャンル
                <select aria-label="ジャンル" value={genre} onChange={(event) => onGenreChange(event.target.value)}>
                  <option value="">全ジャンル</option>
                  {GENRES.map((item) => <option key={item}>{item}</option>)}
                </select>
              </label>
              <button className="desktop-outline-button" type="button" onClick={() => {
                if (filterMenu.current) {
                  filterMenu.current.open = false;
                  filterMenu.current.querySelector("summary")?.focus();
                }
              }}>閉じる</button>
            </div>
          </details>
          {filterCount > 0 && <button className="text-action" type="button" onClick={() => {
            clearFilters();
            filterMenu.current?.querySelector("summary")?.focus();
          }}>絞り込みを解除</button>}
        </div>
      </div>

      <section className="notice-list-section" aria-label="掲示一覧" ref={scrollPane}>
        <NoticeList
          allNotices={allNotices}
          error={error}
          partial={partial}
          filtered={filterCount > 0 || searchTerms(query).length > 0}
          onReset={reset}
          loaded={loaded}
          loading={loading}
          showReasons={scope === "attention"}
          showBenefits={scope === "benefits"}
          notices={notices}
          onOpen={onOpen}
          onAvailabilityChange={onAvailabilityChange}
        />
      </section>
    </div>
  );
});

function NoticeList({
  showBenefits,
  showReasons,
  allNotices,
  error,
  partial,
  filtered,
  onReset,
  loaded,
  loading,
  notices,
  onOpen,
  onAvailabilityChange,
}: {
  showReasons: boolean;
  showBenefits: boolean;
  allNotices: Notice[];
  error: string;
  partial: boolean;
  filtered: boolean;
  onReset: () => void;
  loaded: boolean;
  loading: boolean;
  notices: ReferenceNotice[];
  onOpen: (notice: Notice) => void;
  onAvailabilityChange: () => void;
}) {
  const urls = useMemo(() => getKnownNoticeUrls(notices.map(({ notice }) => notice), allNotices), [notices, allNotices]);

  const noMatches = !notices.length && filtered && (loaded || allNotices.length > 0);
  const state = loading && !notices.length
    ? (
      <EmptyState
        icon="spinner"
        title="掲示を取得しています"
        description="画面を切り替えても取得は続きます。"
        headingLevel={2}
        variant="normal"
      />
    )
      : error && !notices.length
      ? (
        <EmptyState
          icon="info"
          title="掲示を読み込めませんでした"
          description="ヘッダーの同期の詳細を確認してください。"
          headingLevel={2}
          variant="normal"
        />
      )
      : partial && !notices.length
        ? (
          <EmptyState
            icon="info"
            title="掲示を一部取得できませんでした"
            description="ヘッダーの同期の詳細を確認してください。"
            headingLevel={2}
            variant="normal"
          />
        )
      : !loaded && !allNotices.length
        ? (
          <EmptyState
            icon="inbox"
            title="まだ取得していません"
            description="右上の更新ボタンからKOANの掲示を読み込めます。"
            headingLevel={2}
            variant="normal"
          />
        )
        : !notices.length && !noMatches
          ? (
            <EmptyState
              icon="inbox"
              title="掲示はありません"
              headingLevel={2}
              variant="normal"
            />
          )
          : null;
  if (noMatches) return <>
    {(loading || error || partial) && <p className="pane-message" role="status">
      {loading ? "掲示を取得しています" : error ? "掲示を読み込めませんでした" : "掲示を一部取得できませんでした"}
    </p>}
    <EmptyState icon="search" title="条件に一致する掲示はありません"
      description={loading || error || partial
        ? "取得済みの掲示を検索しました。"
        : "検索キーワードや絞り込み条件を変更してください。"}
      headingLevel={2} action={<button className="desktop-outline-button" type="button" onClick={onReset}>
        条件をリセット
      </button>} />
  </>;
  if (state) return state;
  return (
    <div className="desktop-notice-list">
      <div className="desktop-notice-columns" aria-hidden="true">
        <span>件名・発信元</span><span>ジャンル</span><span>掲載期間</span>
      </div>
      {notices.map(({ notice, key, score, important, benefit }) => {
        const url = urls.get(key);
        return <NoticeButton key={key} notice={notice} snapshotNotices={allNotices} onOpen={onOpen}
          className="desktop-notice-row row-action" onAvailabilityChange={onAvailabilityChange}>
          <span className="row-subject">
            <strong>{important && <em title="大学の重要指定">重要</em>}{notice.title}</strong>
            <small>{[notice.department, notice.author].filter(Boolean).join(" / ") || "発信元未取得"}
              {notice.unread && <span className="notice-flag">未読</span>}
              {notice.isNew && <span className="notice-flag">新着</span>}
            </small>
            {showReasons && score >= 120 && <p className="notice-candidate-reason">候補の理由：{noticeAttentionReason(notice)}</p>}
            {showBenefits && benefit && <span className="notice-benefit-reason">{benefit.label}</span>}
          </span>
          <span className="notice-genre">{notice.genre}</span>
          <span className="notice-period">{notice.period || "期間未取得"} <NoticeDestination url={url} /></span>
        </NoticeButton>;
      })}
    </div>
  );
}

export default App;
