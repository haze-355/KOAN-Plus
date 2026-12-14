import type { NavigationState } from "./App";
import { useResultReveal } from "./motion";
import { useLocale } from "./i18n";
import { buildCourseNames } from "./course-names";
import {
  useContext,
  memo, useLayoutEffect, useMemo,
  useRef, useState
} from "react";
import { type GradeData } from "./koan";
import { latestSemester, buildGpaTrendPoints, sortTermGpaRows, type GpaTrendPoint } from "./grades";
import { FetchAction, EmptyState, PaneTabs, NavigationContext } from "./PageControls";

export const gradeTabs = [
  { id: "categories", label: "科目区分" }, { id: "gpa", label: "学期 GPA" }, { id: "history", label: "履修成績" },
] as const;

const Grades = memo(function Grades({ data, loading, busy, error, onRetry }: { onRetry?: () => void; data: GradeData | null; loading: boolean; busy: boolean; error: boolean }) {
  const { t, msg } = useLocale();
  const { state: { gradeTab: tab, selectedGroup }, navigate } = useContext(NavigationContext)!;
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
  const latest = useMemo(() => latestSemester(data?.courses ?? []), [data]);
  if (!data) return (
    <EmptyState
      icon={loading ? "spinner" : error ? "info" : "graduation-cap"}
      title={loading ? t("成績を取得しています") : error ? t("成績を読み込めませんでした") : t("成績はまだ取得していません")}
      description={error ? t("ヘッダーの同期の詳細を確認してください。") : undefined}
      action={<FetchAction onClick={onRetry} busy={busy} label={error ? undefined : t("成績を取得")} />}
      headingLevel={2}
      variant="normal"
    />
  );

  const latestKey = "@latest-semester";
  const showingLatest = latest.length > 0 && selectedGroup === latestKey;
  const group = showingLatest ? { name: t("最新学期"), courses: latest } : data.groups.find((item) => item.name === selectedGroup) || data.groups[0];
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
        tabIndex={0} className="grade-categories grade-panes">
        <section className="grade-group-list group-list" aria-label={t("科目小区分")}>
          {latest.length > 0 && <button type="button" className="row-action latest-semester"
            aria-pressed={showingLatest} aria-controls="grade-group-detail"
            onClick={() => { navigate({ selectedGroup: latestKey }); if (detailPane.current) detailPane.current.scrollTop = 0; }}>
            <span className="row-subject"><strong>{t("最新学期")}</strong>
              <small>{latest[0].year} · {[...new Set(latest.map(item => msg.term(item.term)))].join(" / ")}</small>
            </span>
            <span>{msg.courses(latest.length)}</span><span aria-hidden="true">›</span>
          </button>}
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
        <div className="grade-detail-pane">
          {group && <div className="pane-heading grade-detail-heading">
            <h2>{group.name}</h2><span>{msg.passed(group.courses.length)}</span>
          </div>}
          <div className="grade-group-detail" id="grade-group-detail" ref={detailPane}>
            {group && (group.courses.length ? <GradeTable courses={group.courses} /> : <EmptyState icon="graduation-cap" title={t("所属科目はありません")} variant="subtle" />)}
          </div>
        </div>
      </div>}
      {tab === "gpa" && <div role="tabpanel" id="grades-panel-gpa" aria-labelledby="grades-tab-gpa" tabIndex={0}
        className="grades-secondary-panel grade-panes">
        {gpaRows.length ? <>
          <div className="grade-group-list grade-gpa-list">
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
        </> : <EmptyState icon="graduation-cap" title={t("学期 GPA はありません")} variant="subtle" />}
      </div>}
      {tab === "history" && <div role="tabpanel" id="grades-panel-history" aria-labelledby="grades-tab-history" tabIndex={0}
        className="grades-secondary-panel grade-panes">
        {data.history.length ? <GradeHistory history={data.history} /> :
          <EmptyState icon="graduation-cap" title={t("履修成績はありません")} variant="subtle" />}
      </div>}
    </div>
  );
});

function GradeHistory({ history }: { history: GradeData["history"] }) {
  const { t, msg } = useLocale();
  const [selectedYear, setSelectedYear] = useState<string | null>(null);
  const courseDisplayName = useMemo(() => buildCourseNames(history.map(item => item.course)), [history]);
  const years = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { year } of history) counts.set(year, (counts.get(year) ?? 0) + 1);
    return [...counts].sort(([a], [b]) => b.localeCompare(a, "ja", { numeric: true }));
  }, [history]);
  const activeYear = years.some(([year]) => year === selectedYear) ? selectedYear : null;
  const rows = activeYear === null ? history : history.filter(item => item.year === activeYear);
  const yearButton = (year: string | null, count: number) => (
    <button type="button" key={year === null ? "all" : `year-${year}`}
      className="row-action grade-group-button grade-year-button" aria-pressed={activeYear === year}
      aria-controls="grade-history-detail" onClick={() => setSelectedYear(year)}>
      <strong>{year === null ? t("すべて") : year || t("不明")}</strong>
      <span className="grade-group-credits">{msg.count(count)}</span>
      <span aria-hidden="true">›</span>
    </button>
  );
  return <>
    <section className="grade-group-list group-list grade-year-list" aria-label={t("年度")}>
      <h2>{t("年度")}</h2>
      {yearButton(null, history.length)}
      {years.map(([year, count]) => yearButton(year, count))}
    </section>
    <div className="grade-detail-pane">
      <div className="pane-heading grade-detail-heading">
        <h2>{t("履修成績")}</h2><span>{msg.count(rows.length)}</span>
      </div>
      <div className="grade-group-detail" id="grade-history-detail" key={activeYear}>
        <table className="desktop-grade-table grade-history-table">
          <caption className="sr-only">{t("履修成績")}</caption>
          <thead><tr><th scope="col">{t("科目名")}</th><th scope="col">{t("教員")}</th><th scope="col">{t("年度")}</th><th scope="col">{t("評語")}</th><th scope="col">{t("合否")}</th></tr></thead>
          <tbody>
            {rows.map((item, index) => (
              <tr key={`${item.code}-${index}`}>
                <td>{courseDisplayName(item.course)}</td><td>{item.teacher}</td><td>{item.year}</td><td>{item.grade}</td><td>{item.pass}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  </>;
}

const GpaTrend = memo(function GpaTrend({ points, hasAmbiguousZero }: { points: GpaTrendPoint[]; hasAmbiguousZero: boolean }) {
  const { t, msg } = useLocale();
  const hasPoints = points.some((point) => point.value !== null);

  // Use CSS pixels for SVG coordinates so the plot stretches without scaling text or markers.
  const chartRef = useRef<SVGSVGElement>(null);
  const [chartSize, setChartSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    setChartSize({ width: chart.clientWidth, height: chart.clientHeight });
    const observer = new ResizeObserver(([entry]) =>
      setChartSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(chart);
    return () => observer.disconnect();
  }, [hasPoints]);

  const minWidth = points.length > 5 ? points.length * 86 + 84 : 430;
  const minHeight = 320;
  const width = Math.max(minWidth, chartSize.width);
  const height = Math.max(minHeight, chartSize.height);
  const margin = { top: 35, right: 42, bottom: 58, left: 42 };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  // Keep the first value label clear of the vertical axis labels.
  const inset = 18;
  const x = (index: number) =>
    margin.left + (points.length === 1 ? plotWidth / 2 : inset + ((plotWidth - 2 * inset) * index) / (points.length - 1));
  const y = (value: number) => margin.top + plotHeight - (plotHeight * value) / 4;

  return <section className="gpa-trend" aria-labelledby="gpa-trend-title">
    <div className="pane-heading grade-detail-heading"><h2 id="gpa-trend-title">{t("学期 GPA の推移")}</h2></div>
    {hasAmbiguousZero && <p className="gpa-trend-note">{t("0.00 は未算出と区別できないため、表にのみ表示します。")}</p>}
    {hasPoints ? <div className="gpa-chart" tabIndex={0}>
      <svg aria-label={t("学期ごとの公式 GPA の推移。各学期の値は表でも確認できます。")} role="img"
        ref={chartRef} style={{ minWidth, minHeight }}>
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

export default Grades;
