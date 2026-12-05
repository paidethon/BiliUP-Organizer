import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Badge, Button, Card, EmptyState, ErrorState, Modal, Select, Spinner } from "../components/ui";
import { ChartCard } from "../components/charts/ChartCard";
import {
  compareBarOption,
  cumulativeLineOption,
  dailyBarOption,
  daypartRadarOption,
  deltaBarOption,
  donutShareOption,
  durationCompletionComboOption,
  exploreReturnOption,
  followedSplitStackOption,
  groupCoverageOption,
  hBarOption,
  heatmapOption,
  hourlyBarOption,
  multiWeekGroupAreaOption,
  multiWeekTrendComboOption,
  upDepthScatterOption,
  videoCoverageOption,
  weekdayBarOption,
} from "../components/charts/options";
import {
  api,
  weeklyApi,
  type Group,
  type MultiWeekTrends,
  type RangeStats,
  type WeeklyReportDetail,
  type WeekInfo,
} from "../api";
import {
  WEEKDAY_LABELS,
  addDays,
  formatDateShanghai,
  humanDuration,
  mondayOf,
  relativeTime,
  toISODate,
} from "../lib/time";

type Tab = "overview" | "habit" | "ups" | "advanced";

const TABS: Array<{ key: Tab; label: string }> = [
  { key: "overview", label: "概览" },
  { key: "habit", label: "习惯" },
  { key: "ups", label: "UP 与分组" },
  { key: "advanced", label: "进阶" },
];

export default function WeeklyReport() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>((params.get("tab") as Tab) || "overview");
  const [topUpLimit, setTopUpLimit] = useState(10);
  const [topUpMetric, setTopUpMetric] = useState<"views" | "minutes">("views");
  const [shareMetric, setShareMetric] = useState<"views" | "minutes">("views");
  const [heatMode, setHeatMode] = useState<"views" | "seconds">("views");
  const [dailyMode, setDailyMode] = useState<"daily" | "cumulative">("daily");
  const [trendWeeks, setTrendWeeks] = useState(8);
  const [trendNormalized, setTrendNormalized] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);

  const dateParam = params.get("date") || undefined;
  const revParam = params.get("rev") || undefined;
  const revId = revParam ? Number(revParam) : undefined;

  const setUrl = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: false });
  };

  const week = useQuery({
    queryKey: ["weekly-report", "week", dateParam],
    queryFn: () => weeklyApi.week(dateParam),
  });

  const weekStart = week.data?.week_start;
  const weekEnd = week.data?.week_end_exclusive;

  const stats = useQuery({
    queryKey: ["weekly-report", "stats", weekStart, weekEnd],
    queryFn: () => weeklyApi.stats(weekStart!, weekEnd!),
    enabled: Boolean(weekStart && weekEnd) && !revId,
    placeholderData: (prev) => prev,
  });

  const archive = useQuery({
    queryKey: ["weekly-report", "archive", revId],
    queryFn: () => weeklyApi.get(revId!),
    enabled: Boolean(revId),
  });

  const archives = useQuery({
    queryKey: ["weekly-report", "archives"],
    queryFn: () => weeklyApi.archives(),
  });

  const trendsQuery = useQuery({
    queryKey: ["weekly-report", "trends", weekStart, trendWeeks],
    queryFn: () => weeklyApi.trends(weekStart, trendWeeks),
    enabled: Boolean(weekStart),
    placeholderData: (prev) => prev,
  });

  const groupsQuery = useQuery({
    queryKey: ["groups"],
    queryFn: () => api<Group[]>("/groups"),
  });

  const shownStats: Partial<RangeStats> | undefined = revId ? archive.data?.stats : stats.data;
  const shownReport: WeeklyReportDetail | undefined = revId ? archive.data : undefined;

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ["weekly-report"] });
  };

  const generate = useMutation({
    mutationFn: (save: boolean) => weeklyApi.generate(weekStart!, save),
    onSuccess: (res) => {
      invalidateAll();
      if (res.saved) {
        setMessage(`已保存周报 r${res.report.revision}`);
        setUrl({ rev: String(res.report.id) });
      } else {
        setMessage("预览已生成（未保存）");
        if (res.report.html) setPreviewHtml(res.report.html);
      }
    },
    onError: (e) => setMessage(`生成失败：${e.message}`),
  });

  const regenerate = useMutation({
    mutationFn: (id: number) => weeklyApi.regenerate(id),
    onSuccess: (res) => {
      invalidateAll();
      setMessage(`已创建新修订 r${res.report.revision}，原修订仍可查看`);
      setUrl({ rev: String(res.report.id) });
    },
    onError: (e) => setMessage(`重新生成失败：${e.message}`),
  });

  const send = useMutation({
    mutationFn: (id: number) => weeklyApi.send(id),
    onSuccess: (res) => {
      invalidateAll();
      setMessage(res.message);
    },
    onError: (e) => setMessage(`发送失败：${e.message}`),
  });

  const ai = useMutation({
    mutationFn: (id: number) => weeklyApi.ai(id),
    onSuccess: (res) => {
      invalidateAll();
      setMessage(res.ok ? "AI 解读已生成（不改写统计数字）" : res.message || "AI 未生成");
    },
    onError: (e) => setMessage(`AI 失败：${e.message}`),
  });

  const jumpWeek = (deltaWeeks: number) => {
    const base = weekStart ? new Date(`${weekStart}T00:00:00`) : mondayOf(new Date());
    setUrl({ date: toISODate(addDays(base, deltaWeeks * 7)), rev: undefined });
  };

  const goHistory = (patch: Record<string, string>) => {
    navigate(`/history?${new URLSearchParams(patch).toString()}`);
  };

  const goHistoryByGroupName = (name: string) => {
    if (!weekStart || !weekEnd || !name) return;
    const matched = (groupsQuery.data ?? []).find((g) => g.name === name);
    if (matched) {
      goHistory({ start: weekStart, end: weekEnd, group_id: String(matched.id) });
    } else if (name.includes("未关注")) {
      goHistory({ start: weekStart, end: weekEnd, followed: "no" });
    } else {
      goHistory({ start: weekStart, end: weekEnd, q: name });
    }
  };

  if (week.isLoading) return <Spinner />;
  if (week.isError) return <ErrorState message={(week.error as Error).message} />;

  const info: WeekInfo | undefined = week.data;
  const loadingStats = stats.isLoading || (revId !== undefined && archive.isLoading);

  return (
    <div className="flex flex-col gap-4">
      {/* -------- header: week navigation -------- */}
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-lg font-bold">周报</h1>
            {info && (
              <p className="text-sm text-slate-400 mt-0.5">
                {info.week_start} ~ {info.week_end_inclusive_label}（周一起始，{info.timezone}）
                {!info.is_complete && (
                  <span className="ml-2">
                    <Badge tone="warn">本周尚未结束</Badge>
                  </span>
                )}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button variant="ghost" onClick={() => jumpWeek(-1)} aria-label="上一周">
              ← 上一周
            </Button>
            <Button variant="ghost" onClick={() => jumpWeek(1)} aria-label="下一周">
              下一周 →
            </Button>
            <Button variant="subtle" onClick={() => setUrl({ date: undefined, rev: undefined })}>
              本周
            </Button>
            <Button variant="subtle" onClick={() => jumpWeek(-1)}>
              上周
            </Button>
            <input
              type="date"
              className="bg-slate-900/70 border border-slate-700 rounded-[var(--lumi-radius-sm)] px-2 py-1.5 text-sm"
              value={info?.week_start ?? ""}
              aria-label="选择日期定位所在周"
              onChange={(e) => e.target.value && setUrl({ date: e.target.value, rev: undefined })}
            />
          </div>
        </div>

        {/* -------- actions -------- */}
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="subtle" onClick={() => generate.mutate(false)} disabled={!weekStart || generate.isPending}>
            预览
          </Button>
          <Button onClick={() => generate.mutate(true)} disabled={!weekStart || generate.isPending}>
            生成并保存
          </Button>
          {shownReport && !shownReport.is_legacy && (
            <Button variant="ghost" onClick={() => regenerate.mutate(shownReport.id)} disabled={regenerate.isPending}>
              重新生成（新修订）
            </Button>
          )}
          {shownReport && !shownReport.is_legacy && (
            <Button variant="ghost" onClick={() => send.mutate(shownReport.id)} disabled={send.isPending}>
              发送此修订
            </Button>
          )}
          {shownReport && !shownReport.is_legacy && (
            <Button variant="ghost" onClick={() => ai.mutate(shownReport.id)} disabled={ai.isPending}>
              AI 解读
            </Button>
          )}
          {shownReport && !shownReport.is_legacy && (
            <span className="flex gap-1.5">
              {(["html", "md", "json"] as const).map((fmt) => (
                <a
                  key={fmt}
                  className="px-2 py-1.5 text-sm rounded-[var(--lumi-radius-sm)] border border-slate-700 text-slate-200 hover:bg-white/5"
                  href={weeklyApi.exportUrl(shownReport.id, fmt)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {fmt.toUpperCase()}
                </a>
              ))}
            </span>
          )}
          {archives.data && archives.data.weeks.length > 0 && (
            <Select
              aria-label="查看历史归档"
              value={
                revId && shownReport?.period_start ? `${shownReport.period_start}|${revId}` : ""
              }
              onChange={(e) => {
                const value = e.target.value;
                if (value) {
                  const [period, archiveId] = value.split("|");
                  setUrl({ date: period, rev: archiveId });
                } else {
                  setUrl({ rev: undefined });
                }
              }}
            >
              <option value="">实时数据（当前选择周）</option>
              {archives.data.weeks.map((w) => (
                <option key={`${w.period_start}-${w.id}`} value={`${w.period_start}|${w.id}`}>
                  {w.period_start} ~ {w.period_end_exclusive}（r{w.latest_revision ?? w.revision}）
                </option>
              ))}
            </Select>
          )}
        </div>

        {revId && shownReport && (
          <p className="text-xs text-slate-400">
            正在查看存档修订 r{shownReport.revision}（生成于{" "}
            {formatDateShanghai(shownReport.generated_at_shanghai ?? shownReport.generated_at)}，数据截至{" "}
            {formatDateShanghai(shownReport.data_cutoff)}）——数字为快照冻结值。
            {shownReport.is_legacy && " · 旧版周报（滚动 7 天），无法精确对应自然周。"}
          </p>
        )}
        {message && (
          <p className="text-xs text-indigo-300" role="status" aria-live="polite">
            {message}
          </p>
        )}
      </Card>

      {/* -------- stat cards -------- */}
      <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
        <StatCard
          label="观看记录数"
          value={String(shownStats?.views ?? 0)}
          hint="已保存、去重后的记录"
          onClick={() => weekStart && weekEnd && goHistory({ start: weekStart, end: weekEnd })}
        />
        <StatCard
          label="估算观看时长"
          value={humanDuration(shownStats?.watch_seconds_est ?? 0)}
          hint={
            shownStats?.avg_watch_seconds != null
              ? `单次均值 ${humanDuration(shownStats.avg_watch_seconds)}`
              : "按记录进度估算"
          }
          onClick={() => weekStart && weekEnd && goHistory({ start: weekStart, end: weekEnd })}
        />
        <StatCard label="去重视频" value={String(shownStats?.distinct_videos ?? 0)} hint="按 bvid 去重" />
        <StatCard label="去重 UP" value={String(shownStats?.distinct_ups ?? 0)} hint="按 mid 去重" />
        <StatCard
          label="平均完播率"
          value={shownStats?.avg_completion_pct != null ? `${shownStats.avg_completion_pct}%` : "—"}
          hint={`已看完 ${shownStats?.finished_count ?? 0} 条`}
        />
        <StatCard
          label="样本构成"
          value={`${shownStats?.samples?.valid ?? 0} / ${shownStats?.samples?.bound ?? 0} / ${shownStats?.samples?.unknown ?? 0}`}
          hint="有效 / 下界 / 未知"
        />
      </div>

      {/* -------- automated data insights strip -------- */}
      {shownStats && (shownStats.views ?? 0) > 0 && <WeeklyInsightsBanner stats={shownStats} />}

      {/* -------- coverage strip -------- */}
      {shownStats?.coverage && (
        <p className="text-xs text-slate-500 px-1">
          {shownStats.coverage.note}
          {shownStats.coverage.history_truncated && " · 上次同步因页数上限未完整覆盖，统计不含未拉取部分"}
          {shownStats.coverage.last_history_sync_at && ` · 上次历史同步 ${relativeTime(shownStats.coverage.last_history_sync_at)}`}
          · 口径版本 {shownStats.metrics_version}
        </p>
      )}
      {shownReport?.ai_text && (
        <Card>
          <h3 className="text-sm font-semibold mb-1">AI 解读（可选，不参与统计）</h3>
          <p className="text-sm text-slate-300 whitespace-pre-wrap">{shownReport.ai_text}</p>
        </Card>
      )}

      {/* -------- tabs -------- */}
      <div className="flex gap-1 border-b border-slate-700/60" role="tablist" aria-label="周报图表分组">
        {TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            className={`px-3 py-1.5 text-sm transition-colors border-b-2 ${
              tab === t.key
                ? "border-indigo-400 text-indigo-300 font-semibold"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
            onClick={() => {
              setTab(t.key);
              setUrl({ tab: t.key });
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loadingStats ? (
        <Spinner />
      ) : !shownStats ? (
        <EmptyState title="该周暂无数据" hint="选择其他周，或先在仪表盘运行观看历史同步。" />
      ) : (
        <>
          {tab === "overview" && (
            <OverviewTab
              stats={shownStats}
              dailyMode={dailyMode}
              setDailyMode={setDailyMode}
              shareMetric={shareMetric}
              setShareMetric={setShareMetric}
              onDayClick={(date) => {
                const [y, m, d] = date.split("-").map(Number);
                const startObj = new Date(y, m - 1, d);
                goHistory({ start: date, end: toISODate(addDays(startObj, 1)) });
              }}
              onGroupClick={goHistoryByGroupName}
            />
          )}
          {tab === "habit" && (
            <HabitTab
              stats={shownStats}
              heatMode={heatMode}
              setHeatMode={setHeatMode}
              onCellClick={(weekday, hour) => {
                const [y, m, d] = (weekStart ?? toISODate(mondayOf(new Date()))).split("-").map(Number);
                const monday = new Date(y, m - 1, d);
                const patch: Record<string, string> = {};
                if (weekday !== null) {
                  patch.start = toISODate(addDays(monday, weekday));
                  patch.end = toISODate(addDays(monday, weekday + 1));
                } else if (weekStart && weekEnd) {
                  patch.start = weekStart;
                  patch.end = weekEnd;
                }
                if (hour !== null) {
                  patch.hour = String(hour);
                }
                goHistory(patch);
              }}
            />
          )}
          {tab === "ups" && (
            <UpsTab
              stats={shownStats}
              topUpLimit={topUpLimit}
              setTopUpLimit={setTopUpLimit}
              topUpMetric={topUpMetric}
              setTopUpMetric={setTopUpMetric}
              onUpClick={(mid) =>
                weekStart && weekEnd && goHistory({ start: weekStart, end: weekEnd, up_mid: String(mid) })
              }
              onGroupClick={goHistoryByGroupName}
              onUncoveredClick={(mids) => {
                setMessage(
                  `未覆盖 UP（前 10 个 mid）：${mids.slice(0, 10).join("、")} —— 可在关注列表中搜索查看`,
                );
              }}
            />
          )}
          {tab === "advanced" && (
            <AdvancedTab
              stats={shownStats}
              trends={trendsQuery.data}
              trendWeeks={trendWeeks}
              setTrendWeeks={setTrendWeeks}
              trendNormalized={trendNormalized}
              setTrendNormalized={setTrendNormalized}
              onJumpToWeek={(wkStart) => setUrl({ date: wkStart, rev: undefined })}
              onVideoClick={(bvid) => window.open(`https://www.bilibili.com/video/${bvid}`, "_blank", "noopener")}
            />
          )}
        </>
      )}

      <Modal
        open={Boolean(previewHtml)}
        onClose={() => setPreviewHtml(null)}
        title="周报邮件 / 静态版预览"
        wide
      >
        {previewHtml && (
          <iframe
            title="周报 HTML 预览"
            srcDoc={previewHtml}
            sandbox=""
            className="w-full h-[72vh] rounded-xl border border-slate-700 bg-white"
          />
        )}
      </Modal>
    </div>
  );
}

function WeeklyInsightsBanner({ stats }: { stats: Partial<RangeStats> }) {
  const ins = stats.insights;
  const topPrimary = stats.by_group_primary?.[0];
  const totalViews = stats.views ?? 0;
  const topPrimaryShare =
    topPrimary && totalViews > 0 ? Math.round((topPrimary.views / totalViews) * 100) : null;
  const freshRatio = stats.video_age_buckets?.fresh_7d_ratio;

  const bullets: string[] = [];
  if (ins) {
    let rhythm = `活跃打卡 ${ins.active_days}/${ins.covered_days} 天（最长连续 ${ins.longest_streak} 天）`;
    if (ins.peak_day) {
      rhythm += `，单日最高 ${ins.peak_day.date.slice(5)}（${ins.peak_day.views} 条 / ${humanDuration(
        ins.peak_day.seconds
      )}）`;
    }
    bullets.push(rhythm);

    let timeText = `工作日日均 ${ins.weekday_daily_avg} 条 vs 周末日均 ${ins.weekend_daily_avg} 条`;
    if (ins.peak_hour) {
      timeText += `，最活跃整点为 ${ins.peak_hour.label}（${ins.peak_hour.views} 条），深夜(23-06时)占 ${Math.round(
        ins.late_night_ratio * 100
      )}%`;
    }
    if (ins.binge_sessions > 0) {
      timeText += `，出现 ${ins.binge_sessions} 次连刷会话（单次最高连看 ${ins.max_session_videos} 条）`;
    }
    bullets.push(timeText);
  }
  if (topPrimary && topPrimaryShare !== null) {
    let pref = `首要兴趣集中在「${topPrimary.name}」（占 ${topPrimaryShare}%）`;
    if (stats.followed_split) {
      pref += `，关注内 UP 贡献 ${Math.round(stats.followed_split.followed_share * 100)}% 观看量`;
    }
    if (freshRatio != null) {
      pref += `，7 日内新发稿件追更率 ${Math.round(freshRatio * 100)}%`;
    }
    bullets.push(pref);
  }

  if (bullets.length === 0) return null;

  return (
    <div className="rounded-[var(--lumi-radius)] border border-indigo-500/25 bg-indigo-500/[0.06] px-4 py-3 space-y-1.5">
      <div className="flex items-center gap-2">
        <Badge tone="info">数据洞察</Badge>
        <span className="text-xs font-medium text-slate-300">基于本周真实统计指标自动提炼</span>
      </div>
      <ul className="text-xs text-slate-300 space-y-1 list-disc list-inside leading-relaxed">
        {bullets.map((b, idx) => (
          <li key={idx}>{b}</li>
        ))}
      </ul>
    </div>
  );
}

function StatCard({
  label,
  value,
  hint,
  onClick,
}: {
  label: string;
  value: string;
  hint?: string;
  onClick?: () => void;
}) {
  return (
    <Card className={onClick ? "cursor-pointer hover:border-indigo-400/60 transition-colors" : ""}>
      <button type="button" onClick={onClick} className="w-full text-left" disabled={!onClick}>
        <div className="text-xl font-bold tabular-nums">{value}</div>
        <div className="text-xs text-slate-400 mt-1">{label}</div>
        {hint && <div className="text-[11px] text-slate-500 mt-0.5">{hint}</div>}
      </button>
    </Card>
  );
}

function OverviewTab({
  stats,
  dailyMode,
  setDailyMode,
  shareMetric,
  setShareMetric,
  onDayClick,
  onGroupClick,
}: {
  stats: Partial<RangeStats>;
  dailyMode: "daily" | "cumulative";
  setDailyMode: (m: "daily" | "cumulative") => void;
  shareMetric: "views" | "minutes";
  setShareMetric: (m: "views" | "minutes") => void;
  onDayClick: (date: string) => void;
  onGroupClick: (name: string) => void;
}) {
  const daily = stats.daily ?? [];
  const previous = stats.previous;
  const primaryShares = (stats.by_group_primary ?? []).map((g) => ({
    name: g.name,
    value: shareMetric === "minutes" ? Math.round((g.seconds ?? 0) / 60) : g.views,
    views: g.views,
    minutes: Math.round((g.seconds ?? 0) / 60),
  }));

  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
      <ChartCard
        title={dailyMode === "daily" ? "每日观看" : "累计观看"}
        metric="观看记录数（已保存、去重），Asia/Shanghai，周一起始"
        hint="点击柱形查看当天明细"
        optionFactory={(theme) =>
          dailyMode === "daily" ? dailyBarOption(theme, daily) : cumulativeLineOption(theme, daily)
        }
        onPointClick={(p) => {
          const day = daily[p.dataIndex]?.date;
          if (day) onDayClick(day);
        }}
        actions={
          <Select
            aria-label="每日/累计模式"
            value={dailyMode}
            onChange={(e) => setDailyMode(e.target.value as "daily" | "cumulative")}
          >
            <option value="daily">每日</option>
            <option value="cumulative">累计</option>
          </Select>
        }
        table={{
          columns: [
            { label: "日期" },
            { label: "记录数", align: "right" },
            { label: "估算分钟", align: "right" },
            { label: "状态" },
          ],
          rows: daily.map((d) => [
            d.date,
            d.views,
            d.seconds != null ? Math.round(d.seconds / 60) : null,
            d.covered ? "已覆盖" : "未到观测时间",
          ]),
        }}
        height={240}
      />

      <ChartCard
        title="本周与上周对比"
        metric="按周一~周日对齐；未观测到的日期不显示（不伪造零值）"
        hint="点击柱形查看对应日期明细"
        optionFactory={(theme) => compareBarOption(theme, daily, previous?.daily ?? [])}
        onPointClick={(p) => {
          const series = p.seriesIndex === 0 ? daily : (previous?.daily ?? []);
          const day = series[p.dataIndex]?.date;
          if (day) onDayClick(day);
        }}
        table={{
          columns: [{ label: "日期" }, { label: "本周", align: "right" }, { label: "上周", align: "right" }],
          rows: daily.map((d, i) => [d.date, d.views, previous?.daily?.[i]?.views ?? null]),
        }}
        height={240}
      />

      {previous && (
        <Card className="xl:col-span-2">
          <h3 className="text-sm font-semibold">两周核心指标对比</h3>
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3 mt-2.5 text-sm">
            <CompareMetric label="观看记录数" current={stats.views ?? 0} prev={previous.views} />
            <CompareMetric
              label="估算观看分钟"
              current={Math.round((stats.watch_seconds_est ?? 0) / 60)}
              prev={previous.watch_seconds_est !== undefined ? Math.round(previous.watch_seconds_est / 60) : undefined}
              unit="分"
            />
            <CompareMetric label="去重视频" current={stats.distinct_videos ?? 0} prev={previous.distinct_videos} />
            <CompareMetric label="去重 UP" current={stats.distinct_ups ?? 0} prev={previous.distinct_ups} />
            <CompareMetric
              label="平均完播率"
              current={stats.avg_completion_pct ?? 0}
              prev={previous.avg_completion_pct ?? undefined}
              unit="%"
            />
            <CompareMetric
              label="关注内占比"
              current={stats.followed_split ? Math.round(stats.followed_split.followed_share * 100) : 0}
              unit="%"
            />
          </div>
        </Card>
      )}

      {primaryShares.length > 0 && (
        <ChartCard
          title="主分组观看份额"
          metric="互斥口径：按 UP 主分组归属统计，未关注推荐流单列，总和 = 100%"
          hint="点击扇区查看该范围内明细"
          optionFactory={(theme) =>
            donutShareOption(theme, primaryShares, shareMetric === "minutes" ? "分钟" : "条")
          }
          onPointClick={(p) => {
            const gname = primaryShares.filter((r) => r.value > 0)[p.dataIndex]?.name;
            if (gname) onGroupClick(gname);
          }}
          actions={
            <Select
              aria-label="主分组份额指标"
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
      )}

      <ChartCard
        title="分组偏好"
        metric="非互斥：同一 UP 可属于多个分组（含长视频/碎片时间），各组独立计数"
        hint="点击分组查看该范围内明细"
        optionFactory={(theme) =>
          hBarOption(
            theme,
            (stats.by_group ?? []).map((g) => ({ name: g.name, value: g.views, extra: `${g.ups ?? "—"} 个 UP` })),
            "条"
          )
        }
        onPointClick={(p) => onGroupClick((stats.by_group ?? [])[p.dataIndex]?.name ?? "")}
        table={{
          columns: [{ label: "分组" }, { label: "记录数", align: "right" }, { label: "UP 数", align: "right" }],
          rows: (stats.by_group ?? []).map((g) => [g.name, g.views, g.ups ?? null]),
        }}
        height={250}
      />

      {stats.followed_split && (
        <ChartCard
          title="关注内 vs 未关注推荐流趋势"
          metric={`已关注 UP ${stats.followed_split.followed_views} 条（${Math.round(
            stats.followed_split.followed_share * 100
          )}%） vs 未关注推荐流 ${stats.followed_split.unfollowed_views} 条`}
          hint="点击柱形查看当天明细"
          optionFactory={(theme) => followedSplitStackOption(theme, stats.followed_split!.daily)}
          onPointClick={(p) => {
            const day = stats.followed_split!.daily[p.dataIndex]?.date;
            if (day) onDayClick(day);
          }}
          table={{
            columns: [
              { label: "日期" },
              { label: "已关注 UP", align: "right" },
              { label: "未关注 UP", align: "right" },
            ],
            rows: stats.followed_split.daily.map((d) => [d.date, d.followed_views, d.unfollowed_views]),
          }}
          height={240}
        />
      )}

      {stats.video_age_buckets && (
        <ChartCard
          title="追新 vs 考古：稿件发布账龄分布"
          metric={
            stats.video_age_buckets.fresh_7d_ratio != null
              ? `观看时距稿件发布时长 · 7日内新片追更率 ${Math.round(stats.video_age_buckets.fresh_7d_ratio * 100)}%`
              : "观看时距稿件发布时长"
          }
          coverage={`已匹配发布时间 ${stats.video_age_buckets.matched}/${stats.video_age_buckets.total} 条`}
          optionFactory={(theme) =>
            hBarOption(
              theme,
              stats.video_age_buckets!.buckets.map((b) => ({ name: b.label, value: b.value })),
              "条",
              3,
            )
          }
          table={{
            columns: [{ label: "账龄区间" }, { label: "记录数", align: "right" }],
            rows: stats.video_age_buckets.buckets.map((b) => [b.label, b.value]),
          }}
          height={240}
        />
      )}

      <ChartCard
        title="观看完成率分布"
        metric="有效进度与对应视频时长折算；未知样本单列，均值只用有效样本"
        optionFactory={(theme) =>
          hBarOption(
            theme,
            (stats.completion_buckets?.buckets ?? []).map((b) => ({ name: b.label, value: b.value })),
            "条",
            2
          )
        }
        coverage={
          stats.completion_buckets?.unknown
            ? `${stats.completion_buckets.unknown} 条记录缺少有效进度或时长，未计入`
            : undefined
        }
        table={{
          columns: [{ label: "完成率" }, { label: "记录数", align: "right" }],
          rows: [
            ...(stats.completion_buckets?.buckets ?? []).map((b) => [b.label, b.value] as [string, number]),
            ["未知", stats.completion_buckets?.unknown ?? 0] as [string, number],
          ],
        }}
      />

      <ChartCard
        title="内容分区 TOP"
        metric="按视频分区聚合的记录数"
        coverage={
          stats.tname_coverage && stats.tname_coverage.total > 0
            ? `已匹配 ${stats.tname_coverage.matched}/${stats.tname_coverage.total} 条；其余缺少视频元数据，未计入（不代表无分区）`
            : "该范围内没有已同步视频的分区元数据"
        }
        optionFactory={(theme) =>
          hBarOption(theme, (stats.tname_top ?? []).map((t) => ({ name: t.name, value: t.views })), "条", 5)
        }
        table={{
          columns: [{ label: "分区" }, { label: "记录数", align: "right" }],
          rows: (stats.tname_top ?? []).map((t) => [t.name, t.views]),
        }}
      />
    </div>
  );
}

function CompareMetric({
  label,
  current,
  prev,
  unit = "",
}: {
  label: string;
  current: number;
  prev?: number;
  unit?: string;
}) {
  let deltaText = prev === undefined ? "当期快照" : "无可比基线";
  let deltaTone = "text-slate-500";
  if (prev !== undefined && prev > 0) {
    const diff = Math.round((current - prev) * 10) / 10;
    const rate = Math.round(((current - prev) / prev) * 100);
    deltaText = `${diff >= 0 ? "+" : ""}${diff}${unit}（${rate >= 0 ? "+" : ""}${rate}%）`;
    deltaTone = diff > 0 ? "text-emerald-400" : diff < 0 ? "text-amber-400" : "text-slate-500";
  } else if (prev === 0 && current > 0) {
    deltaText = "本期新增";
    deltaTone = "text-emerald-400";
  } else if (prev === 0 && current === 0) {
    deltaText = "两期均为 0";
  }
  return (
    <div className="rounded-lg border border-slate-800/70 bg-slate-900/35 px-3 py-2">
      <div className="text-slate-400 text-xs">{label}</div>
      <div className="font-semibold tabular-nums text-base mt-0.5">
        {current}
        {unit}
      </div>
      <div className={`text-[11px] mt-0.5 ${deltaTone}`}>
        {prev !== undefined ? `上周 ${prev}${unit} · ` : ""}
        {deltaText}
      </div>
    </div>
  );
}

function HabitTab({
  stats,
  heatMode,
  setHeatMode,
  onCellClick,
}: {
  stats: Partial<RangeStats>;
  heatMode: "views" | "seconds";
  setHeatMode: (m: "views" | "seconds") => void;
  onCellClick: (weekday: number | null, hour: number | null) => void;
}) {
  const heatmap = stats.heatmap;
  const hourly = stats.hourly ?? [];
  const weekday = stats.weekday ?? [];
  const dayparts = stats.dayparts ?? [];
  const ins = stats.insights;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
      <ChartCard
        title="星期 × 小时观看热力图"
        metric="Asia/Shanghai 墙钟时间；横轴 00–23 时，纵轴周一–周日"
        hint="点击格子查看该时段明细"
        optionFactory={(theme) => heatmapOption(theme, heatmap?.days ?? [], WEEKDAY_LABELS, heatMode)}
        onPointClick={(p) => {
          const value = p.value as [number, number, number] | undefined;
          if (!value) return;
          onCellClick(value[1], value[0]);
        }}
        actions={
          <Select
            aria-label="热力图指标"
            value={heatMode}
            onChange={(e) => setHeatMode(e.target.value as "views" | "seconds")}
          >
            <option value="views">记录数</option>
            <option value="seconds">折算时长</option>
          </Select>
        }
        table={{
          columns: [
            { label: "星期\\小时" },
            ...Array.from({ length: 24 }, (_, h) => ({ label: String(h), align: "right" as const })),
          ],
          rows: (heatmap?.days ?? []).map((d) => [
            WEEKDAY_LABELS[d.weekday],
            ...d.hours.map((c) => (heatMode === "seconds" ? c.seconds : c.views)),
          ]),
        }}
        height={300}
      />

      {dayparts.length > 0 && (
        <ChartCard
          title="全天六大时段作息画像"
          metric="清晨 / 上午 / 午间 / 下午 / 晚间黄金档 / 深夜修仙（叠加与上周作息对比）"
          optionFactory={(theme) =>
            daypartRadarOption(theme, dayparts, stats.previous?.dayparts)
          }
          table={{
            columns: [
              { label: "时段" },
              { label: "本周记录", align: "right" },
              { label: "占比", align: "right" },
              { label: "估算分钟", align: "right" },
            ],
            rows: dayparts.map((dp) => [
              dp.label,
              dp.views,
              `${(dp.share * 100).toFixed(1)}%`,
              Math.round(dp.seconds / 60),
            ]),
          }}
          height={300}
        />
      )}

      <ChartCard
        title="观看时段分布"
        metric="全天 24 小时记录数（上海时间）"
        hint="点击柱形查看该小时明细"
        optionFactory={(theme) => hourlyBarOption(theme, hourly)}
        onPointClick={(p) => onCellClick(null, p.dataIndex)}
        table={{
          columns: [{ label: "小时" }, { label: "记录数", align: "right" }],
          rows: hourly.map((v, h) => [String(h).padStart(2, "0"), v]),
        }}
      />

      <ChartCard
        title="星期分布"
        metric={
          ins
            ? `一周各星期记录数 · 工作日日均 ${ins.weekday_daily_avg} 条 vs 周末日均 ${ins.weekend_daily_avg} 条`
            : "一周内各星期的记录数（热力图的辅助视图）"
        }
        optionFactory={(theme) => weekdayBarOption(theme, weekday)}
        onPointClick={(p) => onCellClick(p.dataIndex, null)}
        table={{
          columns: [{ label: "星期" }, { label: "记录数", align: "right" }],
          rows: weekday.map((w) => [w.label, w.value]),
        }}
      />

      {stats.duration_completion && stats.duration_completion.length > 0 && (
        <ChartCard
          title="视频时长档位 × 平均完播率"
          metric="左轴=各时长档位观看条数，右轴=对应档位平均完播率(%)，观察长短视频耐心曲线"
          optionFactory={(theme) => durationCompletionComboOption(theme, stats.duration_completion!)}
          table={{
            columns: [
              { label: "时长档位" },
              { label: "记录数", align: "right" },
              { label: "平均完播率", align: "right" },
              { label: "投入分钟", align: "right" },
            ],
            rows: stats.duration_completion.map((r) => [
              r.label,
              r.views,
              r.avg_completion_pct != null ? `${r.avg_completion_pct}%` : "—",
              Math.round(r.seconds / 60),
            ]),
          }}
          height={250}
        />
      )}

      <ChartCard
        title="视频时长分布"
        metric="单条记录对应视频的总时长分桶"
        coverage={
          stats.duration_buckets?.unknown
            ? `${stats.duration_buckets.unknown} 条记录缺少视频时长，未计入`
            : undefined
        }
        optionFactory={(theme) =>
          hBarOption(
            theme,
            (stats.duration_buckets?.buckets ?? []).map((b) => ({ name: b.label, value: b.value })),
            "条",
            4
          )
        }
        table={{
          columns: [{ label: "时长" }, { label: "记录数", align: "right" }],
          rows: (stats.duration_buckets?.buckets ?? []).map((b) => [b.label, b.value]),
        }}
        height={250}
      />
    </div>
  );
}

function UpsTab({
  stats,
  topUpLimit,
  setTopUpLimit,
  topUpMetric,
  setTopUpMetric,
  onUpClick,
  onGroupClick,
  onUncoveredClick,
}: {
  stats: Partial<RangeStats>;
  topUpLimit: number;
  setTopUpLimit: (n: number) => void;
  topUpMetric: "views" | "minutes";
  setTopUpMetric: (m: "views" | "minutes") => void;
  onUpClick: (mid: number) => void;
  onGroupClick: (name: string) => void;
  onUncoveredClick: (mids: number[]) => void;
}) {
  const rawTop = stats.top_ups ?? [];
  const topUps =
    topUpMetric === "minutes"
      ? [...rawTop].sort((a, b) => (b.seconds ?? 0) - (a.seconds ?? 0))
      : rawTop;
  const shown = topUpLimit === 0 ? topUps : topUps.slice(0, topUpLimit);
  const deltaRows = [...(stats.up_delta?.risers ?? []), ...(stats.up_delta?.fallers ?? [])];

  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
      <ChartCard
        title="TOP UP 排行"
        metric={`按${topUpMetric === "minutes" ? "估算时长" : "记录数"}排序；TOP5 集中度 ${(
          (stats.top5_share ?? 0) * 100
        ).toFixed(1)}%`}
        hint="点击 UP 行查看该周明细"
        optionFactory={(theme) =>
          hBarOption(
            theme,
            shown.map((u) => ({
              name: u.uname ?? `昵称暂不可用（UID ${u.mid}）`,
              value:
                topUpMetric === "minutes"
                  ? Math.round(((u.seconds ?? 0) / 60) * 10) / 10
                  : u.views,
              extra:
                topUpMetric === "minutes"
                  ? `${u.views} 条记录`
                  : `约 ${Math.round((u.seconds ?? 0) / 60)} 分钟`,
            })),
            topUpMetric === "minutes" ? "分钟" : "条",
            topUpMetric === "minutes" ? 1 : 0,
          )
        }
        onPointClick={(p) => {
          const up = shown[p.dataIndex];
          if (up) onUpClick(up.mid);
        }}
        actions={
          <span className="flex items-center gap-1.5">
            <Select
              aria-label="UP排行指标"
              value={topUpMetric}
              onChange={(e) => setTopUpMetric(e.target.value as "views" | "minutes")}
            >
              <option value="views">按记录数</option>
              <option value="minutes">按观看时长</option>
            </Select>
            <Select
              aria-label="显示数量"
              value={String(topUpLimit)}
              onChange={(e) => setTopUpLimit(Number(e.target.value))}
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
          rows: topUps.map((u) => [
            u.uname ?? "昵称暂不可用",
            u.views,
            Math.round((u.seconds ?? 0) / 60),
            u.mid,
          ]),
        }}
      />

      {stats.up_scatter && stats.up_scatter.length > 0 ? (
        <ChartCard
          title="UP 观看深度散点象限图"
          metric="横轴=观看条数，纵轴=估算总时长(分钟)，气泡大小=平均完播率(%)，区分已关注与野生 UP"
          hint="点击散点查看该 UP 该周明细"
          optionFactory={(theme) => upDepthScatterOption(theme, stats.up_scatter!)}
          onPointClick={(p) => {
            const val = p.value as [number, number, number, number, string] | undefined;
            if (val?.[3]) onUpClick(val[3]);
          }}
          table={{
            columns: [
              { label: "UP" },
              { label: "分组" },
              { label: "条数", align: "right" },
              { label: "分钟", align: "right" },
              { label: "完播率", align: "right" },
            ],
            rows: stats.up_scatter.map((r) => [
              r.uname,
              r.group_name,
              r.views,
              r.minutes,
              r.avg_completion_pct != null ? `${r.avg_completion_pct}%` : "—",
            ]),
          }}
        />
      ) : (
        <ChartCard
          title="分组偏好"
          metric="非互斥：同一 UP 可属于多个分组"
          hint="点击分组查看明细"
          optionFactory={(theme) =>
            hBarOption(
              theme,
              (stats.by_group ?? []).map((g) => ({ name: g.name, value: g.views, extra: `${g.ups ?? "—"} 个 UP` })),
              "条",
              6
            )
          }
          onPointClick={(p) => onGroupClick((stats.by_group ?? [])[p.dataIndex]?.name ?? "")}
          table={{
            columns: [{ label: "分组" }, { label: "记录数", align: "right" }, { label: "UP 数", align: "right" }],
            rows: (stats.by_group ?? []).map((g) => [g.name, g.views, g.ups ?? null]),
          }}
        />
      )}

      <ChartCard
        title="分组观看覆盖率"
        metric="期间有观看记录的关注 UP / 该组纳入统计的关注 UP（各组独立计算，比例不可相加）"
        coverage="基于报告生成时刻的成员集合"
        hint="点击「未覆盖」段查看未覆盖 UP"
        optionFactory={(theme) =>
          groupCoverageOption(
            theme,
            (stats.group_coverage ?? []).map((g) => ({ name: g.name, covered: g.covered, total: g.total }))
          )
        }
        onPointClick={(p) => {
          const g = (stats.group_coverage ?? [])[p.dataIndex];
          if (g && p.seriesIndex === 1 && g.uncovered_sample.length) onUncoveredClick(g.uncovered_sample);
        }}
        table={{
          columns: [{ label: "分组" }, { label: "覆盖", align: "right" }, { label: "比例", align: "right" }],
          rows: (stats.group_coverage ?? []).map((g) => [
            g.name,
            `${g.covered}/${g.total}`,
            `${Math.round(g.ratio * 100)}%`,
          ]),
        }}
      />

      <ChartCard
        title="UP 观看变化榜"
        metric="与上一可比周期（上一自然周）按 mid 聚合的记录数增减"
        coverage={
          stats.period?.is_complete === false
            ? "本周尚未结束：对比基于相同的已过去天数，非整周"
            : undefined
        }
        hint="点击 UP 查看两期明细"
        optionFactory={(theme) =>
          deltaBarOption(theme, deltaRows.slice(0, 20).map((u) => ({ name: u.uname ?? `UID ${u.mid}`, delta: u.delta })))
        }
        onPointClick={(p) => {
          const up = deltaRows.slice(0, 20)[p.dataIndex];
          if (up) onUpClick(up.mid);
        }}
        table={{
          columns: [
            { label: "UP" },
            { label: "本期", align: "right" },
            { label: "上期", align: "right" },
            { label: "变化", align: "right" },
          ],
          rows: deltaRows.map((u) => [
            u.uname ?? `UID ${u.mid}`,
            u.current,
            u.previous || null,
            `${u.delta >= 0 ? "+" : ""}${u.delta}${u.change === "new" ? "（新增）" : ""}`,
          ]),
        }}
      />

      {stats.top_tags && stats.top_tags.length > 0 && (
        <ChartCard
          title="AI 内容标签观看热度 TOP"
          metric="按本周观看过的 UP 主所绑定的内容标签聚合热度"
          optionFactory={(theme) =>
            hBarOption(
              theme,
              stats.top_tags!.map((t) => ({
                name: t.name,
                value: t.views,
                extra: `${t.ups} 位 UP · 约 ${Math.round(t.seconds / 60)} 分钟`,
              })),
              "条",
              5,
            )
          }
          table={{
            columns: [
              { label: "标签" },
              { label: "记录数", align: "right" },
              { label: "UP 数", align: "right" },
              { label: "估算分钟", align: "right" },
            ],
            rows: stats.top_tags.map((t) => [t.name, t.views, t.ups, Math.round(t.seconds / 60)]),
          }}
        />
      )}

      {stats.unfollowed_top_ups && stats.unfollowed_top_ups.length > 0 && (
        <Card>
          <div className="flex items-center justify-between gap-2 mb-2">
            <div>
              <h3 className="text-sm font-semibold">未关注高频 UP 发现榜</h3>
              <p className="text-xs text-slate-400">本周观看较多但尚未加入关注列表的创作者</p>
            </div>
            <Badge tone="info">{stats.unfollowed_top_ups.length} 位</Badge>
          </div>
          <div className="divide-y divide-slate-800/60 text-xs">
            {stats.unfollowed_top_ups.slice(0, 8).map((u) => (
              <div key={u.mid} className="py-1.5 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onUpClick(u.mid)}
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
        </Card>
      )}
    </div>
  );
}

function AdvancedTab({
  stats,
  trends,
  trendWeeks,
  setTrendWeeks,
  trendNormalized,
  setTrendNormalized,
  onJumpToWeek,
  onVideoClick,
}: {
  stats: Partial<RangeStats>;
  trends?: MultiWeekTrends;
  trendWeeks: number;
  setTrendWeeks: (n: number) => void;
  trendNormalized: boolean;
  setTrendNormalized: (b: boolean) => void;
  onJumpToWeek: (weekStart: string) => void;
  onVideoClick: (bvid: string) => void;
}) {
  const explore = stats.explore_return ?? [];
  const lists = stats.lists;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
      {trends && trends.weeks.length > 0 && (
        <>
          <ChartCard
            title={`跨周观看量与时长演进（近 ${trendWeeks} 周）`}
            metric="左轴=单周观看记录数，右轴=单周估算观看时长(小时)，观察长期活跃度走势"
            hint="点击任意周柱形直接跳转至对应自然周报告"
            optionFactory={(theme) => multiWeekTrendComboOption(theme, trends.weeks)}
            onPointClick={(p) => {
              const wk = trends.weeks[p.dataIndex]?.week_start;
              if (wk) onJumpToWeek(wk);
            }}
            actions={
              <Select
                aria-label="跨周周期数"
                value={String(trendWeeks)}
                onChange={(e) => setTrendWeeks(Number(e.target.value))}
              >
                <option value="6">近 6 周</option>
                <option value="8">近 8 周</option>
                <option value="12">近 12 周</option>
              </Select>
            }
            table={{
              columns: [
                { label: "周起始" },
                { label: "记录数", align: "right" },
                { label: "小时", align: "right" },
                { label: "去重 UP", align: "right" },
                { label: "完播率", align: "right" },
              ],
              rows: trends.weeks.map((w) => [
                w.week_start,
                w.views,
                w.hours,
                w.distinct_ups,
                w.avg_completion_pct != null ? `${w.avg_completion_pct}%` : "—",
              ]),
            }}
            height={250}
          />

          <ChartCard
            title={`跨周主分组兴趣迁移（近 ${trendWeeks} 周）`}
            metric={
              trendNormalized
                ? "各周 TOP 主分组观看占比演变（100% 归一化面积图）"
                : "各周 TOP 主分组观看记录数堆叠面积图"
            }
            optionFactory={(theme) =>
              multiWeekGroupAreaOption(
                theme,
                trends.weeks.map((w) => w.label),
                trends.group_series.groups,
                trends.group_series.by_group,
                trendNormalized,
              )
            }
            actions={
              <Select
                aria-label="兴趣迁移口径"
                value={trendNormalized ? "pct" : "raw"}
                onChange={(e) => setTrendNormalized(e.target.value === "pct")}
              >
                <option value="raw">记录数堆叠</option>
                <option value="pct">100% 份额演变</option>
              </Select>
            }
            table={{
              columns: [
                { label: "分组" },
                ...trends.weeks.map((w) => ({ label: w.label, align: "right" as const })),
              ],
              rows: trends.group_series.groups.map((g) => [
                g,
                ...(trends.group_series.by_group[g] ?? []),
              ]),
            }}
            height={250}
          />
        </>
      )}

      <ChartCard
        title="已同步投稿的观看覆盖"
        metric="已同步投稿中发现观看记录 / 未发现观看记录（去重视频数，按组）"
        coverage="仅统计已同步的投稿；未抓到的投稿不会计入，也不能视为零投稿"
        hint="点击「未发现观看」段打开一个未覆盖视频"
        optionFactory={(theme) =>
          videoCoverageOption(
            theme,
            (stats.video_coverage ?? []).map((v) => ({
              name: v.name,
              watched_videos: v.watched_videos,
              unwatched_videos: v.unwatched_videos,
            }))
          )
        }
        onPointClick={(p) => {
          const v = (stats.video_coverage ?? [])[p.dataIndex];
          if (v && p.seriesIndex === 1) {
            const first = v.unwatched_sample[0];
            if (first) onVideoClick(first);
          }
        }}
        table={{
          columns: [
            { label: "分组" },
            { label: "已同步", align: "right" },
            { label: "发现观看", align: "right" },
            { label: "未发现", align: "right" },
          ],
          rows: (stats.video_coverage ?? []).map((v) => [v.name, v.synced_videos, v.watched_videos, v.unwatched_videos]),
        }}
      />

      <ChartCard
        title="新探索与回访趋势"
        metric="按天：当日首次出现在本地已保存历史的 UP vs 此前已有记录、当日再次出现的 UP（每日按 UP 去重）"
        hint="每日两类之和 = 当天去重 UP 数；跨天求和 ≠ 整周去重 UP 数"
        optionFactory={(theme) => exploreReturnOption(theme, explore)}
        table={{
          columns: [
            { label: "日期" },
            { label: "新出现 UP", align: "right" },
            { label: "回访 UP", align: "right" },
          ],
          rows: explore.map((d) => [d.date, d.new_ups, d.returning_ups]),
        }}
      />

      {lists && (lists.stale.length > 0 || lists.never_watched.length > 0 || lists.important_unwatched.length > 0) && (
        <Card className="xl:col-span-2 space-y-3">
          <h3 className="text-sm font-semibold">关注列表健康快照（存档报告生成时刻冻结）</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-3 space-y-1.5">
              <div className="font-medium text-amber-300">长期断更关注（{lists.stale.length}）</div>
              {lists.stale.length === 0 ? (
                <p className="text-slate-500">暂无断更提醒</p>
              ) : (
                lists.stale.slice(0, 6).map((u) => (
                  <div key={u.mid} className="flex justify-between gap-2 text-slate-300">
                    <span className="truncate">{u.uname}</span>
                    <span className="text-slate-500 shrink-0">{u.days} 天未更</span>
                  </div>
                ))
              )}
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-3 space-y-1.5">
              <div className="font-medium text-indigo-300">未发现观看记录（{lists.never_watched.length}）</div>
              {lists.never_watched.length === 0 ? (
                <p className="text-slate-500">暂无记录</p>
              ) : (
                lists.never_watched.slice(0, 6).map((u) => (
                  <div key={u.mid} className="flex justify-between gap-2 text-slate-300">
                    <span className="truncate">{u.uname}</span>
                    <span className="text-slate-500 shrink-0">关注 {u.days} 天</span>
                  </div>
                ))
              )}
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-900/40 p-3 space-y-1.5">
              <div className="font-medium text-emerald-300">重点分组未看新稿（{lists.important_unwatched.length}）</div>
              {lists.important_unwatched.length === 0 ? (
                <p className="text-slate-500">重点分组新稿已全部覆盖</p>
              ) : (
                lists.important_unwatched.slice(0, 6).map((u, idx) => (
                  <div key={`${u.mid}-${idx}`} className="text-slate-300 truncate" title={`${u.uname}：${u.title}`}>
                    <span className="text-slate-400">{u.uname}：</span>
                    {u.title}
                  </div>
                ))
              )}
            </div>
          </div>
        </Card>
      )}

      <Card className="xl:col-span-2">
        <h3 className="text-sm font-semibold">口径说明</h3>
        <ul className="text-xs text-slate-400 mt-2 space-y-1.5 list-disc list-inside">
          <li>观看时长为「按记录进度估算」：有效进度与对应时长折算，非精确实际播放耗时（拖动、倍速、重复观看无法还原）。</li>
          <li>「已同步范围内未发现观看记录」只描述已同步数据的范围，不是终身判断。</li>
          <li>新探索/回访的基线是本地已保存历史，非用户终身首次观看。</li>
          <li>「分组偏好」为非互斥口径；「主分组观看份额」与「跨周主分组兴趣迁移」按单一主分组归属（互斥，份额可相加为 100%）。</li>
          <li>邮箱与导出的 HTML 为静态图表 + 数据表；交互放大与钻取仅在网页版提供。</li>
        </ul>
      </Card>
    </div>
  );
}
