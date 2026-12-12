// KOAN's HTML labels are independent of the language chosen for the extension.
// Keep the existing cache keys stable across portal language switches.
export const boardGenres = {
  "授業": "Class",
  "個別連絡": "Personal Message",
  "教務": "Educational Affairs",
  "副専攻・副ﾌﾟﾛｸﾞﾗﾑ": "Interdisciplinary Program",
  "教職": "Teaching Profession",
  "奨学支援": "Scholarship support",
  "ｷｬﾘｱ支援": "Career Support",
  "学生生活": "Campus Life",
  "留学生向け": "International Students",
  "海外留学": "Study Abroad",
  "その他": "Others",
};

const genreKeys = new Map(Object.entries(boardGenres).map(([key, label]) => [label.toLowerCase(), key]));
export function boardGenreKey(label: string) {
  return genreKeys.get(label.toLowerCase()) ?? label;
}

export function isBoardGenre(key: string): key is keyof typeof boardGenres {
  return Object.prototype.hasOwnProperty.call(boardGenres, key);
}

export const boardHeaders = {
  "表題": "Title", "重要度": "Importance", "所属": "Affiliation", "氏名": "Name",
  "掲示期間": "Posting Period", "ジャンル": "Genre",
};

const surveyHeaders = {
  "タイトル": "Title", "実施期間": "Date/Period", "状態": "Status", "入力状況": "Entry",
  "開講科目名": "Course Name", "曜日・時限": "Term",
};

const gradeHeaders = {
  "時間割コード": "Course Code", "開講科目名": "Course Title", "教員氏名": "Instructor",
  "評語": "grade in words", "合否": "Pass/Fail", "科目詳細区分": "Course Detail-Category",
  "科目小区分": "Course Sub-category", "科目名": "Course Name", "単位数": "Credits",
  "年度": "Year", "学期": "Semester", "ＧＰＡ": "GPA", "計算日時": "Date/time calculated",
};

function headerLookup(vocabulary: Record<string, string>) {
  const compact = (label: string) => label.replace(/\s/g, "").toLowerCase();
  const keys = new Map<string, string>();
  for (const [key, english] of Object.entries(vocabulary)) {
    keys.set(compact(key), key);
    keys.set(compact(english), key);
  }
  return (label: string) => keys.get(compact(label)) ?? label;
}

export const boardHeader = headerLookup(boardHeaders);
export const surveyHeader = headerLookup(surveyHeaders);
const gradeColumn = headerLookup(gradeHeaders);
export function gradeHeader(label: string) {
  // "CreditsEarned" (no space) also occurs in a separate breakdown table.
  return /^Credits Earned$/i.test(label) ? "修得単位数" : gradeColumn(label);
}

export function isOpenSurvey(status: string) {
  return /受付|回答|実施/.test(status) ||
    /^(?:open|accepting(?: responses)?|available|in progress|ongoing|active|underway|being held)$/i.test(status);
}

export function koanPeriod(label: string) {
  return label.replace(/^(\d+)(?:st|nd|rd|th)(?:\s+period)?$/i, "$1限");
}

export function scheduleEntry(text: string) {
  const match = text.match(/^(\d+)(?:限|st|nd|rd|th)\s*:\s*(.+?)(?:\s*@\s*(.+))?$/i);
  if (match) return { period: `${match[1]}限`, title: match[2], room: match[3] || "", kind: "course" as const };
  return {
    period: "",
    title: text,
    room: "",
    kind: /^\[(?:休日|holiday)\]/i.test(text) ? "holiday" as const : "other" as const,
  };
}

export function isNextBoardPage(label: string) {
  return /^(?:次へ|next page)\s*>>$/i.test(label);
}
