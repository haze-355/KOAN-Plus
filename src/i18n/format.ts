import type { Language } from "./index";

function formats(locale: string) {
  const date = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, options);
  const time = { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" } as const;
  const compact = date({ month: "numeric", day: "numeric" });
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const weekdayLong = date({ weekday: "long" });
  return {
    activity: date({ month: "numeric", day: "numeric", timeZone: "Asia/Tokyo" }),
    daysAgo: (days: number) => locale === "ja-JP" && days >= 2 ? `${days}日前` : relative.format(-days, "day"),
    time: date(time),
    clock: date({ hour: "2-digit", minute: "2-digit" }),
    compact,
    scheduleHeading: (day: Date) => `${compact.format(day)} ${weekdayLong.format(day)}`,
    due: date({ ...time, weekday: "short" }),
    full: date({ month: "long", day: "numeric", weekday: "long" }),
    month: date({ year: "numeric", month: "long" }),
    weekday: date({ weekday: "short" }),
  };
}

const dateFormats: Partial<Record<Language, ReturnType<typeof formats>>> = {};

export const dates = {
  get ja() { return dateFormats.ja ??= formats("ja-JP"); },
  get en() { return dateFormats.en ??= formats("en-US"); },
  get "zh-Hans"() { return dateFormats["zh-Hans"] ??= formats("zh-CN"); },
  get "zh-Hant"() { return dateFormats["zh-Hant"] ??= formats("zh-TW"); },
  get ko() { return dateFormats.ko ??= formats("ko-KR"); },
} satisfies Record<Language, ReturnType<typeof formats>>;

// Translate only recognized academic terms. KOAN's original labels stay in storage.
function termLabels(spring: string, summer: string, fall: string, winter: string, first: string, second: string) {
  const labels = new Map([
    ["春", spring], ["夏", summer], ["秋", fall], ["冬", winter],
    ["春・夏", first], ["秋・冬", second],
  ]);
  return (term: string) => labels.get(term.replace(/学期$/, "")) ?? term;
}

const ja = {
  term: (term: string) => term,
  consent: { before: "", between: "・", after: "に同意する" },
  unverified: (action: string) => `このまま${action}`,
  slot: (day: string, period: string) => `${day}曜${period}限`,
  slots: (slots: string[]) => slots.join("・"),
  classLabel: (title: string, slot: string, room: string) => `${title}、${slot}、教室${room}`,
  file: (name: string) => `${name}をダウンロード`,
  courses: (count: number) => `${count}科目`,
  passed: (count: number) => `修得 ${count}科目`,
  unread: (count: number) => `未読メッセージ ${count}件`,
  loadingMaterials: (count: number) => `${count}件を表示中・残りの資料を読み込んでいます…`,
  materials: (count: number, time: string) => `${count}件 / 取得 ${time}`,
  added: (time: string) => `追加 ${time}`,
  download: (count: number) => `${count}件の資料をすべてダウンロード`,
  downloading: (progress: string) => `一括取得中（${progress}件）`,
  verified: (action: string) => `ログインを確認しました。「${action}」を押してください。`,
  syncing: (view: string) => `${view}を同期中`,
  updated: (time: string, stale = false) => `最終更新 ${time}${stale ? " / 更新できます" : ""}`,
  success: (time: string, stale: boolean) => `${stale ? "保存済み / " : ""}最終成功 ${time}`,
  collection: (names: string[], busy: boolean, failed: boolean) =>
    names.join("・") + (busy ? "を確認しています" : failed ? "を確認できていません" : "はまだ取得していません"),
  load: (names: string[], failed: boolean) => names.join("・") + (failed ? "を再取得" : "を取得"),
  count: (count: number) => `${count}件`,
  pending: (count: number, done: number) => `未提出 ${count}件${done ? `・提出済み ${done}件` : ""}`,
  undated: (count: number, fresh: number) => `期限なし ${count}件${fresh ? `（新着${fresh}）` : ""}`,
  nextClass: (day: string) => `次の授業日へ（${day}）`,
  period: (value: string) => `${value}限`,
  retryMinutes: (n: number) => `掲示同期の再試行まで約${n}分`,
  keyword: (word: string) => `件名に「${word}」を含む`,
  points: (value: number) => `${value}点`,
};

const en: typeof ja = {
  term: termLabels("Spring", "Summer", "Fall", "Winter", "Spr/Sum", "Fall/Win"),
  consent: { before: "I agree to the ", between: " and ", after: "" },
  unverified: action => action,
  slot: (day, period) => `${day} P${period}`,
  slots: slots => slots.join(", "),
  classLabel: (title, slot, room) => `${title}, ${slot}, room ${room}`,
  file: name => `Download ${name}`,
  courses: count => `${count} ${count === 1 ? "course" : "courses"}`,
  passed: count => `Passed · ${count}`,
  unread: count => `Unread messages · ${count}`,
  loadingMaterials: count => `Showing ${count} · Loading more materials…`,
  materials: (count, time) => `Files: ${count} / Loaded ${time}`,
  added: time => `Added ${time}`,
  download: count => `Download all files (${count})`,
  downloading: progress => `Downloading files (${progress})`,
  verified: action => `Login verified. Select “${action}”.`,
  syncing: view => `Syncing ${view}`,
  updated: (time, stale) => `As of ${time}${stale ? " / Refresh available" : ""}`,
  success: (time, stale) => `${stale ? "Saved / " : ""}Last sync · ${time}`,
  collection: (names, busy, failed) =>
    (busy ? "Checking " : failed ? "Could not check " : "Not loaded yet · ") + names.join(", "),
  load: (names, failed) => (failed ? "Reload " : "Load ") + names.join(", "),
  count: count => String(count),
  pending: (count, done) => `${count} pending${done ? ` · ${done} submitted` : ""}`,
  undated: (count, fresh) => `No deadline · ${count}${fresh ? ` (${fresh} new)` : ""}`,
  nextClass: day => `Next class day (${day})`,
  period: value => `P${value}`,
  retryMinutes: n => `Retrying notice sync in about ${n} min`,
  keyword: word => `Subject contains “${word}”`,
  points: value => `${value} pts`,
};

const zhHans: typeof ja = {
  term: termLabels("春", "夏", "秋", "冬", "春夏", "秋冬"),
  consent: { before: "我同意", between: "和", after: "" },
  unverified: action => `不验证，直接${action}`,
  slot: (day, period) => `${day}第${period}节`,
  slots: slots => slots.join("、"),
  classLabel: (title, slot, room) => `${title}，${slot}，教室：${room}`,
  file: name => `下载${name}`,
  courses: count => `${count}门课程`,
  passed: count => `已通过${count}门课程`,
  unread: count => `${count}条未读消息`,
  loadingMaterials: count => `已显示${count}份，正在加载其余资料…`,
  materials: (count, time) => `${count}份 / 获取时间 ${time}`,
  added: time => `添加时间 ${time}`,
  download: count => `下载全部${count}份资料`,
  downloading: progress => `正在下载${progress}份资料`,
  verified: action => `登录验证成功。请点击“${action}”。`,
  syncing: view => `正在同步${view}`,
  updated: (time, stale) => `更新 ${time}${stale ? " / 可更新" : ""}`,
  success: (time, stale) => `${stale ? "已保存 / " : ""}上次同步成功 ${time}`,
  collection: (names, busy, failed) => (busy ? "正在检查" : failed ? "无法确认" : "尚未获取") + names.join("、"),
  load: (names, failed) => (failed ? "重新获取" : "获取") + names.join("、"),
  count: count => `${count}项`,
  pending: (count, done) => `未提交${count}项${done ? ` · 已提交${done}项` : ""}`,
  undated: (count, fresh) => `无截止时间${count}项${fresh ? `（新增${fresh}项）` : ""}`,
  nextClass: day => `下一个上课日（${day}）`,
  period: value => `第${value}节`,
  points: value => `${value}分`,
  retryMinutes: n => `约${n}分钟后重试同步公告`,
  keyword: word => `主题含“${word}”`,
};

const zhHant: typeof ja = {
  term: termLabels("春", "夏", "秋", "冬", "春、夏", "秋、冬"),
  consent: { before: "我同意", between: "及", after: "" },
  unverified: action => `略過驗證，${action}`,
  slot: (day, period) => `${day}第${period}節`,
  slots: slots => slots.join("、"),
  classLabel: (title, slot, room) => `${title}，${slot}，教室：${room}`,
  file: name => `下載${name}`,
  courses: count => `${count}門課程`,
  passed: count => `已通過${count}門課程`,
  unread: count => `${count} 則未讀訊息`,
  loadingMaterials: count => `已顯示 ${count} 份，正在載入其餘教材…`,
  materials: (count, time) => `${count} 份 / 取得時間 ${time}`,
  added: time => `新增時間 ${time}`,
  download: count => `下載全部 ${count} 份教材`,
  downloading: progress => `正在下載 ${progress} 份教材`,
  verified: action => `已確認登入。請按「${action}」。`,
  syncing: view => `正在同步${view}`,
  updated: (time, stale) => `更新 ${time}${stale ? " / 可更新" : ""}`,
  success: (time, stale) => `${stale ? "已儲存 / " : ""}上次同步成功 ${time}`,
  collection: (names, busy, failed) => (busy ? "正在確認" : failed ? "無法確認" : "尚未取得") + names.join("、"),
  load: (names, failed) => (failed ? "重新取得" : "取得") + names.join("、"),
  count: count => `${count} 筆`,
  pending: (count, done) => `未繳 ${count} 件${done ? ` · 已繳 ${done} 件` : ""}`,
  undated: (count, fresh) => `無期限 ${count} 件${fresh ? `（新增 ${fresh} 件）` : ""}`,
  nextClass: day => `下一個上課日（${day}）`,
  period: value => `第${value}節`,
  points: value => `${value} 分`,
  retryMinutes: n => `約 ${n} 分鐘後重新同步公告`,
  keyword: word => `主旨含「${word}」`,
};

const ko: typeof ja = {
  term: termLabels("봄", "여름", "가을", "겨울", "봄·여름", "가을·겨울"),
  consent: { before: "", between: " 및 ", after: "에 동의합니다" },
  unverified: action => `확인 없이 ${action}`,
  slot: (day, period) => `${day} ${period}교시`,
  slots: slots => slots.join(", "),
  classLabel: (title, slot, room) => `${title}, ${slot}, 강의실 ${room}`,
  file: name => `${name} 다운로드`,
  courses: count => `${count}과목`,
  passed: count => `${count}과목 이수`,
  unread: count => `읽지 않은 메시지 ${count}건`,
  loadingMaterials: count => `${count}건 표시 중 · 나머지 자료 불러오는 중…`,
  materials: (count, time) => `${count}건 / 불러온 시간 ${time}`,
  added: time => `추가일 ${time}`,
  download: count => `자료 ${count}건 모두 다운로드`,
  downloading: progress => `자료 ${progress}건 다운로드 중`,
  verified: action => `로그인을 확인했습니다. ‘${action}’ 버튼을 누르세요.`,
  syncing: view => `${view} 동기화 중`,
  updated: (time, stale) => `최근 갱신 ${time}${stale ? " / 갱신 가능" : ""}`,
  success: (time, stale) => `${stale ? "저장됨 / " : ""}최근 동기화 성공 ${time}`,
  collection: (names, busy, failed) => names.join(", ") + (busy ? " 확인 중" : failed ? " 확인 실패" : " 불러오기 전"),
  load: (names, failed) => names.join(", ") + (failed ? " 다시 불러오기" : " 불러오기"),
  count: count => `${count}건`,
  pending: (count, done) => `미제출 ${count}건${done ? ` · 제출 ${done}건` : ""}`,
  undated: (count, fresh) => `기한 없음 ${count}건${fresh ? `(신규 ${fresh}건)` : ""}`,
  nextClass: day => `다음 수업일(${day})`,
  period: value => `${value}교시`,
  points: value => `${value}점`,
  retryMinutes: n => `약 ${n}분 후 공지 동기화 재시도`,
  keyword: word => `제목에 ‘${word}’ 포함`,
};

export const messages = { ja, en, "zh-Hans": zhHans, "zh-Hant": zhHant, ko } satisfies Record<Language, typeof ja>;
