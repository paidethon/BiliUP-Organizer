import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { api, historyApi, type Group, type HistoryItem } from "../api";
import { Badge, Card, EmptyState, ErrorState, Input, Select, Spinner } from "../components/ui";
import { ChartCard } from "../components/charts/ChartCard";
import {
  cumulativeLineOption,
  dailyBarOption,
  dailyComboOption,
  daypartRadarOption,
  donutShareOption,
  durationCompletionComboOption,
  followedSplitStackOption,
  hBarOption,
  heatmapOption,
  hourlyBarOption,
  upDepthScatterOption,
  weekdayBarOption,
} from "../components/charts/options";
import {
  WEEKDAY_LABELS,
  addDays,
  formatDateTimeShanghai,
  humanDuration,
  relativeTime,
  toISODate,
} from "../lib/time";

const PAGE_SIZE = 50;

type ChartView = "core" | "rhythm" | "content" | "discover" | "all";

const CHART_VIEWS: Array<{ key: ChartView; label: string }> = [
  { key: "core", label: "核心概览" },
  { key: "rhythm", label: "作息与热力" },
  { key: "content", label: "完播与内容偏好" },
  { key: "discover", label: "UP 象限与发现" },
  { key: "all", label: "展开全部" },
];

const DAY_PRESETS = [
  { days: 7, label: "近 7 天" },
  { days: 14, label: "近 14 天" },
  { days: 30, label: "近 30 天" },
  { days: 90, label: "近 90 天" },
  { days: 365, label: "近 1 年" },
] as const;

function errText(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

function formatProgress(seconds: number | null): string {
  if (seconds == null) return "—";
  if (seconds < 0) return "已看完";
  if (seconds < 60) return `${seconds} 秒`;
  return `${Math.round(seconds / 60)} 分钟`;
}

function progressPercent(progress: number | null, duration: number | null): number | null {
  if (progress == null) return null;
  if (progress < 0) return 100;
  if (!duration || duration <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((progress / duration) * 100)));
}

function parseLocalDay(isoDay: string): Date | null {
  const parts = isoDay.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0);
}

/** end filter is exclusive; the date input shows the inclusive last day in pure calendar arithmetic. */
function endDateInput(exclusive: string): string {
  const d = parseLocalDay(exclusive);
  return d ? toISODate(addDays(d, -1)) : "";
}

function nextDay(day: string): string {
  const d = parseLocalDay(day);
  return d ? toISODate(addDays(d, 1)) : day;
}

function deltaHint(cur: number, prev?: number): string | undefined {
  if (prev === undefined) return undefined;
  if (prev === 0) return cur > 0 ? "较上期新增" : "与上期持平";
  const pct = Math.round(((cur - prev) / prev) * 100);
  return `较上期 ${pct >= 0 ? "+" : ""}${pct}%`;
}

export default function History() {
  const [params, setParams] = useSearchParams();
  const [page, setPage] = useState(1);
  const [chartView, setChartView] = useState<ChartView>("core");
  const [dailyMetric, setDailyMetric] = useState<"bar" | "combo_views" | "minutes" | "cumulative">("combo_views");
  const [topLimit, setTopLimit] = useState(10);
  const [topMetric, setTopMetric] = useState<"views" | "minutes">("views");
  const [shareMetric, setShareMetric] = useState<"views" | "minutes">("views");
  const [heatMode, setHeatMode] = useState<"views" | "seconds">("views");
  const [tagOrZone, setTagOrZone] = useState<"tags" | "zones">("tags");
  const [qInput, setQInput] = useState(() => params.get("q") ?? "");

  const daysParam = params.get("days") ? Number(params.get("days")) : undefined;
  const filters = {
    start: params.get("start") || undefined,
    end: params.get("end") || undefined,
    group_id: params.get("group_id") ? Number(params.get("group_id")) : undefined,
    up_mid: params.get("up_mid") ? Number(params.get("up_mid")) : undefined,
    q: params.get("q") || undefined,
    hour: params.get("hour") !== null && params.get("hour") !== "" ? Number(params.get("hour")) : undefined,
    completion: params.get("completion") || undefined,
    followed: params.get("followed") || undefined,
  };

  useEffect(() => {
    setQInput(params.get("q") ?? "");
  }, [params]);

  const setFilter = (patch: Record<string, string | undefined>, replace = true) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || v === "") next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace });
    setPage(1);
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const clean = qInput.trim();
      const current = params.get("q") ?? "";
      if (clean !== current) {
        setFilter({ q: clean || undefined }, true);
      }
    }, 350);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qInput]);

  const groups = useQuery({
    queryKey: ["groups"],
    queryFn: () => api<Group[]>("/groups"),
  });

  const summary = useQuery({
    queryKey: ["history", "summary", filters.start, filters.end, daysParam, filters.group_id, filters.up_mid],
    queryFn: () =>
      historyApi.summary({
        start: filters.start,
        end: filters.end,
        days: !filters.start && !filters.end ? (daysParam ?? 30) : undefined,
        group_id: filters.group_id,
        up_mid: filters.up_mid,
        limit: 30,
      }),
  });

  const effectiveRange = summary.data?.period;
  const list = useQuery({
    queryKey: [
      "history",
      "list",
      page,
      filters,
      daysParam ? effectiveRange?.start : undefined,
      daysParam ? effectiveRange?.end_exclusive : undefined,
    ],
    queryFn: () =>
      historyApi.list({
        page,
        page_size: PAGE_SIZE,
        ...filters,
        start: filters.start ?? (daysParam ? effectiveRange?.start : undefined),
        end: filters.end ?? (daysParam ? effectiveRange?.end_exclusive : undefined),
      }),
  });

  const topUpsRaw = summary.data?.top_watched ?? [];
  const topUpsSorted =
    topMetric === "minutes"
      ? [...topUpsRaw].sort((a, b) => (b.seconds ?? 0) - (a.seconds ?? 0))
      : topUpsRaw;
  const shownTop = topLimit === 0 ? topUpsSorted : topUpsSorted.slice(0, topLimit);
  const hasFilters = Object.values(filters).some((v) => v !== undefined) || daysParam !== undefined;
  const activeDaysPreset = !filters.start && !filters.end ? (daysParam ?? 30) : null;

  const filterByGroupName = (gname: string) => {
    const matched = (groups.data ?? []).find((g) => g.name === gname);
    if (matched) {
      setFilter({ group_id: String(matched.id), followed: undefined }, false);
    } else if (gname.includes("未关注")) {
      setFilter({ group_id: undefined, followed: "no" }, false);
    }
  };

  const sData = summary.data;
  const ins = sData?.insights;
  const prev = sData?.previous;
  const primaryShares = (sData?.by_group_primary ?? []).map((g) => ({
    name: g.name,
    value: shareMetric === "minutes" ? Math.round((g.seconds ?? 0) / 60) : g.views,
    views: g.views,
    minutes: Math.round((g.seconds ?? 0) / 60),
  }));

  const showCore = chartView === "core" || chartView === "all";
  const showRhythm = chartView === "rhythm" || chartView === "all";
  const showContent = chartView === "content" || chartView === "all";
  const showDiscover = chartView === "discover" || chartView === "all";

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h1 className="text-lg font-bold">观看历史</h1>
          <span className="text-xs text-slate-500">Asia/Shanghai 时区统一口径</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="快捷时间范围">
          {DAY_PRESETS.map((p) => (
            <button
              key={p.days}
              type="button"
              onClick={() =>
                setFilter({
                  start: undefined,
                  end: undefined,
                  days: p.days === 30 ? undefined : String(p.days),
                })
              }
              className={`px-2.5 py-1 text-xs rounded-full border transition-colors ${
                activeDaysPreset === p.days
                  ? "border-indigo-400 bg-indigo-500/15 text-indigo-300 font-medium"
                  : "border-slate-700/80 text-slate-400 hover:text-slate-200 hover:bg-white/5"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </header>

      <Card className="flex flex-wrap items-end gap-2.5">
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          开始日期（上海）
          <Input
            type="date"
            value={filters.start ?? ""}
            onChange={(e) => setFilter({ start: e.target.value || undefined, days: undefined })}
            className="w-38"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          结束日期（含当日，上海）
          <Input
            type="date"
            value={filters.end ? endDateInput(filters.end) : ""}
            onChange={(e) => {
              const v = e.target.value;
              setFilter({ end: v ? nextDay(v) : undefined, days: undefined });
            }}
            className="w-38"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          分组
          <Select
            value={filters.group_id ?? ""}
            onChange={(e) => setFilter({ group_id: e.target.value || undefined })}
            className="w-32"
          >
            <option value="">全部分组</option>
            {(groups.data ?? []).map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          UP 来源
          <Select
            value={filters.followed ?? ""}
            onChange={(e) => setFilter({ followed: e.target.value || undefined })}
            className="w-32"
          >
            <option value="">全部来源</option>
            <option value="yes">已关注 UP</option>
            <option value="no">未关注（推荐流）</option>
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          完播状态
          <Select
            value={filters.completion ?? ""}
            onChange={(e) => setFilter({ completion: e.target.value || undefined })}
            className="w-28"
          >
            <option value="">全部进度</option>
            <option value="finished">已看完 (≥95%)</option>
            <option value="partial">未看完</option>
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          搜索（标题/UP/BV号）
          <Input
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            placeholder="输入关键词即时筛选…"
            className="w-48"
          />
        </label>
        {hasFilters && (
          <button
            type="button"
            className="px-2.5 py-1.5 text-xs rounded-[var(--lumi-radius-sm)] border border-slate-700 text-slate-300 transition-colors duration-150 hover:bg-white/5"
            onClick={() => {
              setQInput("");
              setParams(new URLSearchParams(), { replace: true });
              setPage(1);
            }}
          >
            清除筛选
          </button>
        )}
      </Card>

      {summary.isLoading ? (
        <Spinner />
      ) : summary.isError ? (
        <ErrorState message={errText(summary.error, "加载失败")} />
      ) : (
        sData && (
          <>
            {/* Row 1: Core KPI cards */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <StatCard
                label="区间观看记录"
                value={String(sData.entries_30d)}
                hint={
                  deltaHint(sData.entries_30d, prev?.views) ??
                  (filters.start ? "当前筛选范围" : `近 ${daysParam ?? 30} 天（上海）`)
                }
              />
              <StatCard
                label="去重 UP"
                value={String(sData.distinct_ups_watched)}
                hint={deltaHint(sData.distinct_ups_watched, prev?.distinct_ups) ?? "按 mid 去重"}
              />
              <StatCard
                label="去重视频"
                value={String(sData.distinct_videos)}
                hint={deltaHint(sData.distinct_videos, prev?.distinct_videos) ?? "按 bvid 去重"}
              />
              <StatCard
                label="估算观看时长"
                value={humanDuration(sData.watch_seconds_est)}
                hint={deltaHint(sData.watch_seconds_est, prev?.watch_seconds_est) ?? "按记录进度估算"}
              />
              <StatCard
                label="未发现观看记录"
                value={String(sData.never_watched_count)}
                hint="已同步范围内未发现，非终身判断"
              />
            </div>

            {/* Row 2: Deep behavioral insights */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <InsightMiniCard
                label="平均完播率"
                value={sData.avg_completion_pct != null ? `${sData.avg_completion_pct}%` : "—"}
                sub={`已看完 ${sData.finished_count ?? 0} 条有效样本`}
              />
              <InsightMiniCard
                label="单次平均观看"
                value={sData.avg_watch_seconds != null ? humanDuration(sData.avg_watch_seconds) : "—"}
                sub={
                  ins
                    ? `连刷会话 ${ins.binge_sessions} 次 · 峰值连看 ${ins.max_session_videos} 条`
                    : "基于有效时长样本"
                }
              />
              <InsightMiniCard
                label="活跃打卡天数"
                value={ins ? `${ins.active_days} / ${ins.covered_days} 天` : "—"}
                sub={ins ? `最长连续观看 ${ins.longest_streak} 天` : ""}
              />
              <InsightMiniCard
                label="黄金观看时段"
                value={ins?.peak_hour ? `${String(ins.peak_hour.hour).padStart(2, "0")}:00` : "—"}
                sub={
                  ins
                    ? `深夜(23-06时)占比 ${Math.round(ins.late_night_ratio * 100)}%`
                    : ""
                }
              />
              <InsightMiniCard
                label="关注内观看占比"
                value={
                  sData.followed_split
                    ? `${Math.round(sData.followed_split.followed_share * 100)}%`
                    : "—"
                }
                sub={
                  sData.followed_split
                    ? `未关注推荐流 ${sData.followed_split.unfollowed_ups} 位 UP`
                    : ""
                }
              />
            </div>

            <p className="text-xs text-slate-500 px-1">
              {sData.coverage.note}
              {sData.coverage.history_truncated && " · 上次同步因页数上限未完整覆盖"}
              {" "}· 有效样本 {sData.samples.valid}，下界样本 {sData.samples.bound}，未知 {sData.samples.unknown}
              {" "}· 总记录 {sData.total_entries} 条（含区间外）
              {ins?.peak_day && ` · 峰值日 ${ins.peak_day.date}（${ins.peak_day.views} 条 / ${humanDuration(ins.peak_day.seconds)}）`}
            </p>

            {/* Chart section switcher */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-700/60 pb-1">
              <div className="flex flex-wrap gap-1" role="tablist" aria-label="观看历史分析视图">
                {CHART_VIEWS.map((v) => (
                  <button
                    key={v.key}
                    type="button"
                    role="tab"
                    aria-selected={chartView === v.key}
                    onClick={() => setChartView(v.key)}
                    className={`px-3 py-1.5 text-xs rounded-t-lg border-b-2 transition-colors ${
                      chartView === v.key
                        ? "border-indigo-400 text-indigo-300 font-semibold bg-indigo-500/10"
                        : "border-transparent text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {v.label}
                  </button>
                ))}
              </div>
              <span className="text-[11px] text-slate-500">点击任意图表柱形/扇区/散点可联动筛选下方明细</span>
            </div>

            {/* 1. Core Overview Charts */}
            {showCore && (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                <ChartCard
                  title="每日观看"
                  metric={
                    dailyMetric === "minutes"
                      ? "每日估算观看时长（分钟）与 7 日移动均线"
                      : dailyMetric === "cumulative"
                      ? "区间内累计观看记录曲线（Asia/Shanghai 日界）"
                      : "记录数（Asia/Shanghai 日界）与 7 日移动均线"
                  }
                  hint="点击柱形查看当天明细"
                  optionFactory={(theme) => {
                    const mapped = sData.daily_counts.map((d) => ({
                      date: d.day,
                      views: d.views,
                      seconds: d.seconds ?? 0,
                      covered: d.covered,
                    }));
                    if (dailyMetric === "bar") return dailyBarOption(theme, mapped);
                    if (dailyMetric === "cumulative") return cumulativeLineOption(theme, mapped);
                    return dailyComboOption(theme, mapped, dailyMetric === "minutes" ? "minutes" : "views");
                  }}
                  onPointClick={(p) => {
                    const day = sData.daily_counts[p.dataIndex]?.day;
                    if (day) setFilter({ start: day, end: nextDay(day), days: undefined }, false);
                  }}
                  actions={
                    <Select
                      aria-label="每日趋势指标"
                      value={dailyMetric}
                      onChange={(e) => setDailyMetric(e.target.value as typeof dailyMetric)}
                    >
                      <option value="combo_views">记录数 + 7日均线</option>
                      <option value="minutes">估算时长(分) + 均线</option>
                      <option value="cumulative">累计观看曲线</option>
                      <option value="bar">纯柱状图</option>
                    </Select>
                  }
                  table={{
                    columns: [
                      { label: "日期" },
                      { label: "记录数", align: "right" },
                      { label: "估算分钟", align: "right" },
                    ],
                    rows: sData.daily_counts.map((d) => [
                      d.day,
                      d.views,
                      d.seconds != null ? Math.round(d.seconds / 60) : null,
                    ]),
                  }}
                  height={250}
                />

                <ChartCard
                  title="TOP UP 排行"
                  metric={`按${topMetric === "minutes" ? "估算时长" : "记录数"}排序 · TOP5 集中度 ${(
                    (sData.top5_share ?? 0) * 100
                  ).toFixed(1)}%`}
                  hint="点击 UP 行筛选其观看明细"
                  optionFactory={(theme) =>
                    hBarOption(
                      theme,
                      shownTop.map((u) => ({
                        name: u.uname ?? `昵称暂不可用（UID ${u.mid}）`,
                        value:
                          topMetric === "minutes"
                            ? Math.round(((u.seconds ?? 0) / 60) * 10) / 10
                            : u.views,
                        extra:
                          topMetric === "minutes"
                            ? `${u.views} 条记录`
                            : `约 ${Math.round((u.seconds ?? 0) / 60)} 分钟`,
                      })),
                      topMetric === "minutes" ? "分钟" : "条",
                      topMetric === "minutes" ? 1 : 0,
                    )
                  }
                  onPointClick={(p) => {
                    const up = shownTop[p.dataIndex];
                    if (up) setFilter({ up_mid: String(up.mid) }, false);
                  }}
                  actions={
                    <span className="flex items-center gap-1.5">
                      <Select
                        aria-label="排行指标"
                        value={topMetric}
                        onChange={(e) => setTopMetric(e.target.value as "views" | "minutes")}
                      >
                        <option value="views">按记录数</option>
                        <option value="minutes">按观看时长</option>
                      </Select>
                      <Select
                        aria-label="显示数量"
                        value={String(topLimit)}
                        onChange={(e) => setTopLimit(Number(e.target.value))}
                      >
                        <option value="10">Top 10</option>
                        <option value="20">Top 20</option>
                        <option value="0">全部</option>
                      </Select>
                    </span>
                  }
                  table={{
                    columns: [
                      { label: "UP" },
                      { label: "记录数", align: "right" },
                      { label: "估算分钟", align: "right" },
                      { label: "UID", align: "right" },
                    ],
                    rows: topUpsSorted.map((u) => [
                      u.uname ?? "昵称暂不可用",
                      u.views,
                      Math.round((u.seconds ?? 0) / 60),
                      u.mid,
                    ]),
                  }}
                  height={250}
                />

                <ChartCard
                  title="主分组观看份额"
                  metric="互斥口径：按 UP 主分组归属统计，未关注推荐流独立归类，占比之和 = 100%"
                  hint="点击扇区按该分组（或未关注来源）筛选明细"
                  optionFactory={(theme) =>
                    donutShareOption(theme, primaryShares, shareMetric === "minutes" ? "分钟" : "条")
                  }
                  onPointClick={(p) => {
                    const gname = primaryShares.filter((r) => r.value > 0)[p.dataIndex]?.name;
                    if (gname) filterByGroupName(gname);
                  }}
                  actions={
                    <Select
                      aria-label="份额指标"
                      value={shareMetric}
                      onChange={(e) => setShareMetric(e.target.value as "views" | "minutes")}
                    >
                      <option value="views">按记录数</option>
                      <option value="minutes">按估算时长</option>
                    </Select>
                  }
                  table={{
                    columns: [
                      { label: "主分组" },
                      { label: "记录数", align: "right" },
                      { label: "估算分钟", align: "right" },
                    ],
                    rows: primaryShares.map((g) => [g.name, g.views, g.minutes]),
                  }}
                  height={250}
                />

                {sData.followed_split && (
                  <ChartCard
                    title="关注内 vs 未关注推荐流趋势"
                    metric={`已关注 UP ${sData.followed_split.followed_views} 条（${Math.round(
                      sData.followed_split.followed_share * 100
                    )}%） vs 未关注 UP ${sData.followed_split.unfollowed_views} 条`}
                    hint="点击柱形筛选已关注 / 未关注来源当天明细"
                    optionFactory={(theme) => followedSplitStackOption(theme, sData.followed_split!.daily)}
                    onPointClick={(p) => {
                      const day = sData.followed_split!.daily[p.dataIndex]?.date;
                      const src = p.seriesIndex === 0 ? "yes" : "no";
                      if (day) setFilter({ start: day, end: nextDay(day), followed: src, days: undefined }, false);
                    }}
                    table={{
                      columns: [
                        { label: "日期" },
                        { label: "已关注 UP", align: "right" },
                        { label: "未关注 UP", align: "right" },
                      ],
                      rows: sData.followed_split.daily.map((d) => [
                        d.date,
                        d.followed_views,
                        d.unfollowed_views,
                      ]),
                    }}
                    height={250}
                  />
                )}
              </div>
            )}

            {/* 2. Rhythm & Heatmap Charts */}
            {showRhythm && (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                <ChartCard
                  title="星期 × 小时观看热力图"
                  metric="Asia/Shanghai 墙钟时间；横轴 00–23 时，纵轴周一–周日"
                  hint="点击格子按对应小时筛选明细"
                  optionFactory={(theme) =>
                    heatmapOption(theme, sData.heatmap?.days ?? [], WEEKDAY_LABELS, heatMode)
                  }
                  onPointClick={(p) => {
                    const val = p.value as [number, number, number] | undefined;
                    if (val) setFilter({ hour: String(val[0]) }, false);
                  }}
                  actions={
                    <Select
                      aria-label="热力图指标"
                      value={heatMode}
                      onChange={(e) => setHeatMode(e.target.value as "views" | "seconds")}
                    >
                      <option value="views">记录数</option>
                      <option value="seconds">折算时长(秒)</option>
                    </Select>
                  }
                  table={{
                    columns: [
                      { label: "星期\\小时" },
                      ...Array.from({ length: 24 }, (_, h) => ({ label: String(h), align: "right" as const })),
                    ],
                    rows: WEEKDAY_LABELS.map((wLabel, wIdx) => {
                      const rowSums = new Array(24).fill(0);
                      for (const d of sData.heatmap?.days ?? []) {
                        if (d.weekday === wIdx) {
                          d.hours.forEach((cell, h) => {
                            rowSums[h] += (heatMode === "seconds" ? cell.seconds : cell.views) ?? 0;
                          });
                        }
                      }
                      return [wLabel, ...rowSums];
                    }),
                  }}
                  height={280}
                />

                <ChartCard
                  title="全天六大时段作息画像"
                  metric="清晨 / 上午 / 午间 / 下午 / 晚间黄金档 / 深夜修仙（叠加与上一同长周期对比）"
                  optionFactory={(theme) =>
                    daypartRadarOption(theme, sData.dayparts ?? [], prev?.dayparts)
                  }
                  table={{
                    columns: [
                      { label: "时段" },
                      { label: "记录数", align: "right" },
                      { label: "占比", align: "right" },
                      { label: "估算分钟", align: "right" },
                    ],
                    rows: (sData.dayparts ?? []).map((dp) => [
                      dp.label,
                      dp.views,
                      `${(dp.share * 100).toFixed(1)}%`,
                      Math.round(dp.seconds / 60),
                    ]),
                  }}
                  height={280}
                />

                <ChartCard
                  title="24 小时观看分布"
                  metric="全天各整点观看记录分布（上海时间）"
                  hint="点击柱形筛选该整点记录"
                  optionFactory={(theme) => hourlyBarOption(theme, sData.hourly ?? [])}
                  onPointClick={(p) => setFilter({ hour: String(p.dataIndex) }, false)}
                  table={{
                    columns: [{ label: "小时" }, { label: "记录数", align: "right" }],
                    rows: (sData.hourly ?? []).map((v, h) => [String(h).padStart(2, "0"), v]),
                  }}
                  height={230}
                />

                <ChartCard
                  title="星期活跃分布"
                  metric={
                    ins
                      ? `工作日日均 ${ins.weekday_daily_avg} 条 vs 周末日均 ${ins.weekend_daily_avg} 条`
                      : "周一至周日累计观看分布"
                  }
                  optionFactory={(theme) => weekdayBarOption(theme, sData.weekday ?? [])}
                  table={{
                    columns: [{ label: "星期" }, { label: "记录数", align: "right" }],
                    rows: (sData.weekday ?? []).map((w) => [w.label, w.value]),
                  }}
                  height={230}
                />
              </div>
            )}

            {/* 3. Completion & Content Preference Charts */}
            {showContent && (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                <ChartCard
                  title="视频时长档位 × 平均完播率"
                  metric="双轴联动：左轴为各时长档位观看条数，右轴为对应档位平均完播率(%)"
                  optionFactory={(theme) =>
                    durationCompletionComboOption(theme, sData.duration_completion ?? [])
                  }
                  coverage={
                    sData.duration_buckets?.unknown
                      ? `${sData.duration_buckets.unknown} 条记录缺少视频时长元数据，未计入分桶`
                      : undefined
                  }
                  table={{
                    columns: [
                      { label: "视频时长" },
                      { label: "记录数", align: "right" },
                      { label: "平均完播率", align: "right" },
                      { label: "投入分钟", align: "right" },
                    ],
                    rows: (sData.duration_completion ?? []).map((r) => [
                      r.label,
                      r.views,
                      r.avg_completion_pct != null ? `${r.avg_completion_pct}%` : "—",
                      Math.round(r.seconds / 60),
                    ]),
                  }}
                  height={250}
                />

                <ChartCard
                  title="观看完成率分布"
                  metric="单条观看进度占视频总时长比例分桶"
                  optionFactory={(theme) =>
                    hBarOption(
                      theme,
                      (sData.completion_buckets?.buckets ?? []).map((b) => ({
                        name: b.label,
                        value: b.value,
                      })),
                      "条",
                      2,
                    )
                  }
                  onPointClick={(p) => {
                    const label = sData.completion_buckets?.buckets[p.dataIndex]?.label;
                    if (label === "看完") setFilter({ completion: "finished" }, false);
                    else if (label) setFilter({ completion: "partial" }, false);
                  }}
                  coverage={
                    sData.completion_buckets?.unknown
                      ? `${sData.completion_buckets.unknown} 条记录缺少进度或时长，未计入`
                      : undefined
                  }
                  table={{
                    columns: [{ label: "完成度区间" }, { label: "记录数", align: "right" }],
                    rows: (sData.completion_buckets?.buckets ?? []).map((b) => [b.label, b.value]),
                  }}
                  height={250}
                />

                <ChartCard
                  title="追新 vs 考古：稿件发布账龄分布"
                  metric={
                    sData.video_age_buckets?.fresh_7d_ratio != null
                      ? `观看时距稿件发布的时间差 · 7日内新片追更率 ${Math.round(
                          sData.video_age_buckets.fresh_7d_ratio * 100
                        )}%`
                      : "观看时距稿件发布的时间差（仅统计已缓存发布时间的视频）"
                  }
                  coverage={
                    sData.video_age_buckets
                      ? `已匹配发布时间 ${sData.video_age_buckets.matched}/${sData.video_age_buckets.total} 条`
                      : undefined
                  }
                  optionFactory={(theme) =>
                    hBarOption(
                      theme,
                      (sData.video_age_buckets?.buckets ?? []).map((b) => ({
                        name: b.label,
                        value: b.value,
                      })),
                      "条",
                      3,
                    )
                  }
                  table={{
                    columns: [{ label: "发布账龄" }, { label: "记录数", align: "right" }],
                    rows: (sData.video_age_buckets?.buckets ?? []).map((b) => [b.label, b.value]),
                  }}
                  height={250}
                />

                <ChartCard
                  title={tagOrZone === "tags" ? "内容标签观看热度 TOP" : "B 站视频分区 TOP"}
                  metric={
                    tagOrZone === "tags"
                      ? "按所看 UP 主绑定的 AI / 手动内容标签加权聚合"
                      : "按已缓存视频的 B 站原生子分区（tname）聚合"
                  }
                  optionFactory={(theme) =>
                    tagOrZone === "tags"
                      ? hBarOption(
                          theme,
                          (sData.top_tags ?? []).map((t) => ({
                            name: t.name,
                            value: t.views,
                            extra: `${t.ups} 位 UP · 约 ${Math.round(t.seconds / 60)} 分钟`,
                          })),
                          "条",
                          5,
                        )
                      : hBarOption(
                          theme,
                          (sData.tname_top ?? []).map((t) => ({ name: t.name, value: t.views })),
                          "条",
                          6,
                        )
                  }
                  actions={
                    <Select
                      aria-label="标签或分区维度"
                      value={tagOrZone}
                      onChange={(e) => setTagOrZone(e.target.value as "tags" | "zones")}
                    >
                      <option value="tags">AI 内容标签</option>
                      <option value="zones">B 站视频分区</option>
                    </Select>
                  }
                  table={
                    tagOrZone === "tags"
                      ? {
                          columns: [
                            { label: "标签" },
                            { label: "记录数", align: "right" },
                            { label: "涉及 UP", align: "right" },
                          ],
                          rows: (sData.top_tags ?? []).map((t) => [t.name, t.views, t.ups]),
                        }
                      : {
                          columns: [{ label: "分区" }, { label: "记录数", align: "right" }],
                          rows: (sData.tname_top ?? []).map((t) => [t.name, t.views]),
                        }
                  }
                  height={250}
                />
              </div>
            )}

            {/* 4. UP Quadrant & Discovery */}
            {showDiscover && (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                <ChartCard
                  title="UP 观看深度散点象限图"
                  metric="横轴=观看条数，纵轴=估算总时长(分钟)，气泡大小=平均完播率(%)，区分已关注与野生 UP"
                  hint="点击气泡筛选该 UP 主的观看记录"
                  optionFactory={(theme) => upDepthScatterOption(theme, sData.up_scatter ?? [])}
                  onPointClick={(p) => {
                    const val = p.value as [number, number, number, number, string] | undefined;
                    if (val?.[3]) setFilter({ up_mid: String(val[3]) }, false);
                  }}
                  table={{
                    columns: [
                      { label: "UP" },
                      { label: "分组" },
                      { label: "条数", align: "right" },
                      { label: "分钟", align: "right" },
                      { label: "完播率", align: "right" },
                    ],
                    rows: (sData.up_scatter ?? []).map((r) => [
                      r.uname,
                      r.group_name,
                      r.views,
                      r.minutes,
                      r.avg_completion_pct != null ? `${r.avg_completion_pct}%` : "—",
                    ]),
                  }}
                  height={280}
                />

                <div className="flex flex-col gap-4">
                  <Card className="flex-1">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <div>
                        <h3 className="text-sm font-semibold">未关注高频 UP 发现榜（推荐流宝藏）</h3>
                        <p className="text-xs text-slate-400">区间内多次观看但尚未加入关注列表的 UP 主</p>
                      </div>
                      <Badge tone="info">{(sData.unfollowed_top_ups ?? []).length} 位</Badge>
                    </div>
                    {(sData.unfollowed_top_ups ?? []).length === 0 ? (
                      <p className="text-xs text-slate-500 py-4">当前区间暂无未关注 UP 观看记录。</p>
                    ) : (
                      <div className="divide-y divide-slate-800/60 text-xs">
                        {(sData.unfollowed_top_ups ?? []).slice(0, 6).map((u) => (
                          <div key={u.mid} className="py-1.5 flex items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => setFilter({ up_mid: String(u.mid) }, false)}
                              className="font-medium text-slate-200 hover:text-indigo-300 truncate text-left"
                            >
                              {u.uname ?? `UID ${u.mid}`}
                            </button>
                            <div className="flex items-center gap-2 shrink-0 tabular-nums text-slate-400">
                              <span>{u.views} 条</span>
                              <span>· {humanDuration(u.seconds)}</span>
                              <a
                                href={`https://space.bilibili.com/${u.mid}`}
                                target="_blank"
                                rel="noreferrer"
                                className="text-indigo-300 hover:underline"
                              >
                                主页 ↗
                              </a>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </Card>

                  <Card className="flex-1">
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <div>
                        <h3 className="text-sm font-semibold">高频重温 / 深度投入单集 TOP</h3>
                        <p className="text-xs text-slate-400">按区间内观看次数与投入时长排序的单支稿件</p>
                      </div>
                    </div>
                    {(sData.rewatched_videos ?? []).length === 0 ? (
                      <p className="text-xs text-slate-500 py-4">暂无记录。</p>
                    ) : (
                      <div className="divide-y divide-slate-800/60 text-xs">
                        {(sData.rewatched_videos ?? []).slice(0, 5).map((v) => (
                          <div key={v.bvid} className="py-1.5 flex items-center justify-between gap-2">
                            <a
                              href={`https://www.bilibili.com/video/${v.bvid}`}
                              target="_blank"
                              rel="noreferrer"
                              className="text-slate-200 hover:text-indigo-300 truncate flex-1"
                              title={v.title}
                            >
                              {v.views > 1 && (
                                <span className="mr-1.5 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 text-[10px]">
                                  {v.views}刷
                                </span>
                              )}
                              {v.title}
                            </a>
                            <span className="text-slate-400 shrink-0 tabular-nums">
                              {v.up_uname ? `${v.up_uname} · ` : ""}
                              {humanDuration(v.seconds)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </Card>
                </div>
              </div>
            )}
          </>
        )
      )}

      {/* Active quick-filter chips */}
      {(filters.up_mid != null ||
        filters.hour != null ||
        filters.group_id != null ||
        filters.followed != null ||
        filters.completion != null) && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 px-1">
          {filters.group_id != null && (
            <span className="inline-flex items-center gap-1">
              <Badge tone="info">
                分组：{(groups.data ?? []).find((g) => g.id === filters.group_id)?.name ?? filters.group_id}
              </Badge>
              <button type="button" className="underline" onClick={() => setFilter({ group_id: undefined })}>
                移除
              </button>
            </span>
          )}
          {filters.up_mid != null && (
            <span className="inline-flex items-center gap-1">
              <Badge tone="info">筛选：UP mid={filters.up_mid}</Badge>
              <button type="button" className="underline" onClick={() => setFilter({ up_mid: undefined })}>
                移除
              </button>
            </span>
          )}
          {filters.hour != null && (
            <span className="inline-flex items-center gap-1">
              <Badge tone="info">筛选：{String(filters.hour).padStart(2, "0")}:00 时段</Badge>
              <button type="button" className="underline" onClick={() => setFilter({ hour: undefined })}>
                移除
              </button>
            </span>
          )}
          {filters.followed != null && (
            <span className="inline-flex items-center gap-1">
              <Badge tone="info">来源：{filters.followed === "yes" ? "已关注 UP" : "未关注 UP"}</Badge>
              <button type="button" className="underline" onClick={() => setFilter({ followed: undefined })}>
                移除
              </button>
            </span>
          )}
          {filters.completion != null && (
            <span className="inline-flex items-center gap-1">
              <Badge tone="info">进度：{filters.completion === "finished" ? "已看完" : "未看完"}</Badge>
              <button type="button" className="underline" onClick={() => setFilter({ completion: undefined })}>
                移除
              </button>
            </span>
          )}
        </div>
      )}

      {list.isLoading ? (
        <Spinner />
      ) : list.isError ? (
        <ErrorState message={errText(list.error, "加载失败")} />
      ) : list.data && list.data.items.length === 0 ? (
        <EmptyState title="当前筛选范围内没有观看记录" hint="已同步范围内未发现，不代表从未观看。" />
      ) : list.data ? (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-slate-400 border-b border-slate-700/60">
                  <th scope="col" className="py-2 px-2">标题</th>
                  <th scope="col" className="py-2 px-2">UP</th>
                  <th scope="col" className="py-2 px-2">观看时间（上海）</th>
                  <th scope="col" className="py-2 px-2">进度</th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((item: HistoryItem, i) => {
                  const pct = progressPercent(item.progress, item.duration_seconds);
                  return (
                    <tr
                      key={`${item.bvid}-${item.view_at}-${i}`}
                      className="group border-b border-slate-800/60 transition-colors duration-150 hover:bg-white/[0.03]"
                    >
                      <td className="py-2 px-2 max-w-[400px]">
                        <div className="flex items-center gap-1.5">
                          <a
                            href={`https://www.bilibili.com/video/${item.bvid}`}
                            target="_blank"
                            rel="noreferrer"
                            className="transition-colors duration-150 line-clamp-1 group-hover:text-indigo-300"
                          >
                            {item.title || item.bvid}
                          </a>
                          {item.tname && (
                            <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">
                              {item.tname}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2 px-2 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          {item.up_mid ? (
                            <button
                              type="button"
                              onClick={() => setFilter({ up_mid: String(item.up_mid) }, false)}
                              className="hover:text-indigo-300 transition-colors"
                              title={`按 UP ${item.up_uname ?? item.up_mid} 筛选`}
                            >
                              {item.up_uname ?? `UID ${item.up_mid}`}
                            </button>
                          ) : (
                            item.up_uname ?? "—"
                          )}
                          {item.group_name ? (
                            <span
                              className="text-[10px] px-1.5 py-0.5 rounded-full border border-slate-700/80 text-slate-300"
                              style={
                                item.group_color
                                  ? { borderColor: `${item.group_color}66`, color: item.group_color }
                                  : undefined
                              }
                            >
                              {item.group_name}
                            </span>
                          ) : item.is_followed === false && item.up_mid ? (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800/80 text-slate-500">
                              未关注
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className="py-2 px-2 whitespace-nowrap tabular-nums">
                        <span className="relative inline-block">
                          <span className="transition-opacity duration-200 group-hover:opacity-0">
                            {formatDateTimeShanghai(item.view_at_shanghai ?? item.view_at)}
                          </span>
                          <span
                            aria-hidden="true"
                            className="absolute inset-0 whitespace-nowrap text-indigo-300 opacity-0 transition-opacity duration-200 group-hover:opacity-100"
                          >
                            {relativeTime(item.view_at)}
                          </span>
                        </span>
                      </td>
                      <td className="py-2 px-2 whitespace-nowrap tabular-nums">
                        <div className="flex items-center gap-2">
                          <span>
                            {formatProgress(item.progress)}
                            {item.duration_seconds ? (
                              <span className="text-slate-500 text-xs">
                                {" "}
                                / {Math.round(item.duration_seconds / 60)} 分
                              </span>
                            ) : null}
                          </span>
                          {pct !== null && (
                            <span
                              aria-hidden="true"
                              className="w-12 h-1.5 rounded-full bg-slate-800 overflow-hidden shrink-0 hidden sm:inline-block"
                              title={`完播度 ${pct}%`}
                            >
                              <span
                                className={`block h-full rounded-full ${
                                  pct >= 95 ? "bg-emerald-400" : "bg-indigo-400"
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between mt-3 text-sm">
            <span className="text-slate-400 tabular-nums">
              共 {list.data.total} 条 · 第 {page} / {Math.max(1, Math.ceil(list.data.total / PAGE_SIZE))} 页
            </span>
            <span className="flex gap-2">
              <button
                type="button"
                className="px-3 py-1 rounded-md border border-slate-700 text-slate-300 transition-colors duration-150 hover:bg-white/5 disabled:opacity-40"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                上一页
              </button>
              <button
                type="button"
                className="px-3 py-1 rounded-md border border-slate-700 text-slate-300 transition-colors duration-150 hover:bg-white/5 disabled:opacity-40"
                disabled={page >= Math.ceil(list.data.total / PAGE_SIZE)}
                onClick={() => setPage((p) => p + 1)}
              >
                下一页
              </button>
            </span>
          </div>
        </Card>
      ) : null}
    </div>
  );
}

function StatCard({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <Card className="surface-interactive">
      <div className="text-xl font-bold tabular-nums">{value}</div>
      <div className="text-xs text-slate-400 mt-1">{label}</div>
      {hint && <div className="text-[11px] text-slate-500 mt-0.5">{hint}</div>}
    </Card>
  );
}

function InsightMiniCard({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub?: string;
}) {
  return (
    <div className="rounded-[var(--lumi-radius-sm)] border border-slate-800/80 bg-slate-900/35 px-3.5 py-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs text-slate-400">{label}</span>
        <span className="text-sm font-semibold text-indigo-300 tabular-nums">{value}</span>
      </div>
      {sub && <p className="text-[11px] text-slate-500 mt-1 truncate">{sub}</p>}
    </div>
  );
}
