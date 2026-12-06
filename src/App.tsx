import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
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
  getKnownNoticeUrl,
  getLightRetryAt,
  getGradesRetryAt,
  isKoanCacheFresh,
  mergeNotices,
  noticeKey,
  refreshGrades,
  refreshLight,
  refreshSnapshot,
  resolveNoticeUrl,
} from "./koan";
import {
  CLE_MESSAGES_URL,
  EMPTY_CLE_DATA,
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
import { buildGpaTrendPoints } from "./grades";
import ThemeToggleControl, { loadTheme, saveTheme } from "./ThemeToggle";
import { useEscapeKey } from "./useEscapeKey";
import { activityDateLabel, isRecentActivity } from "./activity";
import { groupDeadlineActions, isUniversityImportant, noticeAttentionReason, upcomingChanges } from "./dashboard";
import { needsMessageRecoveryUpgrade } from "./cle";
import { cleCacheIssue, cleCollectionIssue } from "./cle-status";
import { noticeBenefit } from "./notice-benefits";
import { communicationItems, homeCommunicationGroups, type CommunicationItem } from "./communications";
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
const monthFormatter = new Intl.DateTimeFormat("ja-JP", { month: "long", year: "numeric" });
const selectedDateFormatter = new Intl.DateTimeFormat("ja-JP", {
  month: "numeric", day: "numeric", weekday: "short",
});
const weekdayFormatter = new Intl.DateTimeFormat("ja-JP", { weekday: "narrow" });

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

type AppView = "dashboard" | "courses" | "reference" | "grades" | "settings";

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

function App({ initialView = "dashboard" }: { initialView?: AppView }) {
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
  const [data, setData] = useState(() => validateKoanCache(loadCache(initialCache(KOAN_CACHE_KEY))) ?? EMPTY);
  const dataRef = useRef(data);
  dataRef.current = data;
  const [loading, setLoading] = useState(false);
  const [cleData, setCleData] = useState(() => validateCleCache(loadCleCache(initialCache(CLE_CACHE_KEY))) ?? EMPTY_CLE_DATA);
  const cleDataRef = useRef(cleData);
  cleDataRef.current = cleData;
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
  const showNotices = useCallback(() => setView("reference"), []);
  const selectCourse = useCallback((code: string) => {
    setSelectedCourseCode(code);
    setView("courses");
  }, []);
  const closeAnnouncement = useCallback(() => setSelectedAnnouncement(null), []);
  const [gradesData, setGradesData] = useState(() => validateGradesCache(loadGradesCache(initialCache(GRADES_CACHE_KEY))));
  const gradesDataRef = useRef(gradesData);
  gradesDataRef.current = gradesData;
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
  const autoSyncEnabled = useRef(false);
  autoSyncEnabled.current = Boolean(authSettings?.configured && authSettings.enabled);
  const [freshnessClock, setFreshnessClock] = useState(Date.now);
  const refreshSnapshotAvailability = useCallback(() => setFreshnessClock(Date.now()), []);
  const [selectedAnnouncement, setSelectedAnnouncement] = useState<CleAnnouncement | null>(null);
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

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => pageTitleRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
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
      const { rebaseNotices, ...result } = await refreshLight(data, {
        refreshRecent,
        portalHtml: auth?.portalHtml,
        portalUrl: auth?.portalUrl,
        onProgress: (value) => {
          if (value) setStatus(value);
        },
      });
      const { next, writeFailure } = await commitKoanCache((current) => ({
        ...current,
        ...result,
        ...(current.notices === data.notices ? {} : rebaseNotices(current.notices)),
      }));
      setStatus(
        [
          next.warnings?.length
            ? `一部を以前のデータで表示しています: ${next.warnings.join(" / ")}`
            : "",
          writeFailure,
        ].filter(Boolean).join(" / ") || "更新しました",
      );
      return next;
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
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
        if (!/\((?:401|403)\)|ログイン|認証|セッション/i.test(message)) throw error;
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

      const cachedKoan = dataRef.current;
      const koanAuth = !sources.koan ? undefined
        : loginStatus?.koanLoggedIn ? Promise.resolve(loginStatus) : ensureKoanLogin();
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
      const { warnings, ...snapshot } = await refreshSnapshot(dataRef.current, setProgress);
      const { writeFailure } = await commitKoanCache((current) => ({
        ...current,
        ...snapshot,
        notices: mergeNotices([...snapshot.notices, ...current.notices]),
      }));
      setSnapshotStatus(
        [
          snapshot.snapshotComplete === false
            ? `一部未取得です: ${warnings.join(" / ") || "次回の同期で続きを取得します"}`
            : "",
          writeFailure,
        ].filter(Boolean).join(" / ") || "更新しました",
      );
      return snapshot.snapshotComplete !== false;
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
    if (target === "grades") return !isSyncFresh(gradesDataRef.current?.updatedAt, manual ? MANUAL_REFRESH_TTL_MS : GRADES_REFRESH_TTL_MS);
    return dataRef.current.snapshotVersion !== NOTICE_SNAPSHOT_VERSION ||
      dataRef.current.snapshotComplete === false || !isSyncFresh(dataRef.current.snapshotUpdatedAt, SNAPSHOT_TTL_MS);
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

  useAutoSync(async () => {
    if (showManualLoginModal || authCheckLock.current) return;
    const preferred: SyncTarget = view === "grades" ? "grades" : view === "reference" ? "reference" : "dashboard";
    const targets = [...new Set<SyncTarget>([...requestedSyncs.current, preferred, "dashboard", "grades", "reference"])];
    for (const target of targets) {
      if (document.visibilityState === "hidden" || navigator.onLine === false) break;
      const manual = requestedSyncs.current.has(target);
      if (!manual && (!autoSyncEnabled.current || !syncIsDue(target, false))) continue;
      await requestSync(target, manual, false, true);
    }
  }, `${view}:${Boolean(authSettings?.configured && authSettings.enabled)}`);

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
  const viewTitle = {
    dashboard: "ホーム",
    courses: "授業",
    reference: "掲示",
    grades: "成績",
    settings: "設定",
  }[view];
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
  const snapshotPartial = !snapshotError && !snapshotLoading && isPartialStatus(snapshotStatus);
  const courseStatus = showUpdateError || showUpdatePartial
    ? mergeStatuses(status, cleStatus)
    : "";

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
            ? snapshotStatus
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
  const currentSyncTarget: SyncTarget = view === "reference" ? "reference" : view === "grades" ? "grades" : "dashboard";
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

  return (
    <div className="app-shell">
      <a
        className="skip-link"
        href="#main-content"
        onClick={() => document.getElementById("main-content")?.focus()}
      >
        本文へ移動
      </a>
      <Sidebar
        onViewChange={setView}
        view={view}
      />

      <header className={`app-topbar${activeSync ? " is-syncing" : ""}`}>
        {activeSync && <span className="sync-sweep-track" aria-hidden="true" />}
        <h1 ref={pageTitleRef} tabIndex={-1}>{viewTitle}</h1>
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
                <SourceStatus source="掲示" loaded={Boolean(data.snapshotUpdatedAt)} loading={snapshotLoading} error={snapshotError} status={snapshotStatus} updatedAt={data.snapshotUpdatedAt} stale={snapshotExpired} onRetry={() => void requestSync("reference", true)} />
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
            cleLoading={cleLoading}
            koanIssue={hasKoanError || hasKoanPartial ? status : ""}
            cleIssue={hasCleError || hasClePartial ? cleStatus : ""}
            onRetry={update}
            onShowNotices={showNotices}
            data={data}
            loading={loading || authChecking}
            onOpenNotice={markNoticeRead}
            onSelectCourse={selectCourse}
            onOpenAnnouncement={setSelectedAnnouncement}
          />
        ) : view === "reference" ? (
          <ReferenceDesk
            filters={referenceFilters}
            allNotices={data.notices}
            loading={snapshotLoading}
            error={snapshotError ? snapshotStatus : ""}
            partial={snapshotPartial ? snapshotStatus : ""}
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
            onAuthSettingsChange={setAuthSettings}
          />
        ) : null}
        <CoursesPage
          active={view === "courses"}
          cleData={cleData}
          data={data}
          loading={loading || cleLoading || authChecking}
          status={courseStatus}
          error={showUpdateError}
          loaded={koanLoaded || cleLoaded}
          onOpenNotice={markNoticeRead}
          selectedCode={selectedCourseCode}
          onSelectCode={setSelectedCourseCode}
          onOpenAnnouncement={setSelectedAnnouncement}
        />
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

const Sidebar = memo(function Sidebar({
  onViewChange,
  view,
}: {
  onViewChange: (view: AppView) => void;
  view: AppView;
}) {
  const items = [
    ["dashboard", "ホーム"],
    ["courses", "授業"],
    ["reference", "掲示"],
    ["grades", "成績"],
    ["settings", "設定"],
  ] as const;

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
    <aside className="app-sidebar">
      <div className="sidebar-brand">
        <span>KOAN</span>
        <b>Plus</b>
      </div>
      <nav className="side-nav" aria-label="画面切替">
        {items.map(([key, label]) => (
          <button
            aria-current={view === key ? "page" : undefined}
            className={view === key ? "active" : ""}
            key={key}
            onClick={() => onViewChange(key)}
            type="button"
          >
            {label}
          </button>
        ))}
      </nav>
      <div className="sidebar-footer">
        <small>外部リンク</small>
        <AuthenticatedLink href={PORTAL_URL} target="_blank">KOAN</AuthenticatedLink>
        <AuthenticatedLink href={CLE_MESSAGES_URL} target="_blank">CLE</AuthenticatedLink>
        <ExternalLink href={contactUrl} onClick={firefox ? handleContactClick : undefined}>お問い合わせ</ExternalLink>
      </div>
    </aside>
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
  const setupCanGoNext = Boolean(id.trim() && password);
  const canSaveCredentials = !saving && Boolean(id.trim() && password);
  const canFinishSetup = !saving && Boolean(id.trim() && password) && (!mfaEnabled || (mfaConsent && Boolean(hasSavedMfa || totpSecret.trim())));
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
    if (!await requestAuthenticationInfoPermission()) {
      setStatus("自動ログインを使用するには認証情報の利用許可が必要です。Firefoxの許可を確認してください。");
      return;
    }
    await run(
      () => saveAuthSettings({
        enabled: true,
        id,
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
            <section className="section settings-card setup-card">
              {!setupStarted ? (
                <>
                  <div className="section-heading">
                    <div>
                      <h2>自動ログインを設定する</h2>
                      <p>まだ自動ログインは設定されていません。利用するには、この端末にログイン情報を保存してください。</p>
                    </div>
                  </div>
                  <button className="primary-action" onClick={() => setSetupStarted(true)} type="button">
                    自動ログインを設定する
                  </button>
                </>
              ) : (
                <>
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
                        if (setupCanGoNext) setSetupStep(2);
                      }}
                    >
                      <div className="section-heading compact">
                        <div>
                          <h2>ログイン情報</h2>
                          <p>大阪大学個人IDとパスワードを、この端末内に保存します。</p>
                        </div>
                      </div>
                      <div className="settings-grid">
                        <label>
                          <span>大阪大学個人ID</span>
                          <input autoComplete="username" onChange={(event) => setId(event.target.value)} value={id} />
                        </label>
                        <label>
                          <span>パスワード</span>
                          <input autoComplete="current-password" onChange={(event) => setPassword(event.target.value)} type="password" value={password} />
                        </label>
                      </div>
                      <div className="settings-actions">
                        <button className="primary-action" disabled={!setupCanGoNext} type="submit">
                          次へ
                        </button>
                        <button className="secondary-action" onClick={() => setSetupStarted(false)} type="button">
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
                          <p>この端末で6桁の認証コードを生成する場合だけ登録します。</p>
                        </div>
                      </div>
                      <label className="mfa-consent">
                        <input checked={mfaEnabled} onChange={(event) => {
                          setMfaEnabled(event.target.checked);
                          setMfaConsent(event.target.checked);
                          if (!event.target.checked) setTotpSecret("");
                        }} type="checkbox" />
                        <span>端末内保存とMFA自動化のリスクを理解し、この端末で利用することに同意します。</span>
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
                          <dd>{password ? "保存予定" : "未入力"}</dd>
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
                        <button className="secondary-action" onClick={() => setSetupStep(2)} type="button">
                          戻る
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>
          ) : (
            <>
              {/* 自動ログインセクション */}
              <section className="section settings-card">
                <label className="section-heading toggle-heading">
                  <div>
                    <div className="setting-title"><h2>自動ログイン</h2><span className="setting-state">{settings.enabled ? "有効" : "無効"}</span></div>
                    <p>保存したログイン情報を使い、画面を開いている間に自動同期します。</p>
                  </div>
                  <div className="switch">
                    <input
                      aria-label="自動ログインを有効にする"
                      checked={settings.enabled}
                      disabled={saving}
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
                        if (canSaveCredentials) void save();
                      }}
                    >
                      <div className="settings-grid">
                        <label>
                          <span>大阪大学個人ID</span>
                          <input
                            autoComplete="username"
                            onChange={(event) => setId(event.target.value)}
                            placeholder={settings.configured ? `保存済み: ${settings.idHint}` : ""}
                            value={id}
                          />
                        </label>
                        <label>
                          <span>パスワード</span>
                          <input
                            autoComplete="current-password"
                            onChange={(event) => setPassword(event.target.value)}
                            placeholder={settings.configured ? "保存済み（変更時のみ入力）" : ""}
                            type="password"
                            value={password}
                          />
                        </label>
                      </div>
                      <div className="settings-actions-row">
                        <div className="settings-actions">
                          <button className="primary-action" disabled={!canSaveCredentials} type="submit">
                            {saving ? "保存中..." : "保存"}
                          </button>
                          <button className="secondary-action" onClick={cancelCredentialEdit} type="button">
                            キャンセル
                          </button>
                        </div>
                        <button className="danger-text-action" disabled={saving} onClick={confirmDelete} type="button">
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
                      disabled={saving}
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
                      <p className="mfa-status-desc">自動ログインで二段階認証を通過させるには、MFA情報の登録が必要です。</p>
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
            <p className="settings-privacy-summary">認証情報はこの端末内に保存します。</p>
            <details className="settings-details-accordion credential-details">
              <summary>保存と利用について</summary>
              <div className="credential-safety-body">
              <dl className="credential-safety-list">
                <div>
                  <dt>保存場所</dt>
                  <dd>個人ID・パスワード・二段階認証情報は、この端末内だけに保存します。</dd>
                </div>
                <div>
                  <dt>使用範囲</dt>
                  <dd>阪大のログイン画面への入力と、6桁認証コードの生成にのみ使用します。</dd>
                </div>
                <div>
                  <dt>利用する端末</dt>
                  <dd>自分だけが管理する端末で利用し、共用端末では登録しないでください。</dd>
                </div>
              </dl>
              <p className="credential-safety-note">
                端末を譲渡・廃棄するときは、先に登録情報を削除してください。
              </p>
              </div>
            </details>
          </section>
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
                    <p>始める前に、認証アプリの再設定と端末内保存について確認してください。</p>
                  </header>

                  <div className="mfa-consent-body">
                    <div className="consent-notice">
                      <span className="consent-notice-number">1</span>
                      <div>
                        <h4>現在の認証コードは使えなくなります</h4>
                        <p>登録すると、現在スマホ等で使っている認証アプリの設定が更新されます。</p>
                        <p>登録完了後に表示されるQRコードを、認証アプリでもう一度読み込んでください。</p>
                      </div>
                    </div>

                    <div className="consent-notice">
                      <span className="consent-notice-number">2</span>
                      <div>
                        <h4>認証情報をこの端末に保存します</h4>
                        <p>認証情報は外部サーバーへ送信せず、この端末内だけに保存します。</p>
                        <p>紛失時の不正利用を防ぐため、共用端末や他人が使う端末では登録しないでください。</p>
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
                    <h3 className="modal-title loading-title" id="mfa-wizard-title-registering" tabIndex={-1}>二段階認証情報を自動登録中</h3>
                    <p className="modal-text loading-text">
                      ブラウザのバックグラウンドタブで設定を実行しています。<br />
                      {mfaRegistrationTimedOut
                        ? "処理が長引いています。前面のタブを確認するか、閉じて後で再試行してください。"
                        : "MFA登録情報の取得を完了するまで、このまま数秒お待ちください。"}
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
                    認証アプリでQRコードを読み込めます。手動登録には右のキーを使ってください。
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

function dueLabel(value: string | null) {
  if (!value) return "期限なし";
  const milliseconds = new Date(value).getTime() - Date.now();
  const hours = Math.ceil(milliseconds / (60 * 60 * 1000));
  if (hours < 0) return "期限超過";
  if (hours <= 24) return hours <= 1 ? "まもなく" : `あと${hours}時間`;
  return `あと${Math.ceil(hours / 24)}日`;
}

function taskLabel(task: CleTask) {
  const status = taskDisplayStatus(task);
  if (status === "採点済み" && task.score !== undefined) {
    return task.possibleScore !== undefined
      ? `${task.score}/${task.possibleScore}`
      : `${task.score}点`;
  }
  if (["提出済み", "採点済み", "期限切れ"].includes(status)) {
    return status;
  }
  return dueLabel(task.dueAt);
}

function isCompletedTask(task: CleTask) {
  return task.status === "提出済み" || task.status === "採点済み";
}

function taskDisplayStatus(task: CleTask): CleTask["status"] {
  if (isCompletedTask(task)) return task.status;
  if (task.status === "期限切れ" || (task.dueAt && new Date(task.dueAt).getTime() < Date.now())) {
    return "期限切れ";
  }
  return task.status;
}

function taskDueDescription(task: CleTask) {
  return task.dueAt ? `${fmtDue(task.dueAt)}まで` : "期限なし";
}

function compareTaskDueAt(left: CleTask, right: CleTask) {
  if (!left.dueAt && !right.dueAt) return left.title.localeCompare(right.title, "ja");
  if (!left.dueAt) return 1;
  if (!right.dueAt) return -1;
  return left.dueAt.localeCompare(right.dueAt);
}

function taskTone(task: CleTask) {
  const status = taskDisplayStatus(task);
  if (["提出済み", "採点済み"].includes(status)) return "done";
  if (status === "期限切れ") return "attention";
  return "neutral";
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
  schedules: ScheduleItem[];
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
      tasks: [], messages: [], announcements: [], notices: [], changes: [], schedules: [],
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
  for (const item of data.schedule) {
    for (const summary of findSummaries(item.title)) summary.schedules.push(item);
  }
  for (const change of data.changes) {
    for (const summary of findSummaries(change.course)) summary.changes.push(change);
  }
  for (const notice of data.notices) {
    for (const summary of findSummaries(notice.title)) summary.notices.push(notice);
  }

  const now = Date.now();
  for (const summary of summaries) {
    summary.tasks = summary.tasks.map((task) => {
      const dueMs = task.dueAt ? Date.parse(task.dueAt) : NaN;
      const priority = isCompletedTask(task) ? 3 : task.status === "期限切れ" || dueMs < now ? 2 : 1;
      return { task, priority };
    }).sort((left, right) => left.priority - right.priority || compareTaskDueAt(left.task, right.task))
      .map(({ task }) => task);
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
  if (slots.length) return slots.map((slot) => `${slot.day}${slot.period}`).join(",");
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

function courseTermHeading(courses: CourseSummary[]) {
  const year = courses.find((course) => course.koan.year)?.koan.year || String(new Date().getFullYear());
  const month = new Date().getMonth() + 1;
  const term = month >= 10 || month <= 3 ? "秋・冬学期" : "春・夏学期";
  return `${year}年 ${term}`;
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

const CoursesPage = memo(function CoursesPage({
  active,
  cleData,
  data,
  loading,
  status,
  loaded,
  error,
  onOpenNotice,
  selectedCode,
  onSelectCode,
  onOpenAnnouncement,
}: {
  active: boolean;
  cleData: CleData;
  data: KoanData;
  loading: boolean;
  status: string;
  loaded: boolean;
  error?: boolean;
  onOpenNotice: (notice: Notice) => void;
  selectedCode: string;
  onSelectCode: (code: string) => void;
  onOpenAnnouncement: (ann: CleAnnouncement) => void;
}) {
  const [materialCourse, setMaterialCourse] = useState<CourseSummary | null>(null);
  const [materialList, setMaterialList] = useState<CleMaterialList | null>(null);
  const [materialLoading, setMaterialLoading] = useState(false);
  const [materialError, setMaterialError] = useState("");
  const [materialDownloadingId, setMaterialDownloadingId] = useState("");
  const [materialBatchProgress, setMaterialBatchProgress] = useState("");
  const materialRequestId = useRef(0);
  useEffect(() => () => {
    materialRequestId.current += 1;
  }, []);
  const materialsBusy = Boolean(materialDownloadingId || materialBatchProgress);
  const openMaterials = useCallback(async (course: CourseSummary, force = false) => {
    if (!course.cleCourse || materialsBusy) return;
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
  }, [materialsBusy]);

  const downloadMaterial = async (material: CleMaterial) => {
    setMaterialError("");
    setMaterialDownloadingId(material.id);
    try {
      await downloadCourseMaterial(material);
    } catch (error) {
      setMaterialError(error instanceof Error ? error.message : String(error));
    } finally {
      setMaterialDownloadingId("");
    }
  };

  const downloadAllMaterials = async () => {
    if (!materialCourse || !materialList?.materials.length) return;
    setMaterialError("");
    setMaterialBatchProgress(`${materialList.materials.length}件を保存中…`);
    try {
      const usedPaths = new Set<string>();
      const courseFolder = safeDownloadName(materialCourse.koan.title) || "CLE資料";
      const entries = materialList.materials.map((material, index) => {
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
        setMaterialError(
          `${result.failed.length}件のダウンロードに失敗しました: ${result.failed
            .slice(0, 3)
            .map((failure) => failure.fileName.split("/").pop())
            .join("、")}${result.failed.length > 3 ? " ほか" : ""}`,
        );
      }
    } catch (error) {
      setMaterialError(error instanceof Error ? error.message : String(error));
    } finally {
      setMaterialBatchProgress("");
    }
  };

  const partial = !error && isPartialStatus(status);
  const courses = useMemo(() => active ? buildCourseSummaries(data, cleData) : [], [active, cleData, data]);
  useEffect(() => {
    if (active && selectedCode && !courses.some((course) => course.code === selectedCode)) {
      onSelectCode("");
    }
  }, [active, courses, selectedCode, onSelectCode]);
  const selected = courses.find((course) => course.code === selectedCode);
  const { regularCourses, irregularCourses } = useMemo(() => {
    const regularCourses: CourseSummary[] = [];
    const irregularCourses: CourseSummary[] = [];
    for (const course of courses) {
      const regular = !course.koan.isIntensive && courseSlots(course.koan).some((slot) =>
        timetableDays.includes(slot.day as typeof timetableDays[number]) &&
        timetablePeriods.includes(slot.period),
      );
      (regular ? regularCourses : irregularCourses).push(course);
    }
    return { regularCourses, irregularCourses };
  }, [courses]);
  if (!active) return null;
  return (
    <div className="courses-page">
      <div className="course-timetable-pane">
        {courses.length ? (
          <>
            <div className="course-timetable-heading">
              <h2>{courseTermHeading(courses)}</h2>
            </div>
            <CourseTimetable
              courses={regularCourses}
              onSelect={onSelectCode}
              selectedCode={selectedCode}
            />
            <div className="irregular-courses">
              <h3>集中講義・曜日未定</h3>
              {irregularCourses.length ? (
                <div>
                  {irregularCourses.map((course) => (
                    <button
                      className={course.code === selectedCode ? "active" : ""}
                      key={course.code}
                      onClick={() => onSelectCode(course.code)}
                      type="button"
                    >
                      <span>{course.koan.title}</span>
                      <small>{courseSlotLabel(course.koan) || "曜日時限未定"}</small>
                    </button>
                  ))}
                </div>
              ) : (
                <EmptyState
                  icon="book-open"
                  title="該当する授業はありません"
                  variant="subtle"
                />
              )}
            </div>
          </>
        ) : (
          <EmptyState
            icon={loading ? "spinner" : error || partial ? "info" : "calendar"}
            title={loading ? "授業情報を取得しています" : error ? "授業情報を読み込めませんでした" : partial ? "授業情報を一部取得できませんでした" : loaded ? "授業情報がありません" : "まだ取得していません"}
            description={loading ? "画面を切り替えても取得は続きます。" : error || partial ? "ヘッダーの同期の詳細を確認してください。" : loaded ? "現在の期間に表示できる授業はありません。" : "右上の更新ボタンを押すと、KOANとCLEから時間割を読み込みます。"}
            headingLevel={2}
            variant="normal"
          />
        )}
      </div>

      <div className="course-detail-pane">
        {selected ? (
          <CourseDetail
            key={selected.code}
            uncertain={loading || !!error || partial}
            allNotices={data.notices}
            cleData={cleData}
            data={data}
            materialsPanel={materialCourse?.code === selectedCode ? <CourseMaterialsContent
              list={materialList} loading={materialLoading} error={materialError}
              downloadingId={materialDownloadingId} batchProgress={materialBatchProgress}
              onDownload={downloadMaterial} onDownloadAll={downloadAllMaterials}
              onRefresh={() => void openMaterials(materialCourse, true)}
            /> : null}
            materialsBusy={materialsBusy}
            course={selected}
            onOpenNotice={onOpenNotice}
            onOpenAnnouncement={onOpenAnnouncement}
            onOpenMaterials={openMaterials}
          />
        ) : courses.length ? (
          <CourseDefaultDetail />
        ) : null}
      </div>
    </div>
  );
});

const CourseTimetable = memo(function CourseTimetable({
  courses,
  onSelect,
  selectedCode,
}: {
  courses: CourseSummary[];
  onSelect: (code: string) => void;
  selectedCode: string;
}) {
  const bySlot = useMemo(() => {
    const bySlot = new Map<string, { course: CourseSummary; activeTaskCount: number }[]>();
    const oldestDeadline = Date.now() - EXPIRED_TASK_VISIBLE_MS;
    for (const course of courses) {
      let activeTaskCount = 0;
      for (const task of course.tasks) {
        if (!isCompletedTask(task) && (!task.dueAt || Date.parse(task.dueAt) >= oldestDeadline)) {
          activeTaskCount += 1;
        }
      }
      const slots = new Set(courseSlots(course.koan).map(({ day, period }) => `${day}-${period}`));
      for (const slot of slots) addToBucket(bySlot, slot, { course, activeTaskCount });
    }
    return bySlot;
  }, [courses]);
  return (
    <div className="course-timetable" role="table" aria-label="授業時間割">
      <div className="timetable-header" role="row">
        <div className="timetable-corner" role="columnheader" aria-hidden="true"></div>
        {timetableDays.map((day) => <div className="timetable-day" role="columnheader" key={day}>{day}</div>)}
      </div>
      {timetablePeriods.map((period) => (
        <div className="timetable-row" role="row" key={period}>
          <div className="timetable-period" role="rowheader">{period}</div>
          {timetableDays.map((day) => {
            return (
              <div className="timetable-cell" role="cell" key={`${day}-${period}`}>
                {bySlot.get(`${day}-${period}`)?.map(({ course, activeTaskCount }) => {
                  return (
                    <button
                      className={course.code === selectedCode ? "timetable-course selected" : "timetable-course"}
                      key={course.code}
                      onClick={() => onSelect(course.code)}
                      title={`${course.koan.title}${activeTaskCount ? ` / 未完了課題 ${activeTaskCount}件` : ""}`}
                      type="button"
                    >
                      <b>{course.koan.title}</b>
                      {activeTaskCount > 0 && (
                        <span
                          aria-label={`未完了課題 ${activeTaskCount}件`}
                          className="timetable-task-indicator"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
});

function CourseDefaultDetail() {
  return (
    <div className="course-default-detail" aria-label="授業未選択">
      <EmptyState
        icon="book-open"
        title="授業を選択して詳細を表示"
        description="時間割のコマを選ぶと、課題・連絡・変更情報をここに表示します。"
        variant="normal"
      />
    </div>
  );
}

const CourseDetail = memo(function CourseDetail({
  allNotices, course, cleData, data, onOpenNotice, onOpenAnnouncement, onOpenMaterials,
  materialsPanel, materialsBusy, uncertain,
}: {
  allNotices: Notice[];
  course: CourseSummary;
  cleData: CleData;
  data: KoanData;
  onOpenNotice: (notice: Notice) => void;
  onOpenAnnouncement: (ann: CleAnnouncement) => void;
  onOpenMaterials: (course: CourseSummary) => void;
  materialsPanel: ReactNode;
  materialsBusy: boolean;
  uncertain: boolean;
}) {
  const teacherRoom = useMemo(() => courseTeacherRoom(course.koan.teacherAndRoom), [course.koan.teacherAndRoom]);
  const [tab, setTab] = useState<"tasks" | "communications" | "materials">("tasks");
  const panels = useRef<HTMLDivElement>(null);
  const { currentChanges, otherChanges } = useMemo(() => {
    const currentChanges = upcomingChanges(course.changes);
    const upcoming = new Set(currentChanges);
    return { currentChanges, otherChanges: course.changes.filter((change) => !upcoming.has(change)) };
  }, [course.changes]);
  const { completedTasks, expired, actionable, todayTaskCount } = useMemo(() => {
    const completedTasks: CleTask[] = [];
    const expired: CleTask[] = [];
    const actionable: CleTask[] = [];
    const now = Date.now();
    const today = dateKey(new Date(now));
    let todayTaskCount = 0;
    for (const task of course.tasks) {
      if (isCompletedTask(task)) {
        completedTasks.push(task);
        continue;
      }
      const dueAt = task.dueAt ? Date.parse(task.dueAt) : NaN;
      if (task.dueAt && dateKey(new Date(dueAt)) === today) todayTaskCount += 1;
      (dueAt < now ? expired : actionable).push(task);
    }
    actionable.sort(compareTaskDueAt);
    return { completedTasks, expired, actionable, todayTaskCount };
  }, [course.tasks]);
  const { items, unread, recent } = useMemo(() => {
    const items = communicationItems(course.notices, course.announcements, course.messages);
    const unread = items.reduce((sum, item) => sum + item.unreadCount, 0);
    const now = Date.now();
    const recent = course.announcements.filter((ann) => isRecentActivity(ann.created, now)).length;
    return { items, unread, recent };
  }, [course.notices, course.announcements, course.messages]);
  const tasksKnown = !!course.cleCourse && !uncertain && !!cleData.tasksUpdatedAt && !cleData.taskStatusPendingCount;
  const communicationsKnown = !!course.cleCourse && !!cleData.announcementsUpdatedAt && !uncertain && !!(data.noticesUpdatedAt || data.snapshotUpdatedAt) && !!cleData.messagesUpdatedAt && cleData.messagesComplete !== false && !cleData.announcementsPendingCount;
  const tabs = [
    { id: "tasks" as const, label: "課題", attention: todayTaskCount ? `今日 ${todayTaskCount}` : "" },
    { id: "communications" as const, label: "連絡・掲示", attention: unread ? `未読 ${unread}` : recent ? `新着 ${recent}` : "" },
    { id: "materials" as const, label: "資料", attention: "" },
  ];
  const selectTab = (next: typeof tab) => {
    setTab(next);
    if (panels.current) panels.current.scrollTop = 0;
    if (next === "materials" && !materialsBusy) onOpenMaterials(course);
  };
  const taskRows = (tasks: CleTask[]) => tasks.map((task) => (
    <AuthenticatedLink className="course-line-row" href={cleTaskUrl(task)} key={task.id} target="_blank">
      <b className={`course-status-label ${taskTone(task)}`}>{taskLabel(task)}</b>
      <span>{task.title}<small>{taskDueDescription(task)} / {taskDisplayStatus(task)}</small></span>
    </AuthenticatedLink>
  ));
  return (
    <div className="course-detail" ref={panels}>
      <div className="course-detail-header">
        <h2>{course.koan.title}</h2>
        <div className="course-detail-meta">
          <div><span>曜日時限</span><b>{courseSlotLabel(course.koan) || "未定"}</b></div>
          <div><span>教室</span><b>{teacherRoom.room}</b></div>
          <div><span>教員</span><b>{teacherRoom.teacher}</b></div>
        </div>
        <div className="course-link-actions">
          {course.cleCourse && <AuthenticatedLink href={cleCourseUrl(course.cleCourse.courseId)} target="_blank">CLEを開く</AuthenticatedLink>}
          {course.koan.syllabusUrl && <AuthenticatedLink href={course.koan.syllabusUrl} target="_blank">シラバス</AuthenticatedLink>}
        </div>
        {!!currentChanges.length && <div className="course-current-changes" aria-label="直近の休講・変更">
          {currentChanges.map((change, i) => <p key={`${change.date}-${change.period}-${i}`}><strong>{change.type}</strong><span>{change.date === "今週" ? "今週（日付未確定）" : change.date} {change.period && `${change.period.replace(/限$/, "")}限`}</span></p>)}
        </div>}
        {!!otherChanges.length && <details className="course-change-history">
          <summary>その他の変更・履歴 {otherChanges.length}件</summary>
          {otherChanges.map((change, i) => <p key={`${change.date}-${change.period}-${i}`}><strong>{change.type}</strong> {change.date || "日付未確認"} {change.period && `${change.period.replace(/限$/, "")}限`}</p>)}
        </details>}
      </div>
      <div className="course-tabs" role="tablist" aria-label="授業情報">
        {tabs.map((item, index) => <button
          key={item.id} id={`course-tab-${item.id}`} role="tab" type="button"
          aria-selected={tab === item.id} aria-controls={`course-panel-${item.id}`}
          tabIndex={tab === item.id ? 0 : -1}
          onClick={() => selectTab(item.id)}
          onKeyDown={(event) => {
            let next = index;
            if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
            else if (event.key === "ArrowLeft") next = (index + tabs.length - 1) % tabs.length;
            else if (event.key === "Home") next = 0;
            else if (event.key === "End") next = tabs.length - 1;
            else return;
            event.preventDefault();
            selectTab(tabs[next].id);
            document.getElementById(`course-tab-${tabs[next].id}`)?.focus();
          }}
        >{item.label}{item.attention && <small>{item.attention}</small>}</button>)}
      </div>
      <div className="course-tab-content">
        <div role="tabpanel" id="course-panel-tasks" aria-labelledby="course-tab-tasks" hidden={tab !== "tasks"} tabIndex={0}>
        {tab === "tasks" && <>
          {!!course.tasks.length && <p className="task-link-note">CLEの成績・課題一覧で開きます</p>}
          {taskRows(actionable)}
          {!actionable.length && !expired.length && <EmptyState icon={tasksKnown ? "check-circle" : "info"} title={tasksKnown ? "提出が必要な課題はありません" : "課題の取得状況は未確認です"} description={tasksKnown ? undefined : "ヘッダーの同期の詳細を確認してください。"} variant="subtle" />}
          {!!expired.length && <details className="expired-tasks"><summary>期限切れ {expired.length}件</summary>{taskRows(expired)}</details>}
          {!!completedTasks.length && <details className="expired-tasks"><summary>提出済み・採点済み {completedTasks.length}件</summary>{taskRows(completedTasks)}</details>}
        </>}
        </div>
        <div role="tabpanel" id="course-panel-communications" aria-labelledby="course-tab-communications" hidden={tab !== "communications"} tabIndex={0}>
        {tab === "communications" && <>
          <CommunicationList items={items} snapshotNotices={allNotices} onOpenNotice={onOpenNotice} onOpenAnnouncement={onOpenAnnouncement} />
          {!items.length && <EmptyState icon={communicationsKnown ? "mail-open" : "info"} title={communicationsKnown ? "連絡・掲示はありません" : "連絡・掲示の取得状況は未確認です"} description={communicationsKnown ? undefined : "ヘッダーの同期の詳細を確認してください。"} variant="subtle" />}
        </>}
        </div>
        <div role="tabpanel" id="course-panel-materials" aria-labelledby="course-tab-materials" hidden={tab !== "materials"} tabIndex={0}>
        {tab === "materials" && (course.cleCourse ? materialsPanel || <div className="materials-idle"><p>{materialsBusy ? "別の授業の資料を保存中です。完了後に取得できます。" : "資料一覧を取得します。"}</p><button type="button" disabled={materialsBusy} onClick={() => onOpenMaterials(course)}>資料を取得</button></div> : <EmptyState icon="info" title="CLEの対応する授業が未確認です" variant="subtle" />)}
        </div>
      </div>
    </div>
  );
});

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
    {loading && <p className="materials-refresh-status" role="status">{list ? "保存済みの一覧を表示しながら更新しています…" : "CLEから資料を読み込んでいます…"}</p>}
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
  return (
    <div className="collection-feedback" role="status">
      <div>
        <strong>{pending.map((state) => state.name).join("・")}{busy ? "を確認しています" : failed ? "を確認できていません" : "はまだ取得していません"}</strong>
        <p>{states.some((state) => state.loaded)
          ? busy ? "取得済みの情報を表示しながら更新しています。" : "取得済みの情報を表示しています。最新の状態は確認できていません。"
          : busy ? "完了すると、この場所に表示します。" : "情報を取得して、最新の状態を確認してください。"}</p>
      </div>
      {!busy && <button type="button" onClick={onRetry} aria-label={`${pending.map((state) => state.name).join("・")}${failed ? "を再取得" : "を取得"}`}>
        {failed ? "再試行" : "取得する"}
      </button>}
    </div>
  );
}

const Dashboard = memo(function Dashboard({
  cleData,
  cleLoading,
  koanIssue,
  cleIssue,
  onRetry,
  onShowNotices,
  data,
  loading,
  onOpenNotice,
  onSelectCourse,
  onOpenAnnouncement,
}: {
  cleData: CleData;
  cleLoading: boolean;
  koanIssue: string;
  cleIssue: string;
  onRetry: () => void;
  onShowNotices: () => void;
  data: KoanData;
  loading: boolean;
  onOpenNotice: (notice: Notice) => void;
  onSelectCourse: (code: string) => void;
  onOpenAnnouncement: (ann: CleAnnouncement) => void;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timer: number | undefined;
    const updateNow = () => setNow(Date.now());
    const updateTimer = () => {
      window.clearInterval(timer);
      if (document.visibilityState === "hidden") return;
      updateNow();
      timer = window.setInterval(updateNow, 60_000);
    };
    updateTimer();
    document.addEventListener("visibilitychange", updateTimer);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", updateTimer);
    };
  }, []);
  const today = dateKey(new Date(now));
  const pendingSurveys = useMemo(() => actionableSurveys(data.surveys, now), [data.surveys, now]);
  const matchCourse = useMemo(() => createCourseTitleMatcher(data.courses, (course) => course.title), [data.courses]);
  const { surveysState, scheduleState, noticesState } = useMemo(() => {
    const koanState = (name: string, timestamp: string | null): CollectionState => ({
      name, loaded: Boolean(timestamp), loading, issue: koanIssue || data.warnings?.join(" / ") || "",
    });
    return {
      surveysState: koanState("KOANのアンケート", data.surveysUpdatedAt),
      scheduleState: koanState("時間割", data.scheduleUpdatedAt),
      noticesState: koanState("KOANの掲示", data.noticesUpdatedAt || data.snapshotUpdatedAt),
    };
  }, [data, loading, koanIssue]);
  const { tasksState, messagesState, announcementsState } = useMemo(() => {
    const cleState = (name: string, timestamp: string | null, issue: string): CollectionState => ({
      name, loaded: Boolean(timestamp), loading: cleLoading, issue,
    });
    return {
      tasksState: cleState("CLEの課題", cleData.tasksUpdatedAt, cleCollectionIssue(cleData, "tasks", cleIssue)),
      messagesState: cleState("CLEの連絡", cleData.messagesUpdatedAt, cleCollectionIssue(cleData, "messages", cleIssue)),
      announcementsState: cleState("CLEの授業連絡", cleData.announcementsUpdatedAt || null, cleIssue || cleData.warnings?.join(" / ") || ""),
    };
  }, [cleData, cleLoading, cleIssue]);
  return (
    <>
      <section className="dashboard-main">
        <NextActions
          tasksState={tasksState}
          surveysState={surveysState}
          onRetry={onRetry}
          tasks={cleData.tasks}
          pendingSurveys={pendingSurveys}
          now={now}
        />
        <UpcomingChanges changes={data.changes} today={today} matchCourse={matchCourse} onSelectCourse={onSelectCourse} />
        <NewActivity
          messagesState={messagesState}
          announcementsState={announcementsState}
          noticesState={noticesState}
          onRetry={onRetry}
          onShowNotices={onShowNotices}
          messages={cleData.messages}
          announcements={cleData.announcements}
          notices={data.notices}
          onOpen={onOpenNotice}
          onOpenAnnouncement={onOpenAnnouncement}
        />
      </section>
      <DashboardRightRail
        scheduleState={scheduleState}
        onRetry={onRetry}
        changes={data.changes}
        schedule={data.schedule}
        today={today}
        pendingSurveys={pendingSurveys}
        tasks={cleData.tasks}
        matchCourse={matchCourse}
        onSelectCourse={onSelectCourse}
      />
    </>
  );
});

const DAY_MS = 24 * 60 * 60 * 1000;
const SURVEY_ACTION_WINDOW_MS = 90 * DAY_MS;
const EXPIRED_TASK_VISIBLE_MS = 30 * DAY_MS;

const ACTIVE_SURVEY_STATUS = /受付|回答|実施/;

function actionableSurveys(surveys: KoanSurvey[], now: number) {
  return surveys.filter((survey) => {
    if (survey.completed || !survey.endAt) return false;
    if (survey.status && !ACTIVE_SURVEY_STATUS.test(survey.status)) return false;
    const endAt = Date.parse(survey.endAt);
    return endAt >= now && endAt - now <= SURVEY_ACTION_WINDOW_MS;
  });
}

const NextActions = memo(function NextActions({
  tasksState, surveysState, onRetry, tasks, pendingSurveys, now,
}: {
  tasksState: CollectionState;
  surveysState: CollectionState;
  onRetry: () => void;
  tasks: CleTask[];
  pendingSurveys: KoanSurvey[];
  now: number;
}) {
  const { actionGroups, expiredTasks, archivedExpiredCount, activeTaskCount } = useMemo(() => {
    const upcomingTasks: CleTask[] = [];
    const noDueTasks: CleTask[] = [];
    const expiredTasks: CleTask[] = [];
    const oldestDeadline = now - EXPIRED_TASK_VISIBLE_MS;
    let archivedExpiredCount = 0;
    let activeTaskCount = 0;
    for (const task of tasks) {
      if (isCompletedTask(task)) continue;
      activeTaskCount += 1;
      if (!task.dueAt) {
        noDueTasks.push(task);
        continue;
      }
      const deadline = Date.parse(task.dueAt);
      if (deadline >= now) upcomingTasks.push(task);
      else if (deadline >= oldestDeadline) expiredTasks.push(task);
      else if (deadline < oldestDeadline) archivedExpiredCount += 1;
    }
    upcomingTasks.sort(compareTaskDueAt);
    noDueTasks.sort(compareTaskDueAt);
    expiredTasks.sort((left, right) => compareTaskDueAt(right, left));
    const actionGroups = groupDeadlineActions([...upcomingTasks, ...noDueTasks], pendingSurveys, now);
    return { actionGroups, expiredTasks, archivedExpiredCount, activeTaskCount };
  }, [tasks, pendingSurveys, now]);
  const states = [tasksState, surveysState];
  const ready = states.every(collectionReady);
  return (
    <section className="section next-actions">
      <div className="section-heading">
        <div>
          <h2>課題・締切</h2>
          <p>KOANアンケート / CLE課題</p>
        </div>
      </div>
      <div className="task-list">
        <CollectionFeedback states={states} onRetry={onRetry} hasContent={!!actionGroups.length || !!expiredTasks.length} />
        {actionGroups.map((group) => {
          const deferred = group.label === "それ以降" || group.label === "期限未設定";
          const Group = deferred ? "details" : "section";
          return <Group className={`deadline-group${deferred ? " deferred" : ""}`} aria-label={group.label} key={group.label}>
            {deferred ? <summary>{group.label} {group.actions.length}件<small>{group.actions[0].dueAt ? `最短 ${fmtDue(group.actions[0].dueAt)}` : ""}</small></summary> : <h3>{group.label}</h3>}
            {group.actions.map((action) => action.kind === "task" ? (
              <CleTaskRow task={action.task} key={`task-${action.task.id}`} />
            ) : (
              <AuthenticatedLink
                className="cle-task-row koan-survey-row"
                href={SURVEYS_URL}
                key={`survey-${action.survey.title}-${action.survey.courseName}-${action.dueAt}`}
                target="_blank"
              >
                <time>{dueLabel(action.dueAt)}</time>
                <span>
                  {action.survey.title}
                  <small>KOANアンケート / {action.survey.courseName || "全学"} / {fmtDue(action.dueAt)}まで</small>
                </span>
              </AuthenticatedLink>
            ))}
          </Group>;
        })}
        {!actionGroups.length && ready && (
          <EmptyState
            icon="check-circle"
            title={expiredTasks.length ? "これから締切を迎える課題はありません" : "対応が必要な課題・締切はありません"}
            description={expiredTasks.length ? "期限を過ぎた課題は、下の一覧で確認できます。" : "期限の近いアンケートや未完了課題はありません。"}
            variant="dashboard"
          />
        )}
        {!!expiredTasks.length && (
          <details className="expired-tasks">
            <summary>期限切れ <b>{expiredTasks.length}</b></summary>
            {expiredTasks.map((task) => <CleTaskRow task={task} key={task.id} />)}
          </details>
        )}
        {activeTaskCount > 0 && <p className="task-link-note">CLE課題は、各授業の成績・課題一覧で開きます。</p>}
        {!!archivedExpiredCount && (
          <p className="archived-task-note">
            30日より前の期限切れ {archivedExpiredCount}件は授業詳細で確認できます。
          </p>
        )}
      </div>
    </section>
  );
});

function CleTaskRow({ task }: { task: CleTask }) {
  return (
    <AuthenticatedLink className="cle-task-row" href={cleTaskUrl(task)} target="_blank" title="CLEの成績・課題一覧で確認">
      <time>{dueLabel(task.dueAt)}</time>
      <span>
        {task.title}
        <small>{courseDisplayName(task.courseName)} / {taskDueDescription(task)} / {taskDisplayStatus(task)}</small>
      </span>
    </AuthenticatedLink>
  );
}

const Grades = memo(function Grades({
  data,
  loading,
  status,
}: {
  data: GradeData | null;
  loading: boolean;
  status: string;
}) {
  const error = Boolean(
    status &&
    !loading &&
    !status.includes("更新しました") &&
    !status.includes("キャッシュ表示中") &&
    !isPartialStatus(status),
  );
  return (
    <div className="grades-page">
      {!data ? (
        <section className="section">
          <EmptyState
            icon={loading ? "spinner" : error ? "info" : "graduation-cap"}
            title={loading ? "成績を取得しています" : error ? "成績を読み込めませんでした" : "成績はまだ取得していません"}
            description={loading ? "画面を切り替えても取得は続きます。" : error ? "ヘッダーの同期の詳細を確認してください。" : "右上の更新ボタンからKOANの履修成績を読み込めます。"}
            headingLevel={2}
            variant="normal"
          />
        </section>
      ) : (
        <>
          <section className="grade-metrics" aria-label="成績概要">
            <div><span>修得単位数</span><strong>{data.creditsTotal ?? "不明"}</strong></div>
            <div><span>通算 GPA</span><strong>{data.cumulativeGpa || "不明"}</strong></div>
            <div><span>修得科目</span><strong>{data.courses.length}</strong></div>
            <div><span>履修履歴</span><strong>{data.history.length}</strong></div>
          </section>

          <section className="section grade-section">
            <div className="section-heading">
              <div>
                <h2>科目小区分</h2>
              </div>
            </div>
            <div className="credit-groups">
              {!data.groups.length && <EmptyState icon="graduation-cap" title="表示できる科目区分はありません" variant="subtle" />}
              {data.groups.map((group) => (
                <details key={group.name}>
                  <summary>
                    <span>{group.name}<small className="credit-course-count">{group.courses.length}科目</small></span>
                    <b>{group.credits} 単位</b>
                  </summary>
                  <GradeTable courses={group.courses} />
                </details>
              ))}
            </div>
          </section>

          {!!data.termGpas.length && (
            <section className="grade-gpa-grid">
              <div className="section grade-section compact-section">
                <div className="section-heading"><h2>学期 GPA</h2></div>
                <table className="record-table">
                  <caption className="sr-only">学期ごとの GPA</caption>
                  <thead><tr><th scope="col">年度</th><th scope="col">学期</th><th scope="col">GPA</th></tr></thead>
                  <tbody>
                    {data.termGpas.map((item, index) => (
                      <tr key={`${item.year}-${item.term}-${index}`}>
                        <td>{item.year}</td><td>{item.term}</td><td>{item.gpa}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <GpaTrend termGpas={data.termGpas} />
            </section>
          )}

          <section className="section grade-section">
            <div className="section-heading">
              <div>
                <h2>履修成績</h2>
              </div>
            </div>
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
          </section>
        </>
      )}
    </div>
  );
});

const GpaTrend = memo(function GpaTrend({
  termGpas,
}: {
  termGpas: GradeData["termGpas"];
}) {
  const points = useMemo(() => buildGpaTrendPoints(termGpas), [termGpas]);
  const chartRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 590, height: 285 });

  useEffect(() => {
    const el = chartRef.current;
    if (!el) return;

    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        const nextWidth = Math.round(entry.contentRect.width);
        const nextHeight = Math.round(entry.contentRect.height);
        if (nextWidth > 0 && nextHeight > 0) {
          setSize((prev) => {
            if (prev.width === nextWidth && prev.height === nextHeight) {
              return prev;
            }
            return { width: nextWidth, height: nextHeight };
          });
        }
      });
      observer.observe(el);
      return () => observer.disconnect();
    }
  }, []);

  const width = Math.max(300, size.width);
  const height = Math.max(260, size.height);
  const margin = { top: 35, right: 25, bottom: 50, left: 42 };
  const plotWidth = Math.max(10, width - margin.left - margin.right);
  const plotHeight = Math.max(10, height - margin.top - margin.bottom);
  const x = (index: number) =>
    margin.left + (points.length <= 1 ? plotWidth / 2 : (plotWidth * index) / (points.length - 1));
  const y = (value: number) => margin.top + plotHeight - (plotHeight * value) / 4;
  const gpaPolyline = points.map((point, index) => `${x(index)},${y(point.gpa)}`).join(" ");

  return (
    <section className="section grade-section gpa-trend">
      <div className="section-heading">
        <div>
          <h2>GPA 推移</h2>
          <p>KOANに記録された学期ごとの公式 GPA</p>
        </div>
      </div>
      <div className="gpa-chart" ref={chartRef}>
        <svg aria-label="学期ごとの公式 GPA の推移" role="img" viewBox={`0 0 ${width} ${height}`}>
          {[0, 1, 2, 3, 4].map((tick) => (
            <g className="gpa-grid-line" key={tick}>
              <line x1={margin.left} x2={width - margin.right} y1={y(tick)} y2={y(tick)} />
              <text x={margin.left - 11} y={y(tick) + 4}>{tick.toFixed(1)}</text>
            </g>
          ))}
          {!!points.length && <polyline className="gpa-line cumulative" points={gpaPolyline} />}
          {points.map((point, index) => (
            <g className="gpa-point cumulative" key={point.key}>
              <circle cx={x(index)} cy={y(point.gpa)} r="4" />
              <text className="gpa-value" x={x(index)} y={y(point.gpa) - 12}>{point.gpa.toFixed(2)}</text>
              <text className="gpa-label" x={x(index)} y={height - 24}>
                <tspan x={x(index)} dy="0">{point.year}</tspan>
                <tspan x={x(index)} dy="13">{point.term}</tspan>
              </text>
            </g>
          ))}
        </svg>
      </div>
    </section>
  );
});

const GradeTable = memo(function GradeTable({ courses }: { courses: GradeData["courses"] }) {
  const categories = [...new Set(courses.map(course => course.majorCategory))];
  const commonCategory = categories.length === 1 ? categories[0] : "";
  return (
    <div className="grade-group-content">
      {commonCategory && <p className="grade-common-category">詳細区分：{commonCategory}</p>}
      <div className="table-scroll">
      <table className="record-table grade-course-table">
        <colgroup><col className="grade-course-col" />{!commonCategory && <col className="grade-category-col" />}<col className="grade-term-col" /><col className="grade-number-col" /><col className="grade-number-col" /></colgroup>
        <caption className="sr-only">科目小区分の成績一覧</caption>
        <thead><tr><th scope="col">科目名</th>{!commonCategory && <th scope="col">詳細区分</th>}<th scope="col">年度・学期</th><th scope="col">単位</th><th scope="col">評語</th></tr></thead>
        <tbody>
          {courses.map((course, index) => (
            <tr key={`${course.course}-${course.year}-${index}`}>
              <td>{course.course}</td>{!commonCategory && <td>{course.majorCategory}</td>}<td>{course.year} {course.term}</td><td>{course.credits}</td><td>{course.grade || course.pass}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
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

function addMonths(date: Date, months: number) {
  const next = new Date(date);
  next.setMonth(date.getMonth() + months, 1);
  return next;
}

function dateFromKey(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function monthGrid(year: number, month: number) {
  const firstDay = new Date(year, month, 1);
  const start = addDays(firstDay, -firstDay.getDay());
  return Array.from({ length: 42 }, (_, index) => {
    const date = addDays(start, index);
    return {
      day: date.getDate(),
      inMonth: date.getMonth() === month,
      key: dateKey(date),
      label: selectedDateFormatter.format(date),
    };
  });
}

function selectedClassHeading(value: string) {
  const date = dateFromKey(value);
  return `${date.getMonth() + 1}/${date.getDate()} (${weekdayFormatter.format(date)}) の授業`;
}

function periodNumber(value: string) {
  return value.match(/\d+/)?.[0] || "";
}


const DashboardRightRail = memo(function DashboardRightRail({
  scheduleState, onRetry, changes, schedule, today, pendingSurveys, tasks, matchCourse, onSelectCourse,
}: {
  scheduleState: CollectionState;
  onRetry: () => void;
  changes: ChangeItem[];
  schedule: ScheduleItem[];
  today: string;
  pendingSurveys: KoanSurvey[];
  tasks: CleTask[];
  matchCourse: (title: string) => CourseRegistration[];
  onSelectCourse: (code: string) => void;
}) {
  const [selectedDate, setSelectedDate] = useState(today);
  const previousToday = useRef(today);
  useEffect(() => {
    const wasToday = previousToday.current;
    if (wasToday !== today) {
      previousToday.current = today;
      setSelectedDate((current) => current === wasToday ? today : current);
    }
  }, [today]);
  const [visibleMonth, setVisibleMonth] = useState(() => dateFromKey(today));
  const nextMonth = useCallback(() => setVisibleMonth((current) => addMonths(current, 1)), []);
  const previousMonth = useCallback(() => setVisibleMonth((current) => addMonths(current, -1)), []);
  const selectCalendarDate = useCallback((date: string) => {
    setSelectedDate(date);
    const nextDate = dateFromKey(date);
    setVisibleMonth((current) => (
      current.getFullYear() === nextDate.getFullYear() && current.getMonth() === nextDate.getMonth()
        ? current
        : new Date(nextDate.getFullYear(), nextDate.getMonth(), 1)
    ));
  }, []);
  const taskDeadlineDates = useMemo(() => {
    const dates = new Set<string>();
    for (const task of tasks) {
      if (!isCompletedTask(task) && task.dueAt) dates.add(dateKey(new Date(task.dueAt)));
    }
    return dates;
  }, [tasks]);
  const deadlineDates = useMemo(() => {
    const dates = new Set(taskDeadlineDates);
    for (const survey of pendingSurveys) dates.add(dateKey(new Date(survey.endAt!)));
    return dates;
  }, [taskDeadlineDates, pendingSurveys]);
  const { scheduleByPeriod, changeByItem, otherItems, otherChanges } = useMemo(() => {
    const selectedChanges = changesForDate(changes, selectedDate, today);
    const changesByPeriod = new Map<string, ChangeItem[]>();
    for (const change of selectedChanges) {
      if (change.period) addToBucket(changesByPeriod, change.period, change);
    }
    const datedChanges = new Set(selectedChanges.filter((change) => changeMatchesDate(change, selectedDate)));
    const scheduleByPeriod = new Map<string, ScheduleItem>();
    const changeByItem = new Map<ScheduleItem, ChangeItem>();
    const matchedChanges = new Set<ChangeItem>();
    const otherItems: ScheduleItem[] = [];
    for (const item of schedule) {
      if ((item.date || today) !== selectedDate) continue;
      const period = periodNumber(item.period);
      if (!period) otherItems.push(item);
      else if (!scheduleByPeriod.has(period)) scheduleByPeriod.set(period, item);
      for (const change of changesByPeriod.get(item.period) ?? []) {
        if (item.date && !datedChanges.has(change)) continue;
        if (!change.course || (!change.course.includes(item.title) && !item.title.includes(change.course))) continue;
        if (!changeByItem.has(item)) changeByItem.set(item, change);
        matchedChanges.add(change);
      }
    }
    return {
      scheduleByPeriod, changeByItem, otherItems,
      otherChanges: selectedChanges.filter((change) => !matchedChanges.has(change)),
    };
  }, [changes, schedule, selectedDate, today]);
  return (
    <aside className="dashboard-right-rail">
      <section className="rail-section calendar-panel">
        <MonthCalendar
          deadlineDates={deadlineDates}
          month={visibleMonth}
          onNextMonth={nextMonth}
          onPreviousMonth={previousMonth}
          onSelectDate={selectCalendarDate}
          selectedDate={selectedDate}
          today={today}
        />
      </section>
      <section className="rail-section selected-day-panel">
        <div className="rail-heading">
          <div>
            <h2>{selectedClassHeading(selectedDate)}</h2>
          </div>
        </div>
        <CollectionFeedback states={[scheduleState]} onRetry={onRetry} hasContent={scheduleByPeriod.size > 0 || otherItems.length > 0} />
        <div className="rail-schedule-list">
          {!schedule.length ? (collectionReady(scheduleState) ? (
            <EmptyState
              icon="calendar"
              title="この期間の時間割はありません"
              variant="rail"
            />
          ) : null) : (
            <>
              {timetablePeriods.map((period) => {
                const item = scheduleByPeriod.get(period);
                const change = item && changeByItem.get(item);
                const matchedCourse = item && matchCourse(item.title)[0];

                if (matchedCourse && item) {
                  return (
                    <button
                      className="rail-schedule-row clickable-period"
                      key={period}
                      onClick={() => onSelectCourse(matchedCourse.code)}
                      title={`${item.title}の詳細を表示`}
                      type="button"
                    >
                      <b>{period}</b>
                      <span>
                        <span className="rail-course-title">{item.title}</span>
                        {item.room && <small>{item.room}</small>}
                        {change && <em>{change.type}</em>}
                      </span>
                    </button>
                  );
                }

                return (
                  <div className={`rail-schedule-row ${item ? "" : "empty-period"}`} key={period}>
                    <b>{period}</b>
                    <span>
                      {item ? (
                        <>
                          <span className="rail-course-title">{item.title}</span>
                          {item.room && <small>{item.room}</small>}
                          {change && <em>{change.type}</em>}
                        </>
                      ) : (
                        "-"
                      )}
                    </span>
                  </div>
                );
              })}
              {otherItems.map((item, index) => (
                  <div
                    className="rail-change-row"
                    key={`${item.date}-${item.title}-${index}`}
                  >
                    <b>{item.kind === "holiday" ? "休日" : "予定"}</b>
                    <span>
                      {item.title}
                      {item.room && <small>{item.room}</small>}
                    </span>
                  </div>
                ))}
              {otherChanges.map((item, index) => (
                  <div className="rail-change-row" key={`${item.date}-${item.period}-${index}`}>
                    <b>{item.type}</b>
                    <span>{item.period}<small>{item.course}</small></span>
                  </div>
                ))}
            </>
          )}
        </div>
      </section>

    </aside>
  );
});

const MonthCalendar = memo(function MonthCalendar({
  deadlineDates,
  month,
  onNextMonth,
  onPreviousMonth,
  onSelectDate,
  selectedDate,
  today,
}: {
  deadlineDates: Set<string>;
  month: Date;
  onNextMonth: () => void;
  onPreviousMonth: () => void;
  onSelectDate: (date: string) => void;
  selectedDate: string;
  today: string;
}) {
  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  const days = useMemo(() => monthGrid(year, monthIndex), [year, monthIndex]);
  return (
    <div className="month-calendar">
      <div className="month-heading">
        <button aria-label="前の月" onClick={onPreviousMonth} type="button">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide-icon chevron-left">
            <path d="m15 18-6-6 6-6"/>
          </svg>
        </button>
        <h3>{monthFormatter.format(month)}</h3>
        <button aria-label="次の月" onClick={onNextMonth} type="button">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide-icon chevron-right">
            <path d="m9 18 6-6-6-6"/>
          </svg>
        </button>
      </div>
      <div className="calendar-weekdays">
        {["日", "月", "火", "水", "木", "金", "土"].map((day) => <span key={day}>{day}</span>)}
      </div>
      <div className="calendar-days">
        {days.map((day) => {
          return (
            <button
              aria-current={day.key === today ? "date" : undefined}
              aria-label={`${day.label}を選択${deadlineDates.has(day.key) ? "、締切あり" : ""}`}
              aria-pressed={day.key === selectedDate}
              className={[
                day.inMonth ? "" : "outside",
                day.key === selectedDate ? "selected" : "",
                day.key === today ? "today" : "",
                deadlineDates.has(day.key) ? "has-deadline" : "",
              ].filter(Boolean).join(" ")}
              key={day.key}
              onClick={() => onSelectDate(day.key)}
              type="button"
            >
              <span>{day.day}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
});

function changeMatchesDate(change: ChangeItem, date: string) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(change.date)) {
    return change.date === date;
  }
  const match = change.date.match(/(\d{1,2})[\/月](\d{1,2})/);
  if (!match) return false;
  const [, month, day] = date.split("-");
  return Number(month) === Number(match[1]) && Number(day) === Number(match[2]);
}

function changesForDate(changes: ChangeItem[], date: string, today: string) {
  return changes.filter(
    (item) => changeMatchesDate(item, date) || (date === today && item.date === "今週"),
  );
}

const EMPTY_ANNOUNCEMENTS: CleAnnouncement[] = [];

const NewActivity = memo(function NewActivity({
  messagesState, announcementsState, noticesState, onRetry, onShowNotices, messages, announcements = EMPTY_ANNOUNCEMENTS, notices,
  onOpen, onOpenAnnouncement,
}: {
  messagesState: CollectionState;
  announcementsState: CollectionState;
  noticesState: CollectionState;
  onRetry: () => void;
  onShowNotices: () => void;
  messages: CleData["messages"];
  announcements?: CleAnnouncement[];
  notices: Notice[];
  onOpen: (notice: Notice) => void;
  onOpenAnnouncement: (ann: CleAnnouncement) => void;
}) {
  const [importantOnly, setImportantOnly] = useState(true);
  const [messageLimit, setMessageLimit] = useState(2);
  const [cleLimit, setCleLimit] = useState(3);
  const [koanLimit, setKoanLimit] = useState(3);
  const { groups, important } = useMemo(() => {
    const groups = homeCommunicationGroups(notices, announcements, messages);
    const important = groups.koan.filter((item) => item.kind === "notice" && isUniversityImportant(item.notice));
    return { groups, important };
  }, [notices, announcements, messages]);
  const koanItems = importantOnly ? important : groups.koan;
  const cleStates = [messagesState, announcementsState];
  const list = (items: CommunicationItem[]) => <CommunicationList items={items} snapshotNotices={notices} onOpenNotice={onOpen} onOpenAnnouncement={onOpenAnnouncement} showSource={false} />;
  const more = (label: string, remaining: number, onClick: () => void) => remaining > 0 && <button className="detail-link communication-more" type="button" onClick={onClick}>{label}をさらに表示（残り {remaining}件）</button>;
  return <>
    <section className="communications-section" aria-label="CLEの連絡">
      <div className="section-heading"><h2>CLEの連絡</h2><AuthenticatedLink className="detail-link" href={CLE_MESSAGES_URL} target="_blank">CLEを開く</AuthenticatedLink></div>
      <CollectionFeedback states={cleStates} onRetry={onRetry} hasContent={!!(groups.messages.length || groups.cle.length)} />
      {list(groups.messages.slice(0, messageLimit))}
      {more("未読メッセージ", groups.messages.length - messageLimit, () => setMessageLimit((value) => value + 6))}
      {list(groups.cle.slice(0, cleLimit))}
      {more("CLEの連絡", groups.cle.length - cleLimit, () => setCleLimit((value) => value + 6))}
      {!groups.messages.length && !groups.cle.length && <p className="communication-empty">{cleStates.every(collectionReady) ? "CLEの連絡はありません" : "取得済みの情報にCLEの連絡はありません"}</p>}
    </section>
    <section className="communications-section" aria-label="KOANのお知らせ">
      <div className="section-heading">
        <h2>KOANのお知らせ</h2>
        <div className="communication-heading-actions"><div className="communication-filters" role="group" aria-label="KOANのお知らせの絞り込み">
          <button type="button" aria-pressed={!importantOnly} onClick={() => { setImportantOnly(false); setKoanLimit(3); }}>最新</button>
          <button className="communication-important-filter" type="button" title="大学の重要指定" aria-pressed={importantOnly} onClick={() => { setImportantOnly(true); setKoanLimit(3); }}>重要</button>
        </div><button className="detail-link" type="button" onClick={onShowNotices}>掲示を検索</button></div>
      </div>
      <CollectionFeedback states={[noticesState]} onRetry={onRetry} hasContent={!!groups.koan.length} />
      {list(koanItems.slice(0, koanLimit))}
      {!koanItems.length && <p className="communication-empty">{importantOnly ? "取得済みの情報に重要なお知らせはありません" : collectionReady(noticesState) ? "KOANのお知らせはありません" : "取得済みの情報にKOANのお知らせはありません"}</p>}
      {more("KOANのお知らせ", koanItems.length - koanLimit, () => setKoanLimit((value) => value + 6))}
    </section>
  </>;
});

function CommunicationList({ items, snapshotNotices, onOpenNotice, onOpenAnnouncement, showSource = true }: {
  showSource?: boolean;
  items: CommunicationItem[];
  snapshotNotices: Notice[];
  onOpenNotice: (notice: Notice) => void;
  onOpenAnnouncement: (ann: CleAnnouncement) => void;
}) {
  return <div className="communication-list">{items.map((item) => {
    if (item.kind === "notice") return <ActivityNotice key={item.key} notice={item.notice} snapshotNotices={snapshotNotices} onOpen={onOpenNotice} showSource={showSource} />;
    if (item.kind === "announcement") {
      const ann = item.announcement;
      return <button className="communication-row" key={item.key} type="button" onClick={() => onOpenAnnouncement(ann)}>
        <span className="communication-attention" aria-hidden="true" />
        <span className="communication-content"><strong>{ann.title}</strong><small>{courseDisplayName(ann.courseName)}{showSource && <span className="communication-source">CLE</span>}</small></span>
        <span className="communication-state"><time dateTime={ann.created}>{activityDateLabel(ann.created)}</time></span>
      </button>;
    }
    const message = item.message;
    return <AuthenticatedLink className="communication-row communication-message" key={item.key} href={cleMessageUrl(message.courseId)} target="_blank">
      <span className="communication-attention">未読</span>
      <span className="communication-content"><strong>{courseDisplayName(message.courseName)}</strong><small>本文を確認{showSource && <span className="communication-source">CLE</span>}</small></span>
      <span className="communication-state unread">{message.unreadCount}件</span>
    </AuthenticatedLink>;
  })}</div>;
}

async function openNoticePage(
  notice: Notice, notices: Notice[], onOpen: (notice: Notice) => void, onAvailabilityChange?: () => void,
) {
  const knownUrl = getKnownNoticeUrl(notice, notices);
  // Use the click's activation, including when lookup will need a network call.
  const detailWindow = window.open(knownUrl || "", "_blank");
  if (!detailWindow) throw new Error("新しいタブを開けませんでした。ブラウザのポップアップ設定を確認してください。");
  detailWindow.opener = null;
  if (knownUrl) {
    onOpen(notice);
    return;
  }
  detailWindow.document.title = "掲示を開いています";
  detailWindow.document.body.textContent = "掲示のリンクを確認しています…";
  try {
    await ensureKoanLogin();
    if (detailWindow.closed) return;
    const resolving = resolveNoticeUrl(notice, notices);
    onAvailabilityChange?.();
    const url = await resolving;
    if (detailWindow.closed) return;
    detailWindow.location.replace(url || BOARD_URL);
    if (url) onOpen(notice);
  } catch (error) {
    if (!detailWindow.closed) detailWindow.location.replace(BOARD_URL);
    throw error;
  } finally {
    onAvailabilityChange?.();
  }
}

function ActivityNotice({ notice, snapshotNotices, onOpen, showSource }: {
  showSource: boolean;
  notice: Notice; snapshotNotices: Notice[]; onOpen: (notice: Notice) => void;
}) {
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState("");
  const openNotice = async () => {
    setOpening(true);
    setOpenError("");
    try { await openNoticePage(notice, snapshotNotices, onOpen); }
    catch (error) { setOpenError(error instanceof Error ? error.message : String(error)); }
    finally { setOpening(false); }
  };
  const important = isUniversityImportant(notice);
  return <><button className={`communication-row${important ? " communication-important" : ""}`} type="button" disabled={opening} onClick={openNotice}>
    <span className="communication-attention" title={important ? "大学の重要指定" : undefined}>{important && <>重要<span className="sr-only">（大学の指定）</span></>}</span>
    <span className="communication-content"><strong>{notice.title}</strong><small>{[notice.genre, notice.department, notice.period].filter(Boolean).join(" / ")}{showSource && <span className="communication-source">KOAN</span>}</small></span>
    <span className="communication-state">{opening ? "取得中" : notice.unread && <span className="unread">未読</span>}</span>
  </button>{openError && <p className="inline-error" role="alert">{openError}</p>}</>;
}

const UpcomingChanges = memo(function UpcomingChanges({ changes, today, matchCourse, onSelectCourse }: {
  changes: ChangeItem[];
  today: string;
  matchCourse: (title: string) => CourseRegistration[];
  onSelectCourse: (code: string) => void;
}) {
  const upcoming = useMemo(() => upcomingChanges(changes, dateFromKey(today).getTime()).map(
    (change) => ({ change, course: matchCourse(change.course)[0] }),
  ), [changes, today, matchCourse]);
  if (!upcoming.length) return null;
  return <section className="upcoming-changes" aria-label="直近の休講・変更">
    <div className="section-heading"><h2>直近の休講・変更</h2><span className="changes-period">今後7日間</span></div>
    {upcoming.map(({ change, course }, i) => {
      const content = <><strong>{change.type}</strong><span>{change.course}<small>{change.date === "今週" ? "今週（日付未確定）" : change.date} {change.period && `${change.period.replace(/限$/, "")}限`}</small></span></>;
      return course ? <button type="button" className="upcoming-change-row" key={i} onClick={() => onSelectCourse(course.code)}>{content}</button> : <div className="upcoming-change-row" key={i}>{content}</div>;
    })}
  </section>;
});

type ReferenceFilters = { query: string; genre: string; scope: string };
type ReferenceNotice = {
  notice: Notice;
  score: number;
  important: boolean;
  benefit: ReturnType<typeof noticeBenefit>;
  key: string;
};

const ReferenceDesk = memo(function ReferenceDesk({
  allNotices, filters, loading, error, partial, loaded, onOpen, onAvailabilityChange,
}: {
  allNotices: Notice[];
  filters: { current: ReferenceFilters };
  loading: boolean;
  error: string;
  partial: string;
  loaded: boolean;
  onOpen: (notice: Notice) => void;
  onAvailabilityChange: () => void;
}) {
  const [query, setQuery] = useState(filters.current.query);
  const [genre, setGenre] = useState(filters.current.genre);
  const [scope, setScope] = useState(filters.current.scope);
  const deferredQuery = useDeferredValue(query);
  const { summary, rankedNotices } = useMemo(() => {
    const summary = { all: allNotices.length, unread: 0, attention: 0, important: 0, benefits: 0 };
    const rankedNotices = allNotices.map((notice): ReferenceNotice => {
      const score = attentionScore(notice);
      const important = isUniversityImportant(notice);
      const benefit = noticeBenefit(notice);
      if (notice.unread) summary.unread += 1;
      if (score >= 120) summary.attention += 1;
      if (important) summary.important += 1;
      if (benefit) summary.benefits += 1;
      return { notice, score, important, benefit, key: noticeKey(notice) };
    });
    rankedNotices.sort((a, b) => Number(b.important) - Number(a.important) || b.score - a.score);
    return { summary, rankedNotices };
  }, [allNotices]);
  const notices = useMemo(() => {
    const needle = deferredQuery.trim().toLowerCase();
    return rankedNotices.filter(({ notice, score, important, benefit }) => {
      if (genre && notice.genre !== genre) return false;
      if (scope === "unread" && !notice.unread) return false;
      if (scope === "important" && !important) return false;
      if (scope === "attention" && score < 120) return false;
      if (scope === "benefits" && !benefit) return false;
      return !needle || [notice.title, notice.department, notice.author].join(" ").toLowerCase().includes(needle);
    });
  }, [rankedNotices, deferredQuery, genre, scope]);
  const tabs = [
    ["important", "重要", summary.important],
    ["attention", "要確認", summary.attention],
    ["unread", "未読", summary.unread],
    ["benefits", "特典・謝礼", summary.benefits],
    ["all", "すべて", summary.all],
  ] as const;

  return (
    <div className="reference-page">
      <section className="notice-operations" aria-label="掲示の絞り込み">
        <div className="notice-scope-tabs" role="group" aria-label="状態で絞り込む">
          {tabs.map(([value, label, count]) => (
            <button
              aria-pressed={scope === value}
              className={scope === value ? "active" : ""}
              key={value}
              onClick={() => { filters.current.scope = value; setScope(value); }}
              type="button"
            >
              <span>{label}</span>
              <b>{count}</b>
            </button>
          ))}
        </div>
        <div className="notice-tools">
          <input aria-label="掲示を検索" value={query} onChange={(event) => { filters.current.query = event.target.value; setQuery(event.target.value); }} placeholder="掲示を検索" />
          <select aria-label="ジャンルで絞り込む" value={genre} onChange={(event) => { filters.current.genre = event.target.value; setGenre(event.target.value); }}>
            <option value="">全ジャンル</option>
            {GENRES.map((item) => <option key={item}>{item}</option>)}
          </select>
        </div>
      </section>

      <section className="notice-list-section" aria-label="掲示一覧">
        <NoticeList
          allNotices={allNotices}
          error={error}
          partial={partial}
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

const NoticeList = memo(function NoticeList({
  showBenefits,
  showReasons,
  allNotices,
  error,
  partial,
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
  partial: string;
  loaded: boolean;
  loading: boolean;
  notices: ReferenceNotice[];
  onOpen: (notice: Notice) => void;
  onAvailabilityChange: () => void;
}) {
  const [opening, setOpening] = useState("");
  const [openError, setOpenError] = useState("");
  const openNotice = async (notice: Notice) => {
    setOpening(noticeKey(notice));
    setOpenError("");
    try { await openNoticePage(notice, allNotices, onOpen, onAvailabilityChange); }
    catch (error) { setOpenError(error instanceof Error ? error.message : String(error)); }
    finally { setOpening(""); }
  };

  const { importantNotices, otherNotices } = useMemo(() => {
    const importantNotices: ReferenceNotice[] = [];
    const otherNotices: ReferenceNotice[] = [];
    for (const item of notices) (item.important ? importantNotices : otherNotices).push(item);
    return { importantNotices, otherNotices };
  }, [notices]);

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
      : !loaded && !notices.length
        ? (
          <EmptyState
            icon="inbox"
            title="まだ取得していません"
            description="右上の更新ボタンからKOANの掲示を読み込めます。"
            headingLevel={2}
            variant="normal"
          />
        )
        : !notices.length
          ? (
            <EmptyState
              icon={allNotices.length ? "search" : "inbox"}
              title={allNotices.length ? "条件に一致する掲示はありません" : "掲示はありません"}
              description={allNotices.length ? "検索キーワードや絞り込み条件を変更してください。" : undefined}
              headingLevel={2}
              variant="normal"
            />
          )
          : null;
  if (state) return state;
  const showGroups = Boolean(importantNotices.length && otherNotices.length);
  const renderRows = (items: ReferenceNotice[]) => items.map(({ notice, key, score, important, benefit }) => {
    const openingThis = opening === key;
    return (
      <button
        className={[
          "notice-row",
          notice.unread ? "unread" : "",
          important ? "important" : "",
        ].filter(Boolean).join(" ")}
        type="button"
        disabled={Boolean(opening)}
        onClick={() => openNotice(notice)}
        key={key}
      >
        <div className="notice-content">
          <div className="notice-row-meta">
            <span className="notice-chip genre-chip">{notice.genre}</span>
            {notice.unread && <span className="notice-chip state-chip">未読</span>}
            {important && <span className="notice-chip state-chip important-chip" title="大学の重要指定">重要</span>}
            {!showReasons && !important && score >= 120 && <span className="notice-chip candidate-chip" title={noticeAttentionReason(notice)}>要確認</span>}
            {notice.isNew && <span className="notice-chip state-chip">新着</span>}
            {openingThis && <span className="notice-chip state-chip">取得中</span>}
          </div>
          <h3 title={notice.title}>{notice.title}</h3>
          <p>{[notice.department, notice.author].filter(Boolean).join(" / ") || "発信元未取得"}</p>
          {showReasons && score >= 120 && <p className="notice-candidate-reason">候補の理由：{noticeAttentionReason(notice)}</p>}
          {showBenefits && benefit && <p className="notice-benefit-reason">{benefit.label}</p>}
        </div>
        <time>{notice.period || "期間未取得"}</time>
      </button>
    );
  });

  return (
    <div className="notice-list">
      {openError && <p className="inline-error" role="alert">{openError}</p>}
      {showGroups ? (
        <>
          <div className="notice-group-heading">
            <h2>重要</h2>
            <span>{importantNotices.length}件</span>
          </div>
          {renderRows(importantNotices)}
          <div className="notice-group-heading secondary">
            <h2>その他の掲示</h2>
            <span>{otherNotices.length}件</span>
          </div>
          {renderRows(otherNotices)}
        </>
      ) : renderRows(notices)}
    </div>
  );
});

export default App;
