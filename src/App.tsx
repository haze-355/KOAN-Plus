import { useBatchedPreview } from "./preview-batch";
import { fingerprint } from "./cle-crawl";
import { courseSlots, courseTeacherRoom, indexChanges, matchesScheduleChange, normalizeCourseTitle, periodNumber, sameSubject, weekdayForChange } from "./course-display";
import { announcementHtml } from "./announcement-html";
import { DialogPresence, useResultReveal, useSelectionIndicator } from "./motion";
import { noticeRowMinHeight as listRowMinHeight, useNoticeWindow } from "./useNoticeWindow";
import { maxPreviewRows, periodTimes, previewCounts } from "./home-layout";
import { useNavigation } from "./useNavigation";
import { isBoardGenre, isOpenSurvey } from "./koan-labels";
import { useLocale, type Message } from "./i18n";
import { buildCourseNames } from "./course-names";
import { isAuthenticationError } from "./request-error";
import { showTabTransition } from "./tabTransition";
import { AppBrand } from "./AppBrand";
import {
  createContext,
  useContext,
  lazy,
  Suspense,
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState, type CSSProperties,
  type ComponentProps, type ReactNode
} from "react";
import {
  BOARD_URL,
  PORTAL_URL,
  COURSES_REFRESH_TTL_MS,
  GENRES,
  NOTICE_SNAPSHOT_VERSION, SURVEYS_URL,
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
  mergeKoanLightUpdate
} from "./koan";
import {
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
  getCleRetryAt, getCourseTaskRetryAt, CLE_COURSES_TTL_MS, CLE_TASKS_TTL_MS, CLE_MESSAGES_TTL_MS, CLE_TASK_STATUSES_TTL_MS, CLE_ANNOUNCEMENTS_TTL_MS,
  refreshCle, refreshCourseTaskStatuses
} from "./cle";
import {
  clearCacheGroups, type CacheGroup, recordStorageDiagnostic,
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
  type StorageWriteResult
} from "./storage";
import {
  type AuthSettings, ensureCleLogin,
  ensureKoanLogin, clearDashboardRefresh, retryKoanRead,
  releaseGradeTabs, prepareAcademicConnection, loadAuthSettings,
  refreshCleLogin, checkLoginStatus
} from "./auth";
import ThemeToggleControl, { saveTheme, useTheme } from "./ThemeToggle";
import { activityDateLabel } from "./activity";
import { changeTimestamp, isUniversityImportant, upcomingChanges } from "./dashboard";
import { needsMessageRecoveryUpgrade } from "./cle";
import { cleCacheIssue, cleCollectionIssue } from "./cle-status";
import { noticeBenefit } from "./notice-benefits";
import { communicationItems, courseNoticeTargets, communicationPreview, homeCommunicationFeed, isPersonalContact, noticeCategory, type CommunicationItem } from "./communications";
import {
  taskFilters, prepareTaskList, filterTaskList, isOldDeadline, TASK_ARCHIVE_AGE_MS, taskFilter, taskGroup, taskKey, isNewUndated, updateFirstSeen, homeTasks, type HomeTaskScope, summarize, isNewGrade, selectTasks, taskDeadline, taskStatus,
  type FirstSeen, type TaskStatusFilter,
} from "./task-list";
import { matchesSearch, normalizeSearchText, searchTerms } from "./search";
import {
  coordinateSync, minimumSyncAt, readSyncState, finishSyncAttempt, GRADES_REFRESH_TTL_MS, isSyncFresh,
  RETRY_BASE_MS, startSyncAttempt, SYNC_STATE_KEY, syncRetryAt, withStorageLock, type SyncTarget,
} from "./sync";
import { useAutoSync } from "./useAutoSync";
import { AuthenticatedLink, ExternalLinkIcon, NewTabNotice, Disclosure, FetchAction, EmptyState, FilterGroup, PaneTabs, NavigationContext } from "./PageControls";
import { Modal, ModalIcon } from "./Modal";
import type { gradeTabs } from "./GradesPage";

let prefetchedSettings: typeof import("./SettingsPage").default | undefined;
async function loadSettings() {
  const page = await import("./SettingsPage");
  prefetchedSettings = page.default;
  return page;
}
const loadGrades = () => import("./GradesPage");
const LazySettings = lazy(loadSettings);
const Grades = lazy(loadGrades);

function Settings(props: ComponentProps<typeof LazySettings>) {
  const { t } = useLocale();
  // React.lazy suspends on first render even after import() resolves.
  // Keep the component type stable if prefetch finishes while editing.
  const [Page] = useState(() => prefetchedSettings ?? LazySettings);
  return (
    <Suspense fallback={<EmptyState icon="spinner" title={t("KOAN Plus を読み込んでいます…")} />}>
      <Page {...props} />
    </Suspense>
  );
}

function prefetchPage(view: AppView) {
  if (view === "settings" && !prefetchedSettings) void loadSettings().catch(() => {});
  if (view === "grades") void loadGrades().catch(() => {});
}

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

function latestTimestamp(...values: Array<string | null | undefined>) {
  let latest: string | null = null;
  for (const value of values) {
    if (value && (latest === null || value > latest)) latest = value;
  }
  return latest;
}

type SyncKind = "normal" | "partial" | "error" | "verified";
type LoginResult = "verified" | "signedOut" | "unknown";
const verifiedMessage = "ログインを確認しました。更新できる時刻に自動で再開します。";
const signedOutMessage = "ログインを確認できません。公式画面でログインを完了してください。";
const checkFailedMessage = "ログイン状態を確認できませんでした。もう一度確認してください。";

function useSyncStatus() {
  const [state, setState] = useState<{ text: string; kind: SyncKind; needsLogin?: boolean }>({ text: "", kind: "normal" });
  const report = useCallback((text: string, kind: SyncKind = "normal", error?: unknown) => {
    setState({ text, kind, needsLogin: (error as { kind?: string } | null)?.kind === "submission" });
  }, []);
  const resolveLogin = useCallback((result: LoginResult) => {
    // A cache update or a newer sync may have superseded the failed request.
    setState(previous => !previous.needsLogin ? previous : result === "verified"
      ? { text: verifiedMessage, kind: "verified" }
      : { ...previous, text: result === "signedOut" ? signedOutMessage : checkFailedMessage });
  }, []);
  return [state.text, report, state.kind, state.needsLogin, resolveLogin] as const;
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
  lastStarted?: string;
  batch?: { started: number; failedPaths: Map<string, string>; uncertain: boolean };
};

function downloadKey(list: CleMaterialList) {
  return JSON.stringify([list.ownerHash, list.courseId]);
}

function materialVersion(list: CleMaterialList, item: CleMaterial) {
  // Keep selections tied to the file version across a refresh.
  return fingerprint(JSON.stringify([list.ownerHash, list.courseId, item.id, item.sourceModified || item.addedAt, item.size]));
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

function materialLabels(material: CleMaterial) {
  const file = material.fileName.trim();
  const title = material.title.trim() || file || "資料";
  const extension = file.match(/^.+\.([a-z0-9]{1,10})$/i)?.[1];
  const stem = extension ? file.slice(0, -extension.length - 1).trimEnd() : file;
  return {
    title,
    heading: title === file ? stem : title,
    type: extension?.toUpperCase(),
  };
}

type AppView = "dashboard" | "courses" | "tasks" | "contacts" | "reference" | "grades" | "settings";

const appViews = {
  dashboard: "ホーム",
  courses: "授業",
  tasks: "課題",
  contacts: "連絡",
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
type DashboardSources = { koan: boolean; cle: boolean };
type KoanLogin = Pick<Awaited<ReturnType<typeof ensureKoanLogin>>, "loginStarted" | "portalHtml" | "portalUrl">;
type LoginStatus = Awaited<ReturnType<typeof checkLoginStatus>>;
type DashboardSource = keyof DashboardSources;
type DashboardFailure = { count: number; failedAt: number };
type DashboardFailures = Partial<Record<DashboardSource, DashboardFailure>>;
type DashboardResult = Partial<Record<DashboardSource, boolean>>;
const SERVER_WAITS_KEY = "koan-plus-server-waits-v1";

function useServerWaits() {
  const [waits, setWaits] = useState({ koan: 0, cle: 0, ready: false });
  useEffect(() => {
    const storage = typeof chrome !== "undefined" ? chrome.storage : undefined;
    if (!storage?.local) {
      setWaits({ koan: 0, cle: 0, ready: true });
      return;
    }
    let ignoreInitial = false;
    const apply = (value: unknown) => {
      const record = isRecord(value) ? value : {};
      const deadline = (time: unknown) => typeof time === "number" && Number.isFinite(time) && time > 0 ? time : 0;
      setWaits({ koan: deadline(record.koan), cle: deadline(record.cle), ready: true });
    };
    const changed = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area !== "local" || !(SERVER_WAITS_KEY in changes)) return;
      ignoreInitial = true;
      apply(changes[SERVER_WAITS_KEY].newValue);
    };
    storage.onChanged?.addListener(changed);
    void storage.local.get(SERVER_WAITS_KEY).then(values => {
      if (!ignoreInitial) apply(values[SERVER_WAITS_KEY]);
    }).catch(() => {
      if (!ignoreInitial) apply(null); // The worker still enforces server waits.
    });
    return () => {
      ignoreInitial = true;
      storage.onChanged?.removeListener(changed);
    };
  }, []);
  return waits;
}
const DASHBOARD_SOURCES = ["koan", "cle"] as const;
const ONBOARDING_LOGIN_FAILED = "自動ログインできませんでした。設定でログイン情報を確認してください。";
const CLE_WAITING_FOR_KOAN = "KOANログイン完了後に更新します";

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

export type NavigationState = {
  view: AppView;
  selectedCourseCode: string;
  courseTab?: typeof courseTabs[number]["id"];
  tasks: typeof defaultTaskOptions;
  reference: ReferenceFilters;
  choice?: { today: string; date: string };
  taskScope: HomeTaskScope;
  contactScope: keyof typeof contactScopes;
  contacts: typeof defaultContacts;
  gradeTab: typeof gradeTabs[number]["id"];
  selectedGroup: string;
  dataOpen: boolean;
  announcement?: Pick<CleAnnouncement, "courseId" | "id">;
};

function sameFirstSeen(left: FirstSeen, right: FirstSeen) {
  if (left === right) return true;
  const keys = Object.keys(right);
  return keys.length === Object.keys(left).length && keys.every(key => left[key] === right[key]);
}

function App({ initialView = "dashboard", unverifiedStart = false }: { initialView?: AppView; unverifiedStart?: boolean }) {
  useEffect(() => {
    const preload = () => {
      prefetchPage("settings");
      prefetchPage("grades");
    };
    if (typeof requestIdleCallback === "function") {
      const id = requestIdleCallback(preload);
      return () => cancelIdleCallback(id);
    }
    const id = setTimeout(preload, 500);
    return () => clearTimeout(id);
  }, []);

  const { t, msg, dates } = useLocale();
  const fmtTime = (value?: string | null) => value && Number.isFinite(Date.parse(value)) ? dates.time.format(new Date(value)) : t("未取得");
  const [theme, toggleTheme] = useTheme(saveTheme);

  const cacheRaw = useRef<Partial<Record<CacheKey, string | null>>>({});
  const initialCache = (key: CacheKey) => {
    const raw = readCacheRaw(key);
    cacheRaw.current[key] = raw;
    return raw ?? null;
  };
  const [storedData, setData] = useState(() => validateKoanCache(loadCache(initialCache(KOAN_CACHE_KEY))) ?? EMPTY);
  const [koanPreview, koanBatch] = useBatchedPreview<KoanData>();
  const data = useMemo(() => ({ ...visibleKoanData(storedData), ...koanPreview }), [storedData, koanPreview]);
  const dataRef = useRef(storedData);
  dataRef.current = storedData;
  const [loading, setLoading] = useState(false);
  const [storedCleData, setCleData] = useState(() => validateCleCache(loadCleCache(initialCache(CLE_CACHE_KEY))) ?? EMPTY_CLE_DATA);
  const [clePreview, cleBatch] = useBatchedPreview<CleData>();
  const committedCle = useMemo(() => visibleCleData(storedCleData), [storedCleData]);
  const cleData = useMemo(() => clePreview ? { ...committedCle, ...clePreview } : committedCle, [committedCle, clePreview]);
  const syncingCleTab = useRef<number | undefined>(undefined);
  const cleDataRef = useRef(storedCleData);
  cleDataRef.current = storedCleData;
  const [cleLoading, setCleLoading] = useState(false);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [snapshotStatus, setSnapshotStatus, snapshotKind, snapshotNeedsLogin, resolveSnapshotLogin] = useSyncStatus();
  const [koanLiveStatus, setStatus, koanKind, koanNeedsLogin, resolveKoanLogin] = useSyncStatus();
  const status = koanLiveStatus || data.warnings?.join(" / ") || "";
  const [cleLiveStatus, setCleStatus, cleKind, cleNeedsLogin, resolveCleLogin] = useSyncStatus();
  const cachedCleStatus = useMemo(() => cleCacheIssue(cleData), [cleData]);
  const cleStatus = cleKind === "normal" && !cleLoading && cachedCleStatus ? cachedCleStatus : cleLiveStatus;
  const [progress, setProgress] = useState("");
  const navigation = useNavigation<NavigationState>({
    view: initialView, selectedCourseCode: "", tasks: defaultTaskOptions,
    reference: { query: "", genre: "", scope: "all" },
    taskScope: "pending", contactScope: "all", contacts: defaultContacts, gradeTab: "categories", selectedGroup: "", dataOpen: false,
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
      choice: undefined, taskScope: "pending", contactScope: "all",
      gradeTab: "categories", selectedGroup: "", dataOpen: false });
  }, [navigate, view]);
  const showTasks = useCallback((status: HomeTaskScope) => {
    navigate({ view: "tasks", selectedCourseCode: "", courseTab: undefined, tasks: { ...defaultTaskOptions, status } });
  }, [navigate]);
  const openAnnouncement = useCallback(({ courseId, id }: CleAnnouncement) =>
    navigate({ announcement: { courseId, id } }), [navigate]);
  const closeAnnouncement = useCallback(() => close(state => Boolean(state.announcement)), [close]);
  const [storedGradesData, setGradesData] = useState<GradeData | null>(null);
  const gradesData = useMemo(() => storedGradesData?.ownerHash && data.ownerHash && storedGradesData.ownerHash !== data.ownerHash ? null : storedGradesData, [storedGradesData, data.ownerHash]);
  const gradesDataRef = useRef(storedGradesData);
  gradesDataRef.current = storedGradesData;
  const serverWaits = useServerWaits();
  const requestedSyncs = useRef(new Set<SyncTarget>());
  const [syncFeedback, setSyncFeedback] = useState<Partial<Record<SyncTarget, Message | "">>>({});
  // Each queued source stays pending until the scheduler starts it or decides to skip it.
  const [initialChecks, setInitialChecks] = useState<SyncTarget[]>(["dashboard", "grades", "reference"]);
  const finishInitialCheck = useCallback((target: SyncTarget) => {
    setInitialChecks(checks => checks.includes(target) ? checks.filter(item => item !== target) : checks);
  }, []);
  const [activeSyncs, setActiveSyncs] = useState<SyncTarget[]>([]);
  const [syncChromeActive, setSyncChromeActive] = useState(false);
  const [gradesLoading, setGradesLoading] = useState(false);
  const [gradesStatus, setGradesStatus, gradesKind, gradesNeedsLogin, resolveGradesLogin] = useSyncStatus();
  const updateLock = useRef(false);
  const dashboardFailureFallback = useRef<DashboardFailures | null>(null);
  const authCheckLock = useRef(false);
  const verifyLock = useRef(false);
  const lastForegroundCheck = useRef(Date.now());
  const returnFromLogin = useRef<DashboardSource | null>(null);
  const [verifying, setVerifying] = useState<DashboardSource | null>(null);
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
      const refresh = (auth?: KoanLogin, bypassBackoff = false) => {
        const enqueue = koanBatch.begin();
        return refreshLight(data, {
          refreshRecent, bypassBackoff,
          portalHtml: auth?.portalHtml,
          portalUrl: auth?.portalUrl,
          onPreview: patch => {
            if (!active || dataRef.current !== data) return;
            if (patch.courses) onCourses?.(patch.courses);
            enqueue(patch);
          },
          onProgress: (value) => {
            if (value) setStatus(value);
          },
        }).catch(error => {
          koanBatch.clear();
          throw error;
        });
      };
      const result = await retryKoanRead(() => refresh(auth), login => refresh(login, true));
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
        : error instanceof Error ? error.message : String(error), "error", error);
      return null;
    } finally {
      active = false;
      koanBatch.clear();
      setLoading(false);
    }
  }, [commitKoanCache, koanBatch]);

  const updateCle = useCallback(async (
    refreshRecent: boolean,
    activeCoursesTask: Promise<CourseRegistration[]>,
    koanAuthBeforeCle: Promise<KoanLogin> | undefined,
    verifiedCle: boolean,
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
      const auth = !verifiedCle ? await ensureCleLogin() : { tabId: verifiedTabId, loginStarted: false };
      syncingCleTab.current = auth.tabId;
      const activeCourses = await activeCoursesTask;
      if (auth.loginStarted) setCleStatus("自動ログイン完了 / データを取得しています");
      else setCleStatus("データを取得しています");
      const focus = () => ({
        tasks: currentView.current === "tasks",
        courseCode: currentView.current === "dashboard" || currentView.current === "courses" ? priorityCourseCode.current : "",
      });
      const refresh = (tabId?: number, bypassBackoff = false) => {
        const enqueue = cleBatch.begin();
        return refreshCle(cleData, tabId, value => {
          if (value) setCleStatus(value);
        }, false, {
          refreshRecent, focus, bypassBackoff,
          onPreview: patch => {
            if (cleDataRef.current === cleData) enqueue(patch);
          },
          activeCourses: activeCourses.map(({ code, title, year }) => ({ code, title, year })),
        });
      };
      let next;
      try {
        next = await refresh(auth.tabId);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/別の画面|待機中|再試行できます/.test(message)) throw error;
        if (!isAuthenticationError(error)) throw error;
        setCleStatus("セッションを再認証しています");
        syncingCleTab.current = undefined;
        cleBatch.clear();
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
      setCleStatus(error instanceof Error ? error.message : String(error), "error", error);
      return false;
    } finally {
      syncingCleTab.current = undefined;
      cleBatch.clear();
      setCleLoading(false);
    }
  }, [recordCacheWrite, cleBatch]);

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
      setDownloadFeedback(current => new Map(current).set(key, {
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
      setDownloadFeedback(current => new Map(current).set(key, { errors, batch: { started, failedPaths, uncertain } }));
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
        sources.cle ? updateCle(refreshRecent, activeCoursesTask, koanAuthBeforeCle, Boolean(loginStatus?.cleLoggedIn), loginStatus?.cleTabId) : undefined,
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
    if (authCheckLock.current || updateLock.current) {
      requestedSyncs.current.add("dashboard");
      return;
    }
    authCheckLock.current = true;
    setAuthChecking(true);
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

  const syncSnapshot = useCallback(async (manual: boolean) => {
    if (snapshotLock.current) return;
    snapshotLock.current = true;
    setSnapshotLoading(true);
    setSnapshotStatus("更新しています");
    try {
      setProgress("KOANログイン状態を確認中");
      await ensureKoanLogin({ includePortalHtml: false });
      const refresh = (bypassBackoff = false) => refreshSnapshot(dataRef.current, setProgress, (checkpoint) => {
        const next = { ...dataRef.current, ...checkpoint };
        dataRef.current = next;
        setData(next);
      }, manual || bypassBackoff);
      const snapshot = await retryKoanRead(refresh, () => refresh(true), { includePortalHtml: false });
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
      setSnapshotStatus(error instanceof Error ? error.message : String(error), "error", error);
      return false;
    } finally {
      setProgress("");
      setSnapshotLoading(false);
      snapshotLock.current = false;
    }
  }, [commitKoanCache]);

  const executeGradesUpdate = useCallback(async (verifiedTabId?: number) => {
    setGradesLoading(true);
    setGradesStatus("ログイン状態を確認しています");
    try {
      const tabId = verifiedTabId ?? (await ensureKoanLogin({ requireTab: true, includePortalHtml: false })).tabId;
      if (!tabId) {
        throw new Error("成績取得に使用するKOANタブを準備できませんでした。");
      }
      setGradesStatus("更新しています");
      const next = await retryKoanRead(() => refreshGrades(setGradesStatus, tabId), login => {
        if (!login.tabId) throw new Error("成績取得に使用するKOANタブを準備できませんでした。");
        return refreshGrades(setGradesStatus, login.tabId);
      }, { requireTab: true, includePortalHtml: false });
      const writeFailure = recordCacheWrite(GRADES_CACHE_KEY, saveGradesCache(next));
      gradesDataRef.current = next;
      setGradesData(next);
      setGradesStatus(writeFailure || "更新しました", writeFailure ? "error" : "normal");
      return true;
    } catch (error) {
      setGradesStatus(error instanceof Error ? error.message : String(error), "error", error);
      return false;
    }
  }, [recordCacheWrite]);

  const updateGrades = useCallback(async (loginApproved: boolean) => {
    if ((!loginApproved && authCheckLock.current) || gradesLock.current) {
      requestedSyncs.current.add("grades");
      return;
    }
    // A dashboard shares one borrower ID. Reserve it before preparation can
    // acquire a tab and keep it until the release has finished.
    gradesLock.current = true;
    let prepared;
    try {
      if (!loginApproved) {
        authCheckLock.current = true;
        setAuthChecking(true);
        setGradesStatus("ログイン状態を確認しています");
        try {
          prepared = await prepareAuthenticatedAction("grades");
          if (!prepared) return;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          setGradesStatus(`ログイン状態を確認できませんでした: ${message}`, "error");
          return false;
        } finally {
          authCheckLock.current = false;
          setAuthChecking(false);
        }
      }
      return await executeGradesUpdate(prepared?.loginStatus?.koanTabId);
    } finally {
      if (loginApproved || prepared) await releaseGradeTabs().catch(() => {});
      setGradesLoading(false);
      gradesLock.current = false;
    }
  }, [executeGradesUpdate, prepareAuthenticatedAction]);

  // Reuse the raw fingerprint used to hydrate each resource. Invalid writes
  // and removals from another tab do not discard the last usable data in memory.
  const adoptSharedCache = useCallback((...keys: CacheKey[]) => {
    for (const key of keys) {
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
        koanBatch.clear();
        dataRef.current = next;
        setData(next);
      } else if (key === CLE_CACHE_KEY) {
        const next = validateCleCache(loadCleCache(raw));
        if (!next) continue;
        cleBatch.clear();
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
  }, [koanBatch, cleBatch]);

  useLayoutEffect(() => {
    if (view === "grades") adoptSharedCache(GRADES_CACHE_KEY);
    if (view === "reference" && !updateLock.current && !snapshotLock.current) adoptSharedCache(KOAN_CACHE_KEY);
  }, [view, adoptSharedCache]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (!isCacheKey(event.key)) return;
      if (event.key === KOAN_CACHE_KEY && (updateLock.current || snapshotLock.current)) return;
      if (event.key === CLE_CACHE_KEY && updateLock.current) return;
      if (event.key === GRADES_CACHE_KEY && (gradesLock.current || currentView.current !== "grades")) return;
      adoptSharedCache(event.key);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [adoptSharedCache]);

  const syncIsDue = useCallback((target: SyncTarget) => {
    if (target === "dashboard") return !isKoanCacheFresh(dataRef.current) || !isCleCacheFresh(cleDataRef.current);
    const current = visibleKoanData(dataRef.current);
    if (target === "grades") return Boolean(current.ownerHash && gradesDataRef.current?.ownerHash && current.ownerHash !== gradesDataRef.current.ownerHash) ||
      !isSyncFresh(gradesDataRef.current?.updatedAt, GRADES_REFRESH_TTL_MS);
    return current.snapshotVersion !== NOTICE_SNAPSHOT_VERSION ||
      current.snapshotComplete === false || !isSyncFresh(current.snapshotUpdatedAt, SNAPSHOT_TTL_MS);
  }, []);

  const recordDashboardResult = useCallback((result: DashboardResult) => {
    const state = readSyncState() ?? null;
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

  const dashboardRetryTimes = useCallback((manual: boolean, state: ReturnType<typeof readSyncState>) => {
    const failures = dashboardFailureFallback.current ?? readDashboardFailures(state ?? null);
    const brake = Math.max(syncRetryAt("dashboard", true, state), manual ? 0 : minimumSyncAt("dashboard", state));
    const sourceRetryAt = (source: DashboardSource, resourceRetryAt: number) => {
      const failure = failures?.[source];
      const backoff = manual ? 0 : failure
        ? failure.failedAt + RETRY_BASE_MS * 2 ** Math.min(failure.count, 6)
        : failures || (source === "cle" && needsMessageRecoveryUpgrade(cleDataRef.current))
          ? 0 : syncRetryAt("dashboard", false, state);
      return Math.max(resourceRetryAt, serverWaits[source], backoff, brake);
    };
    return {
      koan: !manual && isKoanCacheFresh(dataRef.current) ? Infinity : sourceRetryAt("koan", getLightRetryAt(manual)),
      cle: !manual && isCleCacheFresh(cleDataRef.current) ? Infinity : sourceRetryAt("cle", getCleRetryAt(manual)),
    };
  }, [serverWaits]);

  const requestSync = useCallback(async (target: SyncTarget, requested = false, loginApproved = false, scheduled = false, recovered?: DashboardSources) => {
    const manual = requested && !scheduled;
    if (requested) requestedSyncs.current.add(target);
    const feedback = (message: Message | "") => setSyncFeedback((previous) => ({ ...previous, [target]: message }));
    if (navigator.onLine === false) {
      if (manual) feedback("保存済みを表示中 · 接続後に自動更新");
      return;
    }
    let attemptStarted = false;
    const acquired = await coordinateSync(async () => {
      if (target === "dashboard") adoptSharedCache(KOAN_CACHE_KEY, CLE_CACHE_KEY);
      else adoptSharedCache(target === "grades" ? GRADES_CACHE_KEY : KOAN_CACHE_KEY);
      if (!manual && !syncIsDue(target)) {
        requestedSyncs.current.delete(target);
        feedback("");
        return;
      }
      const now = Date.now();
      const state = readSyncState();
      const retryAt = syncRetryAt(target, manual, state);
      let sources: DashboardSources | null = null;
      let blocked: boolean;
      if (target === "dashboard") {
        const readyAt = dashboardRetryTimes(manual, state);
        sources = {
          koan: readyAt.koan <= now && (recovered?.koan ?? true),
          cle: readyAt.cle <= now && (recovered?.cle ?? true),
        };
        blocked = !sources.koan && !sources.cle;
      } else {
        const resourceRetryAt = target === "grades" ? getGradesRetryAt() : getSnapshotAvailability(manual).blockedUntil;
        blocked = Math.max(resourceRetryAt, retryAt, serverWaits.koan) > now;
      }
      if (blocked) {
        if (!scheduled) refreshSnapshotAvailability();
        return;
      }
      if (authCheckLock.current && !loginApproved && target !== "reference") {
        requestedSyncs.current.add(target);
        return;
      }
      requestedSyncs.current.delete(target);
      feedback("");
      const cancelStart = await withStorageLock(SYNC_STATE_KEY, () => startSyncAttempt(target, manual));
      if (cancelStart === false) return;
      attemptStarted = true;
      finishInitialCheck(target);
      setActiveSyncs((active) => [...active, target]);
      setSyncChromeActive(true);
      try {
        const result = sources
          ? await (loginApproved ? executeUpdate(manual, sources, true) : runUpdate(manual, sources))
          : target === "reference" ? await syncSnapshot(manual)
          : await updateGrades(loginApproved);
        // A denied lease or a login prompt did not attempt a resource fetch.
        if (result === undefined) {
          if (cancelStart) await withStorageLock(SYNC_STATE_KEY, cancelStart);
          return;
        }
        const failed = typeof result === "object" ? result.koan === false || result.cle === false : !result;
        await withStorageLock(SYNC_STATE_KEY, () => {
          if (typeof result === "object") {
            recordDashboardResult(result);
            finishSyncAttempt(target, result.koan === true || result.cle === true);
          } else {
            finishSyncAttempt(target, result);
          }
        });
        if (requested && (failed || syncIsDue(target))) {
          requestedSyncs.current.add(target);
        }
      } finally {
        refreshSnapshotAvailability();
        setActiveSyncs((active) => active.filter((sync) => sync !== target));
      }
    }, target).catch(async (error: unknown) => {
      feedback("");
      const message = error instanceof Error ? error.message : String(error);
      if (target === "grades") setGradesStatus(message, "error");
      else if (target === "reference") setSnapshotStatus(message, "error");
      else setStatus(message, "error");
      // Authentication or extension messaging may fail before a resource starts.
      if (requested) requestedSyncs.current.add(target);
      if (!attemptStarted) await withStorageLock(SYNC_STATE_KEY, () => finishSyncAttempt(target, false));
      return true;
    });
    if (!acquired && manual) feedback("別の更新中 · 完了後に自動確認");
  }, [serverWaits, refreshSnapshotAvailability, finishInitialCheck, dashboardRetryTimes, adoptSharedCache, executeUpdate, recordDashboardResult, runUpdate, syncIsDue, syncSnapshot, updateGrades]);

  const update = useCallback(() => void requestSync("dashboard", true), [requestSync]);

  const currentSyncTarget: SyncTarget = view === "reference" ? "reference" : view === "grades" ? "grades" : "dashboard";
  useAutoSync(async () => {
    if (!serverWaits.ready || showManualLoginModal || authCheckLock.current || verifyLock.current) return;
    // A suspended tab may miss blur/visibility events. Use the gap between
    // foreground ticks, and let explicit returns from login take precedence.
    if (document.hasFocus()) {
      const now = Date.now();
      const returning = now - lastForegroundCheck.current >= RETRY_BASE_MS;
      lastForegroundCheck.current = now;
      if (returning && autoSyncEnabled.current && !activeSyncs.length && !initialLogin.current) {
        const checkKoan = koanNeedsLogin || snapshotNeedsLogin || gradesNeedsLogin;
        if (checkKoan || cleNeedsLogin) {
          if (checkKoan) await verifyLogin("koan");
          if (cleNeedsLogin && !document.hidden) await verifyLogin("cle");
          return;
        }
      }
    }
    const targets = [...new Set<SyncTarget>([...requestedSyncs.current, currentSyncTarget, "dashboard", "grades", "reference"])];
    for (const target of targets) {
      if (initialLogin.current === "failed") {
        setInitialChecks(checks => checks.length ? [] : checks);
        break;
      }
      if (document.visibilityState === "hidden" || navigator.onLine === false) break;
      const requested = requestedSyncs.current.has(target);
      if (!requested && !autoSyncEnabled.current) continue;
      try {
        if (requested || syncIsDue(target)) await requestSync(target, requested, false, true);
      } finally {
        finishInitialCheck(target);
      }
    }
  }, `${currentSyncTarget}:${serverWaits.ready}:${Boolean(authSettings?.configured && authSettings.enabled)}`);

  const awaitingCheck = (target: SyncTarget) => !isOffline && !showManualLoginModal &&
    initialChecks.includes(target) && (authSettings === undefined || autoSyncEnabled.current);
  const dashboardPending = awaitingCheck("dashboard");
  const snapshotExpired =
    data.snapshotVersion !== NOTICE_SNAPSHOT_VERSION ||
    isExpired(data.snapshotUpdatedAt, SNAPSHOT_TTL_MS);
  const snapshotAvailability = useMemo(
    () => getSnapshotAvailability(true),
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
        /^koan-plus-(?:snapshot-|notice-resolve-lease-|sync-state-|grades-|light-refresh-|cle-(?:refresh|courses|tasks)-)/.test(event.key ?? "")) refreshSnapshotAvailability();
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
  const snapshotBlockedStatus = snapshotAvailability.reason === "syncing"
    ? t("別の画面で掲示を同期中です") : t("掲示を検索中です");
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

  const refreshCurrent = useCallback(() => requestSync(currentSyncTarget, true), [requestSync, currentSyncTarget]);
  const dashboardLease = useMemo(() => Math.max(getLightRetryAt(true), getCleRetryAt(true)), [freshnessClock, loading, cleLoading]);
  const dashboardBusy = dashboardLease > snapshotNow || loading || cleLoading || authChecking || activeSyncs.includes("dashboard");
  const referenceBusy = snapshotBlocked || snapshotLoading || activeSyncs.includes("reference");
  const gradesLease = useMemo(() => getGradesRetryAt(), [freshnessClock, gradesLoading]);
  const gradesBusy = gradesLease > snapshotNow || gradesLoading || authChecking || activeSyncs.includes("grades");
  const topbarState = view === "reference" ? {
    action: refreshCurrent,
    busy: referenceBusy,
    label: referenceBusy ? t("更新中…") : t("更新"),
    status: referenceBusy
      ? (snapshotBlocked && !snapshotLoading ? snapshotBlockedStatus : progress || "掲示を同期しています")
      : snapshotError
        ? snapshotStatus
        : snapshotPartial
          ? snapshotPartialStatus
          : msg.updated(fmtTime(data.snapshotUpdatedAt), snapshotExpired),
  } : view === "grades" ? {
    action: refreshCurrent,
    busy: gradesBusy,
    label: gradesBusy ? t("更新中…") : t("更新"),
    status: gradesBusy
      ? (gradesStatus || "成績を取得しています")
      : showGradesError
        ? gradesStatus
        : showGradesPartial
          ? gradesStatus
        : msg.updated(fmtTime(gradesData?.updatedAt ?? null)),
  } : {
    action: refreshCurrent,
    busy: dashboardBusy,
    label: dashboardBusy ? t("更新中…") : t("更新"),
    status: dashboardBusy
      ? mergeStatuses(status, cleStatus) || "更新しています"
      : showUpdateError
        ? mergeStatuses(hasKoanError ? status : "", hasCleError ? cleStatus : "")
        : showUpdatePartial
          ? mergeStatuses(hasKoanPartial ? status : "", hasClePartial ? cleStatus : "")
        : msg.updated(updatedRange || t("未取得")),
  };
  const availability = useMemo(() => {
    const state = readSyncState();
    const dashboard = dashboardRetryTimes(true, state);
    return {
      ...dashboard,
      courseTasks: Math.max(getCourseTaskRetryAt(true), dashboard.cle),
      dashboard: Math.min(dashboard.koan, dashboard.cle),
      reference: Math.max(serverWaits.koan, snapshotBlockedUntil, syncRetryAt("reference", true, state)),
      grades: Math.max(serverWaits.koan, gradesLease, syncRetryAt("grades", true, state)),
    };
  }, [freshnessClock, snapshotBlockedUntil, gradesLease, serverWaits, dashboardBusy, referenceBusy, gradesBusy, dashboardRetryTimes]);
  const refreshAt = topbarState.busy || isOffline ? 0 : availability[currentSyncTarget];
  const blocked = (source: keyof typeof availability) => isOffline || availability[source] > snapshotNow;
  const koanBlocked = blocked("koan");
  const cleBlocked = blocked("cle");
  // Recheck local eligibility at the deadline even between scheduler ticks.
  useEffect(() => {
    const now = Date.now();
    const next = Math.min(...Object.values(availability).filter(time => time > freshnessClock));
    if (!Number.isFinite(next) || next - now > 2_147_483_647) return;
    const timer = window.setTimeout(refreshSnapshotAvailability, Math.max(0, next - now));
    return () => window.clearTimeout(timer);
  }, [availability, freshnessClock, refreshSnapshotAvailability]);
  const verifyLogin = useCallback(async (service: DashboardSource) => {
    if (verifyLock.current || navigator.onLine === false) return;
    verifyLock.current = true;
    lastForegroundCheck.current = Date.now();
    setVerifying(service);
    let result: LoginResult = "unknown";
    try {
      const session = await checkLoginStatus({
        koan: service === "koan", cle: service === "cle", includePortalHtml: false,
      });
      result = (service === "koan" ? session.koanLoggedIn : session.cleLoggedIn) ? "verified" : "signedOut";
    } catch { /* A failed probe is not evidence of a sign-out. */ }
    if (service === "koan") {
      if (result === "verified") initialLogin.current = null;
      resolveKoanLogin(result);
      resolveSnapshotLogin(result);
      resolveGradesLogin(result);
    } else resolveCleLogin(result);
    verifyLock.current = false;
    setVerifying(null);
    refreshSnapshotAvailability();
  }, [resolveKoanLogin, resolveSnapshotLogin, resolveGradesLogin, resolveCleLogin, refreshSnapshotAvailability]);

  useEffect(() => {
    const onReturn = () => {
      const service = returnFromLogin.current;
      if (!service || document.hidden || !document.hasFocus() || !navigator.onLine || verifyLock.current) return;
      returnFromLogin.current = null;
      void verifyLogin(service);
    };
    window.addEventListener("focus", onReturn);
    window.addEventListener("online", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener("focus", onReturn);
      window.removeEventListener("online", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [verifyLogin]);

  // Resume only the confirmed sources, respecting leases and each resource's retry deadline.
  useEffect(() => {
    if (document.hidden || isOffline || verifying || activeSyncs.length || authChecking || showManualLoginModal) return;
    const koan = koanKind === "verified" && !koanBlocked;
    const cle = cleKind === "verified" && !cleBlocked;
    if (koan || cle) {
      if (koan) setStatus("");
      if (cle) setCleStatus("");
      void requestSync("dashboard", true, false, false, { koan, cle });
    } else if (snapshotKind === "verified" && availability.reference <= freshnessClock) {
      setSnapshotStatus("");
      void requestSync("reference", true);
    } else if (gradesKind === "verified" && availability.grades <= freshnessClock) {
      setGradesStatus("");
      void requestSync("grades", true);
    }
  }, [isOffline, verifying, activeSyncs, authChecking, showManualLoginModal, koanKind, cleKind,
    snapshotKind, gradesKind, koanBlocked, cleBlocked, availability, freshnessClock, requestSync,
    setStatus, setCleStatus, setSnapshotStatus, setGradesStatus]);

  const recovery = (service: DashboardSource, kind: SyncKind) => ({
    verified: kind === "verified",
    checking: verifying === service,
    checkDisabled: isOffline || !!verifying,
    onCheck: () => { returnFromLogin.current = null; void verifyLogin(service); },
    onLogin: () => { returnFromLogin.current = service; },
  });
  const activeSync = activeSyncs.includes(currentSyncTarget) ? currentSyncTarget : activeSyncs[0];
  // Bridge short gaps between targets without extending the actual busy state.
  useLayoutEffect(() => {
    if (activeSync || !syncChromeActive) return;
    const timer = window.setTimeout(() => setSyncChromeActive(false), 220);
    return () => window.clearTimeout(timer);
  }, [activeSync, syncChromeActive]);
  const feedback = syncFeedback[currentSyncTarget];
  const waiting = Number.isFinite(refreshAt) && refreshAt > snapshotNow && refreshAt < 8.64e15;
  const currentFeedback = !topbarState.busy && feedback ? t(feedback) : "";
  const currentIssue = currentSyncTarget === "dashboard" ? showUpdateError || showUpdatePartial
    : currentSyncTarget === "reference" ? snapshotPartial || snapshotError : showGradesError || showGradesPartial;
  const canRetryIssue = currentSyncTarget === "dashboard"
    ? (!koanBlocked && (hasKoanError || hasKoanPartial)) || (!cleBlocked && (hasCleError || hasClePartial))
    : currentIssue;
  const time = waiting ? Math.ceil(refreshAt / 60_000) * 60_000 : 0;
  const refreshLabel = waiting ? t("更新可能時刻") + " " + (dates.compact.format(time) === dates.compact.format(snapshotNow)
    ? dates.clock.format(time) : dates.time.format(time))
    : canRetryIssue && !topbarState.busy && !isOffline ? t("再試行") : topbarState.label;
  const topbarStatus = currentFeedback || (
    topbarState.busy && currentSyncTarget === "dashboard"
      ? authChecking ? t("ログイン状態を確認しています") : t("授業・課題・連絡を確認しています")
      : topbarState.status
  );
  const needsLogin = (hasKoanError && koanNeedsLogin) || (hasCleError && cleNeedsLogin)
    || (snapshotError && snapshotNeedsLogin) || (showGradesError && gradesNeedsLogin);
  const verifiedWaiting = [koanKind, cleKind, snapshotKind, gradesKind].includes("verified");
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
  const showCourseContext = view === "dashboard" || view === "courses" || view === "tasks" || view === "contacts";
  const getCourses = useMemo(() => lazyValue(() => buildCourseSummaries(data, cleData)),
    [data.courses, data.changes, data.notices, cleData.courses, cleData.tasks, cleData.messages, cleData.announcements]);
  const courses = showCourseContext ? getCourses() : [];
  const getHomeFeed = useMemo(() => lazyValue(() => {
    const courses = getCourses();
    const ids = registeredCleIds(cleData.courses, courses.map(course => course.koan));
    const related = new Set(courses.flatMap(course => course.notices));
    const items = homeCommunicationFeed(
      data.notices,
      (cleData.announcements ?? []).filter(item => ids.has(item.courseId)),
      cleData.messages.filter(item => ids.has(item.courseId)),
      related,
    );
    return { items, personalCount: items.filter(isPersonalContact).length };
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
  const dashboardStarting = activeSyncs.includes("dashboard") && !loading && !cleLoading && !koanError && !cleIssue;
  const { noticeState, surveyState, scheduleState, futureScheduleState, courseState } = useMemo(() => {
    const koanState = (name: string, timestamp: string | null, resource: RegExp): CollectionState => {
      const issue = koanError || (data.warnings || []).filter(warning => resource.test(warning)).join(" / ");
      return {
        blocked: koanBlocked, name, loaded: Boolean(timestamp), issue,
        loading: loading || authChecking || dashboardStarting || (dashboardPending && !timestamp && !issue),
      };
    };
    return {
      noticeState: koanState(t("掲示"), data.noticesUpdatedAt || data.snapshotUpdatedAt, /掲示/),
      surveyState: koanState(t("アンケート"), data.surveysUpdatedAt, /アンケート/),
      scheduleState: koanState(t("時間割"), data.scheduleUpdatedAt, /時間割/),
      futureScheduleState: koanState(t("時間割"), data.futureScheduleUpdatedAt, /時間割/),
      courseState: koanState(t("授業情報"), data.coursesUpdatedAt, /履修授業/),
    };
  }, [t, koanBlocked, dashboardPending, dashboardStarting, loading, authChecking, koanError, data.warnings, data.noticesUpdatedAt, data.snapshotUpdatedAt,
    data.surveysUpdatedAt, data.scheduleUpdatedAt, data.futureScheduleUpdatedAt, data.coursesUpdatedAt]);
  const taskIssue = cleCollectionIssue(cleData, "tasks", cleIssue);
  const tasksState = useMemo<CollectionState>(() => ({
    blocked: cleBlocked, name: t("課題"), loaded: Boolean(cleData.tasksUpdatedAt), issue: taskIssue,
    loading: cleLoading || authChecking || dashboardStarting || (dashboardPending && !cleData.tasksUpdatedAt && !taskIssue),
  }), [t, cleBlocked, dashboardPending, dashboardStarting, cleData.tasksUpdatedAt, cleLoading, authChecking, taskIssue]);
  const messageIssue = cleCollectionIssue(cleData, "messages", cleIssue);
  const messagesLoaded = Boolean(cleData.coursesUpdatedAt && cleData.messagesUpdatedAt && cleData.announcementsUpdatedAt);
  const communicationStates = useMemo<CollectionState[]>(() => [
    {
      blocked: cleBlocked, name: t("連絡"), loaded: messagesLoaded, issue: messageIssue,
      loading: cleLoading || authChecking || dashboardStarting || (dashboardPending && !messagesLoaded && !messageIssue),
    },
    noticeState,
  ], [t, cleBlocked, dashboardPending, dashboardStarting, messagesLoaded, cleLoading, authChecking, messageIssue, noticeState]);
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
        koanBatch.clear();
        setStatus("");
        setSnapshotStatus("");
        requestedSyncs.current.delete("reference");
      } else if (key === CLE_CACHE_KEY) {
        cleDataRef.current = EMPTY_CLE_DATA;
        setCleData(EMPTY_CLE_DATA);
        cleBatch.clear();
        setCleStatus("");
        setSeen({});
      } else {
        gradesDataRef.current = null;
        setGradesData(null);
        setGradesStatus("");
        requestedSyncs.current.delete("grades");
      }
    }
    if (groups.includes("koan") || groups.includes("cle")) {
      dashboardFailureFallback.current = null;
      requestedSyncs.current.delete("dashboard");
      void clearDashboardRefresh().catch(() => {});
    }
    if (groups.includes("materials") || groups.includes("cle")) {
      setMaterialCourse(null);
      setMaterialList(null);
      setMaterialError("");
      setDownloadFeedback(new Map());
    }
    setSyncFeedback({});
    return result.ok;
  }, [koanBatch, cleBatch]);
  const onAuthSettingsChange = useCallback((next: AuthSettings) => {
    initialLogin.current = null;
    setAuthSettings(next);
  }, []);
  const courseTaskReads = useRef(new Map<string, { at: number; failed: boolean }>());
  const loadCourseTasks = useCallback(async (registration: CourseRegistration, courseId: string, manual: boolean, signal: AbortSignal, onStart: () => void) => {
    const previous = cleDataRef.current;
    const key = JSON.stringify([previous.ownerHash, courseId]);
    const last = courseTaskReads.current.get(key);
    if (!manual && last && Date.now() - last.at < 5 * 60_000) return { failed: last.failed };
    const read = { at: Date.now(), failed: true };
    // Keep retry available if a lookup failed or was interrupted before the cache write.
    const result = await refreshCourseTaskStatuses(previous, registration, async () => {
      courseTaskReads.current.set(key, read);
      onStart();
      return (await ensureCleLogin()).tabId;
    }, signal, manual).finally(refreshSnapshotAvailability);
    if (!result || signal.aborted) return;
    return withStorageLock(CLE_CACHE_KEY, () => {
      // Don't overwrite a dashboard refresh, account switch or cache clear from another tab.
      if (signal.aborted || previous !== cleDataRef.current ||
          readCacheRaw(CLE_CACHE_KEY) !== cacheRaw.current[CLE_CACHE_KEY]) return;
      const failure = recordCacheWrite(CLE_CACHE_KEY, saveCleCache(result.data));
      cleDataRef.current = result.data;
      setCleData(result.data);
      read.failed = result.failed || Boolean(failure);
      return { failed: read.failed };
    });
  }, [recordCacheWrite, refreshSnapshotAvailability]);
  const onOpenMaterials = useCallback(() => {
    if (selectedCourse) void openMaterials(selectedCourse);
  }, [openMaterials, selectedCourse]);
  const courseTasksBlocked = blocked("courseTasks");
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
    dashboardBusy={dashboardBusy}
    materialLoading={activeMaterials && materialLoading}
    materialsBusy={materialsBusy}
    onOpenMaterials={onOpenMaterials}
    loadCourseTasks={loadCourseTasks}
    courseTasksBlocked={courseTasksBlocked}
  />, [courseTasksBlocked, loadCourseTasks, selectedCourse, seen, data.notices, tasksState, communicationStates, dashboardBusy, update, closeCourse,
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
      <header className={`app-topbar${syncChromeActive ? " is-syncing" : ""}`}>
        <span className="sync-sweep-track" data-active={syncChromeActive} aria-hidden="true" />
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
                <span className={`sync-indicator${syncChromeActive ? " is-active" : ""}`} aria-hidden="true" />
                <span role="status" aria-live="polite">{isOffline ? t("オフライン · 保存済みを表示") : activeSync
                  ? msg.syncing(t(appViews[activeSync]))
                  : verifying ? t("ログイン状態を確認しています")
                  : needsLogin ? t("ログイン結果を確認してください")
                  : verifiedWaiting && !syncHasIssue ? t("ログインを確認しました。")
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
              <div className="sync-popover" role="region" tabIndex={0} aria-label={t("同期の詳細")}>
                <h2 className="modal-heading modal-title">{t("同期の状態")}</h2>
                {isOffline && <p className="sync-offline-note">{autoSyncEnabled.current || requestedSyncs.current.size > 0 ? t("接続後に自動同期を再開します。") : t("接続後に更新できます。")}</p>}
                {DASHBOARD_SOURCES.map(source => serverWaits[source] > snapshotNow && (
                  <p className="sync-offline-note" key={source}>
                    {source.toUpperCase()} · {t("更新可能時刻")} {dates.clock.format(Math.ceil(serverWaits[source] / 60_000) * 60_000)}
                  </p>
                ))}
                <SourceStatus {...recovery("koan", koanKind)} disabled={blocked("koan")} source="KOAN" loaded={koanLoaded} loading={loading || authChecking || dashboardStarting} busy={dashboardBusy} error={hasKoanError} needsLogin={koanNeedsLogin} partial={hasKoanPartial} status={status} updatedAt={latestTimestamp(data.lightUpdatedAt, data.surveysUpdatedAt, data.noticesUpdatedAt)} onRetry={() => void requestSync("dashboard", true, false, false, { koan: true, cle: false })} />
                <SourceStatus {...recovery("cle", cleKind)} disabled={blocked("cle")} source="CLE" loaded={cleLoaded} loading={cleLoading || dashboardStarting} busy={dashboardBusy} error={hasCleError} needsLogin={cleNeedsLogin} partial={hasClePartial} status={cleStatus} updatedAt={latestTimestamp(cleData.updatedAt, cleData.messagesUpdatedAt, cleData.tasksUpdatedAt)} onRetry={() => void requestSync("dashboard", true, false, false, { koan: false, cle: true })} />
                <SourceStatus {...recovery("koan", snapshotKind)} disabled={blocked("reference")} source={t("掲示")} loaded={Boolean(data.snapshotUpdatedAt)} loading={referenceBusy} busy={referenceBusy || snapshotAvailability?.reason === "syncing"} error={snapshotError} needsLogin={snapshotNeedsLogin} partial={snapshotPartial} status={snapshotPartial ? snapshotPartialStatus : snapshotStatus} updatedAt={data.snapshotUpdatedAt} stale={snapshotExpired} onRetry={() => void requestSync("reference", true)} />
                <SourceStatus {...recovery("koan", gradesKind)} disabled={blocked("grades")} source={t("成績")} loaded={Boolean(gradesData)} loading={gradesLoading || activeSyncs.includes("grades")} busy={gradesBusy} error={showGradesError} needsLogin={gradesNeedsLogin} partial={showGradesPartial} status={gradesStatus} updatedAt={gradesData?.updatedAt ?? null} onRetry={() => void requestSync("grades", true)} />
                <dl className="sync-times">
                  {resources.map(([name, stamp, ttl]) => <div key={name}>
                    <dt>{t(name)}</dt>
                    <dd data-stale={!!stamp && !isSyncFresh(stamp, ttl, snapshotNow)}>
                      {stamp && !isSyncFresh(stamp, ttl, snapshotNow) && t("要更新") + " · "}<span>{fmtTime(stamp)}</span>
                    </dd>
                  </div>)}
                </dl>
              </div>
            </details>
            <button
              aria-label={topbarState.label}
              aria-description={refreshLabel === topbarState.label ? undefined : refreshLabel}
              className="header-action"
              type="button"
              disabled={topbarState.busy || !!verifying || blocked(currentSyncTarget)}
              aria-busy={topbarState.busy || undefined}
              onClick={topbarState.action}
            >
              <RefreshIcon busy={topbarState.busy} />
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
            dashboardBusy={dashboardBusy}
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
            onShowTasks={showTasks}
            seen={seen}
            data={data}
            onOpenNotice={markNoticeRead}
            onSelectCourse={selectCourse}
            onOpenAnnouncement={openAnnouncement}
          />
        ) : view === "courses" ? (
          <CoursesPage
            busy={dashboardBusy}
            courses={courses}
            onRetry={update}
            state={courseState}
            selectedCode={selectedCourse?.code}
            onSelectCode={selectCourse}
            detail={detail}
          />
        ) : view === "tasks" ? (
          <TasksPage dashboardBusy={dashboardBusy} tasks={cleData.tasks} state={tasksState} onRetry={update}
            key={restoration} seen={seen} courses={courses} onSelectCourse={selectCourse} />
        ) : view === "contacts" ? (
          <ContactsPage items={getHomeFeed().items} courses={courses} states={dashboardStates} noticeState={noticeState}
            dashboardBusy={dashboardBusy} onRetry={update} snapshotNotices={data.notices}
            onOpenNotice={markNoticeRead} onOpenAnnouncement={openAnnouncement} />
        ) : view === "reference" ? (
          <ReferenceDesk
            key={restoration}
            onRetry={blocked(currentSyncTarget) ? undefined : topbarState.action}
            allNotices={data.notices}
            busy={referenceBusy || snapshotAvailability?.reason === "syncing"}
            loading={referenceBusy || (awaitingCheck("reference") && !snapshotError && !snapshotPartial &&
              !data.snapshotUpdatedAt && !data.noticesUpdatedAt)}
            error={snapshotError ? snapshotStatus : ""}
            partial={snapshotPartial}
            loaded={Boolean(data.snapshotUpdatedAt || data.noticesUpdatedAt)}
            onOpen={markNoticeRead}
            onAvailabilityChange={refreshSnapshotAvailability}
          />
        ) : view === "grades" ? (
          <Suspense fallback={null}>
            <Grades
              onRetry={blocked(currentSyncTarget) ? undefined : topbarState.action}
              data={gradesData}
              busy={gradesBusy}
              loading={!gradesData && (gradesBusy || (awaitingCheck("grades") && !showGradesError))}
              error={showGradesError}
            />
          </Suspense>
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
          <div className="modal-heading">
            <ModalIcon><path d="M14 3h5a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-5M3 12h13m-5-5 5 5-5 5" /></ModalIcon>
            <h3 className="modal-title" id="manual-login-title">{t("手動でログインを行いますか")}</h3>
          </div>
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
            <button className="modal-btn primary" onClick={() => {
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
      if (active) setSanitization({ body, html: announcementHtml(purifier, body) });
    }).catch(() => {
      if (active) setSanitization({ body, html: null });
    });
    return () => { active = false; };
  }, [body]);

  if (!result) return null;
  return (
    <Modal className="announcement-modal" labelledBy="announcement-modal-title" onDismiss={onClose}>
      <div className="modal-heading">
        <ModalIcon>{navigationIcons.reference}</ModalIcon>
        <div>
          <h3 className="modal-title" id="announcement-modal-title">{announcement.title}</h3>
          <p className="modal-meta">{courseDisplayName(announcement.courseName)} / {announcement.created ? dates.due.format(new Date(announcement.created)) : t("期限なし")}</p>
        </div>
      </div>
      <div className="announcement-modal-body markdown-body" role="region"
        aria-labelledby="announcement-modal-title" tabIndex={0}
        dangerouslySetInnerHTML={result.html === null ? undefined : { __html: result.html }}>
        {result.html === null ? body : null}
      </div>
      <div className="modal-actions">
        <button className="modal-btn cancel" onClick={onClose} type="button">{t("閉じる")}</button>
      </div>
    </Modal>
  );
});

const refreshPaths = [0, 180].map(angle => (
  <g key={angle} transform={`rotate(${angle} 12 12)`}>
    <path className="refresh-arc" pathLength="1" d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
    <path d="M21 3v5h-5" />
  </g>
));

function RefreshIcon({ busy }: { busy: boolean }) {
  return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    className={`lucide-icon refresh-icon${busy ? " spinner" : ""}`}>
    {refreshPaths}
  </svg>;
}

const navigationIcons = {
  dashboard: <>
    <path className="nav-roof" d="M3 10 12 3l9 7" />
    <g className="nav-house">
      <path d="M21 10v10a1 1 0 0 1-1 1h-5v-8H9v8H4a1 1 0 0 1-1-1V10" />
      <rect opacity="0" className="nav-door" x="9" y="13" width="6" height="8" fill="currentColor" stroke="none" />
    </g>
  </>,
  courses: <>
    <path d="M3 10V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3ZM7 3v4m10-4v4" />
    <path className="nav-sheet" d="M3 10v9a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-9M9 10v11m6-11v11M3 15.5h18" />
  </>,
  tasks: <>
    <rect x="3" y="3" width="18" height="18" rx="4" />
    <path className="nav-check" pathLength="1" d="m7 12 3.5 3.5L17 9" />
  </>,
  contacts: <g className="nav-envelope">
    <path d="M2 5v14h20V5L12 13Z" />
    <path className="nav-seal" d="M2 5h20" />
    <path className="nav-letter" opacity="0" d="M5 7.4V-2h14v9.4M9 2h6m-6 4h4" />
  </g>,
  reference: <>
    <path d="M6 16H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h3l11-5v18L7 16H6Zm1-8v8l1 5h3l-1-3.5" />
    <path className="nav-wave" d="M21 10v4" />
  </>,
  grades: <>
    <path className="nav-bar" d="M4 20V10h4v10" />
    <path className="nav-bar" d="M10 20V4h4v16" />
    <path className="nav-bar" d="M16 20v-7h4v7" />
    <path d="M2 20h20" />
  </>,
  settings: <>
    {[0, 180].map(angle => (
      <g key={angle} transform={`rotate(${angle} 12 12)`}>
        <path className="nav-track" d="M3 7h18" strokeDasharray="18 6" strokeDashoffset="15" />
        <circle className="nav-knob" cx="9" cy="7" r="3" />
      </g>
    ))}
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
            key={key} onPointerEnter={() => prefetchPage(key)} onFocus={() => prefetchPage(key)}
            onClick={() => onViewChange(key)} type="button">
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

let lastToday: { now: number; key: string } | undefined;
function todayKey(now: number) {
  if (lastToday?.now !== now) lastToday = { now, key: dateKey(new Date(now)) };
  return lastToday.key;
}

function TaskDue({ task, now }: { task: CleTask; now: number }) {
  const { t, dates } = useLocale();
  const due = taskDeadline(task);
  if (due === null) return <span className="task-due">{task.dueAt ? t("期限不明") : t("期限なし")}</span>;
  // Submitted work needs no deadline warning.
  const group = taskFilter(task, now);
  const timing = group === "done" || group === "blocked" || isOldDeadline(task, now) || (group === "uncertain" && due <= now) ? ""
    : group === "overdue" ? t("期限超過") : dateKey(new Date(due)) === todayKey(now) ? t("今日")
    : dateKey(new Date(due)) === dateKey(addDays(new Date(now), 1)) ? t("明日") : "";
  return <time data-tomorrow={timing === t("明日") || undefined} className={`task-due${timing ? " task-due-attention" : ""}`} dateTime={task.dueAt!}>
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

function SourceStatus({
  source,
  status,
  updatedAt,
  loaded,
  loading,
  busy,
  error,
  needsLogin, verified, checking, checkDisabled, onCheck, onLogin,
  stale = false,
  disabled,
  partial,
  onRetry,
}: {
  source: string;
  status: string;
  updatedAt: string | null;
  loaded: boolean;
  loading: boolean;
  busy?: boolean;
  error: boolean;
  needsLogin?: boolean;
  verified: boolean;
  checking: boolean;
  checkDisabled: boolean;
  onCheck: () => void;
  onLogin: () => void;
  stale?: boolean;
  disabled: boolean;
  partial: boolean;
  onRetry?: () => void;
}) {
  const { t, msg, dates, diagnostic } = useLocale();
  const isBusy = loading || Boolean(busy);
  const recover = error && needsLogin;
  const actionText = recover ? t("ログインを確認") : error || partial ? t("再試行") : loaded ? t("更新") : t("取得");
  const state = verified ? "idle" : loading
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
        ? diagnostic(status, "一部の情報を取得できませんでした") || t("一部の情報を取得できませんでした")
        : !loaded
          ? t("未取得")
          : msg.success(updatedAt ? dates.time.format(new Date(updatedAt)) : t("未取得"), stale);
  return (
    <div className={`source-status source-status-${state}`}>
      <span className="source-status-name">{source}</span>
      <span className="source-status-message" role={error ? "alert" : "status"}>
        {verified ? t(verifiedMessage) : recover ? <>
          {checking ? t("ログイン状態を確認しています") : status === signedOutMessage || status === checkFailedMessage
            ? t(status) : t("自動再送を停止しました。公式画面でログイン後、ここに戻ると確認します。")}{" "}
          <a onClick={onLogin} href={source === "CLE" ? "https://www.cle.osaka-u.ac.jp/ultra" : PORTAL_URL}
            target="_blank" rel="noopener noreferrer">{t("ログイン画面を開く")}</a>
        </> : message}
      </span>
      {recover ? (
        <button type="button" onClick={onCheck} disabled={isBusy || disabled || checkDisabled} aria-busy={checking || undefined}>
          {checking ? t("確認中…") : actionText}
        </button>
      ) : !verified && onRetry && (
        <button type="button" onClick={onRetry} disabled={isBusy || disabled} aria-busy={isBusy || undefined}
          aria-label={isBusy || (!error && !partial && loaded) ? `${source} ${actionText}` : undefined}>
          {isBusy ? t("更新中…") : actionText}
        </button>
      )}
    </div>
  );
}

type SelectCourse = (code: string, trigger: HTMLButtonElement) => void;

const emptyClockTasks: CleTask[] = [];
const emptySeen: FirstSeen = {};

const CoursesPage = memo(function CoursesPage({
  courses, state, busy, onRetry, onSelectCode, selectedCode, detail,
}: {
  courses: CourseSummary[];
  state: CollectionState;
  busy?: boolean;
  onRetry: () => void;
  onSelectCode: SelectCourse;
  selectedCode?: string;
  detail: ReactNode;
}) {
  const locale = useLocale();
  const { t } = locale;
  const courseDisplayName = useContext(CourseNames);
  const now = useVisibleClock(emptyClockTasks, emptySeen);
  const today = weekdayForChange(japanTime(now).slice(0, 10));
  const changes = useMemo(() => upcomingChanges(courses.flatMap(course =>
    course.changes.map(change => ({ ...change, code: course.code }))), now), [courses, now]);
  const { slots, days, periods, irregular } = useMemo(() => {
    const slots = new Map<string, CourseSummary[]>();
    const irregular: CourseSummary[] = [];
    let saturday = false;
    let lastPeriod = 0;
    for (const course of courses) {
      const entries = course.koan.isIntensive ? [] : courseSlots(course.koan).filter(({ day, period }) =>
        timetableDays.some(weekday => weekday === day) && timetablePeriods.includes(period));
      if (!entries.length) irregular.push(course);
      for (const { day, period } of entries) {
        const key = day + period;
        if (!slots.get(key)?.includes(course)) addToBucket(slots, key, course);
        if (day === "土") saturday = true;
        lastPeriod = Math.max(lastPeriod, Number(period));
      }
    }
    const days = saturday ? timetableDays : timetableDays.slice(0, -1);
    const periods = lastPeriod ? timetablePeriods.slice(0, lastPeriod) : timetablePeriods;
    return { slots, days, periods, irregular };
  }, [courses]);
  if (!courses.length) return <EmptyState
    icon={state.loading ? "spinner" : state.issue ? "info" : "calendar"}
    title={state.loading ? t("授業情報を取得しています") : state.issue ? t("授業情報を確認できていません") :
      state.loaded ? t("授業情報がありません") : t("授業情報はまだ取得していません")}
    description={state.issue && !state.loading ? t("ヘッダーの同期の詳細を確認してください。") : undefined}
    action={(state.issue || !state.loaded) && <FetchAction onClick={onRetry} busy={busy} disabled={state.blocked} label={state.issue ? undefined : t("授業情報を取得")} />}
    headingLevel={2}
  />;
  return (
    <div className={`weekly-layout${detail ? " has-course" : ""}`}
      style={{ "--weekday-count": days.length } as CSSProperties}>
      <div className="weekly-grid-pane" aria-label={t("週間時間割の表示領域")} tabIndex={0}>
        <CourseTimetable today={today} now={now} slots={slots} days={days} periods={periods}
          onSelect={onSelectCode} selectedCode={selectedCode} />
      </div>
      <div className="weekly-side">
        {detail}
        {!detail && changes.length > 0 && <section className="outside-courses weekly-changes">
          <h2>{t("直近の休講・変更")}</h2>
          {changes.map((change, index) => <button key={index} type="button" className="outside-course row-action"
            onClick={event => onSelectCode(change.code, event.currentTarget)}>
            <span><strong>{courseDisplayName(change.course)}</strong>
              <small><b>{locale.translateLabel(change.type)}</b> · {changeDescription(change, locale)}</small>
            </span><span aria-hidden="true">›</span>
          </button>)}
        </section>}
        {((!detail && !changes.length) || irregular.length > 0) && (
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
  slots, days, periods, onSelect, selectedCode, today, now,
}: {
  today?: string;
  now: number;
  slots: Map<string, CourseSummary[]>;
  days: readonly (typeof timetableDays)[number][];
  periods: string[];
  onSelect: SelectCourse;
  selectedCode?: string;
}) {
  const { t, msg, translateLabel } = useLocale();
  const courseDisplayName = useContext(CourseNames);
  return (
    <div className="weekly-grid" role="table" aria-label={t("授業時間割")}>
      <div className="weekly-grid-heading" role="row">
        <div role="columnheader" aria-label={t("時限")} />
        {days.map((day) => <div role="columnheader" key={day} aria-current={day === today ? "date" : undefined}>{t(day)}</div>)}
      </div>
      {periods.map((period) => (
        <div className="weekly-grid-period" role="row" key={period}>
          <div role="rowheader">{msg.period(period)}</div>
          {days.map((day) => (
            <div className="weekly-grid-cell" role="cell" key={day}>
              {slots.get(day + period)?.map((course) => {
                const change = upcomingChanges(course.changes, now).find(item => {
                  if (item.date === "今週" || periodNumber(item.period) !== period) return false;
                  const at = changeTimestamp(item.date, now);
                  return at !== null && weekdayForChange(dateKey(new Date(at))) === day;
                });
                const at = change && changeTimestamp(change.date, now);
                const label = change && at != null
                  ? `${shortDeadline(at, now, t("今日"))} ${translateLabel(change.type)}` : "";
                const room = courseTeacherRoom(course.koan).room;
                return <button key={course.code} type="button" className="weekly-course-button"
                  aria-label={msg.classLabel(courseDisplayName(course.koan.title), msg.slot(t(day), period), label || (room === "未取得" ? t("未取得") : room))}
                  aria-pressed={course.code === selectedCode}
                  onClick={(event) => onSelect(course.code, event.currentTarget)}>
                  <strong>{courseDisplayName(course.koan.title)}</strong>
                  {label ? <small className="slot-change">{label}</small> : room !== "未取得" && <small>{room}</small>}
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

const CourseDetail = memo(function CourseDetail({
  course, seen, snapshotNotices, tasksState, communicationStates, onRetry, onClose, onOpenNotice, onOpenAnnouncement,
  onOpenMaterials, materials, materialsPanel, materialsBusy, materialLoading, dashboardBusy, courseTasksBlocked, loadCourseTasks,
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
  courseTasksBlocked: boolean;
  loadCourseTasks: (registration: CourseRegistration, courseId: string, manual: boolean, signal: AbortSignal, onStart: () => void) =>
    Promise<{ failed: boolean } | undefined>;
  materials: CleMaterialList | null;
  materialsPanel: ReactNode;
  materialsBusy: boolean;
  materialLoading: boolean;
  dashboardBusy: boolean;
}) {
  const courseDisplayName = useContext(CourseNames);
  const locale = useLocale();
  const { translateLabel, t } = locale;
  const now = useVisibleClock(course.tasks, seen);
  const teacherRoom = useMemo(() => courseTeacherRoom(course.koan), [course.koan]);
  const items = useMemo(() => communicationItems(course.notices, course.announcements, course.messages),
    [course.notices, course.announcements, course.messages]);
  const { state: { courseTab }, navigate } = useContext(NavigationContext)!;
  const summary = useMemo(() => summarize(selectTasks(course.tasks, { now, seen }), seen, now), [course.tasks, seen, now]);
  const [taskScope, setTaskScope] = useState<TaskStatusFilter>("pending");
  const taskPanel = useRef<HTMLDivElement>(null);
  const scopedTasks = summary.groups[taskScope];
  const unread = items.reduce((total, item) => total + item.unreadCount, 0);
  const [initialTab] = useState<typeof courseTabs[number]["id"]>(() => {
    if (summary.count) return "tasks";
    if (unread) return "communications";
    if (course.tasks.length) return "tasks";
    if (items.length) return "communications";
    return materials?.materials.length ? "materials" : "tasks";
  });
  const tab = courseTab ?? initialTab;
  const [taskRead, setTaskRead] = useState<"loading" | "failed" | null>(null);
  const [taskRequest, setTaskRequest] = useState(0);
  const handledRetry = useRef(0);
  // A clock tick can observe this lookup's own CLE lease.
  const waitForCourseTasks = courseTasksBlocked && taskRead !== "loading";
  const courseId = course.cleCourse?.courseId;
  const completedTaskRead = useRef<string | null>(null);
  useEffect(() => {
    if (tab !== "tasks" || !courseId) {
      completedTaskRead.current = null;
      setTaskRead(null);
      return;
    }
    // Wait for any dashboard sync already in progress. A later sync while the
    // panel stays open must not repeat the course lookup.
    const request = `${courseId}:${taskRequest}`;
    if (completedTaskRead.current === request || dashboardBusy || waitForCourseTasks) return;
    const controller = new AbortController();
    const { signal } = controller;
    const manual = taskRequest !== handledRetry.current;
    handledRetry.current = taskRequest;
    // Let a discarded mount cancel before it can consume the course read interval.
    void Promise.resolve().then(() => {
      if (signal.aborted) return;
      return loadCourseTasks(course.koan, courseId, manual, signal, () => setTaskRead("loading"));
    }).then(result => {
      if (signal.aborted) return;
      completedTaskRead.current = request;
      setTaskRead(result?.failed ? "failed" : null);
    }, () => {
      if (signal.aborted) return;
      completedTaskRead.current = request;
      setTaskRead("failed");
    });
    return () => controller.abort();
  }, [tab, courseId, course.koan, dashboardBusy, waitForCourseTasks, loadCourseTasks, taskRequest]);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  const currentChanges = useMemo(() => upcomingChanges(course.changes, now), [course.changes, now]);
  const otherChanges = useMemo(() => {
    const current = new Set(currentChanges);
    return course.changes.filter(change => !current.has(change));
  }, [course.changes, currentChanges]);
  const newMaterials = materials?.materials.filter(item => item.isNew || item.isUpdated).length;
  const materialsLabel = materials?.materials.some(item => item.isUpdated) ? t("更新あり") : t("新着");
  const taskRows = (rows: CleTask[]) => groupRows(rows.map(task =>
    <CleTaskRow task={task} now={now} fresh={isNewGrade(task, seen, now) || isNewUndated(task, seen, now)} key={taskKey(task)} />), 64);
  const tasksKnown = collectionReady(tasksState) && Boolean(course.cleCourse);
  const communicationsKnown = communicationStates.every(collectionReady) && Boolean(course.cleCourse);
  const countLabels = {
    tasks: undefined,
    communications: unread ? `${t("未読")} ${unread}` : undefined,
    materials: !materialLoading && newMaterials ? `${materialsLabel} ${newMaterials}` : undefined,
  };
  const counts = {
    tasks: summary.count || (tasksKnown ? 0 : "—"),
    communications: unread || items.length || (communicationsKnown ? 0 : "—"),
    materials: materialLoading ? t("取得中…") : newMaterials ? newMaterials
      : materials && (materials.complete !== false || materials.materials.length) ? materials.materials.length
      : !course.cleCourse || materialsPanel ? t("未確認") : t("未取得"),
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
            {course.cleCourse && <AuthenticatedLink href={cleCourseUrl(course.cleCourse.courseId)}>CLE<ExternalLinkIcon /></AuthenticatedLink>}
            {course.koan.syllabusUrl && <AuthenticatedLink href={course.koan.syllabusUrl}>{t("シラバス")}<ExternalLinkIcon /></AuthenticatedLink>}
          </div>
        </div>
        <div className="pane-heading">
          <h2 id="selected-course-title" tabIndex={-1} ref={heading}>{courseDisplayName(course.koan.title)}</h2>
        </div>
        <div className="desktop-course-meta">
          <dl>
            <div><dt>{t("教室")}</dt><dd>{teacherRoom.room === "未取得" ? t("未取得") : teacherRoom.room}</dd></div>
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
        tabs={courseTabs.map((item) => ({ ...item, count: counts[item.id], countLabel: countLabels[item.id] }))}
        onSelect={(next) => {
          if (next === tab) return;
          if (!courseTab) navigate({ courseTab: tab }, "replace");
          navigate({ courseTab: next });
          if (next === "materials" && !materialsBusy &&
            (!materialsPanel || (materials && !isMaterialCacheFresh(materials)))) onOpenMaterials();
        }} />
      {courseTabs.map((item) => <div key={item.id} role="tabpanel" id={`course-panel-${item.id}`}
        ref={item.id === "tasks" ? taskPanel : undefined} aria-labelledby={`course-tab-${item.id}`} className="course-scroll-panel" hidden={tab !== item.id} tabIndex={item.id === "materials" && materialsPanel ? -1 : 0}>
        {tab === item.id && (item.id === "tasks" ? <>
          {(course.tasks.length > 0 || tasksKnown) && <>
            <TaskFilters compact summary={summary} selected={taskScope} controls="course-task-results" onSelect={scope => {
              setTaskScope(scope);
              if (taskPanel.current) taskPanel.current.scrollTop = 0;
            }} />
            <div className="task-section" id="course-task-results">
              <TaskRows key={taskScope} tasks={scopedTasks} scope={taskScope} now={now} render={taskRows} />
              {course.tasks.length > 0 && !scopedTasks.length && !taskRead && <p className="home-task-empty">
                {taskScope === "pending" ? t("期限前の未提出課題はありません") : t("条件に一致する課題はありません")}
              </p>}
            </div>
          </>}
          <CollectionFeedback actionBusy={dashboardBusy} states={[tasksState]} onRetry={onRetry} hasContent={!!course.tasks.length} />
          {!course.tasks.length && (tasksKnown || collectionReady(tasksState)) &&
            <EmptyState icon={tasksKnown ? "check-circle" : "info"} variant="subtle" title={tasksKnown ? t("課題はありません") : t("CLEの対応する授業が未確認です")} />}
        </> : item.id === "communications" ? <>
          <CommunicationList items={items} snapshotNotices={snapshotNotices}
            onOpenNotice={onOpenNotice} onOpenAnnouncement={onOpenAnnouncement} />
          <CollectionFeedback actionBusy={dashboardBusy} states={communicationStates} onRetry={onRetry} hasContent={!!items.length} />
          {!items.length && communicationStates.every(collectionReady) &&
            <EmptyState icon={communicationsKnown ? "mail-open" : "info"} variant="subtle" title={communicationsKnown ? t("連絡はありません") : t("CLEの対応する授業が未確認です")} />}
        </> : course.cleCourse ? materialsPanel || <EmptyState icon="book-open" variant="subtle" className="materials-idle"
          title={materialsBusy ? t("別の授業の資料を保存中です。") : t("資料はまだ取得していません。")}
          action={<button type="button" disabled={materialsBusy || materialLoading} onClick={onOpenMaterials}
            aria-busy={materialLoading || undefined} aria-label={materialLoading ? t("資料を取得") : undefined}>
            {materialLoading ? t("更新中…") : t("資料を取得")}
          </button>}
        /> : <EmptyState icon="info" title={t("CLEの対応する授業が未確認です")} variant="subtle" />)}
      </div>)}
      {tab === "tasks" && taskRead && <div className="course-task-progress" role="status">
        {taskRead === "loading" ? <>{t("提出状況")} · {t("確認中…")}</> : <>
          <span>{t("提出状況")} · {t("一部の情報を取得できませんでした")}</span>
          <button type="button" className="text-action" disabled={dashboardBusy || courseTasksBlocked} onClick={() => setTaskRequest(n => n + 1)}>
            {t("再試行")}
          </button>
        </>}
      </div>}
    </section>
  );
});

function changeDescription(change: ChangeItem, { t, msg }: ReturnType<typeof useLocale>) {
  const date = change.date === "今週" ? t("今週（日付未確定）") : change.date || t("日付未確認");
  return [date, change.period && msg.period(change.period.replace(/限$/, ""))].filter(Boolean).join(" ");
}

// Keep native find, tab order and scroll restoration. A single visibility
// boundary per block avoids asking the browser to track every offscreen row.
function groupRows(rows: ReactNode[], estimatedHeight: number) {
  if (rows.length <= 48) return rows;
  const blockSize = 10;
  const groups: ReactNode[] = [];
  for (let start = 0; start < rows.length; start += blockSize) {
    const block = rows.slice(start, start + blockSize);
    groups.push(<div className="list-block" key={start}
      style={{ containIntrinsicBlockSize: `auto ${block.length * estimatedHeight}px` }}>
      {block}
    </div>);
  }
  return groups;
}

const MaterialRow = memo(function MaterialRow({
  material, version, selected, onSelect, onDownload, busy, loading, pending, started, failureMessage, failure,
}: {
  material: CleMaterial; version: string; selected: boolean;
  onSelect: (version: string, checked: boolean) => void;
  onDownload: (material: CleMaterial) => void;
  busy: boolean; loading: boolean; pending: boolean; started: boolean;
  failureMessage?: string | null;
  failure: React.RefObject<HTMLParagraphElement | null> | null;
}) {
  const { t, msg, diagnostic, dates } = useLocale();
  const failed = typeof failureMessage === "string";
  const addedAt = Date.parse(material.addedAt);
  const labels = materialLabels(material);
  const name = msg.file(labels.title);
  const action = failed ? `${t("再試行")} · ${name}` : name;
  const metadata = [labels.type,
    Number.isFinite(addedAt) ? dates.time.format(new Date(addedAt)) : "", formatFileSize(material.size)];
  return <div className="material-row">
    <input type="checkbox" aria-label={t("選択") + " " + material.fileName} checked={selected}
      disabled={busy || loading} onChange={event => onSelect(version, event.target.checked)} />
    <div className="material-info">
      <strong title={material.fileName}>
        {material.isNew ? <em>{t("新着")}</em> : material.isUpdated && <em>{t("更新あり")}</em>}
        {labels.heading}
      </strong>
      <small>{metadata.filter(Boolean).join(" · ")}</small>
    </div>
    <button type="button" aria-busy={pending} data-started={started || undefined}
      title={pending ? t("取得中…") : action} aria-label={action}
      disabled={busy} onClick={() => onDownload(material)}>
      {pending ? "…" : failed ? t("再試行") :
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5" />
        </svg>}
    </button>
    {started && <span className="sr-only" role="status">{t("ダウンロード開始")}</span>}
    {failureMessage !== undefined && <p className="materials-error" ref={failure}
      role={failure ? "alert" : undefined}>
      {failureMessage === null ? t("開始状況が不明です。再試行前にダウンロード履歴を確認してください。")
        : failureMessage ? diagnostic(failureMessage, "操作を完了できませんでした。もう一度お試しください。") : t("失敗")}
    </p>}
  </div>;
});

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
  const { t, msg, diagnostic } = useLocale();
  const failure = useRef<HTMLParagraphElement>(null);
  const previousFeedback = useRef(feedback);
  const [started, setStarted] = useState<string>();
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
  const [selection, setSelection] = useState(new Set<string>());
  const selectMaterial = useCallback((version: string, checked: boolean) => {
    setSelection(current => {
      const next = new Set(current);
      if (checked) next.add(version);
      else next.delete(version);
      return next;
    });
  }, []);
  const rows = useMemo(() => list?.materials.map(material => ({
    material, version: materialVersion(list, material),
  })).sort((a, b) => Number(!!(b.material.isNew || b.material.isUpdated)) - Number(!!(a.material.isNew || a.material.isUpdated))) ?? [], [list]);
  const terms = useMemo(() => searchTerms(query), [query]);
  const visible = useMemo(() => rows.filter(({ material }) =>
    matchesSearch(terms, material, material.title, material.fileName, ...material.folderPath)),
    [rows, terms]);
  const selected = selection.size ? visible.filter(row => selection.has(row.version)) : [];
  const targets = selected.length ? selected : visible;
  const filtered = terms.length > 0;
  const batchLabel = selected.length ? msg.downloadSelected(selected.length)
    : filtered ? t("対象をダウンロード") : t("すべてダウンロード");
  const bytes = targets.reduce((sum, row) => sum + row.material.size, 0);
  const size = targets.some(row => !row.material.size) ? "" : formatFileSize(bytes);
  return <div className="course-materials">
    <div className="materials-toolbar">
      {!!list?.materials.length && <SearchField label={t("資料を検索")} query={query}
        onChange={value => { setQuery(value); setSelection(new Set()); }} />}
      <button type="button" className="desktop-outline-button materials-refresh" disabled={loading || busy} onClick={onRefresh}
        title={loading ? t("更新中…") : t("再取得")} aria-busy={loading || undefined} aria-label={t("再取得")}>
        <span className="sr-only">{loading ? t("更新中…") : t("再取得")}</span>
        <RefreshIcon busy={loading} />
      </button>
      {!!list?.materials.length && (
        <button type="button" className="desktop-outline-button materials-download-all" aria-busy={!!active?.count}
          title={size ? `${batchLabel} · ${size}` : batchLabel}
          aria-label={selected.length ? undefined : filtered ? batchLabel + " " + msg.count(targets.length) : msg.download(list.materials.length)}
          disabled={loading || busy || !targets.length}
          onClick={() => onDownloadAll(false, new Set(targets.map(row => row.material.id)))}>
          {active?.count ? msg.downloading(String(active.count)) : batchLabel}
        </button>
      )}
    </div>
    <div className="materials-list" tabIndex={0}>
      {loading && !list && <EmptyState icon="spinner" title={t("CLEから資料を読み込んでいます…")} variant="subtle" />}
      {!!list?.materials.length && !visible.length && <p role="status">{t("該当する資料はありません")}</p>}
      {groupRows(visible.map(({ material, version }) =>
        <MaterialRow key={material.id} material={material} version={version}
          selected={selection.has(version)} onSelect={selectMaterial} onDownload={onDownload}
          busy={busy} loading={loading} pending={active?.id === material.id} started={started === material.id}
          failureMessage={feedback?.errors.get(material.id)}
          failure={feedback?.lastFailure === material.id ? failure : null} />
      ), 60)}
    </div>
    {loading && list && <p className="materials-refresh-status" role="status">
      {preview ? msg.loadingMaterials(list.materials.length) : t("保存済みの一覧を表示しながら更新しています…")}
    </p>}
    {error && <p className="materials-error" role="alert">{diagnostic(error, "操作を完了できませんでした。もう一度お試しください。")}</p>}
    {batch && <div className="materials-result">
      <span role={batch.uncertain || batch.failedPaths.size ? "alert" : "status"}>
        {batch.uncertain ? t("開始状況が不明です。再試行前にダウンロード履歴を確認してください。")
          : <>{t("ダウンロード開始")} {msg.count(batch.started)}</>}
        {!!batch.failedPaths.size && <> · {t("失敗")} {msg.count(batch.failedPaths.size)}</>}
      </span>
      {canRetry && <button type="button" className="desktop-outline-button" disabled={loading || busy}
        onClick={() => onDownloadAll(true)}>{t("失敗分だけ再試行")}</button>}
    </div>}
    {!loading && !error && list && !list.materials.length && <EmptyState icon="book-open" title={t("ダウンロードできる資料はありません")} variant="subtle" />}
  </div>;
}

type CollectionState = { blocked: boolean; name: string; loaded: boolean; loading: boolean; issue: string };

function collectionReady(state: CollectionState) {
  return state.loaded && !state.loading && !state.issue;
}

function CollectionFeedback({ states, onRetry, actionBusy, hasContent = false }: {
  states: CollectionState[]; onRetry: () => void; actionBusy?: boolean; hasContent?: boolean;
}) {
  const { t, msg } = useLocale();
  // The header owns refresh status when cached content is already visible.
  if (hasContent && states.every((state) => state.loaded)) return null;
  const pending = states.filter((state) => !collectionReady(state));
  if (!pending.length) return null;
  const busy = pending.some((state) => state.loading);
  const failed = pending.some((state) => state.issue && !state.loading);
  if (hasContent && busy && !failed) return null;
  const names = pending.map(state => state.name);
  const title = msg.collection(names, busy, failed);
  if (busy && !hasContent) return <EmptyState icon="spinner" variant="subtle" title={title} />;
  return (
    <div className="collection-feedback" role="status">
      <EmptyState icon="info" variant="subtle" title={title}
        description={hasContent
          ? busy ? t("保存済みを表示中 · 更新中") : t("保存済みを表示中 · 最新情報は未確認")
          : t("情報を取得して、最新の状態を確認してください。")}
        action={!busy && <button className="desktop-outline-button" type="button" onClick={onRetry}
          disabled={actionBusy || pending.every(state => state.blocked)} aria-busy={actionBusy || undefined} aria-label={msg.load(names, failed)}>
          {actionBusy ? t("更新中…") : failed ? t("再試行") : t("取得する")}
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
      const due = taskDeadline(task);
      for (const boundary of [due, due === null ? null : due + TASK_ARCHIVE_AGE_MS, task.release?.start, task.release?.end]) {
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

const homeTaskLabels = { pending: "未提出", overdue: "期限超過", uncertain: "未確認" } as const;
const contactScopes = { all: "すべて", unread: "未読", course: "授業連絡", personal: "個別連絡" } as const;

const Dashboard = memo(function Dashboard({
  feed, dashboardBusy,
  cleData, data, tasksState, surveyState, scheduleState, futureScheduleState, communicationStates, noticeState, courses,
  onRetry, onShowTasks, seen, onOpenNotice, onOpenAnnouncement, onSelectCourse,
  selectedCode, detail,
}: {
  dashboardBusy: boolean;
  feed: { items: CommunicationItem[]; personalCount: number };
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
  onShowTasks: (scope: HomeTaskScope) => void;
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
  const { state: { choice, taskScope, contactScope }, navigate } = useContext(NavigationContext)!;
  const scheduleTimestamp = Date.parse(data.scheduleUpdatedAt || data.lightUpdatedAt || "");
  const portalDate = Number.isFinite(scheduleTimestamp) ? japanTime(scheduleTimestamp).slice(0, 10) : "";
  const selectedByUser = choice?.today === today;
  const manualDate = selectedByUser ? choice.date : "";
  const changesOn = useMemo(() => indexChanges(data.changes), [data.changes]);
  const scheduleByDate = useMemo(() => {
    const dates = new Map<string, ScheduleItem[]>();
    for (const item of data.schedule) {
      if (item.kind === "other" && /^\[(?:アンケート|survey|questionnaire)\]/i.test(item.title)) continue;
      addToBucket(dates, item.date || portalDate, item);
    }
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
  const selected = dateFromKey(selectedDate);
  const dayIndex = (selected.getDay() + 6) % 7;
  const weekStart = addDays(selected, -dayIndex);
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
  const openContacts = (expired = false) => navigate({
    view: "contacts", selectedCourseCode: "", courseTab: undefined,
    contacts: { query: "", group: contactScope === "unread" ? "all" : contactScope, unread: expired || contactScope === "unread" },
  });
  const { items, personalCount } = feed;
  const ready = communicationStates.every(collectionReady);
  const counts = {
    all: items.length || (ready ? 0 : "—"),
    unread: items.filter(item => item.unreadCount > 0).length || (ready ? 0 : "—"),
    course: items.length - personalCount || (ready ? 0 : "—"),
    personal: personalCount || (collectionReady(noticeState) ? 0 : "—"),
  };
  const filteredItems = useMemo(() => contactScope === "all" ? items
    : items.filter(item => contactScope === "unread" ? item.unreadCount > 0 : isPersonalContact(item) === (contactScope === "personal")),
    [items, contactScope]);
  const filteredStates = contactScope === "personal" ? [noticeState] : communicationStates;
  const { rows: taskRows, counts: taskCounts } = useMemo(() =>
    homeTasks(cleData.tasks, now, maxPreviewRows, taskScope), [cleData.tasks, now, taskScope]);
  const count = taskCounts[taskScope];
  const showTaskResults = count > 0 || collectionReady(tasksState);
  const surveys = useMemo(() => actionableSurveys(data.surveys, now), [data.surveys, now]);
  const content = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const pane = content.current!;
    const measure = () => setHeight(pane.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);
  const { rows, expiredUnread } = useMemo(() => communicationPreview(filteredItems, now), [filteredItems, now]);
  const { taskCount, contactCount } = previewCounts(height, taskRows.length, rows.length);
  const previewTasks = taskRows.slice(0, taskCount);
  const preview = rows.slice(0, contactCount);
  const contactFilters = <FilterGroup selected={contactScope} label={t("連絡の種類")}
    className="home-filters">
    {(Object.keys(contactScopes) as (keyof typeof contactScopes)[]).map(scope =>
      <button key={scope} type="button" aria-pressed={contactScope === scope}
        aria-controls="home-contact-results" data-empty={counts[scope] === 0} onClick={() => {
          if (contactScope === scope) return;
          navigate({ contactScope: scope }, "replace");
        }}>
        {t(contactScopes[scope])}<b>{counts[scope]}</b>
      </button>)}
  </FilterGroup>;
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
        <div className="home-week" role="group" aria-label={t("表示する日")}
          data-indicator="true" data-indicator-instant={selectedByUser ? undefined : ""}
          style={{ "--day-index": dayIndex } as CSSProperties}>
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
            : <CollectionFeedback actionBusy={dashboardBusy} states={[{ ...dayState, loaded: dayKnown }]} onRetry={onRetry} hasContent={!!schedule.length} />}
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
        {detail || (<>
          <section className="next-actions" aria-labelledby="home-tasks-title">
            <div className="pane-heading home-pane-heading">
              <div><h2 id="home-tasks-title">{t("課題")}</h2>
                <FilterGroup selected={taskScope} label={t("状況")} className="home-filters">
                  {(Object.keys(homeTaskLabels) as HomeTaskScope[]).map(scope =>
                    <button key={scope} type="button" aria-pressed={taskScope === scope} aria-controls={showTaskResults ? "home-task-results" : undefined}
                      data-empty={taskCounts[scope] === 0} onClick={() => navigate({ taskScope: scope }, "replace")}>
                      {t(homeTaskLabels[scope])}<b>{tasksState.loaded || taskCounts[scope] ? taskCounts[scope] : "—"}</b>
                    </button>)}
                </FilterGroup>
              </div>
              <button className="text-action" type="button" onClick={() => onShowTasks(taskScope)}>{count > previewTasks.length && `${previewTasks.length} / ${count}　`}{t("課題一覧 ›")}</button>
            </div>
            <CollectionFeedback actionBusy={dashboardBusy} states={[tasksState]} onRetry={onRetry} hasContent={count > 0} />
            {showTaskResults && <div id="home-task-results">
              {previewTasks.map(task => <CleTaskRow task={task} now={now} showCourse key={taskKey(task)} />)}
              {!count && <p className="home-task-empty">
                {!cleData.tasks.length ? t("課題はありません")
                  : taskScope === "overdue" ? t("期限を過ぎた未提出課題はありません")
                  : taskScope === "uncertain" ? t("未確認の課題はありません")
                  : taskCounts.uncertain ? t("期限前の未提出は確認されていません") : t("期限前の未提出課題はありません")}
              </p>}
            </div>}
          </section>
          <section aria-labelledby="home-communications-title">
            <div className="pane-heading home-pane-heading">
              <div><h2 id="home-communications-title">{t("連絡")}</h2>{contactFilters}</div>
              <button className="text-action" type="button" onClick={() => openContacts()}>
                {filteredItems.length > preview.length && `${preview.length} / ${filteredItems.length}　`}{t("連絡一覧 ›")}</button>
            </div>
            <CollectionFeedback actionBusy={dashboardBusy} states={filteredStates} onRetry={onRetry} hasContent={!!filteredItems.length} />
            <div id="home-contact-results">
              <CommunicationList items={preview} snapshotNotices={data.notices}
                onOpenNotice={onOpenNotice} onOpenAnnouncement={onOpenAnnouncement} />
            </div>
            {!preview.length && (!!filteredItems.length || filteredStates.every(collectionReady)) &&
              <EmptyState icon="mail-open" title={filteredItems.length ? t("最近の連絡はありません") : t("連絡はありません")} variant="dashboard" />}
            {expiredUnread > 0 && <button className="text-action" type="button" onClick={() => openContacts(true)}>
              {t("期間を過ぎた未読")} {msg.count(expiredUnread)}
            </button>}
          </section>
          {(surveys.length > 0 || Boolean(surveyState.issue) || (!surveyState.loaded && !surveyState.loading)) && <section aria-labelledby="home-surveys-title">
            <div className="pane-heading home-pane-heading"><h2 id="home-surveys-title">{t("アンケート")}</h2></div>
            <CollectionFeedback actionBusy={dashboardBusy} states={[surveyState]} onRetry={onRetry} hasContent={!!surveys.length} />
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

function CleTaskRow({ task, now, showCourse = false, fresh = false }: { task: CleTask; now: number; showCourse?: boolean; fresh?: boolean }) {
  const { t } = useLocale();
  const courseDisplayName = useContext(CourseNames);
  return <AuthenticatedLink className="desktop-list-row compact-task-row" href={cleTaskUrl(task)}>
    <span className="row-subject"><strong>{fresh && <em>{t("新着")}</em>}{task.title}</strong><small>
      {showCourse && <>{courseDisplayName(task.courseName)} <span aria-hidden="true"> · </span></>}
      <TaskStatus task={task} now={now} />
    </small></span>
    <TaskDue task={task} now={now} />
    <DestinationIcon label={t("CLEの科目別の成績・課題")} />
  </AuthenticatedLink>;
}

function DestinationIcon({ label, external = true }: { label: string; external?: boolean }) {
  return <span className="destination-icon" title={label}>
    {external ? <ExternalLinkIcon /> : <span aria-hidden="true">›</span>}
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

function ListPanes({ sidebarId, sidebarTitle, sidebar, detailId, title, count, actions, children }: {
  sidebarId: string;
  sidebarTitle: string;
  sidebar: ReactNode;
  detailId: string;
  title: string;
  count: string;
  actions: ReactNode;
  children: ReactNode;
}) {
  return <div className="group-panes" style={{ "--list-row-min-height": `${listRowMinHeight}px` } as CSSProperties}>
    <section className="group-list task-sidebar" aria-labelledby={sidebarId}>
      <h2 id={sidebarId}>{sidebarTitle}</h2>
      {sidebar}
    </section>
    <div className="task-detail" id={detailId}>
      <div className="pane-heading">
        <div><h2>{title}</h2><span aria-live="polite">{count}</span></div>
        <div className="task-heading-actions">{actions}</div>
      </div>
      {children}
    </div>
  </div>;
}

function TaskRows({ tasks, scope, now, render }: {
  tasks: CleTask[]; scope: TaskStatusFilter; now: number; render: (rows: CleTask[]) => ReactNode;
}) {
  const { t, msg } = useLocale();
  // selectTasks puts upcoming deadlines first, then past deadlines from newest to oldest.
  const split = scope === "overdue" || scope === "uncertain"
    ? tasks.findIndex(task => isOldDeadline(task, now)) : -1;
  if (split < 0) return render(tasks);
  return <>
    {render(tasks.slice(0, split))}
    <details className="older-tasks">
      <summary>{t("期限から30日以上経過")} · {msg.count(tasks.length - split)}</summary>
      {render(tasks.slice(split))}
    </details>
  </>;
}

const taskLabels = {
  ...homeTaskLabels, undated: "期限なし", blocked: "公開前・制限中・終了", done: "提出済み・採点済み",
} as const;
const defaultTaskOptions = { query: "", status: "pending" as TaskStatusFilter, courseId: null as string | null };

function TaskFilters({ summary, selected, controls, onSelect, known = true, compact = false }: {
  summary: ReturnType<typeof summarize>; selected: TaskStatusFilter; controls: string;
  onSelect: (status: TaskStatusFilter) => void; known?: boolean; compact?: boolean;
}) {
  const { t, msg } = useLocale();
  return <FilterGroup selected={selected} label={t("状況")} className="task-filters">
    {taskFilters.map(key => {
      const count = summary.groups[key].length;
      const fresh = key === "done" ? summary.newGrades : key === "undated" ? summary.fresh : 0;
      const badge = fresh ? `${key === "done" ? t("新しい採点") : t("新着")} ${msg.count(fresh)}` : "";
      const hideEmpty = compact ? key !== "pending" : key === "blocked";
      if (hideEmpty && !count && selected !== key) return null;
      return <button key={key} type="button" aria-pressed={selected === key} aria-controls={controls}
        data-empty={!count} onClick={() => onSelect(key)}>
        {t(taskLabels[key])}<b>{known ? count : "—"}</b>
        {badge && <>
          <span className="task-new-count" aria-hidden="true" title={badge}>{t("新着")} {fresh}</span>
          <span className="sr-only">{badge}</span>
        </>}
      </button>;
    })}
  </FilterGroup>;
}

function shortDeadline(time: number, now: number, today: string) {
  if (!Number.isFinite(time)) return "";
  const date = new Date(time);
  return dateKey(date) === todayKey(now) ? today : `${date.getMonth() + 1}/${date.getDate()}`;
}

const TasksPage = memo(function TasksPage({ tasks, state, dashboardBusy, onRetry, seen, courses, onSelectCourse }: {
  tasks: CleTask[]; state: CollectionState; dashboardBusy: boolean; onRetry: () => void;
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
  const filtered = searchTerms(deferredQuery).length > 0 || status !== "pending" || courseId !== null;
  const taskList = useMemo(() =>
    prepareTaskList(tasks, { query: deferredQuery, now, seen }, courseDisplayName),
    [tasks, deferredQuery, now, seen, courseDisplayName]);
  const { allSummary, summary, courses: items, course, results } = useMemo(() =>
    filterTaskList(taskList, status, courseId), [taskList, status, courseId]);
  const taskRows = useMemo(() => <TaskRows key={JSON.stringify([status, courseId, deferredQuery])}
    tasks={results} scope={status} now={now} render={rows => groupRows(rows.map(task => <AuthenticatedLink key={taskKey(task)} className="task-row"
      data-group={taskGroup(task, now)} href={cleTaskUrl(task)}>
      <span className="row-subject">
        <strong>{(isNewUndated(task, seen, now) || isNewGrade(task, seen, now)) && <span className="fresh" aria-label={t("新着")}>● </span>}{task.title}</strong>
        {!course && <small>{courseDisplayName(task.courseName)}</small>}
      </span>
      <TaskStatus task={task} now={now} />
      <TaskDue task={task} now={now} />
      <DestinationIcon label={t("CLEの科目別の成績・課題")} />
    </AuthenticatedLink>), listRowMinHeight)} />, [results, status, courseId, deferredQuery, t, now, seen, course, courseDisplayName]);
  const detail = course && (courses.find(item => item.cleCourse?.courseId === courseId)
    ?? courses.find(item => item.tasks.some(task => task.courseId === courseId)));
  const known = collectionReady(state) || tasks.length > 0;
  const noMatches = !results.length && filtered && (state.loaded || tasks.length > 0);
  const countFor = (item: typeof summary, filter = status) => item.groups[filter].length;
  const resetStatus = taskFilters.find(key => allSummary.groups[key].length) ?? "pending";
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
      <ListPanes sidebarId="task-course-title" sidebarTitle={t("授業")} detailId="task-detail"
        title={course?.name ?? t("すべての授業")}
        count={known ? msg.count(results.length) : t("—件")}
        actions={<>
          {detail && <button type="button" className="text-action"
            onClick={event => onSelectCourse(detail.code, event.currentTarget)}>{t("授業詳細を開く ›")}</button>}
          <SearchField label={t("課題名・科目名で検索")} query={query}
            onChange={(value) => onOptionsChange({ ...options, query: value })} />
        </>}
        sidebar={<>
          <button type="button" className="row-action task-option" aria-pressed={!courseId} aria-controls="task-detail" data-empty={!countFor(allSummary)}
            onClick={() => onOptionsChange({ ...options, query, courseId: null })}>
            <strong>{t("すべての授業")}</strong><b>{known ? countFor(allSummary) : "—"}</b>
          </button>
          <div className="task-courses">
            {items.map(item => {
              const count = countFor(item);
              const fresh = (status === "undated" && item.fresh > 0) || (status === "done" && item.newGrades > 0);
              const due = count && (status === "pending" || status === "uncertain")
                ? taskDeadline(item.groups[status][0]) : null;
              const hint = due !== null && due > now ? shortDeadline(due, now, t("今日")) : "";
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
          </div>
        </>}>
        <TaskFilters summary={summary} selected={status} controls="task-detail" known={known}
          onSelect={key => onOptionsChange({ ...options, query, status: key })} />
        <div className="task-list-scroll" ref={scroller} tabIndex={0} role="region" aria-label={t("課題一覧の表示領域")}>
          {!collectionReady(state) && !(state.loaded && results.length > 0) &&
            <CollectionFeedback actionBusy={dashboardBusy} states={[state]} onRetry={onRetry} hasContent={!!results.length} />}
          {results.length > 0 && <section className="task-section">
            <h3><span>{t("課題名")}</span><span>{t("提出状況")}</span><span>{t("期限")}</span></h3>
            {taskRows}
          </section>}
          {!results.length && (noMatches || collectionReady(state)) && <EmptyState
            icon={noMatches ? "search" : "check-circle"} headingLevel={2}
            title={noMatches ? t("条件に一致する課題はありません") : tasks.length ? t("期限前の未提出課題はありません") : t("課題はありません")}
            action={noMatches ? resetCount > 0 && (
              <button className="desktop-outline-button" type="button" onClick={() => {
                onOptionsChange({ query, courseId: null, status: resetStatus });
                scroller.current?.focus();
              }}>{t("絞り込みを解除")}{resetStatus !== "pending" && ` · ${t(taskLabels[resetStatus])}`} ({msg.count(resetCount)})</button>
            ) : tasks.length > 0 && <button className="desktop-outline-button" type="button"
                  onClick={() => {
                    onOptionsChange({ ...options, query, status: resetStatus });
                    scroller.current?.focus();
                  }}>{resetStatus === "done" ? t("提出済み・採点済みを表示") : t(taskLabels[resetStatus])}</button>}
          />}
        </div>
      </ListPanes>
    </section>
  );
});

function isImportantNotice(notice: Notice) {
  return isUniversityImportant(notice);
}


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

const defaultContacts = { group: "all", unread: false, query: "" };

function ContactsPage({ items, courses, states, noticeState, dashboardBusy, onRetry, ...links }: {
  items: CommunicationItem[]; courses: CourseSummary[]; states: CollectionState[]; noticeState: CollectionState;
  dashboardBusy: boolean; onRetry: () => void; snapshotNotices: Notice[];
  onOpenNotice: (notice: Notice) => void; onOpenAnnouncement: (ann: CleAnnouncement) => void;
}) {
  const { t, msg } = useLocale();
  const courseName = useContext(CourseNames);
  const { state: { contacts: options }, navigate } = useContext(NavigationContext)!;
  const { group, unread } = options;
  const [query, setQuery] = useState(options.query);
  useLayoutEffect(() => setQuery(options.query), [options]);
  const deferred = useDeferredValue(query);
  const scroller = useRef<HTMLDivElement>(null);
  useResultReveal(scroller, group, String(unread));
  const change = (next: typeof options) => {
    const changed = next.group !== group || next.unread !== unread;
    if (!changed && next.query === query) return;
    setQuery(next.query);
    navigate({ contacts: next }, changed ? "push" : "replace", changed ? 0 : 180);
    if (scroller.current) scroller.current.scrollTop = 0;
  };
  const groups = useMemo(() => {
    const terms = searchTerms(deferred);
    const found = items.filter(item => item.kind === "notice"
      ? matchesSearch(terms, item, item.notice.title, item.notice.course ?? "", item.notice.department, item.notice.author)
      : item.kind === "announcement"
        ? matchesSearch(terms, item, item.announcement.title, item.announcement.courseName, item.announcement.body)
        : matchesSearch(terms, item, item.message.courseName, t("未読")));
    const make = (id: string, title: string, rows: CommunicationItem[]) =>
      ({ id, title, rows, unreadRows: rows.filter(item => item.unreadCount) });
    const classes = found.filter(item => !isPersonalContact(item));
    const other = (item: CommunicationItem) => item.kind === "notice" && item.unmatchedCourse;
    return [
      make("all", t("すべて"), found),
      make("personal", t("個別連絡"), found.filter(isPersonalContact)),
      make("course", t("授業連絡"), classes),
      ...courses.map(course => {
        const notices = new Set(course.notices);
        return make("course:" + course.code, courseName(course.koan.title), classes.filter(item =>
          item.kind === "notice" ? notices.has(item.notice)
            : (item.kind === "announcement" ? item.announcement : item.message).courseId === course.cleCourse?.courseId));
      }),
      ...(items.some(other) ? [make("other", t("その他の授業連絡"), classes.filter(other))] : []),
    ];
  }, [items, courses, deferred, courseName, t]);
  const selected = groups.find(entry => entry.id === group) ?? groups[0];
  const rows = unread ? selected.unreadRows : selected.rows;
  const filtered = selected !== groups[0] || unread || Boolean(deferred.trim());
  const relevant = group === "personal" ? [noticeState] : states;
  const ready = relevant.every(collectionReady);
  const countOf = (entry: typeof selected) => (unread ? entry.unreadRows : entry.rows).length;
  // Equal counts keep the timetable order.
  const courseGroups = groups.slice(3).sort((a, b) => countOf(b) - countOf(a));
  const option = (entry: typeof selected) => {
    const count = countOf(entry);
    return <button key={entry.id} type="button" className="row-action task-option"
      aria-pressed={selected === entry} aria-controls="contact-detail" data-empty={!count}
      onClick={() => change({ query, unread, group: entry.id })}>
      <strong>{entry.title}</strong><b>{count || (ready ? 0 : "—")}</b>
    </button>;
  };
  return <section className="all-tasks" aria-label={t("連絡一覧")}>
    <ListPanes sidebarId="contact-course-title" sidebarTitle={t("連絡の種類")} detailId="contact-detail"
      title={selected.title} count={rows.length || ready ? msg.count(rows.length) : t("—件")}
      actions={<SearchField label={t("連絡を検索")} query={query} onChange={value => change({ group, unread, query: value })} />}
      sidebar={<>{option(groups[0])}<div className="task-courses">{[...groups.slice(1, 3), ...courseGroups].map(option)}</div></>}>
      <FilterGroup selected={String(unread)} label={t("状態")} className="task-filters">
        {[false, true].map(value => {
          const count = (value ? selected.unreadRows : selected.rows).length;
          return <button key={String(value)} type="button" aria-pressed={value === unread} data-empty={!count}
            aria-controls="contact-detail" onClick={() => change({ group, query, unread: value })}>
            {t(value ? "未読" : "すべて")}<b>{count || (ready ? 0 : "—")}</b>
          </button>;
        })}
      </FilterGroup>
      <div className="task-list-scroll" ref={scroller} tabIndex={0} role="region" aria-label={t("連絡")}>
        <CollectionFeedback actionBusy={dashboardBusy} states={relevant} onRetry={onRetry} hasContent={!!rows.length} />
        <CommunicationList items={rows} {...links} />
        {!rows.length && (ready || (filtered && items.length > 0)) && <EmptyState icon={filtered && items.length ? "search" : "mail-open"} headingLevel={2}
          title={filtered && items.length ? t("条件に一致する連絡はありません") : t("連絡はありません")}
          action={filtered && items.length > 0 && <button className="desktop-outline-button" type="button" onClick={() => {
            change(defaultContacts);
            scroller.current?.focus();
          }}>{t("絞り込みを解除")}</button>} />}
      </div>
    </ListPanes>
  </section>;
}

const CommunicationList = memo(function CommunicationList({ items, snapshotNotices, onOpenNotice, onOpenAnnouncement }: {
  items: CommunicationItem[];
  snapshotNotices: Notice[];
  onOpenNotice: (notice: Notice) => void;
  onOpenAnnouncement: (ann: CleAnnouncement) => void;
}) {
  const { t, msg, dates } = useLocale();
  const courseDisplayName = useContext(CourseNames);
  const noticeUrl = useMemo(() => createNoticeUrlLookup(snapshotNotices), [snapshotNotices]);
  if (!items.length) return null;
  return <div className="desktop-communications">{groupRows(items.map((item) => {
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
  }), 73)}</div>;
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
  hasBenefit: boolean;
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
      hasBenefit: Boolean(noticeBenefit(notice)),
    });
  }
  ranked.sort((a, b) => Number(b.important) - Number(a.important) || b.score - a.score);
  boardRankings.set(snapshot, ranked);
  return ranked;
}

const ReferenceDesk = memo(function ReferenceDesk({
  allNotices,
  loading,
  busy,
  error,
  partial,
  loaded,
  onOpen,
  onAvailabilityChange,
  onRetry,
}: {
  allNotices: Notice[];
  loading: boolean;
  busy: boolean;
  error: string;
  partial: boolean;
  loaded: boolean;
  onOpen: (notice: Notice) => void;
  onAvailabilityChange: () => void;
  onRetry?: () => void;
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
        const text = item.search ??= normalizeSearchText([title, department, author].join(" "));
        if (!terms.every(term => text.includes(term))) continue;
      }
      matchesQuery++;
      const matches = {
        all: true,
        important: item.important,
        attention: item.notice.unread && (item.important || /締切|期限|停止|休講|変更|試験|要確認/.test(item.notice.title)),
        unread: item.notice.unread,
        benefits: item.hasBenefit,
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
      <ListPanes sidebarId="notice-genre-title" sidebarTitle={t("ジャンル")} detailId="notice-detail"
        title={genreLabel(genre)} count={known ? msg.count(notices.length) : t("—件")}
        actions={<SearchField label={t("掲示を検索")} query={query} onChange={query => update({ query })} />}
        sidebar={<>
          {genreButton("", total)}
          <div className="notice-genres">
            {Array.from(genreCounts, ([name, count]) => genreButton(name, count))}
          </div>
        </>}>
        <FilterGroup selected={scope} label={t("状態")}>
          {scopeKeys.map(key => (
            <button key={key} type="button" aria-pressed={scope === key} aria-controls="notice-results"
              data-empty={!scopeCounts[key]} onClick={() => update({ scope: key })}>
              {t(noticeScopes[key])}<b>{known ? scopeCounts[key] : "—"}</b>
            </button>
          ))}
        </FilterGroup>
        <section id="notice-results" className="notice-list-section" tabIndex={-1} aria-label={t("掲示一覧")} ref={scrollPane}>
          <NoticeList
            busy={busy}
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
            notices={notices}
            onOpen={onOpen}
            onAvailabilityChange={onAvailabilityChange}
          />
        </section>
      </ListPanes>
    </div>
  );
});

const BoardRow = memo(function BoardRow({
  index, item, allNotices, onOpen, refreshUrls, url, showGenre,
}: {
  index: number; item: ReferenceNotice; allNotices: Notice[]; url?: string;
  onOpen: (notice: Notice) => void; refreshUrls: (finished: boolean) => void;
  showGenre: boolean;
}) {
  const { t } = useLocale();
  const { notice, important } = item;
  return <NoticeButton index={index} notice={notice} snapshotNotices={allNotices} onOpen={onOpen}
    className="desktop-notice-row row-action" onAvailabilityChange={refreshUrls}>
    <span className="row-subject">
      <strong>{important && <em title={t("大学の重要指定")}>{t("重要")}</em>}{notice.title}</strong>
      <small>{[notice.department, notice.author].filter(Boolean).join(" / ") || t("発信元未取得")}
        {notice.unread && <span className="notice-flag">{t("未読")}</span>}
        {notice.isNew && <span className="notice-flag">{t("新着")}</span>}
      </small>
    </span>
    {showGenre && <span className="notice-genre">{(isBoardGenre(notice.genre) ? t(notice.genre) : notice.genre).normalize("NFKC")}</span>}
    <span className="notice-period">{notice.period || t("期間未取得")}</span>
    <NoticeDestination url={url} />
  </NoticeButton>;
});

const NoticeList = memo(function NoticeList({
  resetFilters,
  allNotices,
  error,
  partial,
  filtered,
  showGenre,
  loaded,
  loading,
  busy,
  notices,
  onOpen,
  onAvailabilityChange,
  onRetry,
}: {
  resetFilters: ReactNode;
  allNotices: Notice[];
  error: string;
  partial: boolean;
  filtered: boolean;
  showGenre: boolean;
  loaded: boolean;
  loading: boolean;
  busy: boolean;
  notices: ReferenceNotice[];
  onOpen: (notice: Notice) => void;
  onAvailabilityChange: () => void;
  onRetry?: () => void;
}) {
  const { t } = useLocale();
  const { list, indices, offsets, bottom, enabled } = useNoticeWindow(notices);
  const [urlVersion, setUrlVersion] = useState(0);
  const noticeUrl = useMemo(() => createNoticeUrlLookup(allNotices), [allNotices, urlVersion]);
  const refreshUrls = useCallback((finished: boolean) => {
    if (finished) setUrlVersion(version => version + 1);
    onAvailabilityChange();
  }, [onAvailabilityChange]);

  const rows = useMemo(() => indices.flatMap((index, position) => {
    const { notice } = notices[index];
    const key = noticeKey(notice);
    const url = noticeUrl(notice);
    const previousEnd = position ? indices[position - 1] + 1 : 0;
    const gap = offsets[index] - offsets[previousEnd];
    return [
      gap > 0 && <div key={`gap-${index}`} aria-hidden="true" style={{ height: gap }} />,
      <BoardRow key={key} index={index} item={notices[index]} allNotices={allNotices}
        onOpen={onOpen} refreshUrls={refreshUrls} url={url}
        showGenre={showGenre} />,
    ];
  }), [indices, notices, noticeUrl, offsets, allNotices, onOpen, refreshUrls, showGenre]);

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
          action={<FetchAction onClick={onRetry} busy={busy} />}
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
            action={<FetchAction onClick={onRetry} busy={busy} />}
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
            action={<FetchAction onClick={onRetry} busy={busy} label={t("掲示を取得")} />}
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
