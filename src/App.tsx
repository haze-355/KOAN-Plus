import { fingerprint } from "./cle-crawl";
import { courseSlots, courseTeacherRoom, indexChanges, matchesScheduleChange, normalizeCourseTitle, periodNumber, sameSubject, weekdayForChange } from "./course-display";
import { withoutInlineHandlers } from "./parser-html";
import { Collapsible, DialogClosing, DialogPresence, loadingRef, useResultReveal, useSelectionIndicator } from "./motion";
import { noticeRowMinHeight, useNoticeWindow } from "./useNoticeWindow";
import { maxPreviewRows, periodTimes, previewCounts } from "./home-layout";
import { useNavigation } from "./useNavigation";
import { isBoardGenre, isOpenSurvey } from "./koan-labels";
import { useLocale, type Message } from "./i18n";
import { buildCourseNames } from "./course-names";
import { EmptyIllustration, type IllustrationName } from "./EmptyIllustration";
import { PokehanInfo } from "./PokehanInfo";
import { MfaTransfer } from "./LazyMfaTransfer";
import settingsDevice from "./settings-assets/device.svg";
import shieldIcon from "./settings-assets/7.svg";
import folderIcon from "./settings-assets/15.svg";
import { isAuthenticationError } from "./request-error";
import { showTabTransition } from "./tabTransition";
import { AppBrand } from "./AppBrand";
import { useCredentialCheck } from "./useCredentialCheck";
import {
  createContext,
  useContext,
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
  createNoticeUrlLookup,
  getKnownNoticeUrl,
  getLightRetryAt, FUTURE_CHANGES_REFRESH_TTL_MS, FUTURE_SCHEDULE_REFRESH_TTL_MS, LIGHT_REFRESH_TTL_MS, SCHEDULE_REFRESH_TTL_MS, SURVEYS_REFRESH_TTL_MS,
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
  registeredCleIds,
  createCleCourseResolver,
  type CleData,
  type CleCourse,
  type CleTask,
  type CleAnnouncement,
  type CleMaterial,
  type CleMaterialList,
  cleMessageUrl,
  cleCourseUrl,
  cleTaskUrl,
  DownloadStatusUnknown,
  downloadCourseMaterial,
  downloadCourseMaterialBatch,
  fetchCourseMaterials,
  getCachedCourseMaterials,
  isMaterialCacheFresh,
  isCleCacheFresh,
  getCleRetryAt, CLE_COURSES_TTL_MS, CLE_TASKS_TTL_MS, CLE_MESSAGES_TTL_MS, CLE_TASK_STATUSES_TTL_MS, CLE_ANNOUNCEMENTS_TTL_MS,
  refreshCle,
} from "./cle";
import {
  clearCacheGroups, cacheGroups, selectedCacheKeys, type CacheGroup, materialStarts, recordMaterialStarts,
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
  readCredentialEdit,
  claimDashboardRefresh,
  deleteAuthSettings,
  deleteMfaSettings,
  ensureCleLogin,
  ensureKoanLogin,
  releaseGradeTabs,
  reconnectAfterMfa,
  academicLinkUrl,
  prepareAcademicConnection,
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
import ThemeToggleControl, { applyTheme, loadTheme, saveTheme } from "./ThemeToggle";
import { DisplayLanguageSetting } from "./DisplayLanguageSetting";
import { useEscapeKey } from "./useEscapeKey";
import { activityDateLabel } from "./activity";
import { isUniversityImportant, noticeAttentionReason, upcomingChanges } from "./dashboard";
import { needsMessageRecoveryUpgrade } from "./cle";
import { cleCacheIssue, cleCollectionIssue } from "./cle-status";
import { noticeBenefit } from "./notice-benefits";
import { communicationItems, courseNoticeTargets, homeCommunicationFeed, isPersonalContact, noticeCategory, type CommunicationItem } from "./communications";
import {
  prepareTaskList, filterTaskList, taskGroup, taskKey, isNewUndated, updateFirstSeen, homeTasks, selectTasks, taskDeadline, taskStatus,
  type FirstSeen, type TaskStatusFilter,
} from "./task-list";
import { matchesSearch, searchTerms } from "./search";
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

type SyncKind = "normal" | "partial" | "error";

function useSyncStatus() {
  const [state, setState] = useState<{ text: string; kind: SyncKind }>({ text: "", kind: "normal" });
  const report = useCallback((text: string, kind: SyncKind = "normal") => setState({ text, kind }), []);
  return [state.text, report, state.kind] as const;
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

type DownloadFeedback = {
  errors: Map<string, string | null>;
  lastFailure?: string;
  startedKeys?: Set<string>;
  lastStarted?: string;
  batch?: { started: number; failedPaths: Map<string, string>; uncertain: boolean };
};

function downloadKey(list: CleMaterialList) {
  return JSON.stringify([list.ownerHash, list.courseId]);
}

function materialVersion(list: CleMaterialList, item: CleMaterial) {
  // Embedded file IDs can include a URL. Keep only a compact version fingerprint in history.
  return fingerprint(JSON.stringify([list.ownerHash, list.courseId, item.id, item.sourceModified || item.addedAt, item.size]));
}

// The browser acknowledges initiation only. Never record an uncertain response.
function rememberStarts(list: CleMaterialList, items: CleMaterial[], previous?: Set<string>) {
  const keys = items.map(item => materialVersion(list, item));
  if (list.ownerHash && keys.length) recordMaterialStarts(keys);
  return new Set([...(previous ?? []), ...keys]);
}

function batchEntries(course: CourseSummary, list: CleMaterialList) {
  const usedPaths = new Set<string>();
  const courseFolder = safeDownloadName(course.koan.title) || "CLE資料";
  return list.materials.map((material, index) => {
    const basePath = [courseFolder, ...material.folderPath, material.fileName]
      .map(safeDownloadName).filter(Boolean).join("/") || `material-${index + 1}`;
    const filePath = uniqueDownloadPath(basePath, usedPaths);
    usedPaths.add(filePath);
    return { material, filePath };
  });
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

type AppView = "dashboard" | "courses" | "tasks" | "reference" | "grades" | "settings";

const appViews = {
  dashboard: "ホーム",
  courses: "授業",
  tasks: "課題",
  reference: "掲示",
  grades: "成績",
  settings: "設定",
} as const satisfies Record<AppView, Message>;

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
  const closing = useContext(DialogClosing);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (closing) return;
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

    const initialFocus = dialog.querySelector<HTMLElement>("[data-initial-focus]") || focusableElements()[0] || dialog;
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
  }, [closing]);

  useEscapeKey(closing ? undefined : onDismiss);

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
        {/* Remove keys and QR codes immediately, even while the backdrop fades. */}
        {closing && className === "mfa-wizard-modal" ? null : children}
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
const RECENT_SYNC_RESULT = "前回の確認結果を表示中";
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

type NavigationState = {
  view: AppView;
  selectedCourseCode: string;
  courseTab?: typeof courseTabs[number]["id"];
  tasks: typeof defaultTaskOptions;
  reference: ReferenceFilters;
  choice?: { today: string; date: string };
  contactScope: keyof typeof contactScopes;
  showCommunications: boolean;
  gradeTab: typeof gradeTabs[number]["id"];
  selectedGroup: string;
  dataOpen: boolean;
  announcement?: Pick<CleAnnouncement, "courseId" | "id">;
};

const NavigationContext = createContext<ReturnType<typeof useNavigation<NavigationState>> | null>(null);

function sameFirstSeen(left: FirstSeen, right: FirstSeen) {
  if (left === right) return true;
  const keys = Object.keys(right);
  return keys.length === Object.keys(left).length && keys.every(key => left[key] === right[key]);
}

function App({ initialView = "dashboard", unverifiedStart = false }: { initialView?: AppView; unverifiedStart?: boolean }) {
  const { t, msg, dates } = useLocale();
  const fmtTime = (value?: string | null) => value && Number.isFinite(Date.parse(value)) ? dates.time.format(new Date(value)) : t("未取得");
  const [theme, setTheme] = useState(loadTheme);

  const toggleTheme = useCallback(() => {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    applyTheme(next);
    saveTheme(next);
  }, [theme]);

  const cacheRaw = useRef<Partial<Record<CacheKey, string | null>>>({});
  const initialCache = (key: CacheKey) => {
    const raw = readCacheRaw(key);
    cacheRaw.current[key] = raw;
    return raw ?? null;
  };
  const [storedData, setData] = useState(() => validateKoanCache(loadCache(initialCache(KOAN_CACHE_KEY))) ?? EMPTY);
  const [koanPreview, setKoanPreview] = useState<Partial<KoanData> | null>(null);
  const data = useMemo(() => ({ ...visibleKoanData(storedData), ...koanPreview }), [storedData, koanPreview]);
  const dataRef = useRef(storedData);
  dataRef.current = storedData;
  const [loading, setLoading] = useState(false);
  const [storedCleData, setCleData] = useState(() => validateCleCache(loadCleCache(initialCache(CLE_CACHE_KEY))) ?? EMPTY_CLE_DATA);
  const [clePreview, setClePreview] = useState<Partial<CleData> | null>(null);
  const committedCle = useMemo(() => visibleCleData(storedCleData), [storedCleData]);
  const cleData = useMemo(() => clePreview ? { ...committedCle, ...clePreview } : committedCle, [committedCle, clePreview]);
  const syncingCleTab = useRef<number | undefined>(undefined);
  const cleDataRef = useRef(storedCleData);
  cleDataRef.current = storedCleData;
  const [cleLoading, setCleLoading] = useState(false);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [snapshotStatus, setSnapshotStatus, snapshotKind] = useSyncStatus();
  const [koanLiveStatus, setStatus, koanKind] = useSyncStatus();
  const status = koanLiveStatus || data.warnings?.join(" / ") || "";
  const [cleLiveStatus, setCleStatus, cleKind] = useSyncStatus();
  const cachedCleStatus = useMemo(() => cleCacheIssue(cleData), [cleData]);
  const cleStatus = cleKind === "normal" && !cleLoading && cachedCleStatus ? cachedCleStatus : cleLiveStatus;
  const [progress, setProgress] = useState("");
  const navigation = useNavigation<NavigationState>({
    view: initialView, selectedCourseCode: "", tasks: defaultTaskOptions,
    reference: { query: "", genre: "", scope: "all" },
    contactScope: "all", showCommunications: false, gradeTab: "categories", selectedGroup: "", dataOpen: false,
  });
  const { state: { view, selectedCourseCode, announcement }, navigate, close, restoration } = navigation;
  const currentView = useRef(view);
  currentView.current = view;
  const firstSeen = useMemo(() => {
    const { ownerHash, tasks, tasksUpdatedAt } = committedCle;
    const partial = !tasksUpdatedAt || Boolean(cleCollectionIssue(committedCle, "tasks"));
    if (partial && !tasks.length) return null;
    const previous = loadTaskFirstSeen(ownerHash);
    const current = updateFirstSeen(tasks, previous, Date.now());
    const next = partial ? { ...previous, ...current } : current;
    return { ownerHash, next, changed: !previous || !sameFirstSeen(previous, next) };
  }, [committedCle]);
  const [seen, setSeen] = useState<FirstSeen>(() => firstSeen?.next ?? {});
  useEffect(() => {
    if (!firstSeen) return;
    const { next, changed, ownerHash } = firstSeen;
    if (changed) saveTaskFirstSeen(next, ownerHash);
    setSeen(old => sameFirstSeen(old, next) ? old : next);
  }, [firstSeen]);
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
  const priorityCourseCode = useRef(selectedCourseCode);
  priorityCourseCode.current = selectedCourseCode;
  const courseTrigger = useRef<HTMLButtonElement>(null);
  const selectCourse = useCallback((code: string, trigger: HTMLButtonElement) => {
    if (code === selectedCourseCode) return;
    courseTrigger.current = trigger;
    navigate({ view: view === "tasks" ? "courses" : view, selectedCourseCode: code, courseTab: undefined });
  }, [navigate, view, selectedCourseCode]);
  const closeCourse = useCallback(() => {
    close(state => Boolean(state.selectedCourseCode));
  }, [close]);
  const lastCourse = useRef(selectedCourseCode);
  useLayoutEffect(() => {
    if (lastCourse.current && !selectedCourseCode && courseTrigger.current?.isConnected) {
      courseTrigger.current.focus({ preventScroll: true });
    }
    lastCourse.current = selectedCourseCode;
  }, [selectedCourseCode]);
  const changeView = useCallback((next: AppView) => {
    if (next === view) return;
    navigate({ view: next, selectedCourseCode: "", courseTab: undefined,
      choice: undefined, contactScope: "all", showCommunications: false,
      gradeTab: "categories", selectedGroup: "", dataOpen: false });
  }, [navigate, view]);
  const showUndated = useCallback(() => {
    navigate({ view: "tasks", tasks: { ...defaultTaskOptions, status: "undated" } });
  }, [navigate]);
  const showNotices = useCallback(() => changeView("reference"), [changeView]);
  const showTasks = useCallback(() => {
    navigate({ view: "tasks", selectedCourseCode: "", courseTab: undefined, tasks: defaultTaskOptions });
  }, [navigate]);
  const openAnnouncement = useCallback(({ courseId, id }: CleAnnouncement) =>
    navigate({ announcement: { courseId, id } }), [navigate]);
  const closeAnnouncement = useCallback(() => close(state => Boolean(state.announcement)), [close]);
  const [storedGradesData, setGradesData] = useState<GradeData | null>(null);
  const gradesData = useMemo(() => storedGradesData?.ownerHash && data.ownerHash && storedGradesData.ownerHash !== data.ownerHash ? null : storedGradesData, [storedGradesData, data.ownerHash]);
  const gradesDataRef = useRef(storedGradesData);
  gradesDataRef.current = storedGradesData;
  const requestedSyncs = useRef(new Set<SyncTarget>());
  const [syncFeedback, setSyncFeedback] = useState<Partial<Record<SyncTarget, Message | "">>>({});
  // Each queued source stays pending until the scheduler starts it or decides to skip it.
  const [initialChecks, setInitialChecks] = useState<SyncTarget[]>(["dashboard", "grades", "reference"]);
  const finishInitialCheck = useCallback((target: SyncTarget) => {
    setInitialChecks(checks => checks.includes(target) ? checks.filter(item => item !== target) : checks);
  }, []);
  const [activeSyncs, setActiveSyncs] = useState<SyncTarget[]>([]);
  const [gradesLoading, setGradesLoading] = useState(false);
  const [gradesStatus, setGradesStatus, gradesKind] = useSyncStatus();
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
  const selectedAnnouncement = announcement && cleData.announcements?.find(item =>
    item.id === announcement.id && item.courseId === announcement.courseId);
  const [materialCourse, setMaterialCourse] = useState<CourseSummary | null>(null);
  const [materialList, setMaterialList] = useState<CleMaterialList | null>(null);
  const [materialLoading, setMaterialLoading] = useState(false);
  const [materialError, setMaterialError] = useState("");
  const [downloadFeedback, setDownloadFeedback] = useState(new Map<string, DownloadFeedback>());
  const [activeDownload, setActiveDownload] = useState<{ key: string; id?: string; count?: number } | null>(null);
  const materialsBusy = Boolean(activeDownload);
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
    const title = pageTitleRef.current;
    if (!title) return;
    // Focus after layout but before paint. Don't steal focus from a control
    // that the user or a dialog has already focused in the meantime.
    const previous = document.activeElement;
    const observer = new ResizeObserver(() => {
      observer.disconnect();
      if (document.activeElement === previous) title.focus();
    });
    observer.observe(title);
    return () => observer.disconnect();
  }, [view]);

  useEffect(() => {
    const refreshAuthSettings = () => {
      void loadAuthSettings().then((settings) => {
        if (!settings.configured || !settings.enabled) setInitialChecks(checks => checks.length ? [] : checks);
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
    onCourses?: (courses: CourseRegistration[]) => void,
  ): Promise<KoanData | null> => {
    let active = true;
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
        onPreview: patch => {
          if (!active || dataRef.current !== data) return;
          if (patch.courses) onCourses?.(patch.courses);
          setKoanPreview(previous => ({ ...previous, ...patch }));
        },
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
        writeFailure ? "error" : next.warnings?.length ? "partial" : "normal",
      );
      return visibleKoanData(next);
    } catch (error) {
      setStatus(initialLogin.current === "failed"
        ? ONBOARDING_LOGIN_FAILED
        : error instanceof Error ? error.message : String(error), "error");
      return null;
    } finally {
      active = false;
      setKoanPreview(null);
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
          setCleStatus("KOANログインが完了しなかったため、CLE更新を中止しました", "error");
          return undefined;
        }
        setCleStatus("ログイン状態を確認しています");
      }
      const auth = verifiedTabId === undefined ? await ensureCleLogin() : { tabId: verifiedTabId, loginStarted: false };
      syncingCleTab.current = auth.tabId;
      const activeCourses = await activeCoursesTask;
      if (auth.loginStarted) setCleStatus("自動ログイン完了 / データを取得しています");
      else setCleStatus("データを取得しています");
      const focus = () => ({
        tasks: currentView.current === "tasks",
        courseCode: currentView.current === "dashboard" || currentView.current === "courses" ? priorityCourseCode.current : "",
      });
      const onPreview = (patch: Partial<CleData>) => {
        if (cleDataRef.current === cleData) setClePreview(previous => ({ ...previous, ...patch }));
      };
      const refresh = (tabId?: number, bypassBackoff = false) => refreshCle(cleData, tabId, value => {
        if (value) setCleStatus(value);
      }, false, {
        refreshRecent, focus, onPreview, bypassBackoff,
        activeCourses: activeCourses.map(({ code, title, year }) => ({ code, title, year })),
      });
      let next;
      try {
        next = await refresh(auth.tabId);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/別の画面|1分後|待機中|再試行できます/.test(message)) throw error;
        if (!isAuthenticationError(error)) throw error;
        setCleStatus("セッションを再認証しています");
        syncingCleTab.current = undefined;
        setClePreview(null);
        const refreshedAuth = await refreshCleLogin();
        syncingCleTab.current = refreshedAuth.tabId;
        next = await refresh(refreshedAuth.tabId, true);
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
        writeFailure ? "error" : next.warnings?.length ? "partial" : "normal",
      );
      // Progressive pagination is useful work, not a failed attempt. Continue
      // the remaining courses promptly; back off when no progress is possible.
      return !next.warnings?.length || next.updatedAt !== cleData.updatedAt ||
        Object.keys(next.announcementCourses || {}).length > Object.keys(cleData.announcementCourses || {}).length ||
        (next.taskStatusPendingCount || 0) < (cleData.taskStatusPendingCount || 0) ||
        (next.messagesPendingCount || 0) < (cleData.messagesPendingCount || 0) ||
        Boolean(next.messagesNextPage && next.messagesNextPage !== cleData.messagesNextPage);
    } catch (error) {
      setCleStatus(error instanceof Error ? error.message : String(error), "error");
      return false;
    } finally {
      syncingCleTab.current = undefined;
      setClePreview(null);
      setCleLoading(false);
    }
  }, [recordCacheWrite]);

  const openMaterials = useCallback(async (course: CourseSummary, force = false) => {
    if (!course.cleCourse || materialsBusy) return;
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
    const cacheCanBeShownWithoutRefresh = Boolean(
      !force && cached && isMaterialCacheFresh(cached),
    );
    setMaterialLoading(!cacheCanBeShownWithoutRefresh);
    if (cacheCanBeShownWithoutRefresh) return;

    try {
      // A cached list is useful even when CLE needs to reconnect. Show it
      // immediately and let the refresh continue behind the list.
      const courseId = course.cleCourse.courseId;
      const read = (tabId?: number) => fetchCourseMaterials(courseId, tabId, force, materials => {
        if (requestId !== materialRequestId.current) return;
        setMaterialList({ courseId, materials, complete: false, updatedAt: "" });
      });
      // A running sync already verified this tab. Never retain it past that sync.
      const verified = syncingCleTab.current;
      const tabId = verified ?? (await ensureCleLogin()).tabId;
      if (requestId !== materialRequestId.current) return;
      let result;
      try {
        result = await read(tabId);
      } catch (error) {
        if (verified === undefined || !isAuthenticationError(error)) throw error;
        if (requestId !== materialRequestId.current) return;
        setMaterialList(cached);
        const auth = await ensureCleLogin();
        if (requestId !== materialRequestId.current) return;
        result = await read(auth.tabId);
      }
      if (requestId !== materialRequestId.current) return;
      setMaterialList(result);
      setMaterialError(
        result.complete === false
          ? result.warnings?.join(" / ") || "資料一覧の一部を取得できませんでした。"
          : "",
      );
    } catch (error) {
      if (requestId === materialRequestId.current) {
        setMaterialList(cached);
        setMaterialError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (requestId === materialRequestId.current) setMaterialLoading(false);
    }
  }, [materialsBusy, materialLoading, materialCourse]);

  const downloadMaterial = useCallback(async (list: CleMaterialList, material: CleMaterial) => {
    if (materialsBusy) return;
    const key = downloadKey(list);
    const previous = downloadFeedback.get(key);
    const errors = new Map(previous?.errors);
    const batch = previous?.batch;
    const failedPaths = new Map(batch?.failedPaths);
    const retryPath = failedPaths.get(material.id);
    let updatedBatch = batch;
    setActiveDownload({ key, id: material.id });
    try {
      await downloadCourseMaterial(material, retryPath);
      errors.delete(material.id);
      if (batch && failedPaths.delete(material.id)) {
        updatedBatch = { ...batch, failedPaths, started: batch.started + 1 };
      }
    } catch (error) {
      if (error instanceof DownloadStatusUnknown) {
        errors.set(material.id, null);
        if (batch && failedPaths.delete(material.id)) updatedBatch = { ...batch, failedPaths, uncertain: true };
      } else errors.set(material.id, error instanceof Error ? error.message : String(error));
    } finally {
      const startedKeys = errors.has(material.id) ? previous?.startedKeys : rememberStarts(list, [material], previous?.startedKeys);
      setDownloadFeedback(current => new Map(current).set(key, {
        startedKeys,
        errors, lastFailure: errors.has(material.id) ? material.id : undefined,
        lastStarted: errors.has(material.id) ? undefined : material.id,
        batch: updatedBatch,
      }));
      setActiveDownload(null);
    }
  }, [materialsBusy, downloadFeedback]);

  const downloadAllMaterials = useCallback(async (course: CourseSummary, list: CleMaterialList, retry: boolean, ids?: Set<string>) => {
    if (!list.materials.length || materialsBusy) return;
    const key = downloadKey(list);
    const previous = downloadFeedback.get(key);
    const priorBatch = retry ? previous?.batch : undefined;
    // Keep the original destination even for duplicate file names and reordered lists.
    const entries = retry ? list.materials.flatMap(material => {
      const filePath = priorBatch?.failedPaths.get(material.id);
      return filePath ? [{ material, filePath }] : [];
    }) : batchEntries(course, list).filter(({ material }) => !ids || ids.has(material.id));
    if (!entries.length) return;
    const failedPaths = new Map<string, string>();
    const errors = new Map(previous?.errors);
    let startedKeys = previous?.startedKeys;
    let started = priorBatch?.started ?? 0;
    let uncertain = priorBatch?.uncertain ?? false;
    setActiveDownload({ key, count: entries.length });
    try {
      // The extension worker accepts at most 500 files in a single message.
      for (let offset = 0; offset < entries.length; offset += 500) {
        const chunk = entries.slice(offset, offset + 500);
        for (const { material } of chunk) errors.delete(material.id);
        const result = await downloadCourseMaterialBatch(chunk);
        const failures = new Map(result.failed.map(item => [item.fileName, item.error]));
        if (result.started + failures.size !== chunk.length ||
            failures.size !== result.failed.length ||
            chunk.filter(entry => failures.has(entry.filePath)).length !== failures.size) {
          uncertain = true;
          break;
        }
        started += result.started;
        startedKeys = rememberStarts(list, chunk.filter(entry => !failures.has(entry.filePath)).map(entry => entry.material), startedKeys);
        for (const { material, filePath } of chunk) {
          if (failures.has(filePath)) {
            failedPaths.set(material.id, filePath);
            errors.set(material.id, failures.get(filePath)!);
          } else errors.delete(material.id);
        }
      }
    } catch {
      // An interrupted reply can still mean that downloads started in the browser.
      uncertain = true;
    } finally {
      setDownloadFeedback(current => new Map(current).set(key, { errors, startedKeys, batch: { started, failedPaths, uncertain } }));
      setActiveDownload(null);
    }
  }, [materialsBusy, downloadFeedback]);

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
        setSyncFeedback((previous) => ({ ...previous, dashboard: "保存済みを表示中 · 自動で再試行" }));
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
      // CLE needs the course scope, not all eight weeks of KOAN navigation.
      let coursesReady!: (courses: CourseRegistration[]) => void;
      const earlyCourses = new Promise<CourseRegistration[]>(resolve => { coursesReady = resolve; });
      const koanTask = sources.koan ? updateKoan(refreshRecent, koanAuth, coursesReady) : Promise.resolve(null);
      const activeCoursesTask = !sources.koan || isSyncFresh(cachedKoan.coursesUpdatedAt, COURSES_REFRESH_TTL_MS)
        ? Promise.resolve(cachedKoan.courses)
        : Promise.race([earlyCourses, koanTask.then(refreshed => refreshed?.courses ?? cachedKoan.courses)]);

      const [koan, cle] = await Promise.all([
        koanTask,
        sources.cle ? updateCle(refreshRecent, activeCoursesTask, koanAuthBeforeCle, loginStatus?.cleTabId) : undefined,
      ]);
      return { koan: sources.koan ? Boolean(koan && !koan.warnings?.length) : undefined, cle };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (sources.koan) setStatus(message, "error");
      if (sources.cle) setCleStatus(message, "error");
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
      if (sources.koan) setStatus(`ログイン状態を確認できませんでした: ${message}`, "error");
      if (sources.cle) setCleStatus(`ログイン状態を確認できませんでした: ${message}`, "error");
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
        writeFailure ? "error" : visibleKoanData(next).snapshotComplete === false ? "partial" : "normal",
      );
      return visibleKoanData(next).snapshotComplete !== false;
    } catch (error) {
      setSnapshotStatus(error instanceof Error ? error.message : String(error), "error");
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
      setGradesStatus(writeFailure || "更新しました", writeFailure ? "error" : "normal");
      return true;
    } catch (error) {
      setGradesStatus(error instanceof Error ? error.message : String(error), "error");
      return false;
    } finally {
      await releaseGradeTabs().catch(() => {});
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
      setGradesStatus(`ログイン状態を確認できませんでした: ${message}`, "error");
      return;
    } finally {
      authCheckLock.current = false;
      setAuthChecking(false);
    }
    return executeGradesUpdate(prepared.loginStatus?.koanTabId);
  }, [executeGradesUpdate, prepareAuthenticatedAction]);

  // Reuse the raw fingerprint used to hydrate each resource. Invalid writes
  // and removals from another tab do not discard the last usable data in memory.
  const adoptSharedCache = useCallback((targetKey?: CacheKey, includeGrades = false) => {
    for (const key of targetKey ? [targetKey] : CACHE_KEYS) {
      if (key === GRADES_CACHE_KEY && !includeGrades && currentView.current !== "grades") continue;
      if (unsavedResources.current.has(key)) continue;
      const raw = readCacheRaw(key);
      if (raw === undefined || raw === cacheRaw.current[key]) continue;
      cacheRaw.current[key] = raw;
      if (key === KOAN_CACHE_KEY) {
        const next = validateKoanCache(loadCache(raw));
        if (!next) continue;
        if (next.lightUpdatedAt !== dataRef.current.lightUpdatedAt) {
          setStatus(next.warnings?.length ? `一部未取得です: ${next.warnings.join(" / ")}` : "", next.warnings?.length ? "partial" : "normal");
        }
        if (next.snapshotUpdatedAt !== dataRef.current.snapshotUpdatedAt) setSnapshotStatus("");
        dataRef.current = next;
        setData(next);
      } else if (key === CLE_CACHE_KEY) {
        const next = validateCleCache(loadCleCache(raw));
        if (!next) continue;
        cleDataRef.current = next;
        setCleData(next);
        setCleStatus(next.warnings?.length ? `一部未取得です: ${next.warnings.join(" / ")}` : "", next.warnings?.length ? "partial" : "normal");
      } else {
        const next = validateGradesCache(loadGradesCache(raw));
        if (!next) continue;
        gradesDataRef.current = next;
        setGradesData(next);
        setGradesStatus("");
      }
    }
  }, []);

  useLayoutEffect(() => {
    if (view === "grades") adoptSharedCache(GRADES_CACHE_KEY);
  }, [view, adoptSharedCache]);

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

  const dashboardRetryTimes = useCallback((manual: boolean, explicitRetry: boolean, loginApproved: boolean, retryAt: number) => {
    const failures = dashboardFailureFallback.current ?? readDashboardFailures(readDashboardSyncState());
    const sharedCooldown = explicitRetry ? retryAt : syncRetryAt("dashboard", true);
    const sourceRetryAt = (source: DashboardSource, resourceRetryAt: number) => {
      const failure = failures?.[source];
      const ownRetryAt = failure
        ? failure.failedAt + MANUAL_REFRESH_TTL_MS * (explicitRetry ? 1 : 2 ** Math.min(failure.count, 6))
        : 0;
      const recoveryUpgrade = source === "cle" && !failure && needsMessageRecoveryUpgrade(cleDataRef.current);
      // Keep the full scheduler floor for failing sources and old records
      // without source attribution. A healthy peer keeps the shared cooldown.
      const sharedRetryAt = loginApproved || recoveryUpgrade ? 0
        : failure || !failures ? retryAt : sharedCooldown;
      return Math.max(resourceRetryAt, ownRetryAt, sharedRetryAt);
    };
    return {
      koan: isKoanCacheFresh(dataRef.current, manual) ? Infinity : sourceRetryAt("koan", getLightRetryAt()),
      cle: isCleCacheFresh(cleDataRef.current, manual) ? Infinity : sourceRetryAt("cle", getCleRetryAt()),
    };
  }, []);

  const requestSync = useCallback(async (target: SyncTarget, manual = false, loginApproved = false, scheduled = false) => {
    if (manual) requestedSyncs.current.add(target);
    const feedback = (message: Message | "") => setSyncFeedback((previous) => ({ ...previous, [target]: message }));
    if (navigator.onLine === false) {
      if (manual) feedback("保存済みを表示中 · 接続後に自動更新");
      return;
    }
    let attemptStarted = false;
    const acquired = await coordinateSync(async () => {
      adoptSharedCache(undefined, target === "grades");
      if (!syncIsDue(target, manual)) {
        requestedSyncs.current.delete(target);
        if (manual) feedback(RECENT_SYNC_RESULT);
        return;
      }
      const now = Date.now();
      const explicitRetry = manual && !scheduled;
      const retryAt = syncRetryAt(target, explicitRetry);
      let sources: DashboardSources | null = null;
      let blocked: boolean;
      if (target === "dashboard") {
        const readyAt = dashboardRetryTimes(manual, explicitRetry, loginApproved, retryAt);
        sources = {
          koan: readyAt.koan <= now,
          cle: readyAt.cle <= now,
        };
        blocked = !sources.koan && !sources.cle;
      } else {
        const resourceRetryAt = target === "grades" ? getGradesRetryAt() : getSnapshotAvailability().blockedUntil;
        blocked = Math.max(resourceRetryAt, retryAt) > now && !loginApproved;
      }
      if (blocked) {
        if (manual) feedback("保存済みを表示中 · 自動で再試行");
        return;
      }
      requestedSyncs.current.delete(target);
      feedback("");
      await withStorageLock(SYNC_STATE_KEY, () => startSyncAttempt(target));
      attemptStarted = true;
      finishInitialCheck(target);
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
      if (target === "grades") setGradesStatus(message, "error");
      else if (target === "reference") setSnapshotStatus(message, "error");
      else setStatus(message, "error");
      // Authentication or extension messaging may fail before a resource starts.
      if (manual) requestedSyncs.current.add(target);
      if (!attemptStarted) await withStorageLock(SYNC_STATE_KEY, () => finishSyncAttempt(target, false));
      return true;
    });
    if (!acquired && manual) feedback("別の更新中 · 完了後に自動確認");
  }, [finishInitialCheck, dashboardRetryTimes, adoptSharedCache, executeGradesUpdate, executeUpdate, recordDashboardResult, runUpdate, syncIsDue, syncSnapshot, updateGrades]);

  const update = useCallback(() => void requestSync("dashboard", true), [requestSync]);

  const currentSyncTarget: SyncTarget = view === "reference" ? "reference" : view === "grades" ? "grades" : "dashboard";
  useAutoSync(async () => {
    if (showManualLoginModal || authCheckLock.current) return;
    const targets = [...new Set<SyncTarget>([...requestedSyncs.current, currentSyncTarget, "dashboard", "grades", "reference"])];
    for (const target of targets) {
      if (initialLogin.current === "failed") {
        setInitialChecks(checks => checks.length ? [] : checks);
        break;
      }
      if (document.visibilityState === "hidden" || navigator.onLine === false) break;
      const manual = requestedSyncs.current.has(target);
      if (!manual && !autoSyncEnabled.current) continue;
      try {
        if (manual || syncIsDue(target, false)) await requestSync(target, manual, false, true);
      } finally {
        finishInitialCheck(target);
      }
    }
  }, `${currentSyncTarget}:${Boolean(authSettings?.configured && authSettings.enabled)}`);

  const awaitingCheck = (target: SyncTarget) => !isOffline && !showManualLoginModal &&
    initialChecks.includes(target) && (authSettings === undefined || autoSyncEnabled.current);
  const dashboardPending = awaitingCheck("dashboard");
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
    let interval: number | undefined;
    const resetTimer = () => {
      window.clearInterval(interval);
      if (document.visibilityState !== "hidden") {
        interval = window.setInterval(refreshSnapshotAvailability, snapshotBlocked ? 15_000 : 30_000);
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState !== "hidden") refreshSnapshotAvailability();
      resetTimer();
    };
    const onStorage = (event: StorageEvent) => {
      if (document.visibilityState !== "hidden" &&
        /^koan-plus-(?:snapshot-|notice-resolve-lease-|sync-state-|grades-|light-refresh-|cle-refresh-)/.test(event.key ?? "")) refreshSnapshotAvailability();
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
    ? t("別の画面で掲示を同期中です")
    : snapshotAvailability?.reason === "resolving"
      ? t("掲示を検索中です")
      : snapshotAvailability?.reason === "completed"
        ? msg.updated(fmtTime(data.snapshotUpdatedAt))
        : msg.retryMinutes(snapshotWaitMinutes);
  const markNoticeRead = useCallback(async (openedNotice: Notice) => {
    const openedKey = noticeKey(openedNotice);
    if (!openedNotice.unread && !dataRef.current.notices.some((notice) => notice.unread && noticeKey(notice) === openedKey)) return;
    const { writeFailure } = await commitKoanCache((current) => ({
      ...current,
      notices: current.notices.map((notice) =>
        notice.unread && noticeKey(notice) === openedKey ? { ...notice, unread: false } : notice,
      ),
    }));
    if (writeFailure) setStatus(writeFailure, "error");
  }, [commitKoanCache]);

  const resources: [Message, string | null | undefined, number][] = [
    ["授業情報", data.coursesUpdatedAt, COURSES_REFRESH_TTL_MS],
    ["時間割", data.scheduleUpdatedAt, SCHEDULE_REFRESH_TTL_MS],
    ["直近の休講・変更", data.changesUpdatedAt, LIGHT_REFRESH_TTL_MS],
    ["今後の時間割", data.futureScheduleUpdatedAt, FUTURE_SCHEDULE_REFRESH_TTL_MS],
    ["今後の休講・変更", data.futureChangesUpdatedAt, FUTURE_CHANGES_REFRESH_TTL_MS],
    ["アンケート", data.surveysUpdatedAt, SURVEYS_REFRESH_TTL_MS],
    ["KOAN新着掲示", data.noticesUpdatedAt, LIGHT_REFRESH_TTL_MS],
    ["CLEコース", cleData.coursesUpdatedAt, CLE_COURSES_TTL_MS],
    ["課題", cleData.tasksUpdatedAt, CLE_TASKS_TTL_MS],
    ["提出状況", cleData.taskStatusesUpdatedAt, CLE_TASK_STATUSES_TTL_MS],
    ["CLEメッセージ", cleData.messagesUpdatedAt, CLE_MESSAGES_TTL_MS],
    ["CLE連絡事項", cleData.announcementsUpdatedAt, CLE_ANNOUNCEMENTS_TTL_MS],
  ];
  const hasStale = resources.some(([, stamp, ttl]) => stamp && !isSyncFresh(stamp, ttl, snapshotNow));
  const timestamps = resources.flatMap(([, stamp]) => stamp && Number.isFinite(Date.parse(stamp)) ? [Date.parse(stamp)] : []);
  const oldest = timestamps.length ? dates.time.format(Math.min(...timestamps)) : "";
  const newest = timestamps.length ? dates.time.format(Math.max(...timestamps)) : "";
  const updatedRange = oldest === newest ? newest : oldest + " – " + newest;
  const showGradesError = !gradesLoading && !authChecking && gradesKind === "error";
  const hasKoanError = !loading && !authChecking && koanKind === "error";
  const hasCleError = !cleLoading && !authChecking && cleKind === "error";
  const showGradesPartial = gradesKind === "partial";
  const hasKoanPartial = koanKind === "partial" || (!koanLiveStatus && !!data.warnings?.length);
  const hasClePartial = cleKind === "partial" || (cleKind === "normal" && !!cachedCleStatus && !cleLoading);
  const showUpdateError = hasKoanError || hasCleError;
  const showUpdatePartial = hasKoanPartial || hasClePartial;
  const snapshotError = snapshotKind === "error" && !snapshotLoading;
  const snapshotPartial = !snapshotError && !snapshotLoading &&
    (snapshotKind === "partial" || data.snapshotComplete === false);
  const snapshotPartialStatus = snapshotKind === "partial" ? snapshotStatus : "掲示を一部取得できませんでした";

  // The same cache-first action is available on every screen. Fresh data never
  // triggers authentication, and deferred work remains visible without an error.
  const refreshCurrent = useCallback(() => requestSync(currentSyncTarget, true), [requestSync, currentSyncTarget]);
  const topbarState = view === "reference" ? {
    action: refreshCurrent,
    busy: snapshotLoading,
    label: snapshotLoading ? t("更新中…") : t("更新"),
    status: snapshotLoading
      ? (progress || "掲示を同期しています")
      : snapshotError
      ? snapshotStatus
        : snapshotBlocked
          ? snapshotBlockedStatus
          : snapshotPartial
            ? snapshotPartialStatus
          : msg.updated(fmtTime(data.snapshotUpdatedAt), snapshotExpired),
  } : view === "grades" ? {
    action: refreshCurrent,
    busy: gradesLoading || authChecking,
    label: gradesLoading || authChecking ? t("更新中…") : t("更新"),
    status: gradesLoading || authChecking
      ? (gradesStatus || "成績を取得しています")
      : showGradesError
        ? gradesStatus
        : showGradesPartial
          ? gradesStatus
        : msg.updated(fmtTime(gradesData?.updatedAt ?? null)),
  } : {
    action: refreshCurrent,
    busy: loading || cleLoading || authChecking,
    label: loading || cleLoading || authChecking ? t("更新中…") : t("更新"),
    status: loading || cleLoading || authChecking
      ? mergeStatuses(status, cleStatus) || "更新しています"
      : showUpdateError
        ? mergeStatuses(hasKoanError ? status : "", hasCleError ? cleStatus : "")
        : showUpdatePartial
          ? mergeStatuses(hasKoanPartial ? status : "", hasClePartial ? cleStatus : "")
        : msg.updated(updatedRange || t("未取得")),
  };
  const refreshAt = useMemo(() => {
    if (topbarState.busy || isOffline) return 0;
    const retryAt = syncRetryAt(currentSyncTarget, true);
    let availableAt: number;
    if (currentSyncTarget === "dashboard") {
      const times = dashboardRetryTimes(true, true, false, retryAt);
      availableAt = Math.min(times.koan, times.cle);
    } else if (currentSyncTarget === "reference") {
      const expires = syncIsDue("reference", true) ? 0 : Date.parse(data.snapshotUpdatedAt!) + SNAPSHOT_TTL_MS;
      availableAt = Math.max(expires, snapshotBlockedUntil, retryAt);
    } else {
      availableAt = syncIsDue("grades", true) ? Math.max(getGradesRetryAt(), retryAt) : Infinity;
    }
    return availableAt;
  }, [currentSyncTarget, storedData, storedCleData, storedGradesData, freshnessClock, snapshotBlockedUntil,
    topbarState.busy, isOffline, syncFeedback, dashboardRetryTimes, syncIsDue]);
  const activeSync = activeSyncs.includes(currentSyncTarget) ? currentSyncTarget : activeSyncs[0];
  const feedback = syncFeedback[currentSyncTarget];
  const cached = refreshAt === Infinity;
  const waiting = Number.isFinite(refreshAt) && refreshAt > snapshotNow && refreshAt < 8.64e15;
  const currentFeedback = !topbarState.busy && feedback &&
    (cached || waiting || feedback !== RECENT_SYNC_RESULT) ? t(feedback) : "";
  const currentIssue = currentSyncTarget === "dashboard" ? showUpdateError || showUpdatePartial
    : currentSyncTarget === "reference" ? snapshotPartial || snapshotError : showGradesError;
  const time = waiting ? Math.ceil(refreshAt / 60_000) * 60_000 : 0;
  const refreshLabel = waiting ? t("更新可能時刻") + " " + (dates.compact.format(time) === dates.compact.format(snapshotNow)
    ? dates.clock.format(time) : dates.time.format(time))
    : cached ? currentIssue ? t("保存済み") : t("最新の状態")
    : currentIssue && !topbarState.busy && !isOffline ? t("再試行") : topbarState.label;
  const topbarStatus = currentFeedback || (
    topbarState.busy && currentSyncTarget === "dashboard"
      ? authChecking ? t("ログイン状態を確認しています") : t("授業・課題・連絡を確認しています")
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
  const displayNames = useMemo(() => buildCourseNames([
    ...data.courses.filter(course => !CANCELLED_COURSE.test(course.title)).map(course => course.title),
    ...data.schedule.filter(item => !item.kind || item.kind === "course").map(item => item.title),
    ...data.changes.map(item => item.course),
    ...data.surveys.map(item => item.courseName),
    ...cleData.courses.map(course => course.name),
    ...cleData.tasks.map(item => item.courseName),
    ...cleData.messages.map(item => item.courseName),
    ...(cleData.announcements ?? []).map(item => item.courseName),
  ]), [data.courses, data.schedule, data.changes, data.surveys, cleData.courses, cleData.tasks, cleData.messages, cleData.announcements]);
  const showCourseContext = view === "dashboard" || view === "courses" || view === "tasks";
  const getCourses = useMemo(() => lazyValue(() => buildCourseSummaries(data, cleData)),
    [data.courses, data.changes, data.notices, cleData.courses, cleData.tasks, cleData.messages, cleData.announcements]);
  const courses = showCourseContext ? getCourses() : [];
  const getHomeFeed = useMemo(() => lazyValue(() => {
    const courses = getCourses();
    const ids = registeredCleIds(cleData.courses, courses.map(course => course.koan));
    const related = new Set(courses.flatMap(course => course.notices));
    const feed = homeCommunicationFeed(
      data.notices,
      (cleData.announcements ?? []).filter(item => ids.has(item.courseId)),
      cleData.messages.filter(item => ids.has(item.courseId)),
      related,
    );
    return { ...feed, personalCount: feed.items.filter(isPersonalContact).length };
  }), [getCourses, data.notices, cleData.courses, cleData.announcements, cleData.messages]);
  const selectedCourse = courses.find((course) => course.code === selectedCourseCode);
  const selectedCleId = selectedCourse?.cleCourse?.courseId;
  const activeMaterials = Boolean(selectedCleId && materialCourse?.cleCourse?.courseId === selectedCleId);
  const selectedMaterials = useMemo(() =>
    activeMaterials ? materialList : selectedCleId ? getCachedCourseMaterials(selectedCleId) : null,
    [activeMaterials, materialList, selectedCleId]);
  const selectedMaterialError = activeMaterials ? materialError : selectedMaterials?.complete === false
    ? selectedMaterials.warnings?.join(" / ") || "資料一覧の一部を取得できていません。"
    : "";
  const cleIssue = hasCleError ? cleStatus : "";
  const koanError = hasKoanError ? status : "";
  const { noticeState, surveyState, scheduleState, futureScheduleState, courseState } = useMemo(() => {
    const koanState = (name: string, timestamp: string | null, resource: RegExp): CollectionState => {
      const issue = koanError || (data.warnings || []).filter(warning => resource.test(warning)).join(" / ");
      return {
        name, loaded: Boolean(timestamp), issue,
        loading: loading || authChecking || (dashboardPending && !timestamp && !issue),
      };
    };
    return {
      noticeState: koanState(t("掲示"), data.noticesUpdatedAt || data.snapshotUpdatedAt, /掲示/),
      surveyState: koanState(t("アンケート"), data.surveysUpdatedAt, /アンケート/),
      scheduleState: koanState(t("時間割"), data.scheduleUpdatedAt, /時間割/),
      futureScheduleState: koanState(t("時間割"), data.futureScheduleUpdatedAt, /時間割/),
      courseState: koanState(t("授業情報"), data.coursesUpdatedAt, /履修授業/),
    };
  }, [t, dashboardPending, loading, authChecking, koanError, data.warnings, data.noticesUpdatedAt, data.snapshotUpdatedAt,
    data.surveysUpdatedAt, data.scheduleUpdatedAt, data.futureScheduleUpdatedAt, data.coursesUpdatedAt]);
  const taskIssue = cleCollectionIssue(cleData, "tasks", cleIssue);
  const tasksState = useMemo<CollectionState>(() => ({
    name: t("課題"), loaded: Boolean(cleData.tasksUpdatedAt), issue: taskIssue,
    loading: cleLoading || authChecking || (dashboardPending && !cleData.tasksUpdatedAt && !taskIssue),
  }), [t, dashboardPending, cleData.tasksUpdatedAt, cleLoading, authChecking, taskIssue]);
  const messageIssue = cleCollectionIssue(cleData, "messages", cleIssue);
  const messagesLoaded = Boolean(cleData.coursesUpdatedAt && cleData.messagesUpdatedAt && cleData.announcementsUpdatedAt);
  const communicationStates = useMemo<CollectionState[]>(() => [
    {
      name: t("連絡"), loaded: messagesLoaded, issue: messageIssue,
      loading: cleLoading || authChecking || (dashboardPending && !messagesLoaded && !messageIssue),
    },
    noticeState,
  ], [t, dashboardPending, messagesLoaded, cleLoading, authChecking, messageIssue, noticeState]);
  const dashboardStates = useMemo(() => [...communicationStates, courseState], [communicationStates, courseState]);
  const resetCaches = useCallback((groups: CacheGroup[]) => {
    const result = clearCacheGroups(groups);
    for (const key of CACHE_KEYS) {
      if (!result.removed.includes(key)) continue;
      cacheRaw.current[key] = null;
      unsavedResources.current.delete(key);
      if (key === KOAN_CACHE_KEY) {
        dataRef.current = EMPTY;
        setData(EMPTY);
        setKoanPreview(null);
        setStatus("");
        setSnapshotStatus("");
        requestedSyncs.current.delete("reference");
      } else if (key === CLE_CACHE_KEY) {
        cleDataRef.current = EMPTY_CLE_DATA;
        setCleData(EMPTY_CLE_DATA);
        setClePreview(null);
        setCleStatus("");
        setSeen({});
      } else {
        gradesDataRef.current = null;
        setGradesData(null);
        setGradesStatus("");
        requestedSyncs.current.delete("grades");
      }
    }
    if (groups.includes("koan") || groups.includes("cle")) requestedSyncs.current.delete("dashboard");
    if (groups.includes("materials") || groups.includes("cle")) {
      setMaterialCourse(null);
      setMaterialList(null);
      setMaterialError("");
      setDownloadFeedback(new Map());
    }
    setSyncFeedback({});
    return result.ok;
  }, []);
  const onAuthSettingsChange = useCallback((next: AuthSettings) => {
    initialLogin.current = null;
    setAuthSettings(next);
  }, []);
  const onOpenMaterials = useCallback(() => {
    if (selectedCourse) void openMaterials(selectedCourse);
  }, [openMaterials, selectedCourse]);
  const detail = useMemo(() => selectedCourse && <CourseDetail
    key={selectedCourse.code}
    course={selectedCourse}
    seen={seen}
    snapshotNotices={data.notices}
    tasksState={tasksState}
    communicationStates={communicationStates}
    onRetry={update}
    onClose={closeCourse}
    onOpenNotice={markNoticeRead}
    onOpenAnnouncement={openAnnouncement}
    materials={selectedMaterials}
    materialsPanel={selectedCleId && (activeMaterials || selectedMaterials) ? <CourseMaterialsContent
      key={selectedMaterials ? downloadKey(selectedMaterials) : selectedCleId}
      list={selectedMaterials} loading={activeMaterials && materialLoading}
      error={selectedMaterialError} busy={materialsBusy}
      feedback={selectedMaterials ? downloadFeedback.get(downloadKey(selectedMaterials)) : undefined}
      active={selectedMaterials && activeDownload?.key === downloadKey(selectedMaterials) ? activeDownload : null}
      onDownload={(material) => selectedMaterials && void downloadMaterial(selectedMaterials, material)}
      onDownloadAll={(retry, ids) => selectedMaterials && void downloadAllMaterials(selectedCourse, selectedMaterials, retry, ids)}
      onRefresh={() => void openMaterials(selectedCourse, true)}
    /> : null}
    materialsBusy={materialsBusy}
    onOpenMaterials={onOpenMaterials}
  />, [selectedCourse, seen, data.notices, tasksState, communicationStates, update, closeCourse,
    markNoticeRead, openAnnouncement, selectedMaterials, selectedCleId, activeMaterials, materialLoading,
    selectedMaterialError, materialsBusy, downloadFeedback, activeDownload, downloadMaterial, downloadAllMaterials,
    openMaterials, onOpenMaterials]);

  return (
    <NavigationContext.Provider value={navigation}>
    <CourseNames.Provider value={displayNames}>
    <div className="app-shell">
      <a
        className="skip-link"
        href="#main-content"
        onClick={event => { event.preventDefault(); document.getElementById("main-content")?.focus(); }}
      >
        {t("本文へ移動")}
      </a>
      <header className={`app-topbar${activeSync ? " is-syncing" : ""}`}>
        <span className="sync-sweep-track" data-active={!!activeSync} aria-hidden="true" />
        <h1 className="sr-only" ref={pageTitleRef} tabIndex={-1}>{t(appViews[view])}</h1>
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
                <span role="status" aria-live="polite">{isOffline ? t("オフライン · 保存済みを表示") : activeSync
                  ? msg.syncing(t(appViews[activeSync]))
                  : status === ONBOARDING_LOGIN_FAILED ? t("自動ログイン失敗・設定で修正")
                  : currentFeedback || (syncHasIssue ? t("一部の情報を更新できませんでした")
                    : currentSyncTarget === "dashboard" && hasStale ? t("一部の情報が古くなっています") : topbarStatus)}</span>
                <span className="sr-only">{t("同期の詳細")}</span>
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
              <div className="sync-popover" aria-label={t("同期の詳細")}>
                <div className="sync-popover-heading"><strong>{t("同期の状態")}</strong><span>{t("保存済みの情報は引き続き閲覧できます")}</span></div>
                {isOffline && <p className="sync-offline-note">{autoSyncEnabled.current || requestedSyncs.current.size > 0 ? t("接続後に自動同期を再開します。") : t("接続後に更新できます。")}</p>}
                <SourceStatus source="KOAN" loaded={koanLoaded} loading={loading || authChecking} error={hasKoanError} partial={hasKoanPartial} status={status} updatedAt={latestTimestamp(data.lightUpdatedAt, data.surveysUpdatedAt, data.noticesUpdatedAt)} onRetry={() => void requestSync("dashboard", true)} />
                <SourceStatus source="CLE" loaded={cleLoaded} loading={cleLoading} error={hasCleError} partial={hasClePartial} status={cleStatus} updatedAt={latestTimestamp(cleData.updatedAt, cleData.messagesUpdatedAt, cleData.tasksUpdatedAt)} onRetry={() => void requestSync("dashboard", true)} />
                <SourceStatus source={t("掲示")} loaded={Boolean(data.snapshotUpdatedAt)} loading={snapshotLoading} error={snapshotError} partial={snapshotPartial} status={snapshotPartial ? snapshotPartialStatus : snapshotStatus} updatedAt={data.snapshotUpdatedAt} stale={snapshotExpired} onRetry={() => void requestSync("reference", true)} />
                <SourceStatus source={t("成績")} loaded={Boolean(gradesData)} loading={gradesLoading} error={showGradesError} partial={showGradesPartial} status={gradesStatus} updatedAt={gradesData?.updatedAt ?? null} onRetry={() => void requestSync("grades", true)} />
                <dl className="sync-times">
                  {resources.map(([name, stamp, ttl]) => <div key={name}>
                    <dt>{t(name)}</dt>
                    <dd data-stale={!!stamp && !isSyncFresh(stamp, ttl, snapshotNow)}>
                      {stamp && !isSyncFresh(stamp, ttl, snapshotNow) && t("要更新") + " · "}{fmtTime(stamp)}
                    </dd>
                  </div>)}
                </dl>
              </div>
            </details>
            <button
              aria-label={topbarState.label}
              aria-description={refreshLabel === topbarState.label ? undefined : refreshLabel}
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
              {refreshLabel}
            </button>
          </div>
          <ThemeToggle onToggle={toggleTheme} theme={theme} />
        </div>
      </header>

      <main
        className={view === "dashboard" ? "dashboard-layout" : "page-layout"}
        id="main-content"
        data-initial-check={awaitingCheck(currentSyncTarget) || undefined}
        tabIndex={-1}
      >
        {view === "dashboard" ? (
          <Dashboard
            feed={getHomeFeed()}
            cleData={cleData}
            tasksState={tasksState}
            surveyState={surveyState}
            scheduleState={scheduleState}
            futureScheduleState={futureScheduleState}
            noticeState={noticeState}
            communicationStates={dashboardStates}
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
            onOpenAnnouncement={openAnnouncement}
          />
        ) : view === "courses" ? (
          <CoursesPage
            courses={courses}
            onRetry={update}
            state={courseState}
            selectedCode={selectedCourse?.code}
            onSelectCode={selectCourse}
            detail={detail}
          />
        ) : view === "tasks" ? (
          <TasksPage tasks={cleData.tasks} state={tasksState} onRetry={update}
            key={restoration} seen={seen} courses={courses} onSelectCourse={selectCourse} />
        ) : view === "reference" ? (
          <ReferenceDesk
            key={restoration}
            onRetry={topbarState.action}
            allNotices={data.notices}
            loading={snapshotLoading || (awaitingCheck("reference") && !snapshotError && !snapshotPartial &&
              !data.snapshotUpdatedAt && !data.noticesUpdatedAt)}
            error={snapshotError ? snapshotStatus : ""}
            partial={snapshotPartial}
            loaded={Boolean(data.snapshotUpdatedAt || data.noticesUpdatedAt)}
            onOpen={markNoticeRead}
            onAvailabilityChange={refreshSnapshotAvailability}
          />
        ) : view === "grades" ? (
          <Grades
            onRetry={topbarState.action}
            data={gradesData}
            loading={!gradesData && (gradesLoading || authChecking || (awaitingCheck("grades") && !showGradesError))}
            error={showGradesError}
          />
        ) : view === "settings" ? (
          <Settings
            resetCaches={resetCaches}
            syncing={!!activeSync || materialLoading || materialsBusy || authChecking || loading || snapshotLoading || gradesLoading || cleLoading}
            initialSettings={authSettings}
            initialSettingsError={authSettings === null ? authSettingsError : ""}
            onAuthSettingsChange={onAuthSettingsChange}
          />
        ) : null}
      </main>

      <DialogPresence>{showManualLoginModal && (
        <Modal labelledBy="manual-login-title" onDismiss={cancelManualLogin}>
          <h3 className="modal-title" id="manual-login-title">{t("手動でログインを行いますか")}</h3>
          <p className="modal-text">
            {t("自動ログインが無効、またはログイン情報が設定されていないため、大阪大学の公式ログイン画面（新しいタブ）を開いて手動でログインする必要があります。")}
          </p>
          <p className="modal-note">
            {t("※ログインが完了すると、自動的にこのダッシュボードに戻り、データが取得されます。（IDやパスワードは保存されません）")}
          </p>
          <div className="modal-actions">
            <button className="modal-btn cancel" onClick={cancelManualLogin} type="button">
              {t("キャンセル")}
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
              {t("ログイン画面を開く")}
            </button>
          </div>
        </Modal>
      )}</DialogPresence>

      <DialogPresence>{selectedAnnouncement && (
        <AnnouncementModal announcement={selectedAnnouncement} onClose={closeAnnouncement} />
      )}</DialogPresence>

    </div>
    </CourseNames.Provider>
    </NavigationContext.Provider>
  );
}

const AnnouncementModal = memo(function AnnouncementModal({
  announcement, onClose,
}: {
  announcement: CleAnnouncement;
  onClose: () => void;
}) {
  const { t, dates } = useLocale();
  const courseDisplayName = useContext(CourseNames);
  const [sanitization, setSanitization] = useState<{ body: string; html: string | null } | null>(null);
  const { body } = announcement;
  const result = sanitization?.body === body ? sanitization : null;
  useEffect(() => {
    let active = true;
    void import("dompurify").then(({ default: purifier }) => {
      if (active) setSanitization({ body, html: purifier.sanitize(withoutInlineHandlers(body)) });
    }).catch(() => {
      if (active) setSanitization({ body, html: null });
    });
    return () => { active = false; };
  }, [body]);

  if (!result) return null;
  return (
    <Modal className="announcement-modal" labelledBy="announcement-modal-title" onDismiss={onClose}>
      <h3 className="modal-title" id="announcement-modal-title">{announcement.title}</h3>
      <p className="modal-meta">{courseDisplayName(announcement.courseName)} / {announcement.created ? dates.due.format(new Date(announcement.created)) : t("期限なし")}</p>
      {result.html === null ? (
        <div className="announcement-modal-body markdown-body">{body}</div>
      ) : (
        <div className="announcement-modal-body markdown-body" dangerouslySetInnerHTML={{ __html: result.html }} />
      )}
      <div className="modal-actions">
        <button className="modal-btn cancel" onClick={onClose} type="button">{t("閉じる")}</button>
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
  const { t } = useLocale();
  const nav = useSelectionIndicator<HTMLElement>(view);
  return (
    <div className="app-navigation">
      <AppBrand />
      <nav ref={nav} className="app-nav" aria-label={t("画面切替")}>
        {(Object.keys(appViews) as AppView[]).map((key) => (
          <button aria-current={view === key ? "page" : undefined}
            key={key} onClick={() => onViewChange(key)} type="button">
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              {navigationIcons[key]}
            </svg>
            {t(appViews[key])}
          </button>
        ))}
      </nav>
    </div>
  );
});

const OfficialLinks = memo(function OfficialLinks() {
  const { t } = useLocale();
  const firefox = useMemo(isFirefoxDataConsentEnv, []);
  const contactUrl = useMemo(() => getContactUrl(!firefox), [firefox]);
  const handleContactClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!firefox) return;
    event.preventDefault();
    // permission確認後ではpopupが遮断され得るため、Firefoxのuser activation中に空タブを確保する。
    const contactWindow = window.open("about:blank", "_blank");
    if (contactWindow) {
      contactWindow.opener = null;
      showTabTransition(contactWindow, t("お問い合わせ"), t("お問い合わせフォームを開いています…"));
    }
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
      <h2>{t("外部リンク")}</h2>
      <AuthenticatedLink href={PORTAL_URL}>KOAN ↗</AuthenticatedLink>
      <AuthenticatedLink href={CLE_MESSAGES_URL}>CLE ↗</AuthenticatedLink>
      <ExternalLink href={contactUrl} onClick={firefox ? handleContactClick : undefined}>{t("お問い合わせ")}<span aria-hidden="true"> ↗</span></ExternalLink>
    </section>
  );
});

// Normal navigation starts immediately. If the session expired, the official
// page redirects to login and auth-content.js applies the user's saved settings.
function AuthenticatedLink(props: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { href: string }) {
  const { t } = useLocale();
  const href = useMemo(() => academicLinkUrl(props.href), [props.href]);
  if (!href) return <span className={props.className}>{props.children}<span className="inline-error" role="alert">{t("リンク先を確認できませんでした。")}</span></span>;
  const prepare = () => prepareAcademicConnection(href);
  return <ExternalLink onPointerEnter={prepare} onFocus={prepare} {...props} href={href} />;
}

function NewTabNotice() {
  const { t } = useLocale();
  return <span className="sr-only">{t("（新しいタブで開きます）")}</span>;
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

function Disclosure({ title, className = "", children }: {
  title: ReactNode; className?: string; children: ReactNode;
}) {
  // Keep margins and padding inside the collapsing grid row so it can reach zero.
  return <details className={`settings-details-accordion ${className}`}>
    <summary>{title}</summary>
    <div>{children}</div>
  </details>;
}

const groupLabels = { koan: "KOAN", cle: "CLE", grades: "成績", materials: "資料" } as const;
const Settings = memo(function Settings({
  resetCaches, syncing,
  initialSettings,
  initialSettingsError,
  onAuthSettingsChange,
}: {
  resetCaches: (groups: CacheGroup[]) => boolean;
  syncing: boolean;
  initialSettings: AuthSettings | null | undefined;
  initialSettingsError: string;
  onAuthSettingsChange: (settings: AuthSettings) => void;
}) {
  const { t, language, diagnostic } = useLocale();
  const [settings, setSettings] = useState(initialSettings ?? EMPTY_AUTH_SETTINGS);
  const [id, setId] = useState("");
  const [password, setPassword] = useState("");
  const [totpSecret, setTotpSecret] = useState("");
  const [mfaConsent, setMfaConsent] = useState(initialSettings?.mfaEnabled ?? false);
  const [mfaEnabled, setMfaEnabled] = useState(initialSettings?.mfaEnabled ?? false);
  const [status, setStatus] = useState<string | { key: Message; detail: string; localOnly?: boolean }>("");
  const [saving, setSaving] = useState(false);
  const [editingCredentials, setEditingCredentials] = useState(false);
  const [editRecord, setEditRecord] = useState<AuthSettings | null>(null);
  const beginCredentialEdit = async () => {
    setSaving(true);
    try {
      const record = await readCredentialEdit();
      setEditRecord(record);
      setEditingCredentials(true);
    } catch {
      setStatus("保存情報が変更されました。再確認してください。");
    } finally {
      setSaving(false);
    }
  };
  const [setupStarted, setSetupStarted] = useState(false);
  const [setupStep, setSetupStep] = useState<1 | 2 | 3>(1);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showMfaDeleteModal, setShowMfaDeleteModal] = useState(false);
  const [savedSecrets, setSavedSecrets] = useState<{
    totpSecret: string;
    temporaryCancelCode: string;
  } | null>(null);
  // Until the first read, the MFA card cannot know whether it is registered.
  const [mfaSecretsLoaded, setMfaSecretsLoaded] = useState(false);
  const [showCancelCode, setShowCancelCode] = useState(false);
  const [showMfaSecret, setShowMfaSecret] = useState(false);
  const [mfaCopyStatus, setMfaCopyStatus] = useState<Message | "">("");
  const [showMfaWizardModal, setShowMfaWizardModal] = useState(false);
  const [mfaWizardStep, setMfaWizardStep] = useState<"consent" | "registering" | "qr">("consent");
  const [mfaConsentChecked1, setMfaConsentChecked1] = useState(false);
  const [mfaConsentChecked2, setMfaConsentChecked2] = useState(false);
  const [mfaRegistrationTimedOut, setMfaRegistrationTimedOut] = useState(false);
  const mfaRegistrationTimeoutRef = useRef<number | null>(null);
  const mfaRegistrationTabIdRef = useRef<number | null>(null);
  const mfaRegistrationCleanupRef = useRef<(() => void) | null>(null);
  const settingsMountedRef = useRef(true);
  const { state: { dataOpen }, navigate } = useContext(NavigationContext)!;
  const setDataOpen = (value: boolean) => navigate({ dataOpen: value });
  const [transferOpen, setTransferOpen] = useState(false);
  const [manageMfa, setManageMfa] = useState(false);
  const [storageUsage, setStorageUsage] = useState<ReturnType<typeof getStorageUsage> | null>(null);
  const [showCacheDeleteModal, setShowCacheDeleteModal] = useState(false);
  const [groups, setGroups] = useState<CacheGroup[]>([]);
  const [toast, setToast] = useState(false);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(false), 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const readSavedMfaSecrets = useCallback(async () => {
    try {
      const secrets = await getSavedMfaSecrets();
      if (secrets.configured && secrets.totpSecret) {
        return { totpSecret: secrets.totpSecret, temporaryCancelCode: secrets.temporaryCancelCode || "" };
      }
    } catch {
      console.error("KOAN Plus: MFA read failed");
    }
    return null;
  }, []);

  const reloadSettings = async () => {
    try {
      const next = await loadAuthSettings();
      const secrets = await readSavedMfaSecrets();
      applyAuthSettings(next);
      setSavedSecrets(secrets);
      setMfaSecretsLoaded(true);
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
      if (active && appliedAuthSettings.current === initialSettings) {
        setSavedSecrets(secrets);
        setMfaSecretsLoaded(true);
      }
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
  const editGeneration = editingCredentials ? editRecord?.editGeneration : undefined;
  const savedGeneration = !id.trim() ? editGeneration : undefined;
  const canConfirm = !saving && !check.active && Boolean((id.trim() || savedGeneration) && password);
  const canFinishSetup = ready && canConfirm && (!mfaEnabled || (mfaConsent && Boolean(hasSavedMfa || totpSecret.trim())));
  const credentialFields = (
    <>
      <div className="settings-grid">
        <label>
          <span>{t("大阪大学個人ID")}</span>
          <input autoComplete="username" disabled={saving || check.active}
            placeholder={editGeneration ? t("保存済みのIDを使用") + " · " + editRecord?.idHint : ""}
            onChange={event => { check.reset(); setId(event.target.value); }} value={id} />
        </label>
        <label>
          <span>{t("パスワード")}</span>
          <input autoComplete="current-password" type="password" disabled={saving || check.active}
            onChange={event => { check.reset(); setPassword(event.target.value); }} value={password} />
        </label>
      </div>
      <div role="status" className="credential-check">{check.message}{check.diagnostic && <code> {check.diagnostic}</code>}</div>
    </>
  );
  const canSaveManualTotp = !saving && Boolean(totpSecret.trim());

  const refreshStorageUsage = () => setStorageUsage(getStorageUsage());
  const cacheBytes = storageUsage?.entries.reduce(
    (total, entry) => entry.cache ? total + entry.utf8Bytes : total, 0,
  ) ?? 0;

  const exportCache = () => {
    const result = exportCacheJson();
    if (!result.ok) {
      setStatus({ key: "キャッシュを書き出せませんでした。", detail: result.error.message, localOnly: true });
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
      setStatus({ key: "キャッシュを書き出しました。認証情報は含まれていません。", detail: formatStorageBytes(result.bytes) });
    } catch (error) {
      setStatus({ key: "キャッシュを書き出せませんでした。", detail: error instanceof Error ? error.message : String(error), localOnly: true });
    }
  };

  const selectedKeys = selectedCacheKeys(groups);
  const selectedBytes = storageUsage?.entries.reduce((sum, item) =>
    sum + (selectedKeys.includes(item.key) ? item.utf8Bytes : 0), 0) ?? 0;
  const clearCache = () => {
    if (syncing || !groups.length) return;
    const ok = resetCaches(groups);
    refreshStorageUsage();
    setShowCacheDeleteModal(false);
    setToast(ok);
    setStatus(ok ? "" : "一部のデータを削除できませんでした。");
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
                  setStatus({ key: "二段階認証の登録は保存しました。ログイン状態の確認を完了できませんでした。", detail: e.message, localOnly: true });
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
              setStatus({ key: "MFA登録の完了状態を確認できませんでした。", detail: e.message, localOnly: true });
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
      setStatus("Firefoxで認証情報の利用を許可してから再確認してください。");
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
    }).catch(() => {
      if (active) console.error("KOAN Plus: QR generation failed");
    });
    return () => { active = false; };
  }, [showMfaWizardModal, mfaWizardStep, savedTotpSecret]);

  const run = async (task: () => Promise<AuthSettings>, success: Message) => {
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
      return next;
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const save = async (scanAfterSave = false) => {
    // The check requested consent. The vault verifies it again before writing.
    if (!ready || !canConfirm) return;
    const saved = await run(
      () => saveAuthSettings({
        enabled: true,
        id: id.trim(),
        ...(editGeneration && { editGeneration }),
        password,
        totpSecret: editingCredentials ? "" : totpSecret,
        mfaConsent,
        mfaEnabled: mfaEnabled && Boolean(hasSavedMfa || totpSecret.trim()),
      }),
      "端末内に暗号化して保存しました。",
    );
    if (saved && scanAfterSave) setTransferOpen(true);
  };

  const toggleAutoLogin = async (enabled: boolean) => {
    if (!settings.configured) {
      setSetupStarted(true);
      setSettings({ ...settings, enabled: true });
      setStatus("ログイン情報を保存してから自動ログインを有効にできます。");
      return;
    }
    if (enabled && !await requestAuthenticationInfoPermission()) {
      setStatus("Firefoxで認証情報の利用を許可してから再確認してください。");
      return;
    }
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

  const toggleMfa = async (enabled: boolean) => {
    if (enabled && !await requestAuthenticationInfoPermission()) {
      setStatus("認証情報の利用許可を確認してください。");
      return;
    }
    await run(() => saveAuthSettings({
      enabled: settings.enabled, id: "", password: "", totpSecret: "",
      mfaConsent: true, mfaEnabled: enabled, mfaOnly: true,
    }), enabled ? "二段階認証を有効にしました。" : "二段階認証を停止しました。");
  };

  const saveManualTotp = async () => {
    if (!await requestAuthenticationInfoPermission()) {
      setStatus("Firefoxで認証情報の利用を許可してから再確認してください。");
      return;
    }
    await run(
      () => saveAuthSettings({
        enabled: settings.enabled,
        id: "",
        password: "",
        totpSecret,
        mfaOnly: true,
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

  const copyValue = async (value: string, message: Message) => {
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

  if (transferOpen) {
    return <div className="transfer-shell">
      <MfaTransfer onCancel={() => setTransferOpen(false)} onSaved={next => {
        setTransferOpen(false);
        void run(async () => next, "ぽけはんの二段階認証を登録しました。");
      }} />
    </div>;
  }

  return (
    <div className="settings-page">
      <div className="settings-container">
        <header className="preferences-title"><h1 aria-hidden="true">{t("設定")}</h1><img src={settingsDevice} alt="" /></header>
        <PaneTabs prefix="settings" label={t("設定の種類")} className="preferences-nav"
          tabs={[
            { id: "auth", label: "ログインと認証", icon: shieldIcon },
            { id: "data", label: "データ管理", icon: folderIcon, className: "storage-management-summary" },
          ] as const}
          selected={dataOpen ? "data" : "auth"} onSelect={id => {
            if (id === "data") refreshStorageUsage();
            setStatus("");
            setDataOpen(id === "data");
          }} />
        <div className="settings-main" role="tabpanel" id="settings-panel-auth" aria-labelledby="settings-tab-auth" hidden={dataOpen}>
          {initialSettings === undefined || (initialSettings && !mfaSecretsLoaded) ? (
            <div className="auth-pending" role="status" aria-label={t("KOAN Plus を読み込んでいます…")} />
          ) : <>
          {!settings.configured ? (
            !setupStarted ? <>
              <section className="section settings-card settings-entry">
                <div className="setting-title"><h2>{t("自動ログイン")}</h2><span className="setting-state">{t("未設定")}</span></div>
                <button className="desktop-outline-button" onClick={() => setSetupStarted(true)} type="button">{t("設定する")}</button>
              </section>
              <section className="section settings-card settings-entry">
                <div className="setting-title"><h2>{t("二段階認証")}</h2><span className="setting-state">{hasSavedMfa ? t("登録済み") : t("未登録")}</span></div>
                <button className="desktop-outline-button" onClick={() => setSetupStarted(true)} type="button">{t("ログイン情報から設定")}</button>
              </section>
            </> : (
              <section className="section settings-card setup-card">
                  <div className="wizard-steps" aria-label={t("初回設定の進行状況")}>
                    {[t("ログイン情報"), t("二段階認証"), t("確認")].map((label, index) => (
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
                          <h2>{t("ログイン情報")}</h2>
                          <p>{t("大阪大学個人IDとパスワードを入力してください。")}</p>
                        </div>
                      </div>
                      {credentialFields}
                      <div className="settings-actions">
                        <button className="primary-action credential-submit" disabled={!canConfirm} type="submit">
                          {confirmLabel}
                        </button>
                        <button className="secondary-action" disabled={saving} onClick={cancelCredentialEdit} type="button">
                          {t("キャンセル")}
                        </button>
                      </div>
                    </form>
                  )}

                  {setupStep === 2 && (
                    <div className="settings-form-block">
                      <div className="section-heading compact">
                        <div>
                          <h2>{t("二段階認証")}</h2>
                          <p>{t("6桁コードをこの端末で自動生成する場合のみ登録します。")}</p>
                          {!hasSavedMfa && !mfaEnabled && <PokehanInfo />}
                        </div>
                      </div>
                      {!hasSavedMfa && !mfaEnabled && <button className="primary-action" disabled={!canConfirm || !ready}
                        onClick={() => void save(true)}>{t("ログイン情報を保存してぽけはんのQRコードを読み取る")}</button>}
                      <label className="mfa-consent">
                        <input checked={mfaEnabled} onChange={(event) => {
                          setMfaEnabled(event.target.checked);
                          setMfaConsent(event.target.checked);
                          if (!event.target.checked) setTotpSecret("");
                        }} type="checkbox" />
                        <span>{t("この端末への保存と二段階認証の自動入力に同意する")}</span>
                      </label>
                      {mfaEnabled && (
                        <Disclosure className="setup-details-accordion" title={t("詳細オプション")}>
                          <div className="manual-totp-panel setup-manual-totp">
                            <label>
                              <span>{t("手動入力用キー")}</span>
                              <input
                                autoComplete="one-time-code"
                                onChange={(event) => setTotpSecret(event.target.value)}
                                placeholder={t("例: JBSWY3DPEHPK3PXP")}
                                type="password"
                                value={totpSecret}
                              />
                            </label>
                          </div>
                        </Disclosure>
                      )}
                      <div className="settings-actions">
                        <button className="secondary-action" disabled={!mfaConsent || saving} onClick={() => {
                          setMfaConsentChecked1(false);
                          setMfaConsentChecked2(false);
                          setMfaWizardStep("consent");
                          setShowMfaWizardModal(true);
                        }} type="button">
                          {t("二段階認証を自動登録する")}
                        </button>
                        <button className="primary-action" onClick={() => setSetupStep(3)} type="button">
                          {hasSavedMfa ? t("確認へ") : t("スキップして確認へ")}
                        </button>
                        <button className="secondary-action" onClick={() => setSetupStep(1)} type="button">
                          {t("戻る")}
                        </button>
                      </div>
                    </div>
                  )}

                  {setupStep === 3 && (
                    <div className="settings-form-block">
                      <div className="section-heading compact">
                        <div>
                          <h2>{t("確認")}</h2>
                          <p>{t("保存すると、自動ログインが有効になります。")}</p>
                        </div>
                      </div>
                      <dl className="settings-state-list">
                        <div>
                          <dt>{t("大阪大学個人ID")}</dt>
                          <dd>{id ? `${id.slice(0, 2)}${"*".repeat(Math.max(2, id.length - 4))}${id.slice(-2)}` : t("未入力")}</dd>
                        </div>
                        <div>
                          <dt>{t("パスワード")}</dt>
                          <dd>{check.phase === "complete" ? t("確認済み") : t("未確認")}</dd>
                        </div>
                        <div>
                          <dt>{t("二段階認証")}</dt>
                          <dd>{hasSavedMfa ? t("登録済み") : t("未登録")}</dd>
                        </div>
                      </dl>
                      <div className="settings-actions">
                        <button className="primary-action" disabled={!canFinishSetup} onClick={() => void save()} type="button">
                          {saving ? t("保存中...") : t("保存して有効化")}
                        </button>
                        <button className="secondary-action" disabled={saving} onClick={() => setSetupStep(2)} type="button">
                          {t("戻る")}
                        </button>
                      </div>
                    </div>
                  )}
              </section>
            )
          ) : (
            <>
              {/* 自動ログインセクション */}
              <section className="section settings-card auth-card">
                <label className="section-heading toggle-heading">
                  <div>
                    <div className="setting-title"><h2>{t("自動ログイン")}</h2></div>
                    <p>{t("KOAN Plus を開いている間、KOAN と CLE を自動で同期します。")}</p>
                  </div>
                  <div className="switch">
                    <input
                      aria-label={t("自動ログインを有効にする")}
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
                      <span>{t("個人ID・パスワード")}　<span className="setting-state">{t("保存済み")}</span></span>
                      <div className="settings-actions">
                      <button className="secondary-action" aria-label={t("ログイン情報を変更")} disabled={saving} onClick={beginCredentialEdit} type="button">{t("変更")}</button>
                      <button className="secondary-action" aria-label={t("認証情報を削除")} title={t("認証情報を削除")} disabled={saving || check.active} onClick={confirmDelete}>•••</button>
                      </div>
                    </div>
                  ) : (
                    <form
                      className="settings-form-block"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (!canConfirm) return;
                        if (ready) void save();
                        else void check.start(id, password, false, savedGeneration);
                      }}
                    >
                      {credentialFields}
                      <div className="settings-actions-row">
                        <div className="settings-actions">
                          <button className="primary-action credential-submit" disabled={!canConfirm} type="submit">
                            {saving ? t("保存中…") : confirmLabel}
                          </button>
                          <button className="secondary-action" disabled={saving} onClick={cancelCredentialEdit} type="button">
                            {t("キャンセル")}
                          </button>
                        </div>
                        <button className="danger-text-action" disabled={saving || check.active} onClick={confirmDelete} type="button">
                          {t("認証情報を削除")}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              </section>

              <section className="section settings-card auth-card mfa-card">
                <label className="section-heading toggle-heading">
                  <div>
                    <div className="setting-title"><h2>{t("二段階認証")}</h2>{!hasSavedMfa && <span className="setting-state">{t("未登録")}</span>}</div>
                    <p>{hasSavedMfa ? t("ログインに使う6桁のコードをこの端末で生成します。") : t("ぽけはんで設定済みなら、同じ認証コードをこのPCでも使えます。")}</p>
                    {!hasSavedMfa && <PokehanInfo />}
                  </div>
                  {hasSavedMfa && <div className="switch">
                    <input aria-label={t("二段階認証を有効にする")} checked={settings.mfaEnabled}
                      disabled={saving || check.active} onChange={event => void toggleMfa(event.target.checked)} type="checkbox" />
                    <span className="slider" />
                  </div>}
                </label>
                {hasSavedMfa && <div className="settings-toggle-details saved-id-row">
                  <span>{t("認証アプリ")}　<span className="setting-state">{t("登録済み")}</span></span>
                  <div className="settings-actions">
                    <button className="secondary-action" onClick={() => {
                      setMfaWizardStep("qr");
                      setShowMfaWizardModal(true);
                    }}>{t("登録情報・QRコードを表示")}</button>
                    <button className="secondary-action manage-mfa" aria-expanded={manageMfa}
                      onClick={() => setManageMfa(!manageMfa)}>{t("管理")}</button>
                  </div>
                </div>}
                <Collapsible open={mfaSecretsLoaded && (!hasSavedMfa || manageMfa)} ready={mfaSecretsLoaded}>
                  <div className="settings-toggle-details">
                    <div className="settings-actions-row">
                      <div className="settings-actions">
                        {!hasSavedMfa && <button className="primary-action" disabled={saving || check.active || editingCredentials}
                          onClick={() => setTransferOpen(true)}>{t("ぽけはんのQRコードを読み取る")}</button>}
                        <button className="secondary-action" disabled={saving || check.active} onClick={() => {
                          setMfaConsentChecked1(false);
                          setMfaConsentChecked2(false);
                          setMfaWizardStep("consent");
                          setShowMfaWizardModal(true);
                        }}>{hasSavedMfa ? t("再設定") : t("新しく登録する")}</button>
                      </div>
                      {hasSavedMfa && <button className="danger-text-action" disabled={saving} onClick={confirmMfaDelete}>{t("登録情報を削除")}</button>}
                    </div>
                    <Disclosure title={t("手動入力")}>
                      <div className="manual-totp-panel">
                        <label>
                          <span>{t("手動入力用キー")}</span>
                          <input
                            autoComplete="one-time-code"
                            onChange={(event) => setTotpSecret(event.target.value)}
                            placeholder={hasSavedMfa ? t("登録済み（変更時のみ入力）") : t("例: JBSWY3DPEHPK3PXP")}
                            type="password"
                            value={totpSecret}
                          />
                        </label>
                        <button className="secondary-action" disabled={!canSaveManualTotp} onClick={saveManualTotp} type="button">
                          {t("手動入力で保存")}
                        </button>
                      </div>
                    </Disclosure>
                  </div>
                </Collapsible>
              </section>
            </>
          )}
          <section className="privacy-hint">
            <p>{t("認証情報はこのPCにのみ保存されます。共用PCでは登録しないでください。")}</p>
            <Disclosure className="credential-details" title={t("保存と利用について")}>
              <div className="credential-safety-body">
              <dl className="credential-safety-list">
                <div>
                  <dt>{t("使用範囲")}</dt>
                  <dd>{t("個人ID・パスワード・二段階認証情報は、阪大のログイン入力と6桁コード生成のみに使用します。")}</dd>
                </div>
              </dl>
              <p className="credential-safety-note">
                {t("PCを手放す前に登録情報を削除してください。")}
              </p>
              </div>
            </Disclosure>
          </section>
          <DisplayLanguageSetting />
          </>}
        </div>
        <div className="settings-main" role="tabpanel" id="settings-panel-data" aria-labelledby="settings-tab-data" hidden={!dataOpen}>
          <section className="section settings-card storage-management-card">
            <div className="settings-actions-row">
              <h2>{t("この端末の使用量")}</h2>
              <button className="secondary-action" onClick={refreshStorageUsage}>{t("使用量を再確認")}</button>
            </div>
            {storageUsage?.ok ? <>
              <strong className="storage-total">{t("合計")}　{formatStorageBytes(storageUsage.totalUtf8Bytes)}</strong>
              <meter aria-label={t("キャッシュの割合")} max={storageUsage.totalUtf8Bytes || 1} value={cacheBytes} />
              <div className="storage-key">
                <span>{t("KOAN・CLE のキャッシュ")}　{formatStorageBytes(cacheBytes)}</span>
                <span>{t("その他")}　{formatStorageBytes(storageUsage.totalUtf8Bytes - cacheBytes)}</span>
              </div>
            </> : <p role="alert">{t("保存領域を確認できません。")}{language === "ja" && storageUsage?.error?.message}</p>}
          </section>
          <section className="section settings-card cache-actions">
            <div className="settings-actions-row">
              <div><h2>{t("キャッシュを書き出す")}</h2><p>{t("KOAN・CLE の取得データだけをファイルに保存します。")}</p></div>
              <button className="secondary-action" aria-label={t("キャッシュを書き出す")} disabled={!storageUsage?.ok} onClick={exportCache}>{t("書き出す")}</button>
            </div>
            <div className="settings-actions-row">
              <div><h2>{t("キャッシュを削除")}</h2><p>{t("削除するデータを選択できます。")}</p></div>
              <button className="secondary-action" aria-label={t("キャッシュを削除")} onClick={() => { refreshStorageUsage(); setGroups([...cacheGroups]); setShowCacheDeleteModal(true); }}>{t("削除…")}</button>
            </div>
          </section>
        </div>
          {(status || initialSettingsError) && (
            <p className="settings-status" aria-live="polite" role="status">
              {typeof status === "string"
                ? diagnostic(status || initialSettingsError, "操作を完了できませんでした。もう一度お試しください。")
                : <>{t(status.key)}{(!status.localOnly || language === "ja") && ` (${status.detail})`}</>}
            </p>
          )}


        <OfficialLinks />
      </div>

      {/* Delete Confirmation Modal */}
      <DialogPresence>{showDeleteModal && (
        <Modal labelledBy="delete-credentials-title" onDismiss={() => setShowDeleteModal(false)}>
          <h3 className="modal-title" id="delete-credentials-title">{t("認証情報を削除しますか")}</h3>
          <p className="modal-text">{t("次の情報をこの端末から削除します。この操作は取り消せません。")}</p>
          <ul className="modal-delete-list">
            <li>{t("大阪大学個人ID")}</li>
            <li>{t("パスワード")}</li>
          </ul>
          <p className="modal-note">{t("※登録済みの二段階認証情報は維持されます。")}</p>
          <div className="modal-actions">
            <button className="modal-btn cancel" onClick={() => setShowDeleteModal(false)} type="button">
              {t("キャンセル")}
            </button>
            <button className="modal-btn confirm" onClick={removeSavedCredentials} type="button">
              {t("削除する")}
            </button>
          </div>
        </Modal>
      )}</DialogPresence>

      {/* MFA Delete Confirmation Modal */}
      <DialogPresence>{showMfaDeleteModal && (
        <Modal labelledBy="delete-mfa-title" onDismiss={() => setShowMfaDeleteModal(false)}>
          <h3 className="modal-title" id="delete-mfa-title">{t("二段階認証情報を削除しますか")}</h3>
          <p className="modal-text">{t("登録されている二段階認証情報（手動入力キー、一時解除コード）をこの端末から削除します。この操作は取り消せません。")}</p>
          <div className="modal-actions">
            <button className="modal-btn cancel" onClick={() => setShowMfaDeleteModal(false)} type="button">
              {t("キャンセル")}
            </button>
            <button className="modal-btn confirm" onClick={removeSavedMfa} type="button">
              {t("削除する")}
            </button>
          </div>
        </Modal>
      )}</DialogPresence>

      {toast && <div className="cache-toast" role="status">{t("キャッシュを削除しました。")}</div>}
      <DialogPresence>{showCacheDeleteModal && (
        <Modal labelledBy="delete-cache-title" onDismiss={() => setShowCacheDeleteModal(false)}>
          <h3 className="modal-title" id="delete-cache-title">{t("削除するデータを選択")}</h3>
          <div className="cache-options">
            {cacheGroups.map(group => <label key={group}>
              <input type="checkbox" checked={groups.includes(group)} onChange={event =>
                setGroups(event.target.checked ? [...groups, group] : groups.filter(item => item !== group))} />
              {group === "koan" || group === "cle" ? groupLabels[group] : t(groupLabels[group])}
            </label>)}
          </div>
          <p className="modal-text">{t("合計")}　{formatStorageBytes(selectedBytes)}</p>
          {syncing && <p role="status">{t("更新が終わるまでお待ちください。")}</p>}
          <p className="modal-note">{t("認証情報・二段階認証情報・テーマ・利用規約への同意は削除されません。")}</p>
          <div className="modal-actions">
            <button data-initial-focus className="modal-btn cancel" onClick={() => setShowCacheDeleteModal(false)} type="button">
              {t("キャンセル")}
            </button>
            <button className="modal-btn confirm" disabled={syncing || !groups.length} onClick={clearCache} type="button">
              {t("選択したデータを削除")}
            </button>
          </div>
        </Modal>
      )}</DialogPresence>

      {/* MFA Wizard Modal */}
      <DialogPresence>{showMfaWizardModal && (mfaWizardStep !== "qr" || Boolean(savedSecrets?.totpSecret)) && (
        <Modal
          className="mfa-wizard-modal"
          labelledBy={`mfa-wizard-title-${mfaWizardStep}`}
          onDismiss={mfaWizardStep === "registering" && !mfaRegistrationTimedOut ? undefined : closeMfaWizard}
          overlayClassName="mfa-wizard-overlay"
        >
            <div className="mfa-wizard-viewport">
              <div className="mfa-wizard-track">
                {mfaWizardStep === "consent" && (
                  <div className="mfa-wizard-slide mfa-consent-slide">
                    <header className="mfa-consent-header">
                      <h3 className="modal-title" id="mfa-wizard-title-consent" tabIndex={-1}>{t("二段階認証を自動登録します")}</h3>
                      <p>{t("開始前に2点ご確認ください。")}</p>
                    </header>

                    <div className="mfa-consent-body">
                      <div className="consent-notice">
                        <span className="consent-notice-number">1</span>
                        <div>
                          <h4>{t("現在の認証コードは使えなくなります")}</h4>
                          <p>{t("登録すると既存の認証アプリの設定が更新されます。完了後に表示されるQRコードを再読み込みしてください。")}</p>
                        </div>
                      </div>

                      <div className="consent-notice">
                        <span className="consent-notice-number">2</span>
                        <div>
                          <h4>{t("認証情報をこの端末に保存します")}</h4>
                          <p>{t("外部には送信せずこの端末内のみに保存します。共用PCでは登録しないでください。")}</p>
                        </div>
                      </div>

                      <div className="consent-checkboxes">
                        <label className="consent-checkbox-label">
                          <input
                            type="checkbox"
                            checked={mfaConsentChecked1}
                            onChange={(e) => setMfaConsentChecked1(e.target.checked)}
                          />
                          <span>{t("認証アプリの再登録が必要であることを理解しました")}</span>
                        </label>
                        <label className="consent-checkbox-label">
                          <input
                            type="checkbox"
                            checked={mfaConsentChecked2}
                            onChange={(e) => setMfaConsentChecked2(e.target.checked)}
                          />
                          <span>{t("端末内保存のリスクを理解しました")}</span>
                        </label>
                      </div>
                    </div>

                    <footer className="modal-actions mfa-consent-footer">
                      <button className="modal-btn cancel" onClick={closeMfaWizard} type="button">
                        {t("キャンセル")}
                      </button>
                      <button
                        className="modal-btn primary"
                        disabled={!mfaConsentChecked1 || !mfaConsentChecked2}
                        onClick={handleStartRegister}
                        type="button"
                      >
                        {t("登録を開始")}
                      </button>
                    </footer>
                  </div>
                )}
                {mfaWizardStep === "registering" && (
                  <div className="mfa-wizard-slide">
                    <div className="mfa-wizard-loading-content" role="status" aria-live="polite">
                      <div className="spinner-wrapper">
                        <svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide-icon spinner">
                          <path d="M21 12a9 9 0 1 1-6.219-8.56"/>
                        </svg>
                      </div>
                      <h3 className="modal-title loading-title" id="mfa-wizard-title-registering" tabIndex={-1}>{t("二段階認証を登録中…")}</h3>
                      <p className="modal-text loading-text">
                        {mfaRegistrationTimedOut
                          ? t("処理が長引いています。前面のタブを確認するか、閉じて再試行してください。")
                          : t("自動で登録を進めています。完了まで数秒お待ちください。")}
                      </p>
                      {mfaRegistrationTimedOut && (
                        <button className="modal-btn cancel" onClick={closeMfaWizard} type="button">
                          {t("閉じて再試行")}
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {mfaWizardStep === "qr" && (
                  <div className="mfa-wizard-slide step-qr-slide">
                    <h3 className="modal-title" id="mfa-wizard-title-qr" tabIndex={-1}>{t("登録情報・QRコード")}</h3>
                    <p className="modal-text qr-instruction-text">
                      {t("認証アプリでQRコードを読み込んでください（手動登録は右のキーを使用）。")}
                    </p>
                    <div className="mfa-qr-layout-container">
                      <div className="mfa-qr-left-col">
                        <div className="qr-box">
                          <canvas
                            aria-label={t("二段階認証登録用QRコード。読み取れない場合は手動入力用キーを使用してください。")}
                            role="img"
                            ref={qrCanvasRef}
                          />
                        </div>
                      </div>
                      <div className="mfa-qr-right-col">
                        <div className="mfa-secret-panel modal-secret-panel">
                          <div className="secret-row">
                            <span className="secret-label">{t("手動入力用キー")}</span>
                            <code className="secret-code">{showMfaSecret ? savedSecrets?.totpSecret : maskedTotpSecret}</code>
                            <div className="secret-actions">
                              <button
                                aria-label={showMfaSecret ? t("手動入力用キーを隠す") : t("手動入力用キーを表示")}
                                className="icon-action"
                                onClick={() => setShowMfaSecret(!showMfaSecret)}
                                title={showMfaSecret ? t("隠す") : t("表示")}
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
                              <button aria-label={t("手動入力用キーをコピー")} className="subtle-action" disabled={!savedSecrets?.totpSecret} onClick={() => savedSecrets?.totpSecret && void copyValue(savedSecrets.totpSecret, "手動入力用キーをコピーしました。")} type="button">
                                {t("コピー")}
                              </button>
                            </div>
                          </div>

                          {savedSecrets?.temporaryCancelCode && (
                            <div className="secret-row">
                              <span className="secret-label">{t("一時解除コード")}</span>
                              <code className="secret-code">{showCancelCode ? savedSecrets.temporaryCancelCode : maskedCancelCode}</code>
                              <div className="secret-actions">
                                <button
                                  aria-label={showCancelCode ? t("一時解除コードを隠す") : t("一時解除コードを表示")}
                                  className="icon-action"
                                  onClick={() => setShowCancelCode(!showCancelCode)}
                                  title={showCancelCode ? t("隠す") : t("表示")}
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
                                <button aria-label={t("一時解除コードをコピー")} className="subtle-action" onClick={() => void copyValue(savedSecrets.temporaryCancelCode, "一時解除コードをコピーしました。")} type="button">
                                  {t("コピー")}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="modal-actions qr-actions">
                      <p className="mfa-copy-status" role="status" aria-live="polite">{mfaCopyStatus && t(mfaCopyStatus)}</p>
                      <button
                        className="modal-btn cancel"
                        onClick={closeMfaWizard}
                        type="button"
                      >
                        {t("閉じる")}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
        </Modal>
      )}</DialogPresence>
    </div>

  );
});

function TaskDue({ task, now }: { task: CleTask; now: number }) {
  const { t, dates } = useLocale();
  const due = taskDeadline(task);
  if (due === null) return <span className="task-due">{task.dueAt ? t("期限不明") : t("期限なし")}</span>;
  // Submitted work needs no deadline warning.
  const group = taskGroup(task, now);
  const timing = group === "done" ? ""
    : group === "overdue" ? t("期限超過") : dateKey(new Date(due)) === dateKey(new Date(now)) ? t("今日") : "";
  return <time className={`task-due${timing ? " task-due-attention" : ""}`} dateTime={task.dueAt!}>
    {dates.time.format(due)}
    {timing && <small>{timing}</small>}
  </time>;
}

function TaskStatus({ task, now }: { task: CleTask; now: number }) {
  const { t, msg, dates } = useLocale();
  const status = taskStatus(task, now);
  return <span className="task-submission" data-status={status}>
    {t(status)}
    {status === "公開前" && task.release?.start != null && <small>{dates.time.format(task.release.start)}</small>}
    {task.status === "採点済み" && task.score !== undefined &&
      <small>{task.possibleScore !== undefined ? `${task.score}/${task.possibleScore}` : msg.points(task.score)}</small>}
  </span>;
}

const CANCELLED_COURSE = /【取消】|取消/;
const CLE_TIMETABLE_CODE = /^\d{4}-\d{2}-(\d{6})-/;

const CourseNames = createContext(buildCourseNames([]));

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

function lazyValue<T>(compute: () => T) {
  let value: T | undefined;
  return () => value ??= compute();
}

function buildCourseSummaries(data: KoanData, cleData: CleData): CourseSummary[] {
  const resolveCourse = createCleCourseResolver(cleData.courses);
  const knownCleIds = new Set(cleData.courses.map(course => course.courseId));
  const summaries: CourseSummary[] = [];
  const summariesByCode = new Map<string, CourseSummary[]>();
  const summariesByCleId = new Map<string, CourseSummary[]>();
  for (const koan of data.courses) {
    if (CANCELLED_COURSE.test(koan.title)) continue;
    const cleCourse = resolveCourse(koan, "detail");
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
      if (byId) {
        for (const summary of byId) collection(summary).push(item);
        continue;
      }
      // A stale or unavailable section must not reattach its links by code or title.
      if (knownCleIds.has(item.courseId)) continue;
      const code = timetableCodeFromCleDisplay(item.courseName);
      const candidates = code ? summariesByCode.get(code) : findSummaries(item.courseName);
      for (const summary of candidates ?? []) {
        if (!summary.cleCourse) collection(summary).push(item);
      }
    }
  };
  assignCleItems(cleData.tasks, (summary) => summary.tasks);
  assignCleItems(cleData.messages, (summary) => summary.messages);
  assignCleItems(cleData.announcements ?? [], (summary) => summary.announcements);
  for (const change of data.changes) {
    const exact = findSummaries(change.course).filter(summary => sameSubject(summary.koan.title, change.course));
    const candidates = exact.length <= 1 ? exact : exact.filter(summary =>
      courseSlots(summary.koan).some(slot => slot.period === periodNumber(change.period) &&
        slot.day === weekdayForChange(change.date)));
    if (candidates.length === 1) candidates[0].changes.push(change);
  }
  for (const notice of data.notices) {
    if (noticeCategory(notice.genre) !== "course") continue;
    for (const summary of courseNoticeTargets(notice, findSummaries)) summary.notices.push(notice);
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

function courseSlotLabel(course: CourseRegistration, { t, msg }: ReturnType<typeof useLocale>) {
  const slots = courseSlots(course);
  if (slots.length) return msg.slots(slots.map(({ day, period }) => {
    const weekday = [...timetableDays, "日" as const].find(value => value === day);
    return msg.slot(weekday ? t(weekday) : day, period);
  }));
  return [course.day, course.period].filter(Boolean).join(" ");
}

function outsideReason(course: CourseRegistration) {
  if (course.isIntensive) return "集中講義";
  const slots = courseSlots(course);
  if (!slots.length) return "曜日時限未定";
  return slots.some(slot => slot.day === "日") ? "日曜授業" : "時間割外";
}

function FetchAction({ onClick, label }: { onClick: () => void; label?: string }) {
  const { t } = useLocale();
  return <button className="desktop-outline-button" type="button" onClick={onClick}>{label ?? t("再試行")}</button>;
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
  icon: IllustrationName | "spinner";
  title: string;
  description?: string;
  variant?: "normal" | "subtle" | "rail" | "dashboard";
  className?: string;
  action?: ReactNode;
  headingLevel?: 2 | 3 | 4;
}) {
  const TitleTag = headingLevel === 2 ? "h2" : headingLevel === 4 ? "h4" : "h3";
  if (icon === "spinner") return (
    <div ref={loadingRef} className={`loading-placeholder ${variant} ${className}`} role="status" aria-live="polite">
      <TitleTag className="empty-state-title">{title}</TitleTag>
      {description && <p className="empty-state-desc">{description}</p>}
      <div className="skeleton-list" aria-hidden="true">
        {[0, 1, 2].map((row) => <div className="skeleton-row" key={row}><i /><div><i /><i /></div></div>)}
      </div>
    </div>
  );
  return (
    <div className={`empty-state ${variant} ${className}`}>
      <div className="empty-state-icon" aria-hidden="true">
        <EmptyIllustration name={icon} />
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
  partial,
  onRetry,
}: {
  source: string;
  status: string;
  updatedAt: string | null;
  loaded: boolean;
  loading: boolean;
  error: boolean;
  stale?: boolean;
  partial: boolean;
  onRetry?: () => void;
}) {
  const { t, msg, dates, diagnostic } = useLocale();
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
    ? status === CLE_WAITING_FOR_KOAN ? t(CLE_WAITING_FOR_KOAN)
      : loaded ? t("保存済みを表示中 · 更新中") : t("初回のデータを取得しています")
    : error
      ? diagnostic(status, "取得に失敗しました") || t("取得に失敗しました")
      : partial
        ? diagnostic(status, "一部の情報を取得できませんでした")
        : !loaded
          ? t("未取得")
          : msg.success(updatedAt ? dates.time.format(new Date(updatedAt)) : t("未取得"), stale);
  return (
    <div className={`source-status source-status-${state}`}>
      <span className="source-status-name">{source}</span>
      <span className="source-status-message" role={error ? "alert" : "status"}>{message}</span>
      {(error || partial || !loaded) && onRetry && (
        <button type="button" onClick={onRetry} disabled={loading}>
          {error || partial ? t("再試行") : t("取得")}
        </button>
      )}
    </div>
  );
}

type SelectCourse = (code: string, trigger: HTMLButtonElement) => void;

const CoursesPage = memo(function CoursesPage({
  courses, state, onRetry, onSelectCode, selectedCode, detail,
}: {
  courses: CourseSummary[];
  state: CollectionState;
  onRetry: () => void;
  onSelectCode: SelectCourse;
  selectedCode?: string;
  detail: ReactNode;
}) {
  const locale = useLocale();
  const { t } = locale;
  const courseDisplayName = useContext(CourseNames);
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
    title={state.loading ? t("授業情報を取得しています") : state.issue ? t("授業情報を確認できていません") :
      state.loaded ? t("授業情報がありません") : t("授業情報はまだ取得していません")}
    description={state.issue && !state.loading ? t("ヘッダーの同期の詳細を確認してください。") : undefined}
    action={(state.issue || !state.loaded) && <FetchAction onClick={onRetry} label={state.issue ? undefined : t("授業情報を取得")} />}
    headingLevel={2}
  />;
  return (
    <div className={`weekly-layout${detail ? " has-course" : ""}`}>
      <div className="weekly-grid-pane" aria-label={t("週間時間割の表示領域")} tabIndex={0}>
        <CourseTimetable courses={scheduled} onSelect={onSelectCode} selectedCode={selectedCode} />
      </div>
      <div className="weekly-side">
        {detail}
        {(!detail || irregular.length > 0) && (
          <section className="outside-courses" aria-label={t("時間割外の科目")}>
            <h2>{t("時間割外の科目")}</h2>
            {!irregular.length && <EmptyState icon="book-open" variant="rail"
              title={t("時間割外の科目はありません")}
            />}
            {irregular.map((course) => (
              <button key={course.code} type="button" className="outside-course row-action"
                aria-pressed={selectedCode === course.code}
                onClick={(event) => onSelectCode(course.code, event.currentTarget)}>
                <span><strong>{courseDisplayName(course.koan.title)}</strong><small>{[t(outsideReason(course.koan)), courseSlotLabel(course.koan, locale)].filter(Boolean).join(" · ")}</small></span>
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
  const { t, msg } = useLocale();
  const courseDisplayName = useContext(CourseNames);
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
    <div className="weekly-grid" role="table" aria-label={t("授業時間割")}>
      <div className="weekly-grid-heading" role="row">
        <div role="columnheader" aria-label={t("時限")} />
        {timetableDays.map((day) => <div role="columnheader" key={day}>{t(day)}</div>)}
      </div>
      {timetablePeriods.map((period) => (
        <div className="weekly-grid-period" role="row" key={period}>
          <div role="rowheader">{msg.period(period)}</div>
          {timetableDays.map((day) => (
            <div className="weekly-grid-cell" role="cell" key={day}>
              {slots.get(day + period)?.map((course) => {
                const room = courseTeacherRoom(course.koan).room;
                return <button key={course.code} type="button" className="weekly-course-button"
                  aria-label={msg.classLabel(courseDisplayName(course.koan.title), msg.slot(t(day), period), room === "未取得" ? t("未取得") : room)}
                  aria-pressed={course.code === selectedCode}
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

function PaneTabs<Id extends string>({ prefix, tabs, selected, onSelect, label, className = "pane-tabs" }: {
  className?: string;
  prefix: string;
  tabs: ReadonlyArray<{ id: Id; label: Message; count?: number | string; icon?: string; className?: string }>;
  selected: Id;
  onSelect: (id: Id) => void;
  label: string;
}) {
  const { t } = useLocale();
  const tabList = useSelectionIndicator<HTMLDivElement>(selected);
  useLayoutEffect(() => {
    if (tabList.current?.contains(document.activeElement)) {
      tabList.current.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
    }
  }, [selected]);
  return <div ref={tabList} className={className} role="tablist" aria-label={label}>
    {tabs.map((tab, index) => <button key={tab.id} id={`${prefix}-tab-${tab.id}`}
      role="tab" type="button" className={tab.className} aria-selected={selected === tab.id} tabIndex={selected === tab.id ? 0 : -1}
      aria-label={tab.count === undefined ? undefined : `${t(tab.label)} ${tab.count === "—" ? t("件数未確認") : tab.count}`}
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
    >{tab.icon && <img src={tab.icon} alt="" />}{t(tab.label)}{tab.count !== undefined && <small>{tab.count}</small>}</button>)}
  </div>;
}

const CourseDetail = memo(function CourseDetail({
  course, seen, snapshotNotices, tasksState, communicationStates, onRetry, onClose, onOpenNotice, onOpenAnnouncement,
  onOpenMaterials, materials, materialsPanel, materialsBusy,
}: {
  course: CourseSummary;
  seen: FirstSeen;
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
  const locale = useLocale();
  const { translateLabel, t } = locale;
  const now = useVisibleClock(course.tasks, seen);
  const teacherRoom = useMemo(() => courseTeacherRoom(course.koan), [course.koan]);
  const items = useMemo(() => communicationItems(course.notices, course.announcements, course.messages),
    [course.notices, course.announcements, course.messages]);
  const { state: { courseTab }, navigate } = useContext(NavigationContext)!;
  const [initialTab] = useState<typeof courseTabs[number]["id"]>(() => {
    if (course.tasks.length) return "tasks";
    if (items.length) return "communications";
    return materials?.materials.length ? "materials" : "tasks";
  });
  const tab = courseTab ?? initialTab;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  const currentChanges = useMemo(() => upcomingChanges(course.changes, now), [course.changes, now]);
  const otherChanges = useMemo(() => {
    const current = new Set(currentChanges);
    return course.changes.filter(change => !current.has(change));
  }, [course.changes, currentChanges]);
  const orderedTasks = useMemo(() => selectTasks(course.tasks, { now, seen }), [course.tasks, now, seen]);
  const tasksKnown = collectionReady(tasksState) && Boolean(course.cleCourse);
  const communicationsKnown = communicationStates.every(collectionReady) && Boolean(course.cleCourse);
  const counts = {
    tasks: course.tasks.length || (tasksKnown ? 0 : "—"),
    communications: items.length || (communicationsKnown ? 0 : "—"),
    materials: materials && (materials.complete !== false || materials.materials.length) ? materials.materials.length : "—",
  };
  return (
    <section className="desktop-course-detail" aria-labelledby="selected-course-title">
      <div className="desktop-course-header">
        <div className="course-toolbar">
          <button type="button" className="course-back" aria-label={t("授業詳細を閉じる")} title={t("授業詳細を閉じる")} onClick={onClose}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M20 12H4m7-7-7 7 7 7" />
            </svg>
          </button>
          <div className="desktop-course-links">
            {course.cleCourse && <AuthenticatedLink href={cleCourseUrl(course.cleCourse.courseId)}>CLE ↗</AuthenticatedLink>}
            {course.koan.syllabusUrl && <AuthenticatedLink href={course.koan.syllabusUrl}>{t("シラバス ↗")}</AuthenticatedLink>}
          </div>
        </div>
        <div className="pane-heading">
          <h2 id="selected-course-title" tabIndex={-1} ref={heading}>{course.koan.title}</h2>
        </div>
        <div className="desktop-course-meta">
          <dl>
            <div><dt>{t("教室")}</dt><dd>{teacherRoom.room === "未取得" ? t("未取得") : teacherRoom.room}</dd></div>
            <div><dt>{t("曜日・時限")}</dt><dd>{courseSlotLabel(course.koan, locale) || t("未定")}</dd></div>
            <div><dt>{t("教員")}</dt><dd>{teacherRoom.teacher === "未取得" ? t("未取得") : teacherRoom.teacher}</dd></div>
          </dl>
        </div>
        {!!currentChanges.length && <div className="course-current-changes" aria-label={t("直近の休講・変更")}>
          {currentChanges.map((change, i) => <p key={i}><strong>{translateLabel(change.type)}</strong><span>{changeDescription(change, locale)}</span></p>)}
        </div>}
        {!!otherChanges.length && <Disclosure className="course-change-history"
          title={<>{t("その他の変更・履歴")} {locale.msg.count(otherChanges.length)}</>}>
          {otherChanges.map((change, i) => <p key={i}><strong>{translateLabel(change.type)}</strong> {changeDescription(change, locale)}</p>)}
        </Disclosure>}
      </div>
      <PaneTabs prefix="course" label={t("授業情報")} selected={tab}
        tabs={courseTabs.map((item) => ({ ...item, count: counts[item.id] }))}
        onSelect={(next) => {
          if (next === tab) return;
          if (!courseTab) navigate({ courseTab: tab }, "replace");
          navigate({ courseTab: next });
          if (next === "materials" && !materialsBusy &&
            (!materialsPanel || (materials && !isMaterialCacheFresh(materials)))) onOpenMaterials();
        }} />
      {courseTabs.map((item) => <div key={item.id} role="tabpanel" id={`course-panel-${item.id}`}
        aria-labelledby={`course-tab-${item.id}`} className="course-scroll-panel" hidden={tab !== item.id} tabIndex={0}>
        {tab === item.id && (item.id === "tasks" ? <>
          <CollectionFeedback states={[tasksState]} onRetry={onRetry} hasContent={!!orderedTasks.length} />
          {orderedTasks.map((task) => <CleTaskRow task={task} now={now} key={`${task.courseId}:${task.id}`} />)}
          {!orderedTasks.length && (tasksKnown || collectionReady(tasksState)) &&
            <EmptyState icon={tasksKnown ? "check-circle" : "info"} variant="subtle" title={tasksKnown ? t("課題はありません") : t("CLEの対応する授業が未確認です")} />}
        </> : item.id === "communications" ? <>
          <CollectionFeedback states={communicationStates} onRetry={onRetry} hasContent={!!items.length} />
          <CommunicationList items={items} snapshotNotices={snapshotNotices}
            onOpenNotice={onOpenNotice} onOpenAnnouncement={onOpenAnnouncement} />
          {!items.length && communicationStates.every(collectionReady) &&
            <EmptyState icon={communicationsKnown ? "mail-open" : "info"} variant="subtle" title={communicationsKnown ? t("連絡はありません") : t("CLEの対応する授業が未確認です")} />}
        </> : course.cleCourse ? materialsPanel || <EmptyState icon="book-open" variant="subtle" className="materials-idle"
          title={materialsBusy ? t("別の授業の資料を保存中です。") : t("資料はまだ取得していません。")}
          action={<button type="button" disabled={materialsBusy} onClick={onOpenMaterials}>{t("資料を取得")}</button>}
        /> : <EmptyState icon="info" title={t("CLEの対応する授業が未確認です")} variant="subtle" />)}
      </div>)}
    </section>
  );
});

function changeDescription(change: ChangeItem, { t, msg }: ReturnType<typeof useLocale>) {
  const date = change.date === "今週" ? t("今週（日付未確定）") : change.date || t("日付未確認");
  return [date, change.period && msg.period(change.period.replace(/限$/, ""))].filter(Boolean).join(" ");
}

function CourseMaterialsContent({ list, loading, error, feedback, active, busy, onDownload, onDownloadAll, onRefresh }: {
  list: CleMaterialList | null;
  loading: boolean;
  error: string;
  busy: boolean;
  feedback?: DownloadFeedback;
  active: { id?: string; count?: number } | null;
  onDownload: (material: CleMaterial) => void;
  onDownloadAll: (retry: boolean, ids?: Set<string>) => void;
  onRefresh: () => void;
}) {
  const { t, msg, dates, diagnostic } = useLocale();
  const toolbar = useRef<HTMLDivElement>(null);
  const failure = useRef<HTMLParagraphElement>(null);
  const previousFeedback = useRef(feedback);
  const [started, setStarted] = useState<string>();
  useLayoutEffect(() => {
    const bar = toolbar.current!;
    const panel = bar.closest<HTMLElement>(".course-scroll-panel")!;
    // Leave room for a file row even when translated actions wrap onto another line.
    const measure = () => {
      const height = bar.offsetHeight;
      const sticky = panel.clientHeight >= Math.max(220, height + 96);
      bar.classList.toggle("is-sticky", sticky);
      panel.style.scrollPaddingTop = sticky ? `${height + 4}px` : "";
    };
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    observer.observe(panel);
    measure();
    return () => {
      observer.disconnect();
      panel.style.scrollPaddingTop = "";
    };
  }, []);
  useLayoutEffect(() => {
    if (feedback !== previousFeedback.current && feedback?.lastFailure) {
      failure.current?.scrollIntoView({ block: "nearest" });
    }
    const id = feedback !== previousFeedback.current ? feedback?.lastStarted : undefined;
    previousFeedback.current = feedback;
    setStarted(id);
    if (!id) return;
    const timeout = window.setTimeout(() => setStarted(undefined), 1600);
    return () => window.clearTimeout(timeout);
  }, [feedback, active]);
  const batch = active?.count ? undefined : feedback?.batch;
  const canRetry = batch && list?.materials.some(material => batch.failedPaths.has(material.id));
  const preview = loading && list && !list.updatedAt;
  const [query, setQuery] = useState("");
  const [unstarted, setUnstarted] = useState(false);
  const [selection, setSelection] = useState(new Set<string>());
  const starts = useMemo(() => list?.ownerHash ? materialStarts() : new Set<string>(), [list, feedback]);
  const rows = useMemo(() => list?.materials.map(material => ({
    material, version: materialVersion(list, material), addedAt: Date.parse(material.addedAt),
  })) ?? [], [list]);
  const terms = useMemo(() => searchTerms(query), [query]);
  const startedKeys = feedback?.startedKeys;
  const visible = useMemo(() => rows.filter(({ material, version }) =>
    (!unstarted || !(starts.has(version) || startedKeys?.has(version))) &&
    matchesSearch(terms, material, material.title, material.fileName, ...material.folderPath)),
    [rows, terms, unstarted, starts, startedKeys]);
  const selected = selection.size ? visible.filter(row => selection.has(row.version)) : [];
  const targets = selected.length ? selected : visible;
  const filtered = !!(terms.length || unstarted || selected.length);
  const bytes = targets.reduce((sum, row) => sum + row.material.size, 0);
  const size = targets.some(row => !row.material.size) ? t("容量不明") : formatFileSize(bytes);
  const now = Date.now();
  return <div className="course-materials">
    <div className="materials-toolbar" ref={toolbar}>
      <small role={preview ? "status" : undefined}>
        {preview ? msg.loadingMaterials(list.materials.length) : list?.updatedAt
          ? msg.materials(list.materials.length, dates.time.format(new Date(list.updatedAt)))
          : t("この授業の資料だけを取得します")}
      </small>
      {!!list?.materials.length && <div className="material-filters">
        <input type="search" aria-label={t("資料を検索")} placeholder={t("資料を検索")} value={query}
          onChange={event => { setQuery(event.target.value); setSelection(new Set()); }} />
        <label><input type="checkbox" checked={unstarted}
          onChange={event => { setUnstarted(event.target.checked); setSelection(new Set()); }} />{t("開始履歴なし")}</label>
      </div>}
      <div className="materials-actions">
        <button type="button" disabled={loading || busy} onClick={onRefresh}>{t("再取得")}</button>
        {!!list?.materials.length && (
          <>
            <small>{msg.count(targets.length)}{targets.length > 0 && " · " + size}</small>
            <button type="button" className="materials-download-all" aria-busy={!!active?.count}
              aria-label={filtered ? t("対象をダウンロード") + " " + msg.count(targets.length) : msg.download(list.materials.length)}
              disabled={loading || busy || !targets.length}
              onClick={() => onDownloadAll(false, new Set(targets.map(row => row.material.id)))}>
              {active?.count ? msg.downloading(String(active.count)) : filtered ? t("対象をダウンロード") : t("すべてダウンロード")}
            </button>
          </>
        )}
      </div>
      {batch && <div className="materials-result">
        <span role={batch.uncertain || batch.failedPaths.size ? "alert" : "status"}>
          {batch.uncertain ? t("開始状況が不明です。再試行前にダウンロード履歴を確認してください。")
            : <>{t("ダウンロード開始")} {msg.count(batch.started)}</>}
          {!!batch.failedPaths.size && <> · {t("失敗")} {msg.count(batch.failedPaths.size)}</>}
        </span>
        {canRetry && <button type="button" disabled={loading || busy}
          onClick={() => onDownloadAll(true)}>{t("失敗分だけ再試行")}</button>}
      </div>}
    </div>
    {loading && !preview && (list ? <p className="materials-refresh-status" role="status">{t("保存済みの一覧を表示しながら更新しています…")}</p>
      : <EmptyState icon="spinner" title={t("CLEから資料を読み込んでいます…")} variant="subtle" />)}
    {error && <p className="materials-error" role="alert">{diagnostic(error, "操作を完了できませんでした。もう一度お試しください。")}</p>}
    {!!list?.materials.length && !visible.length && <p role="status">{t("該当する資料はありません")}</p>}
    {visible.map(({ material, version, addedAt }) => {
      const age = now - addedAt;
      const failureMessage = feedback?.errors.get(material.id);
      const failed = typeof failureMessage === "string";
      const pending = active?.id === material.id;
      const name = msg.file(materialDisplayName(material));
      return <div className="material-row" key={material.id}>
        <input type="checkbox" aria-label={t("選択") + " " + material.fileName} checked={selection.has(version)}
          disabled={busy || loading} onChange={event => {
            const next = new Set(selection);
            if (event.target.checked) next.add(version);
            else next.delete(version);
            setSelection(next);
          }} />
        <div className="material-info"><strong>{starts.has(version) || startedKeys?.has(version) ? <em>{t("開始済み")}</em>
          : age >= 0 && age < 7 * 86400000 ? <em>NEW</em> : null}{material.title}</strong><span>{material.fileName}</span><small>{[material.folderPath.join(" / "), Number.isFinite(age) ? msg.added(dates.time.format(new Date(material.addedAt))) : "", formatFileSize(material.size)].filter(Boolean).join(" / ")}</small></div>
        <button type="button" aria-busy={pending} data-started={started === material.id || undefined}
          data-busy-label={t("取得中…")} aria-label={failed ? `${t("再試行")} · ${name}` : name}
          disabled={busy} onClick={() => onDownload(material)}>
          <span>{pending ? t("取得中…") : failed ? t("再試行") : t("保存")}</span>
        </button>
        {started === material.id && <span className="sr-only" role="status">{t("ダウンロード開始")}</span>}
        {failureMessage !== undefined && <p className="materials-error" ref={feedback?.lastFailure === material.id ? failure : null}
          role={feedback?.lastFailure === material.id ? "alert" : undefined}>
          {failureMessage === null ? t("開始状況が不明です。再試行前にダウンロード履歴を確認してください。")
            : failureMessage ? diagnostic(failureMessage, "操作を完了できませんでした。もう一度お試しください。") : t("失敗")}
        </p>}
      </div>;
    })}
    {!loading && !error && list && !list.materials.length && <EmptyState icon="book-open" title={t("ダウンロードできる資料はありません")} variant="subtle" />}
  </div>;
}

type CollectionState = { name: string; loaded: boolean; loading: boolean; issue: string };

function collectionReady(state: CollectionState) {
  return state.loaded && !state.loading && !state.issue;
}

function CollectionFeedback({ states, onRetry, hasContent = false }: { states: CollectionState[]; onRetry: () => void; hasContent?: boolean }) {
  const { t, msg } = useLocale();
  // The header owns refresh status when cached content is already visible.
  if (hasContent && states.every((state) => state.loaded)) return null;
  const pending = states.filter((state) => !collectionReady(state));
  if (!pending.length) return null;
  const busy = pending.some((state) => state.loading);
  const failed = pending.some((state) => state.issue && !state.loading);
  const names = pending.map(state => state.name);
  const title = msg.collection(names, busy, failed);
  if (busy && !hasContent) return <EmptyState icon="spinner" variant="subtle" title={title} />;
  return (
    <div className="collection-feedback" role="status">
      <EmptyState icon="info" variant="subtle" title={title}
        description={hasContent
          ? busy ? t("保存済みを表示中 · 更新中") : t("保存済みを表示中 · 最新情報は未確認")
          : t("情報を取得して、最新の状態を確認してください。")}
        action={!busy && <button className="desktop-outline-button" type="button" onClick={onRetry} aria-label={msg.load(names, failed)}>
          {failed ? t("再試行") : t("取得する")}
        </button>} />
    </div>
  );
}

function useVisibleClock(tasks: CleTask[], seen: FirstSeen) {
  const [revision, refresh] = useState(0);
  const clock = useMemo(() => {
    const now = Date.now();
    let next = now + 60_000 - now % 60_000;
    for (const task of tasks) {
      for (const boundary of [taskDeadline(task), task.release?.start, task.release?.end]) {
        if (boundary != null && boundary > now && boundary < next) next = boundary;
      }
    }
    return { now, next };
  }, [tasks, seen, revision]);

  useEffect(() => {
    const tick = () => refresh(value => value + 1);
    const timer = document.visibilityState === "hidden" ? undefined
      : window.setTimeout(tick, Math.max(0, clock.next - Date.now()));
    const onVisibility = () => {
      window.clearTimeout(timer);
      if (document.visibilityState !== "hidden") tick();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [clock]);
  return clock.now;
}

function japanTime(timestamp: number) {
  return new Date(timestamp + 9 * 60 * 60_000).toISOString();
}

function periodFinished(period: string, today: string, time: string) {
  const times = periodTimes(period, today);
  return !!times && time >= times[1];
}

const contactScopes = { all: "すべて", course: "授業連絡", personal: "個別連絡" } as const;

const Dashboard = memo(function Dashboard({
  feed,
  cleData, data, tasksState, surveyState, scheduleState, futureScheduleState, communicationStates, noticeState, courses,
  onRetry, onShowNotices, onShowTasks, onShowUndated, seen, onOpenNotice, onOpenAnnouncement, onSelectCourse,
  selectedCode, detail,
}: {
  feed: ReturnType<typeof homeCommunicationFeed> & { personalCount: number };
  cleData: CleData;
  data: KoanData;
  tasksState: CollectionState;
  surveyState: CollectionState;
  scheduleState: CollectionState;
  futureScheduleState: CollectionState;
  noticeState: CollectionState;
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
  const { translateLabel, t, msg, dates } = useLocale();
  const courseDisplayName = useContext(CourseNames);
  const now = useVisibleClock(cleData.tasks, seen);
  const localTime = japanTime(now);
  const today = localTime.slice(0, 10);
  const time = localTime.slice(11, 16);
  const { state: { choice, contactScope, showCommunications }, navigate, close } = useContext(NavigationContext)!;
  const scheduleTimestamp = Date.parse(data.scheduleUpdatedAt || data.lightUpdatedAt || "");
  const portalDate = Number.isFinite(scheduleTimestamp) ? japanTime(scheduleTimestamp).slice(0, 10) : "";
  const selectedByUser = choice?.today === today;
  const manualDate = selectedByUser ? choice.date : "";
  const changesOn = useMemo(() => indexChanges(data.changes), [data.changes]);
  const scheduleByDate = useMemo(() => {
    const dates = new Map<string, ScheduleItem[]>();
    for (const item of data.schedule) addToBucket(dates, item.date || portalDate, item);
    return dates;
  }, [data.schedule, portalDate]);
  const nextClass = useMemo(() => {
    const dated = /^\d{4}-\d{2}-\d{2}$/;
    let next = "";
    const candidate = (date: string, period: string) =>
      dated.test(date) && date >= today && date > manualDate && (!next || date < next) &&
      (date !== today || !periodFinished(period, today, time));
    for (const item of data.schedule) {
      const date = item.date || portalDate;
      if ((item.kind && item.kind !== "course") || !candidate(date, item.period)) continue;
      if (changesOn(date).some(change => change.type === "休講"
        && matchesScheduleChange(item, change))) continue;
      next = date;
    }
    for (const { type, date, period } of data.changes) {
      if (type === "補講" && candidate(date, period)) next = date;
    }
    return next;
  }, [today, time, manualDate, portalDate, data.schedule, data.changes, changesOn]);
  const selectedDate = manualDate || nextClass || today;
  const weekRef = useSelectionIndicator<HTMLDivElement>(selectedDate, selectedByUser);
  const selected = dateFromKey(selectedDate);
  const weekStart = addDays(selected, -((selected.getDay() + 6) % 7));
  const week = Array.from({ length: 7 }, (_, index) => addDays(weekStart, index));
  const outsideWeek = (key: string) => key < dateKey(weekStart) || key > dateKey(week[6]);
  const chooseDate = (date: string) => {
    if (date === selectedDate) return;
    if (choice?.today !== today) navigate({ choice: { today, date: selectedDate } }, "replace");
    navigate({ choice: { today, date } });
  };
  const jumpDate = outsideWeek(today) ? today : nextClass && outsideWeek(nextClass) ? nextClass : "";
  const weekKey = dateKey(weekStart);
  const days = useMemo(() => {
    const monday = dateFromKey(weekKey);
    const result = new Map<string, { schedule: ScheduleItem[]; changes: ChangeItem[]; hasClass: boolean }>();
    for (let i = 0; i < 14; i++) {
      const key = dateKey(addDays(monday, i));
      const schedule = scheduleByDate.get(key) ?? [];
      const changes = changesOn(key);
      const hasClass = schedule.some(item => (!item.kind || item.kind === "course") &&
        !changes.some(change => change.type === "休講" && matchesScheduleChange(item, change))) ||
        changes.some(change => change.type === "補講");
      result.set(key, { schedule, changes, hasClass });
    }
    return result;
  }, [weekKey, scheduleByDate, changesOn]);
  const { schedule, changes } = days.get(selectedDate)!;
  const through = dateKey(addDays(selected, 7));
  const following = [...days].filter(([key, day]) => key > selectedDate && key <= through &&
    (day.hasClass || day.changes.length > 0)).slice(0, 3);
  const onlyPortalSchedule = data.schedule.length > 0 && data.schedule.every((item) => !item.date);
  const month = selectedDate.slice(0, 7);
  const currentMonth = today.slice(0, 7);
  const beforeCurrentMonth = month < currentMonth;
  const dayState = month > currentMonth ? futureScheduleState : scheduleState;
  const dayKnown = dayState.loaded && !beforeCurrentMonth &&
    (!onlyPortalSchedule || selectedDate === portalDate);
  const tentativeChanges = selectedDate === today ? data.changes.filter((item) => item.date === "今週") : [];
  const communicationsTrigger = useRef<HTMLButtonElement>(null);
  const communicationsHeading = useRef<HTMLHeadingElement>(null);
  const wasShowingCommunications = useRef(false);
  useLayoutEffect(() => {
    if (showCommunications) communicationsHeading.current?.focus({ preventScroll: true });
    else if (wasShowingCommunications.current) communicationsTrigger.current?.focus({ preventScroll: true });
    wasShowingCommunications.current = showCommunications;
  }, [showCommunications]);
  const closeCommunications = () => {
    close(state => state.showCommunications);
  };
  const { items, preview, personalCount } = feed;
  const ready = communicationStates.every(collectionReady);
  const counts = {
    all: items.length || (ready ? 0 : "—"),
    course: items.length - personalCount || (ready ? 0 : "—"),
    personal: personalCount || (collectionReady(noticeState) ? 0 : "—"),
  };
  const filteredItems = useMemo(() => !showCommunications || contactScope === "all" ? items
    : items.filter(item => isPersonalContact(item) === (contactScope === "personal")),
    [items, contactScope, showCommunications]);
  const filteredStates = contactScope === "personal" ? [noticeState] : communicationStates;
  const { pendingTasks, undated, fresh } = useMemo(() =>
    homeTasks(cleData.tasks, now, seen, maxPreviewRows), [cleData.tasks, now, seen]);
  const surveys = useMemo(() => actionableSurveys(data.surveys, now), [data.surveys, now]);
  const content = useRef<HTMLDivElement>(null);
  const contactResults = useRef<HTMLDivElement>(null);
  useResultReveal(contactResults, contactScope);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const pane = content.current!;
    const measure = () => setHeight(pane.clientHeight);
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);
  const { taskCount, contactCount } = previewCounts(height, pendingTasks.length, items.length);
  const previewTasks = pendingTasks.slice(0, taskCount);
  // The reserved KOAN or CLE item may come from outside the first three.
  const communicationPreview = useMemo(() => [
    ...preview, ...items.slice(0, contactCount).filter(item => !preview.includes(item)),
  ].slice(0, contactCount), [preview, items, contactCount]);
  const dayHeading = (key: string) => <h2 className="daily-heading">
    <time dateTime={key}>{dates.scheduleHeading(dateFromKey(key))}</time>
    {key === today && <small>{t("今日")}</small>}
  </h2>;
  return (
    <>
      <aside className="home-schedule" aria-label={t("日別時間割")}>
        <div className="schedule-week-label">
          <strong>{dates.month.format(selected)}</strong>
          {jumpDate && <button className="text-action" type="button" onClick={() => chooseDate(jumpDate)}>
            {jumpDate === today ? t("今日に戻る") : t("次の授業日へ")}
          </button>}
        </div>
        <div ref={weekRef} className="home-week" role="group" aria-label={t("表示する日")}>
          {week.map((day) => {
            const key = dateKey(day);
            return <button key={key} type="button" aria-pressed={key === selectedDate}
              data-class={days.get(key)?.hasClass} aria-label={dates.full.format(day)} onClick={() => chooseDate(key)}>
              <span>{dates.weekday.format(day)}</span><strong>{day.getDate()}</strong>
            </button>;
          })}
        </div>
        <div className="daily-schedule" data-selected={selectedByUser || undefined} key={selectedDate}>
          {dayHeading(selectedDate)}
          {beforeCurrentMonth
            ? !schedule.length && <div role="status"><EmptyState icon="calendar" title={t("この日の時間割は保存されていません")} variant="rail" /></div>
            : <CollectionFeedback states={[{ ...dayState, loaded: dayKnown }]} onRetry={onRetry} hasContent={!!schedule.length} />}
          <DailyClasses date={selectedDate} schedule={schedule} changes={changes} courses={courses}
            selectedCode={selectedCode} onSelectCourse={onSelectCourse} />
          {!schedule.length && !changes.length && collectionReady({ ...dayState, loaded: dayKnown }) &&
            <EmptyState icon="calendar" title={t("選択した日の授業はありません")} variant="rail"
              action={nextClass && !outsideWeek(nextClass) && <button className="text-action" type="button"
                onClick={() => chooseDate(nextClass)}>{msg.nextClass(dates.full.format(dateFromKey(nextClass)))}</button>} />}
          {!!tentativeChanges.length && <div className="daily-tentative">
            <h2>{t("今週（日付未確定）")}</h2>
            {tentativeChanges.map((item, index) => <p key={index}><strong>{translateLabel(item.type)}</strong> {courseDisplayName(item.course)}</p>)}
          </div>}
          {following.map(([key, day]) => <div className="following-day" key={key}>
            {dayHeading(key)}
            <DailyClasses date={key} schedule={day.schedule} changes={day.changes} courses={courses}
              selectedCode={selectedCode} onSelectCourse={onSelectCourse} />
          </div>)}
        </div>
      </aside>
      <div className="home-content" ref={content}>
        {detail || (showCommunications ? <section className="home-communications-all" aria-labelledby="all-communications-title">
          <div className="pane-heading home-pane-heading">
            <div><h2 tabIndex={-1} id="all-communications-title" ref={communicationsHeading}>{t("連絡一覧")}</h2></div>
            <div className="pane-actions">
              <button className="text-action" type="button" onClick={onShowNotices}>{t("掲示 ›")}</button>
              <button className="desktop-outline-button" type="button" onClick={closeCommunications}>{t("閉じる")}</button>
            </div>
          </div>
          <div className="task-status-tabs contact-filters" role="group" aria-label={t("連絡の種類")}>
            {(Object.keys(contactScopes) as (keyof typeof contactScopes)[]).map(scope =>
              <button key={scope} type="button" aria-pressed={contactScope === scope}
                aria-controls="contact-results" data-empty={counts[scope] === 0} onClick={() => {
                  if (contactScope === scope) return;
                  navigate({ contactScope: scope });
                  if (content.current) content.current.scrollTop = 0;
                }}>
                {t(contactScopes[scope])}<b>{counts[scope]}</b>
              </button>)}
          </div>
          <div id="contact-results" ref={contactResults}>
            <CollectionFeedback states={filteredStates} onRetry={onRetry} hasContent={!!filteredItems.length} />
            <CommunicationList items={filteredItems} snapshotNotices={data.notices}
              onOpenNotice={onOpenNotice} onOpenAnnouncement={onOpenAnnouncement} />
            {!filteredItems.length && filteredStates.every(collectionReady) && <EmptyState icon="mail-open" title={t("連絡はありません")} variant="dashboard" />}
          </div>
        </section> : <>
          <section className="next-actions" aria-labelledby="home-tasks-title">
            <div className="pane-heading home-pane-heading">
              <div><h2 id="home-tasks-title">{t("課題")}</h2></div>
              <button className="text-action" type="button" onClick={onShowTasks}>{t("課題一覧 ›")}</button>
            </div>
            <CollectionFeedback states={[tasksState]} onRetry={onRetry} hasContent={!!previewTasks.length} />
            {previewTasks.map((task) => <CleTaskRow task={task} now={now} showCourse key={`${task.courseId}:${task.id}`} />)}
            {undated > 0 && <button className="row-action undated-link" type="button" onClick={onShowUndated}>
              {msg.undated(undated, fresh)} ›
            </button>}
            {!previewTasks.length && collectionReady(tasksState) && <EmptyState icon="check-circle" variant="dashboard"
              title={cleData.tasks.length ? t("提出が必要な課題はありません") : t("課題はありません")}
            />}
          </section>
          <section aria-labelledby="home-communications-title">
            <div className="pane-heading home-pane-heading">
              <div><h2 id="home-communications-title">{t("連絡")}</h2></div>
              <button className="text-action" type="button" ref={communicationsTrigger}
                onClick={() => navigate({ showCommunications: true })}>{t("連絡一覧 ›")}</button>
            </div>
            <CollectionFeedback states={communicationStates} onRetry={onRetry} hasContent={!!items.length} />
            <CommunicationList items={communicationPreview} snapshotNotices={data.notices}
              onOpenNotice={onOpenNotice} onOpenAnnouncement={onOpenAnnouncement} />
            {!items.length && communicationStates.every(collectionReady) && <EmptyState icon="mail-open" title={t("連絡はありません")} variant="dashboard" />}
          </section>
          {(surveys.length > 0 || !collectionReady(surveyState)) && <section aria-labelledby="home-surveys-title">
            <div className="pane-heading home-pane-heading"><h2 id="home-surveys-title">{t("アンケート")}</h2></div>
            <CollectionFeedback states={[surveyState]} onRetry={onRetry} hasContent={!!surveys.length} />
            {surveys.map((survey, index) => <AuthenticatedLink className="desktop-list-row compact-task-row" href={SURVEYS_URL}
              key={`${survey.title}-${survey.courseName}-${index}`}>
              <span className="row-subject"><strong>{survey.title}</strong><small>{survey.courseName ? courseDisplayName(survey.courseName) : t("全学")}</small></span>
              <time dateTime={survey.endAt || undefined}>{survey.endAt ? dates.due.format(new Date(survey.endAt)) : t("期限なし")}</time>
              <DestinationIcon label={t("アンケート一覧")} />
            </AuthenticatedLink>)}
          </section>}
        </>)}
      </div>
    </>
  );
});

const SURVEY_ACTION_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;

function actionableSurveys(surveys: KoanSurvey[], now: number) {
  const pending = [];
  for (const survey of surveys) {
    if (survey.completed || !survey.endAt || (survey.status && !isOpenSurvey(survey.status))) continue;
    const end = Date.parse(survey.endAt);
    if (end >= now && end - now <= SURVEY_ACTION_WINDOW_MS) pending.push({ survey, end });
  }
  return pending.sort((a, b) => a.end - b.end).map(item => item.survey);
}

const DailyClasses = memo(function DailyClasses({ date, schedule, changes, courses, selectedCode, onSelectCourse }: {
  date: string;
  schedule: ScheduleItem[];
  changes: ChangeItem[];
  courses: CourseSummary[];
  selectedCode?: string;
  onSelectCourse: SelectCourse;
}) {
  const courseDisplayName = useContext(CourseNames);
  const { translateLabel, t, msg } = useLocale();
  const findCourses = useMemo(() => createCourseTitleMatcher(courses, (course) => course.koan.title), [courses]);
  const entries = useMemo(() => {
    const entries = schedule.map((item) => ({
      title: !item.kind || item.kind === "course" ? courseDisplayName(item.title) : item.title,
      period: item.period,
      room: item.room,
      hours: !item.kind || item.kind === "course" ? periodTimes(item.period, date) : undefined,
      changes: changes.filter((change) => matchesScheduleChange(item, change)).map((change) => change.type),
      tag: item.kind === "holiday" ? t("休日") : t("予定"),
      course: !item.kind || item.kind === "course" ? findCourses(item.title)[0] : undefined,
    }));
    for (const change of changes.filter((item) => !schedule.some((entry) => matchesScheduleChange(entry, item)))) {
      entries.push({ title: courseDisplayName(change.course), period: change.period, room: "", changes: [change.type], tag: "",
        hours: periodTimes(change.period, date), course: findCourses(change.course)[0] });
    }
    entries.sort((a, b) => Number(periodNumber(a.period) || 0) - Number(periodNumber(b.period) || 0));
    return entries;
  }, [schedule, changes, courseDisplayName, date, t, findCourses]);
  return entries.map(({ title, period, room, hours, changes, tag, course }, index) => {
    const label = periodNumber(period);
    const content = <>
      <strong className="daily-period">{label ? msg.period(label) : period || tag}</strong>
      <span className="row-subject"><strong>{title}</strong>
        {(hours || room || changes.length > 0) && <small>{hours && <span className="daily-hours">{hours.join(" – ")}</span>}{room}{changes.map((change, i) => <em key={i}>{translateLabel(change)}</em>)}</small>}
      </span>
      {course && <span className="daily-chevron" aria-hidden="true">›</span>}
    </>;
    return course ? <button type="button" className="daily-row row-action" key={index}
      aria-pressed={selectedCode === course.code} onClick={(event) => onSelectCourse(course.code, event.currentTarget)}>{content}</button>
      : <div className="daily-row" key={index}>{content}</div>;
  });
});

function CleTaskRow({ task, now, showCourse = false }: { task: CleTask; now: number; showCourse?: boolean }) {
  const { t } = useLocale();
  const courseDisplayName = useContext(CourseNames);
  return <AuthenticatedLink className="desktop-list-row compact-task-row" href={cleTaskUrl(task)}>
    <span className="row-subject"><strong>{task.title}</strong><small>
      {showCourse && <>{courseDisplayName(task.courseName)} <span aria-hidden="true"> · </span></>}
      <TaskStatus task={task} now={now} />
    </small></span>
    <TaskDue task={task} now={now} />
    <DestinationIcon label={t("CLEの科目別の成績・課題")} />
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
  const { t } = useLocale();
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
    {query && <button type="button" aria-label={t("検索語を消去")} onClick={clear}>×</button>}
  </div>;
}

const taskLabels = {
  all: "未提出", upcoming: "期限前", overdue: "期限切れ", undated: "期限なし", done: "提出済み・採点済み",
} as const;
const defaultTaskOptions = { query: "", status: "all" as TaskStatusFilter, courseId: null as string | null };

function shortDeadline(time: number, now: number, today: string) {
  if (!Number.isFinite(time)) return "";
  const date = new Date(time);
  return dateKey(date) === dateKey(new Date(now)) ? today : `${date.getMonth() + 1}/${date.getDate()}`;
}

const TasksPage = memo(function TasksPage({ tasks, state, onRetry, seen, courses, onSelectCourse }: {
  tasks: CleTask[]; state: CollectionState; onRetry: () => void;
  seen: FirstSeen; courses: CourseSummary[]; onSelectCourse: SelectCourse;
}) {
  const { t, msg } = useLocale();
  const courseDisplayName = useContext(CourseNames);
  const { state: { tasks: options }, navigate } = useContext(NavigationContext)!;
  const now = useVisibleClock(tasks, seen);
  const { status, courseId } = options;
  const [query, setQuery] = useState(options.query);
  useLayoutEffect(() => setQuery(options.query), [options]);
  const deferredQuery = useDeferredValue(query);
  const filtered = searchTerms(deferredQuery).length > 0 || status !== "all" || courseId !== null;
  const taskList = useMemo(() =>
    prepareTaskList(tasks, { query: deferredQuery, now, seen }, courseDisplayName),
    [tasks, deferredQuery, now, seen, courseDisplayName]);
  const { allSummary, summary, courses: items, course, results, sections } = useMemo(() =>
    filterTaskList(taskList, status, courseId), [taskList, status, courseId]);
  const taskSections = useMemo(() => sections.map(({ group, rows }) => <section className="task-section" key={group ?? "flat"}>
    {group && <h3>{t(taskLabels[group])} {rows.length}</h3>}
    {rows.map(task => <AuthenticatedLink key={taskKey(task)} className="task-row"
      data-group={taskGroup(task, now)} href={cleTaskUrl(task)}>
      <span className="row-subject">
        <strong>{isNewUndated(task, seen, now) && <span className="fresh" aria-label={t("新着")}>● </span>}{task.title}</strong>
        {!course && <small>{courseDisplayName(task.courseName)}</small>}
      </span>
      <TaskStatus task={task} now={now} />
      <TaskDue task={task} now={now} />
      <DestinationIcon label={t("CLEの科目別の成績・課題")} />
    </AuthenticatedLink>)}
  </section>),
    [sections, t, now, seen, course, courseDisplayName]);
  const detail = course && (courses.find(item => item.cleCourse?.courseId === courseId)
    ?? courses.find(item => item.tasks.some(task => task.courseId === courseId)));
  const known = collectionReady(state) || tasks.length > 0;
  const noMatches = !results.length && filtered && (state.loaded || tasks.length > 0);
  const countFor = (item: typeof summary, filter = status) =>
    filter === "all" ? item.count : item.groups[filter].length;
  // The default task view excludes completed work. Keep a done-only search reachable.
  const resetStatus = allSummary.count ? "all" : "done";
  const resetCount = countFor(allSummary, resetStatus);
  const scroller = useRef<HTMLDivElement>(null);
  useResultReveal(scroller, courseId, status);
  const onOptionsChange = (next: typeof defaultTaskOptions) => {
    const changed = next.status !== status || next.courseId !== courseId;
    if (!changed && next.query === query) return;
    setQuery(next.query);
    navigate({ tasks: next }, changed ? "push" : "replace", changed ? 0 : 180);
    if (scroller.current) scroller.current.scrollTop = 0;
  };
  return (
    <section className="all-tasks" aria-label={t("全科目の課題")}>
      <div className="group-panes">
        <div className="group-list task-sidebar">
          <h2 id="task-course-title">{t("授業")}</h2>
          <button type="button" className="row-action task-option" aria-pressed={!courseId} aria-controls="task-detail"
            onClick={() => onOptionsChange({ ...options, query, courseId: null })}>
            <strong>{t("すべての授業")}</strong><b>{known ? countFor(allSummary) : "—"}</b>
          </button>
          <section className="task-courses" aria-labelledby="task-course-title">
            {items.map(item => {
              const count = countFor(item);
              const fresh = (status === "all" || status === "undated") && item.fresh > 0;
              const hint = status === "all" || status === "upcoming"
                ? shortDeadline(item.next, now, t("今日")) ||
                  (count && item.groups.overdue.length === count ? t("超過") : "")
                : "";
              return <button key={item.courseId} type="button" className="row-action task-option"
                aria-pressed={courseId === item.courseId} aria-controls="task-detail" data-empty={!count}
                onClick={() => onOptionsChange({ ...options, query, courseId: item.courseId })}>
                <span className="row-subject"><strong>{item.name}</strong>
                  {(hint || fresh) && <small>
                    {fresh && <span className="fresh" aria-label={t("新着あり")}>● </span>}{hint}
                  </small>}
                </span>
                <b>{count}</b>
              </button>;
            })}
          </section>
        </div>
        <div className="task-detail" id="task-detail">
          <div className="pane-heading">
            <div>
              <h2>{course?.name ?? t("すべての授業")}</h2>
              <span aria-live="polite">{!known ? t("—件") : course
                ? msg.pending(summary.count, summary.groups.done.length)
                : msg.count(results.length)}</span>
            </div>
            <div className="task-heading-actions">
              {detail && <button type="button" className="text-action"
                onClick={event => onSelectCourse(detail.code, event.currentTarget)}>{t("授業詳細を開く ›")}</button>}
              <SearchField label={t("課題名・科目名で検索")} query={query}
                onChange={(value) => onOptionsChange({ ...options, query: value })} />
            </div>
          </div>
          <div className="task-status-tabs" role="group" aria-label={t("状況")}>
            {(Object.keys(taskLabels) as TaskStatusFilter[]).map(key => {
              const count = countFor(summary, key);
              return <button key={key} type="button" aria-pressed={status === key} aria-controls="task-detail"
                data-empty={!count} onClick={() => onOptionsChange({ ...options, query, status: key })}>
                {t(taskLabels[key])}<b>{known ? count : "—"}</b>
                {key === "undated" && summary.fresh > 0 && <span className="fresh">● {t("新着")}{summary.fresh}</span>}
              </button>;
            })}
          </div>
          <div className="task-list-scroll" ref={scroller} tabIndex={0} role="region" aria-label={t("課題一覧の表示領域")}>
            {!collectionReady(state) && !(state.loaded && results.length > 0) &&
              <CollectionFeedback states={[state]} onRetry={onRetry} hasContent={!!results.length} />}
            {taskSections}
            {!results.length && (noMatches || collectionReady(state)) && <EmptyState
              icon={noMatches ? "search" : "check-circle"} headingLevel={2}
              title={noMatches ? t("条件に一致する課題はありません") : tasks.length ? t("提出が必要な課題はありません") : t("課題はありません")}
              action={noMatches ? resetCount > 0 && (
                <button className="desktop-outline-button" type="button" onClick={() => {
                  onOptionsChange({ query, courseId: null, status: resetStatus });
                  scroller.current?.focus();
                }}>{t("絞り込みを解除")}{resetStatus === "done" && ` · ${t(taskLabels.done)}`} ({msg.count(resetCount)})</button>
              ) : tasks.length > 0 && <button className="desktop-outline-button" type="button"
                    onClick={() => {
                      onOptionsChange({ ...options, query, status: "done" });
                      scroller.current?.focus();
                    }}>{t("提出済み・採点済みを表示")}</button>}
            />}
          </div>
        </div>
      </div>
    </section>
  );
});

function isImportantNotice(notice: Notice) {
  return isUniversityImportant(notice);
}


const gradeTabs = [
  { id: "categories", label: "科目区分" }, { id: "gpa", label: "学期 GPA" }, { id: "history", label: "履修成績" },
] as const;

const Grades = memo(function Grades({ data, loading, error, onRetry }: { onRetry: () => void; data: GradeData | null; loading: boolean; error: boolean }) {
  const { t, msg } = useLocale();
  const { state: { gradeTab: tab, selectedGroup }, navigate } = useContext(NavigationContext)!;
  const history = tab === "history" ? data?.history : undefined;
  const courseDisplayName = useMemo(() => buildCourseNames(history?.map(item => item.course) ?? []), [history]);
  const setTab = (gradeTab: NavigationState["gradeTab"]) => navigate({ gradeTab });
  const detailPane = useRef<HTMLDivElement>(null);
  useResultReveal(detailPane, selectedGroup);
  const termGpas = tab === "gpa" ? data?.termGpas : undefined;
  const { gpaRows, gpaPoints, hasAmbiguousZero } = useMemo(() => {
    const rows = sortTermGpaRows(termGpas ?? []);
    return {
      gpaRows: rows,
      gpaPoints: buildGpaTrendPoints(termGpas ?? []),
      hasAmbiguousZero: rows.some(({ gpa }) => /^0+(?:\.0+)?$/.test(gpa.normalize("NFKC").trim())),
    };
  }, [termGpas]);
  if (!data) return (
    <EmptyState
      icon={loading ? "spinner" : error ? "info" : "graduation-cap"}
      title={loading ? t("成績を取得しています") : error ? t("成績を読み込めませんでした") : t("成績はまだ取得していません")}
      description={error ? t("ヘッダーの同期の詳細を確認してください。") : undefined}
      action={<FetchAction onClick={onRetry} label={error ? undefined : t("成績を取得")} />}
      headingLevel={2}
      variant="normal"
    />
  );

  const group = data.groups.find((item) => item.name === selectedGroup) || data.groups[0];
  return (
    <div className="desktop-grades">
      <section className="grade-metrics" aria-label={t("成績概要")}>
        <div><span>{t("修得単位数")}</span><strong>{data.creditsTotal ?? t("不明")}</strong></div>
        <div><span>{t("通算 GPA")}</span><strong>{data.cumulativeGpa || t("不明")}</strong></div>
        <div><span>{t("修得科目")}</span><strong>{data.courses.length}</strong></div>
        <div><span>{t("履修履歴")}</span><strong>{data.history.length}</strong></div>
      </section>
      <PaneTabs prefix="grades" tabs={gradeTabs} selected={tab} onSelect={setTab} label={t("成績の表示")} />
      {tab === "categories" && <div role="tabpanel" id="grades-panel-categories" aria-labelledby="grades-tab-categories"
        tabIndex={0} className="grade-categories group-panes">
        <section className="grade-group-list group-list" aria-labelledby="grade-group-title">
          <h2 id="grade-group-title">{t("科目小区分")}</h2>
          {!data.groups.length && <EmptyState icon="graduation-cap" title={t("表示できる科目区分はありません")} variant="subtle" />}
          {data.groups.map((item) => (
            <button className="row-action grade-group-button" key={item.name}
              aria-pressed={item === group} aria-controls="grade-group-detail" type="button"
              onClick={() => {
                if (item === group) return;
                navigate({ selectedGroup: item.name });
                if (detailPane.current) detailPane.current.scrollTop = 0;
              }}>
              <span className="row-subject"><strong>{item.name}</strong><small>{msg.courses(item.courses.length)}</small></span>
              <span className="grade-group-credits"><b>{item.credits}</b> {t("単位")}</span>
              <span aria-hidden="true">›</span>
            </button>
          ))}
        </section>
        <div className="grade-group-detail" id="grade-group-detail" ref={detailPane}>
          {group && <>
            <div className="pane-heading grade-detail-heading">
              <h2>{group.name}</h2><span>{msg.passed(group.courses.length)}</span>
            </div>
            {group.courses.length ? <GradeTable courses={group.courses} /> : <EmptyState icon="graduation-cap" title={t("所属科目はありません")} variant="subtle" />}
          </>}
        </div>
      </div>}
      {tab === "gpa" && <div role="tabpanel" id="grades-panel-gpa" aria-labelledby="grades-tab-gpa" tabIndex={0}
        className="grades-secondary-panel">
        {gpaRows.length ? <div className="grade-gpa-grid">
              <div className="grade-gpa-list">
                <div className="pane-heading grade-detail-heading"><h2>{t("学期 GPA")}</h2></div>
                <table className="desktop-grade-table grade-gpa-table">
                  <caption className="sr-only">{t("学期ごとの GPA")}</caption>
                  <thead><tr><th scope="col">{t("年度")}</th><th scope="col">{t("学期")}</th><th scope="col">GPA</th></tr></thead>
                  <tbody>
                    {gpaRows.map((item) => (
                      <tr key={item.key}>
                        <td>{item.year}</td><td>{msg.term(item.term)}</td><td>{item.gpa.trim() || t("未取得")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <GpaTrend points={gpaPoints} hasAmbiguousZero={hasAmbiguousZero} />
        </div> : <EmptyState icon="graduation-cap" title={t("学期 GPA はありません")} variant="subtle" />}
      </div>}
      {tab === "history" && <div role="tabpanel" id="grades-panel-history" aria-labelledby="grades-tab-history" tabIndex={0}
        className="grades-secondary-panel">
            {!data.history.length ? <EmptyState icon="graduation-cap" title={t("履修成績はありません")} variant="subtle" /> : <>
              <div className="pane-heading grade-detail-heading">
                <h2>{t("履修成績")}</h2><span>{msg.count(data.history.length)}</span>
              </div>
              <table className="desktop-grade-table grade-history-table">
                <caption className="sr-only">{t("履修成績")}</caption>
                <thead><tr><th scope="col">{t("科目名")}</th><th scope="col">{t("教員")}</th><th scope="col">{t("年度")}</th><th scope="col">{t("評語")}</th><th scope="col">{t("合否")}</th></tr></thead>
                <tbody>
                  {data.history.map((item, index) => (
                    <tr key={`${item.code}-${index}`}>
                      <td>{courseDisplayName(item.course)}</td><td>{item.teacher}</td><td>{item.year}</td><td>{item.grade}</td><td>{item.pass}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>}
      </div>}
    </div>
  );
});

const GpaTrend = memo(function GpaTrend({ points, hasAmbiguousZero }: { points: GpaTrendPoint[]; hasAmbiguousZero: boolean }) {
  const { t, msg } = useLocale();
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
    <div className="pane-heading grade-detail-heading"><h2 id="gpa-trend-title">{t("学期 GPA の推移")}</h2></div>
    {hasAmbiguousZero && <p className="gpa-trend-note">{t("0.00 は未算出と区別できないため、表にのみ表示します。")}</p>}
    {hasPoints ? <div className="gpa-chart" tabIndex={0}>
      <svg aria-label={t("学期ごとの公式 GPA の推移。各学期の値は表でも確認できます。")} role="img"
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
              <circle cx={x(index)} cy={y(point.value)} r="4"><title>{point.year} {msg.term(point.term)} {point.gpa}</title></circle>
              <text className="gpa-value" x={x(index)} y={y(point.value) - 12}>{point.gpa}</text>
            </>}
            <text className="gpa-label" x={x(index)} y={height - 30}>
              <tspan x={x(index)} dy="0">{point.year}</tspan>
              <tspan x={x(index)} dy="15">{msg.term(point.term)}</tspan>
            </text>
          </g>;
        })}
      </svg>
    </div> : <EmptyState icon="graduation-cap" title={t("推移を表示できる値はありません。")} variant="subtle" />}
  </section>;
});

const GradeTable = memo(function GradeTable({ courses }: { courses: GradeData["courses"] }) {
  const { t, msg } = useLocale();
  const courseDisplayName = useMemo(() => buildCourseNames(courses.map(item => item.course)), [courses]);
  const categories = useMemo(() => {
    const categories = new Map<string, GradeData["courses"]>();
    for (const course of courses) {
      const category = course.majorCategory || t("詳細区分未取得");
      const entries = categories.get(category) || [];
      entries.push(course);
      categories.set(category, entries);
    }
    return categories;
  }, [courses, t]);
  return <table className="desktop-grade-table">
    <caption className="sr-only">{t("科目小区分の成績一覧")}</caption>
    <colgroup><col /><col className="grade-term-col" /><col className="grade-units-col" /><col className="grade-grade-col" /></colgroup>
    <thead><tr><th scope="col">{t("科目詳細区分・科目名")}</th><th scope="col">{t("年度・学期")}</th>
      <th scope="col">{t("修得単位")}</th><th scope="col">{t("評語")}</th></tr></thead>
    {[...categories].map(([name, entries]) => (
      <tbody key={name}>
        <tr className="grade-subcategory">
          <th scope="rowgroup" colSpan={2}>{name} <small>{msg.courses(entries.length)}</small></th>
          <td><small>{t("小計")}</small> <b>{entries.reduce((sum, course) => sum + course.credits, 0)}</b></td><td />
        </tr>
        {entries.map((course, index) => (
          <tr key={`${course.course}-${course.year}-${index}`}>
            <th scope="row">{courseDisplayName(course.course)}</th><td>{course.year} {msg.term(course.term)}</td>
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

const CommunicationList = memo(function CommunicationList({ items, snapshotNotices, onOpenNotice, onOpenAnnouncement }: {
  items: CommunicationItem[];
  snapshotNotices: Notice[];
  onOpenNotice: (notice: Notice) => void;
  onOpenAnnouncement: (ann: CleAnnouncement) => void;
}) {
  const { t, msg, dates } = useLocale();
  const courseDisplayName = useContext(CourseNames);
  const noticeUrl = useMemo(() => createNoticeUrlLookup(snapshotNotices), [snapshotNotices, items]);
  if (!items.length) return null;
  return <div className="desktop-communications">{items.map((item) => {
    if (item.kind === "notice") {
      const notice = item.notice;
      const important = isImportantNotice(notice);
      const personal = isPersonalContact(item);
      const source = notice.department || notice.author;
      const label = item.unmatchedCourse ? t("その他の授業連絡") : personal ? t("個別連絡") : source || t("授業連絡");
      const url = noticeUrl(notice);
      return <NoticeButton key={item.key} notice={notice} snapshotNotices={snapshotNotices} onOpen={onOpenNotice}
        className="desktop-list-row communication-item row-action">
        <span className="row-subject"><strong>{notice.title}</strong>
          <small>{important && <em title={t("大学の重要指定")}>{t("重要")}</em>}{label}
            {item.unmatchedCourse && notice.course && ` · ${notice.course}`}
            {personal && source && ` · ${source}`}
            {notice.unread && <span className="notice-flag">{t("未読")}</span>}
          </small>
        </span>
        <span className="communication-date">{item.timestamp > 0 && dates.compact.format(item.timestamp)}</span>
        <NoticeDestination url={url} />
      </NoticeButton>;
    }
    if (item.kind === "announcement") {
      const ann = item.announcement;
      return <button className="desktop-list-row communication-item row-action" key={item.key} type="button" onClick={() => onOpenAnnouncement(ann)}>
        <span className="row-subject"><strong>{ann.title}</strong><small>{courseDisplayName(ann.courseName)}</small></span>
        <time className="communication-date" dateTime={ann.created}>{activityDateLabel(ann.created, Date.now(), dates)}</time>
        <DestinationIcon label={t("保存済みの本文を読む")} external={false} />
      </button>;
    }
    const message = item.message;
    return <AuthenticatedLink className="desktop-list-row communication-item" key={item.key} href={cleMessageUrl(message.courseId)}>
      <span className="row-subject"><strong>{courseDisplayName(message.courseName)}</strong>
        <small><em>{msg.unread(message.unreadCount)}</em></small></span>
      <span />
      <DestinationIcon label={t("CLEメッセージ")} />
    </AuthenticatedLink>;
  })}</div>;
});

function NoticeDestination({ url }: { url?: string }) {
  const { t } = useLocale();
  return <><DestinationIcon label={url ? t("KOANの個別掲示") : t("KOANで掲示を検索")} /><NewTabNotice /></>;
}

function prepareBoardConnection() {
  prepareAcademicConnection(BOARD_URL);
}

function NoticeButton({ index, notice, snapshotNotices, onOpen, onAvailabilityChange, className, children }: {
  index?: number;
  notice: Notice;
  snapshotNotices: Notice[];
  onOpen: (notice: Notice) => void;
  className: string;
  children: ReactNode;
  onAvailabilityChange?: (finished: boolean) => void;
}) {
  const { t } = useLocale();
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
      setError(t("新しいタブを開けませんでした。ブラウザのポップアップ設定を確認してください。"));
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
      showTabTransition(tab, t("掲示を開いています"), t("掲示のリンクを確認しています…"),
        t("リンクが見つからない場合は、KOANの掲示一覧を開きます。"));
      const resolving = resolveNoticeUrl(notice, snapshotNotices, async () => {
        if (tab.closed) return false;
        await ensureKoanLogin({ includePortalHtml: false });
        return !tab.closed;
      });
      onAvailabilityChange?.(false);
      const resolved = await resolving;
      if (tab.closed) return;
      tab.location.replace(resolved || BOARD_URL);
      if (resolved && resolved !== BOARD_URL) onOpen(notice);
    } catch {
      if (!tab.closed) {
        tab.location.replace(BOARD_URL);
        setError(t("個別掲示を確認できなかったため、掲示一覧を開きました。"));
      }
    } finally {
      pending.current = false;
      setOpening(false);
      onAvailabilityChange?.(true);
    }
  };
  return <>
    <button onPointerEnter={prepareBoardConnection} onFocus={prepareBoardConnection} data-notice-index={index} className={className} type="button" aria-disabled={opening || undefined} onClick={open}>{children}</button>
    {opening && <span className="sr-only" role="status">{t("掲示のリンクを確認しています")}</span>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </>;
}

const noticeScopes = {
  all: "すべて",
  important: "重要",
  attention: "要確認",
  unread: "未読",
  benefits: "特典・謝礼",
} as const;
type NoticeScope = keyof typeof noticeScopes;
const scopeKeys = Object.keys(noticeScopes) as NoticeScope[];
type ReferenceFilters = { query: string; genre: string; scope: NoticeScope };

type ReferenceNotice = {
  notice: Notice;
  score: number;
  important: boolean;
  benefit: ReturnType<typeof noticeBenefit>;
  search?: string;
};

// Navigating away unmounts the board. Reuse its ranking until a sync or
// read-state update replaces the notice array.
const boardRankings = new WeakMap<Notice[], ReferenceNotice[]>();

function rankedBoardNotices(snapshot: Notice[]) {
  const cached = boardRankings.get(snapshot);
  if (cached) return cached;
  const ranked: ReferenceNotice[] = [];
  for (const notice of snapshot) {
    if (noticeCategory(notice.genre) !== "board") continue;
    ranked.push({
      notice,
      score: attentionScore(notice),
      important: isImportantNotice(notice),
      benefit: noticeBenefit(notice),
    });
  }
  ranked.sort((a, b) => Number(b.important) - Number(a.important) || b.score - a.score);
  boardRankings.set(snapshot, ranked);
  return ranked;
}

const ReferenceDesk = memo(function ReferenceDesk({
  allNotices,
  loading,
  error,
  partial,
  loaded,
  onOpen,
  onAvailabilityChange,
  onRetry,
}: {
  allNotices: Notice[];
  loading: boolean;
  error: string;
  partial: boolean;
  loaded: boolean;
  onOpen: (notice: Notice) => void;
  onAvailabilityChange: () => void;
  onRetry: () => void;
}) {
  const { t, msg } = useLocale();
  const { state: { reference: options }, navigate } = useContext(NavigationContext)!;
  const { genre, scope } = options;
  const [query, setQuery] = useState(options.query);
  useLayoutEffect(() => setQuery(options.query), [options]);
  const deferredQuery = useDeferredValue(query);
  const scrollPane = useRef<HTMLElement>(null);
  useResultReveal(scrollPane, genre, scope);
  const update = (change: Partial<ReferenceFilters>) => {
    const next = { ...options, query, ...change };
    const changed = next.genre !== genre || next.scope !== scope;
    if (!changed && next.query === query) return;
    setQuery(next.query);
    navigate({ reference: next }, changed ? "push" : "replace", changed ? 0 : 180);
    if (scrollPane.current) scrollPane.current.scrollTop = 0;
  };
  const rankedNotices = rankedBoardNotices(allNotices);
  const { notices, total, genreCounts, scopeCounts, matchesQuery } = useMemo(() => {
    const terms = searchTerms(deferredQuery);
    const genreCounts = new Map(GENRES.filter(name => noticeCategory(name) === "board").map(name => [name, 0]));
    let total = 0;
    let matchesQuery = 0;
    const scopeCounts = { all: 0, important: 0, attention: 0, unread: 0, benefits: 0 };
    const notices: ReferenceNotice[] = [];
    for (const item of rankedNotices) {
      const category = item.notice.genre;
      if (category && !genreCounts.has(category)) genreCounts.set(category, 0);
      if (terms.length) {
        const { title, department, author } = item.notice;
        const text = item.search ??= searchTerms([title, department, author].join(" ")).join(" ");
        if (!terms.every(term => text.includes(term))) continue;
      }
      matchesQuery++;
      const matches = {
        all: true,
        important: item.important,
        attention: item.score >= 120,
        unread: item.notice.unread,
        benefits: Boolean(item.benefit),
      };
      // Each pane counts the other pane's selection, so alternatives remain visible.
      if (matches[scope]) {
        total++;
        if (category) genreCounts.set(category, genreCounts.get(category)! + 1);
      }
      if (genre && genre !== category) continue;
      scopeCounts.all++;
      if (matches.important) scopeCounts.important++;
      if (matches.attention) scopeCounts.attention++;
      if (matches.unread) scopeCounts.unread++;
      if (matches.benefits) scopeCounts.benefits++;
      if (matches[scope]) notices.push(item);
    }
    return { notices, total, genreCounts, scopeCounts, matchesQuery };
  }, [rankedNotices, deferredQuery, genre, scope]);
  const known = loaded || allNotices.length > 0;
  const genreLabel = (name: string) => name ? (isBoardGenre(name) ? t(name) : name).normalize("NFKC") : t("全ジャンル");
  const genreButton = (name: string, count: number) => (
    <button key={name} type="button" className="row-action task-option" aria-pressed={genre === name}
      aria-controls="notice-detail" data-empty={!count} onClick={() => update({ genre: name })}>
      <strong>{genreLabel(name)}</strong><b>{known ? count : "—"}</b>
    </button>
  );
  return (
    <div className="reference-page">
      <div className="group-panes">
        <section className="group-list task-sidebar" aria-labelledby="notice-genre-title">
          <h2 id="notice-genre-title">{t("ジャンル")}</h2>
          {genreButton("", total)}
          <div className="notice-genres">
            {Array.from(genreCounts, ([name, count]) => genreButton(name, count))}
          </div>
        </section>
        <div className="task-detail" id="notice-detail">
          <div className="pane-heading">
            <div>
              <h2>{genreLabel(genre)}</h2>
              <span aria-live="polite">{known ? msg.count(notices.length) : t("—件")}</span>
            </div>
            <div className="task-heading-actions">
              <SearchField label={t("掲示を検索")} query={query} onChange={query => update({ query })} />
            </div>
          </div>
          <div className="task-status-tabs" role="group" aria-label={t("状態")}>
            {scopeKeys.map(key => (
              <button key={key} type="button" aria-pressed={scope === key} aria-controls="notice-results"
                data-empty={!scopeCounts[key]} onClick={() => update({ scope: key })}>
                {t(noticeScopes[key])}<b>{known ? scopeCounts[key] : "—"}</b>
              </button>
            ))}
          </div>
          <section id="notice-results" className="notice-list-section" tabIndex={-1} aria-label={t("掲示一覧")} ref={scrollPane}>
            <NoticeList
              resetFilters={!notices.length && matchesQuery > 0 && (scope !== "all" || genre) ? (
                <button type="button" className="desktop-outline-button" onClick={() => {
                  update({ scope: "all", genre: "" });
                  scrollPane.current?.focus();
                }}>{t("絞り込みを解除")} ({msg.count(matchesQuery)})</button>
              ) : null}
              onRetry={onRetry}
              allNotices={allNotices}
              error={error}
              partial={partial}
              filtered={scope !== "all" || Boolean(genre) || searchTerms(deferredQuery).length > 0}
              showGenre={!genre}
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
      </div>
    </div>
  );
});

const NoticeList = memo(function NoticeList({
  resetFilters,
  showBenefits,
  showReasons,
  allNotices,
  error,
  partial,
  filtered,
  showGenre,
  loaded,
  loading,
  notices,
  onOpen,
  onAvailabilityChange,
  onRetry,
}: {
  resetFilters: ReactNode;
  showReasons: boolean;
  showBenefits: boolean;
  allNotices: Notice[];
  error: string;
  partial: boolean;
  filtered: boolean;
  showGenre: boolean;
  loaded: boolean;
  loading: boolean;
  notices: ReferenceNotice[];
  onOpen: (notice: Notice) => void;
  onAvailabilityChange: () => void;
  onRetry: () => void;
}) {
  const { t, msg } = useLocale();
  const { list, indices, offsets, bottom, enabled } = useNoticeWindow(notices);
  const [urlVersion, setUrlVersion] = useState(0);
  const noticeUrl = useMemo(() => createNoticeUrlLookup(allNotices), [allNotices, urlVersion]);
  const refreshUrls = useCallback((finished: boolean) => {
    if (finished) setUrlVersion(version => version + 1);
    onAvailabilityChange();
  }, [onAvailabilityChange]);

  const rows = useMemo(() => indices.flatMap((index, position) => {
    const { notice, score, important, benefit } = notices[index];
    const key = noticeKey(notice);
    const url = noticeUrl(notice);
    const previousEnd = position ? indices[position - 1] + 1 : 0;
    const gap = offsets[index] - offsets[previousEnd];
    return [
      gap > 0 && <div key={`gap-${index}`} aria-hidden="true" style={{ height: gap }} />,
      <NoticeButton index={index} key={key} notice={notice} snapshotNotices={allNotices} onOpen={onOpen}
        className="desktop-notice-row row-action" onAvailabilityChange={refreshUrls}>
        <span className="row-subject">
          <strong>{important && <em title={t("大学の重要指定")}>{t("重要")}</em>}{notice.title}</strong>
          <small>{[notice.department, notice.author].filter(Boolean).join(" / ") || t("発信元未取得")}
            {notice.unread && <span className="notice-flag">{t("未読")}</span>}
            {notice.isNew && <span className="notice-flag">{t("新着")}</span>}
          </small>
          {showReasons && score >= 120 && <p className="notice-candidate-reason">{t("候補の理由：")}{noticeAttentionReason(notice, { t, msg })}</p>}
          {showBenefits && benefit && <span className="notice-benefit-reason">{benefit.label}</span>}
        </span>
        {showGenre && <span className="notice-genre">{(isBoardGenre(notice.genre) ? t(notice.genre) : notice.genre).normalize("NFKC")}</span>}
        <span className="notice-period">{notice.period || t("期間未取得")} <NoticeDestination url={url} /></span>
      </NoticeButton>,
    ];
  }), [indices, notices, noticeUrl, offsets, allNotices, onOpen, refreshUrls, t, msg, showReasons, showBenefits, showGenre]);

  const noMatches = !notices.length && filtered && (loaded || allNotices.length > 0);
  const state = loading && !notices.length
    ? (
      <EmptyState
        icon="spinner"
        title={t("掲示を取得しています")}
        description={t("画面を切り替えても取得は続きます。")}
        headingLevel={2}
        variant="normal"
      />
    )
      : error && !notices.length
      ? (
        <EmptyState
          icon="info"
          title={t("掲示を読み込めませんでした")}
          action={<FetchAction onClick={onRetry} />}
          description={t("ヘッダーの同期の詳細を確認してください。")}
          headingLevel={2}
          variant="normal"
        />
      )
      : partial && !notices.length
        ? (
          <EmptyState
            icon="info"
            title={t("掲示を一部取得できませんでした")}
            action={<FetchAction onClick={onRetry} />}
            description={t("ヘッダーの同期の詳細を確認してください。")}
            headingLevel={2}
            variant="normal"
          />
        )
      : !loaded && !allNotices.length
        ? (
          <EmptyState
            icon="inbox"
            title={t("掲示はまだ取得していません")}
            action={<FetchAction onClick={onRetry} label={t("掲示を取得")} />}
            headingLevel={2}
            variant="normal"
          />
        )
        : !notices.length && !noMatches
          ? (
            <EmptyState
              icon="inbox"
              title={t("掲示はありません")}
              headingLevel={2}
              variant="normal"
            />
          )
          : null;
  if (noMatches) return <>
    {(loading || error || partial) && <p className="pane-message" role="status">
      {loading ? t("掲示を取得しています") : error ? t("掲示を読み込めませんでした") : t("掲示を一部取得できませんでした")}
    </p>}
    <EmptyState icon="search" title={t("条件に一致する掲示はありません")} action={resetFilters}
      description={loading || error || partial
        ? undefined
        : t("検索キーワードや絞り込み条件を変更してください。")}
      headingLevel={2} />
  </>;
  if (state) return state;
  return (
    <div ref={list} className="desktop-notice-list"
      style={{ "--notice-row-min-height": `${noticeRowMinHeight}px` } as CSSProperties}
      data-windowed={enabled || undefined} data-single-genre={!showGenre}>
      <div className="desktop-notice-columns" aria-hidden="true">
        <span>{t("件名・発信元")}</span>{showGenre && <span className="notice-genre">{t("ジャンル")}</span>}<span>{t("掲載期間")}</span>
      </div>
      {rows}
      {enabled && <div aria-hidden="true" style={{ height: bottom }} />}
    </div>
  );
});

export default App;
