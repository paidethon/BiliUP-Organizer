// ECharts option builders — one per chart, all theme-token driven. Kept pure
// so ChartCard can reuse them for both the inline card and the zoom dialog.

import type { EChartsOption } from "echarts";
import { baseTooltip, type ChartTheme } from "./useEChart";

const Motion = (theme: ChartTheme) => (theme.reducedMotion ? false : undefined);

export function dailyBarOption(
  theme: ChartTheme,
  daily: Array<{ date: string; views: number | null; covered: boolean }>,
  unit = "条"
): EChartsOption {
  const labels = daily.map((d) => d.date.slice(5));
  return {
    animation: Motion(theme),
    grid: { left: 44, right: 12, top: 16, bottom: 28 },
    tooltip: { ...baseTooltip(theme), formatter: (ps: unknown) => fmtOne(ps, unit) },
    xAxis: {
      type: "category",
      data: labels,
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.axis, fontSize: 11 },
      axisTick: { show: false },
    },
    yAxis: {
      type: "value",
      minInterval: 1,
      axisLabel: { color: theme.axis, fontSize: 11 },
      splitLine: { lineStyle: { color: theme.split } },
    },
    series: [
      {
        type: "bar",
        data: daily.map((d) => (d.views === null ? { value: 0, itemStyle: { color: theme.heatEmpty } } : d.views)),
        itemStyle: { color: theme.palette[0], borderRadius: [4, 4, 0, 0] },
        barMaxWidth: 34,
      },
    ],
  };
}

export function cumulativeLineOption(
  theme: ChartTheme,
  daily: Array<{ date: string; views: number | null }>
): EChartsOption {
  let running = 0;
  const data = daily.map((d) => {
    if (d.views !== null) running += d.views;
    return d.views === null ? null : running;
  });
  return {
    animation: Motion(theme),
    grid: { left: 48, right: 12, top: 16, bottom: 28 },
    tooltip: { ...baseTooltip(theme), trigger: "axis" },
    xAxis: {
      type: "category",
      data: daily.map((d) => d.date.slice(5)),
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.axis, fontSize: 11 },
      axisTick: { show: false },
    },
    yAxis: { type: "value", minInterval: 1, axisLabel: { color: theme.axis }, splitLine: { lineStyle: { color: theme.split } } },
    series: [
      {
        type: "line",
        data,
        connectNulls: false,
        symbol: "circle",
        symbolSize: 5,
        lineStyle: { color: theme.palette[0], width: 2 },
        itemStyle: { color: theme.palette[0] },
        areaStyle: { color: theme.palette[0], opacity: 0.12 },
      },
    ],
  };
}

export function hourlyBarOption(theme: ChartTheme, hourly: number[], unit = "条"): EChartsOption {
  return {
    animation: Motion(theme),
    grid: { left: 40, right: 12, top: 16, bottom: 28 },
    tooltip: { ...baseTooltip(theme), formatter: (ps: unknown) => fmtOne(ps, unit) },
    xAxis: {
      type: "category",
      data: Array.from({ length: 24 }, (_, h) => String(h).padStart(2, "0")),
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.axis, fontSize: 10, interval: 2 },
      axisTick: { show: false },
    },
    yAxis: { type: "value", minInterval: 1, axisLabel: { color: theme.axis }, splitLine: { lineStyle: { color: theme.split } } },
    series: [{ type: "bar", data: hourly, itemStyle: { color: theme.palette[1], borderRadius: [3, 3, 0, 0] } }],
  };
}

export function weekdayBarOption(theme: ChartTheme, weekday: Array<{ label: string; value: number }>, unit = "条"): EChartsOption {
  return {
    animation: Motion(theme),
    grid: { left: 40, right: 12, top: 16, bottom: 28 },
    tooltip: { ...baseTooltip(theme), formatter: (ps: unknown) => fmtOne(ps, unit) },
    xAxis: {
      type: "category",
      data: weekday.map((w) => w.label),
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.axis, fontSize: 11 },
      axisTick: { show: false },
    },
    yAxis: { type: "value", minInterval: 1, axisLabel: { color: theme.axis }, splitLine: { lineStyle: { color: theme.split } } },
    series: [{ type: "bar", data: weekday.map((w) => w.value), itemStyle: { color: theme.palette[5], borderRadius: [3, 3, 0, 0] } }],
  };
}

/** C1: weekday × hour heatmap (Shanghai wall clock). */
export function heatmapOption(
  theme: ChartTheme,
  days: Array<{ date: string; weekday: number; hours: Array<{ views: number | null; seconds: number | null }> }>,
  weekdayLabels: string[],
  mode: "views" | "seconds" = "views"
): EChartsOption {
  const hours = Array.from({ length: 24 }, (_, i) => i);
  const data: Array<[number, number, number]> = [];
  let max = 0;
  const byWeekday = new Map<number, Array<number | null>>();
  for (const day of days) {
    const row = byWeekday.get(day.weekday) ?? new Array(24).fill(null);
    day.hours.forEach((cell, hour) => {
      const v = mode === "seconds" ? cell.seconds : cell.views;
      const prev = row[hour];
      if (v !== null) {
        row[hour] = (prev ?? 0) + v;
        max = Math.max(max, row[hour] ?? 0);
      }
    });
    byWeekday.set(day.weekday, row);
  }
  for (const [weekday, row] of byWeekday) {
    row.forEach((v, hour) => {
      data.push([hour, weekday, v ?? 0]);
    });
  }
  return {
    animation: Motion(theme),
    grid: { left: 52, right: 12, top: 12, bottom: 48 },
    tooltip: {
      ...baseTooltip(theme),
      trigger: "item",
      formatter: (p: unknown) => {
        const cast = p as { data: [number, number, number] };
        const [hour, weekday, value] = cast.data;
        return `${weekdayLabels[weekday]} ${String(hour).padStart(2, "0")}:00—${String(hour).padStart(2, "0")}:59<br/>${
          mode === "seconds" ? "折算时长" : "记录数"
        }：${value}`;
      },
    },
    xAxis: {
      type: "category",
      data: hours.map((h) => String(h).padStart(2, "0")),
      axisLine: { show: false },
      axisLabel: { color: theme.axis, fontSize: 10, interval: 2 },
      axisTick: { show: false },
      splitArea: { show: false },
    },
    yAxis: {
      type: "category",
      data: weekdayLabels,
      axisLine: { show: false },
      axisLabel: { color: theme.axis, fontSize: 11 },
      axisTick: { show: false },
    },
    visualMap: {
      min: 0,
      max: Math.max(max, 1),
      calculable: false,
      orient: "horizontal",
      left: "center",
      bottom: 0,
      itemWidth: 10,
      itemHeight: 80,
      textStyle: { color: theme.axis, fontSize: 10 },
      inRange: { color: [theme.heatEmpty, theme.palette[0]] },
    },
    series: [
      {
        type: "heatmap",
        data,
        label: { show: false },
        itemStyle: { borderColor: "transparent", borderRadius: 2 },
      },
    ],
  };
}

/** C2: 本周 vs 上周 aligned Monday-Sunday, integer counts, null for unobserved. */
export function compareBarOption(
  theme: ChartTheme,
  current: Array<{ date: string; views: number | null }>,
  previous: Array<{ date: string; views: number | null }>
): EChartsOption {
  return {
    animation: Motion(theme),
    grid: { left: 44, right: 12, top: 30, bottom: 28 },
    tooltip: { ...baseTooltip(theme), trigger: "axis" },
    legend: {
      data: ["本周", "上周"],
      textStyle: { color: theme.axis, fontSize: 11 },
      top: 0,
    },
    xAxis: {
      type: "category",
      data: current.map((d) => d.date.slice(5)),
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.axis, fontSize: 11 },
      axisTick: { show: false },
    },
    yAxis: { type: "value", minInterval: 1, axisLabel: { color: theme.axis }, splitLine: { lineStyle: { color: theme.split } } },
    series: [
      {
        name: "本周",
        type: "bar",
        data: current.map((d) => d.views),
        itemStyle: { color: theme.palette[0], borderRadius: [3, 3, 0, 0] },
        barMaxWidth: 18,
      },
      {
        name: "上周",
        type: "bar",
        data: previous.map((d) => d.views),
        itemStyle: { color: theme.palette[1], borderRadius: [3, 3, 0, 0], opacity: 0.75 },
        barMaxWidth: 18,
      },
    ],
  };
}

/** C3: per-group coverage — horizontal stacked covered/uncovered. */
export function groupCoverageOption(
  theme: ChartTheme,
  rows: Array<{ name: string; covered: number; total: number }>
): EChartsOption {
  const names = rows.map((r) => r.name);
  return {
    animation: Motion(theme),
    grid: { left: 90, right: 40, top: 8, bottom: 24 },
    tooltip: {
      ...baseTooltip(theme),
      trigger: "item",
      formatter: (p: unknown) => {
        const cast = p as { seriesName: string; name: string; value: number; dataIndex: number };
        const row = rows[cast.dataIndex];
        return `${cast.name}<br/>${cast.seriesName}: ${cast.value} (${
          row.total ? Math.round((cast.value / row.total) * 100) : 0
        }%)`;
      },
    },
    xAxis: { type: "value", minInterval: 1, axisLabel: { color: theme.axis }, splitLine: { lineStyle: { color: theme.split } } },
    yAxis: {
      type: "category",
      data: names,
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.axis, fontSize: 11, width: 82, overflow: "truncate" },
      axisTick: { show: false },
    },
    series: [
      {
        name: "已覆盖",
        type: "bar",
        stack: "cov",
        data: rows.map((r) => r.covered),
        itemStyle: { color: theme.palette[2] },
        barMaxWidth: 16,
      },
      {
        name: "未覆盖",
        type: "bar",
        stack: "cov",
        data: rows.map((r) => Math.max(r.total - r.covered, 0)),
        itemStyle: { color: theme.heatEmpty },
        barMaxWidth: 16,
      },
    ],
  };
}

/** C4: diverging bars for per-UP delta. */
export function deltaBarOption(
  theme: ChartTheme,
  rows: Array<{ name: string; delta: number }>
): EChartsOption {
  const names = rows.map((r) => r.name);
  return {
    animation: Motion(theme),
    grid: { left: 90, right: 30, top: 8, bottom: 24 },
    tooltip: {
      ...baseTooltip(theme),
      trigger: "item",
      formatter: (p: unknown) => {
        const cast = p as { name: string; value: number };
        return `${cast.name}<br/>变化：${cast.value > 0 ? "+" : ""}${cast.value} 条`;
      },
    },
    xAxis: {
      type: "value",
      axisLabel: { color: theme.axis },
      splitLine: { lineStyle: { color: theme.split } },
    },
    yAxis: {
      type: "category",
      data: names,
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.axis, fontSize: 11, width: 82, overflow: "truncate" },
      axisTick: { show: false },
    },
    series: [
      {
        type: "bar",
        data: rows.map((r) => ({
          value: r.delta,
          itemStyle: { color: r.delta >= 0 ? theme.palette[2] : theme.palette[6], borderRadius: 3 },
        })),
        barMaxWidth: 14,
      },
    ],
  };
}

/** C5: synced-video coverage per group. */
export function videoCoverageOption(
  theme: ChartTheme,
  rows: Array<{ name: string; watched_videos: number; unwatched_videos: number }>
): EChartsOption {
  const names = rows.map((r) => r.name);
  return {
    animation: Motion(theme),
    grid: { left: 90, right: 40, top: 30, bottom: 24 },
    tooltip: { ...baseTooltip(theme), trigger: "axis" },
    legend: { data: ["发现观看", "未发现观看"], textStyle: { color: theme.axis, fontSize: 11 }, top: 0 },
    xAxis: { type: "value", minInterval: 1, axisLabel: { color: theme.axis }, splitLine: { lineStyle: { color: theme.split } } },
    yAxis: {
      type: "category",
      data: names,
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.axis, fontSize: 11, width: 82, overflow: "truncate" },
      axisTick: { show: false },
    },
    series: [
      {
        name: "发现观看",
        type: "bar",
        stack: "vc",
        data: rows.map((r) => r.watched_videos),
        itemStyle: { color: theme.palette[2] },
        barMaxWidth: 16,
      },
      {
        name: "未发现观看",
        type: "bar",
        stack: "vc",
        data: rows.map((r) => r.unwatched_videos),
        itemStyle: { color: theme.heatEmpty },
        barMaxWidth: 16,
      },
    ],
  };
}

/** C6: new vs returning UPs per day (lines, null for unobserved days). */
export function exploreReturnOption(
  theme: ChartTheme,
  rows: Array<{ date: string; new_ups: number | null; returning_ups: number | null }>
): EChartsOption {
  return {
    animation: Motion(theme),
    grid: { left: 40, right: 12, top: 30, bottom: 28 },
    tooltip: { ...baseTooltip(theme), trigger: "axis" },
    legend: { data: ["新出现 UP", "回访 UP"], textStyle: { color: theme.axis, fontSize: 11 }, top: 0 },
    xAxis: {
      type: "category",
      data: rows.map((r) => r.date.slice(5)),
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.axis, fontSize: 11 },
      axisTick: { show: false },
    },
    yAxis: { type: "value", minInterval: 1, axisLabel: { color: theme.axis }, splitLine: { lineStyle: { color: theme.split } } },
    series: [
      {
        name: "新出现 UP",
        type: "bar",
        stack: "up",
        data: rows.map((r) => r.new_ups),
        itemStyle: { color: theme.palette[0] },
        barMaxWidth: 20,
      },
      {
        name: "回访 UP",
        type: "bar",
        stack: "up",
        data: rows.map((r) => r.returning_ups),
        itemStyle: { color: theme.palette[1] },
        barMaxWidth: 20,
      },
    ],
  };
}

/** Horizontal bars for TOP lists (UP 排行 / 分区 / 分组偏好). */
export function hBarOption(
  theme: ChartTheme,
  rows: Array<{ name: string; value: number; extra?: string }>,
  unit = "条",
  colorIndex = 0
): EChartsOption {
  const names = rows.map((r) => r.name);
  return {
    animation: Motion(theme),
    grid: { left: 90, right: 44, top: 8, bottom: 24 },
    tooltip: {
      ...baseTooltip(theme),
      trigger: "item",
      formatter: (p: unknown) => {
        const cast = p as { name: string; value: number; dataIndex: number };
        const extra = rows[cast.dataIndex]?.extra;
        return `${cast.name}<br/>${cast.value} ${unit}${extra ? `<br/>${extra}` : ""}`;
      },
    },
    xAxis: { type: "value", minInterval: 1, axisLabel: { color: theme.axis }, splitLine: { lineStyle: { color: theme.split } } },
    yAxis: {
      type: "category",
      data: names,
      inverse: true,
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.axis, fontSize: 11, width: 82, overflow: "truncate" },
      axisTick: { show: false },
    },
    series: [
      {
        type: "bar",
        data: rows.map((r, i) => ({
          value: r.value,
          itemStyle: { color: theme.palette[colorIndex], opacity: 1 - Math.min(i, 6) * 0.08, borderRadius: [0, 3, 3, 0] },
        })),
        barMaxWidth: 16,
        label: {
          show: true,
          position: "right",
          color: theme.axis,
          fontSize: 11,
          formatter: (p: unknown) => String((p as { value: number }).value),
        },
      },
    ],
  };
}

function fmtOne(ps: unknown, unit: string): string {
  const arr = Array.isArray(ps) ? ps : [ps];
  const first = arr[0] as { name?: string; value?: number; dataIndex?: number };
  const axis = arr[0] && Array.isArray(arr) ? (arr[0] as { axisValue?: string }).axisValue : undefined;
  const name = axis ?? first?.name ?? "";
  return `${name}<br/>${first?.value ?? 0} ${unit}`;
}

/** Daily views bar + 7-day moving average line (or watch-minutes mode). */
export function dailyComboOption(
  theme: ChartTheme,
  daily: Array<{ date: string; views: number | null; seconds?: number | null; covered: boolean }>,
  mode: "views" | "minutes" = "views"
): EChartsOption {
  const labels = daily.map((d) => d.date.slice(5));
  const values = daily.map((d) => {
    if (!d.covered || d.views === null) return null;
    if (mode === "minutes") return Math.round(((d.seconds ?? 0) / 60) * 10) / 10;
    return d.views;
  });
  const ma7 = values.map((v, idx) => {
    if (v === null) return null;
    const win: number[] = [];
    for (let j = Math.max(0, idx - 6); j <= idx; j++) {
      if (values[j] !== null) win.push(values[j]!);
    }
    if (!win.length) return null;
    return Math.round((win.reduce((a, b) => a + b, 0) / win.length) * 10) / 10;
  });
  const unit = mode === "minutes" ? "分钟" : "条";
  return {
    animation: Motion(theme),
    grid: { left: 46, right: 14, top: 30, bottom: 28 },
    tooltip: { ...baseTooltip(theme), trigger: "axis" },
    legend: {
      data: [mode === "minutes" ? "估算时长(分)" : "当日记录", "7日均线"],
      textStyle: { color: theme.axis, fontSize: 11 },
      top: 0,
    },
    xAxis: {
      type: "category",
      data: labels,
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.axis, fontSize: 11 },
      axisTick: { show: false },
    },
    yAxis: {
      type: "value",
      minInterval: mode === "views" ? 1 : undefined,
      axisLabel: { color: theme.axis, fontSize: 11 },
      splitLine: { lineStyle: { color: theme.split } },
    },
    series: [
      {
        name: mode === "minutes" ? "估算时长(分)" : "当日记录",
        type: "bar",
        data: values.map((v) => (v === null ? { value: 0, itemStyle: { color: theme.heatEmpty } } : v)),
        itemStyle: { color: mode === "minutes" ? theme.palette[1] : theme.palette[0], borderRadius: [4, 4, 0, 0] },
        barMaxWidth: 28,
      },
      {
        name: "7日均线",
        type: "line",
        data: ma7,
        smooth: true,
        symbol: "none",
        lineStyle: { color: theme.palette[3], width: 2, type: "dashed" },
        itemStyle: { color: theme.palette[3] },
        tooltip: { valueFormatter: (val) => `${val ?? 0} ${unit}` },
      },
    ],
  };
}

/** Mutually-exclusive primary-group share ring (donut) chart. */
export function donutShareOption(
  theme: ChartTheme,
  rows: Array<{ name: string; value: number }>,
  unit = "条"
): EChartsOption {
  const filtered = rows.filter((r) => r.value > 0);
  const total = filtered.reduce((acc, r) => acc + r.value, 0);
  return {
    animation: Motion(theme),
    tooltip: {
      ...baseTooltip(theme),
      trigger: "item",
      formatter: (p: unknown) => {
        const cast = p as { name: string; value: number; percent: number };
        return `${cast.name}<br/>${cast.value} ${unit}（${(cast.percent ?? 0).toFixed(1)}%）`;
      },
    },
    legend: {
      type: "scroll",
      orient: "vertical",
      right: 4,
      top: "middle",
      textStyle: { color: theme.axis, fontSize: 11 },
      pageTextStyle: { color: theme.axis },
    },
    series: [
      {
        type: "pie",
        radius: ["44%", "74%"],
        center: ["36%", "50%"],
        avoidLabelOverlap: true,
        itemStyle: {
          borderRadius: 5,
          borderWidth: 1,
          borderColor: "rgba(15, 23, 42, 0.45)",
        },
        label: {
          show: total > 0,
          position: "center",
          formatter: () => `总计\n${total} ${unit}`,
          color: theme.text,
          fontSize: 12,
          lineHeight: 17,
          fontWeight: 600,
        },
        emphasis: {
          scale: true,
          scaleSize: 5,
        },
        data: filtered.map((r, i) => ({
          name: r.name,
          value: r.value,
          itemStyle: { color: theme.palette[i % theme.palette.length] },
        })),
      },
    ],
  };
}

/** 6-segment time-of-day habit radar chart (with optional previous period comparison). */
export function daypartRadarOption(
  theme: ChartTheme,
  current: Array<{ label: string; views: number }>,
  previous?: Array<{ label: string; views: number }>
): EChartsOption {
  const maxVal = Math.max(
    5,
    ...current.map((c) => c.views),
    ...(previous ?? []).map((p) => p.views),
  );
  const hasPrev = Boolean(previous && previous.some((p) => p.views > 0));
  return {
    animation: Motion(theme),
    tooltip: { ...baseTooltip(theme), trigger: "item" },
    legend: hasPrev
      ? {
          data: ["本期", "上期"],
          top: 0,
          textStyle: { color: theme.axis, fontSize: 11 },
        }
      : undefined,
    radar: {
      center: ["50%", hasPrev ? "55%" : "52%"],
      radius: "64%",
      indicator: current.map((c) => ({ name: c.label, max: maxVal })),
      axisName: { color: theme.axis, fontSize: 11 },
      splitLine: { lineStyle: { color: theme.split } },
      splitArea: { show: false },
      axisLine: { lineStyle: { color: theme.split } },
    },
    series: [
      {
        type: "radar",
        data: [
          {
            value: current.map((c) => c.views),
            name: "本期",
            lineStyle: { color: theme.palette[0], width: 2 },
            itemStyle: { color: theme.palette[0] },
            areaStyle: { color: theme.palette[0], opacity: 0.22 },
          },
          ...(hasPrev && previous
            ? [
                {
                  value: previous.map((p) => p.views),
                  name: "上期",
                  lineStyle: { color: theme.palette[1], width: 1.5, type: "dashed" as const },
                  itemStyle: { color: theme.palette[1] },
                  areaStyle: { color: theme.palette[1], opacity: 0.08 },
                },
              ]
            : []),
        ],
      },
    ],
  };
}

/** Dual-axis Bar + Line: duration bucket count vs mean completion percentage. */
export function durationCompletionComboOption(
  theme: ChartTheme,
  rows: Array<{ label: string; views: number; avg_completion_pct: number | null }>
): EChartsOption {
  return {
    animation: Motion(theme),
    grid: { left: 44, right: 46, top: 32, bottom: 28 },
    tooltip: { ...baseTooltip(theme), trigger: "axis" },
    legend: {
      data: ["观看记录数", "平均完播率(%)"],
      top: 0,
      textStyle: { color: theme.axis, fontSize: 11 },
    },
    xAxis: {
      type: "category",
      data: rows.map((r) => r.label),
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.axis, fontSize: 11 },
      axisTick: { show: false },
    },
    yAxis: [
      {
        type: "value",
        minInterval: 1,
        axisLabel: { color: theme.axis, fontSize: 11 },
        splitLine: { lineStyle: { color: theme.split } },
      },
      {
        type: "value",
        min: 0,
        max: 100,
        axisLabel: { color: theme.axis, fontSize: 10, formatter: "{value}%" },
        splitLine: { show: false },
      },
    ],
    series: [
      {
        name: "观看记录数",
        type: "bar",
        data: rows.map((r) => r.views),
        itemStyle: { color: theme.palette[4], borderRadius: [4, 4, 0, 0] },
        barMaxWidth: 30,
      },
      {
        name: "平均完播率(%)",
        type: "line",
        yAxisIndex: 1,
        data: rows.map((r) => r.avg_completion_pct),
        connectNulls: true,
        symbol: "circle",
        symbolSize: 7,
        lineStyle: { color: theme.palette[2], width: 2.5 },
        itemStyle: { color: theme.palette[2] },
      },
    ],
  };
}

/** Daily stacked bar: followed UPs vs unfollowed recommendation-feed UPs. */
export function followedSplitStackOption(
  theme: ChartTheme,
  rows: Array<{ date: string; followed_views: number | null; unfollowed_views: number | null; covered: boolean }>
): EChartsOption {
  return {
    animation: Motion(theme),
    grid: { left: 42, right: 12, top: 30, bottom: 28 },
    tooltip: { ...baseTooltip(theme), trigger: "axis" },
    legend: {
      data: ["已关注 UP", "未关注（推荐/搜索）"],
      top: 0,
      textStyle: { color: theme.axis, fontSize: 11 },
    },
    xAxis: {
      type: "category",
      data: rows.map((r) => r.date.slice(5)),
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.axis, fontSize: 11 },
      axisTick: { show: false },
    },
    yAxis: {
      type: "value",
      minInterval: 1,
      axisLabel: { color: theme.axis, fontSize: 11 },
      splitLine: { lineStyle: { color: theme.split } },
    },
    series: [
      {
        name: "已关注 UP",
        type: "bar",
        stack: "src",
        data: rows.map((r) => r.followed_views),
        itemStyle: { color: theme.palette[2] },
        barMaxWidth: 24,
      },
      {
        name: "未关注（推荐/搜索）",
        type: "bar",
        stack: "src",
        data: rows.map((r) => r.unfollowed_views),
        itemStyle: { color: theme.palette[3], borderRadius: [3, 3, 0, 0] },
        barMaxWidth: 24,
      },
    ],
  };
}

/** UP depth quadrant bubble scatter: X=views, Y=minutes, size=completion%. */
export function upDepthScatterOption(
  theme: ChartTheme,
  rows: Array<{
    mid: number;
    uname: string;
    group_name: string;
    followed: boolean;
    views: number;
    minutes: number;
    avg_completion_pct: number | null;
  }>
): EChartsOption {
  const followedPts = rows.filter((r) => r.followed);
  const wildPts = rows.filter((r) => !r.followed);
  const toPoint = (r: (typeof rows)[number]) => ({
    name: r.uname,
    value: [r.views, r.minutes, r.avg_completion_pct ?? 50, r.mid, r.group_name],
  });
  return {
    animation: Motion(theme),
    grid: { left: 50, right: 20, top: 32, bottom: 34 },
    tooltip: {
      ...baseTooltip(theme),
      trigger: "item",
      formatter: (p: unknown) => {
        const cast = p as { name: string; value: [number, number, number, number, string] };
        const [views, mins, comp, , grp] = cast.value;
        return `<strong>${cast.name}</strong>（${grp}）<br/>观看记录：${views} 条<br/>估算时长：${mins} 分钟<br/>平均完播：${comp.toFixed(
          1
        )}%`;
      },
    },
    legend: {
      data: ["已关注 UP", "未关注 UP"],
      top: 0,
      textStyle: { color: theme.axis, fontSize: 11 },
    },
    xAxis: {
      type: "value",
      name: "条数",
      nameTextStyle: { color: theme.axis, fontSize: 10 },
      minInterval: 1,
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.axis, fontSize: 11 },
      splitLine: { lineStyle: { color: theme.split } },
    },
    yAxis: {
      type: "value",
      name: "分钟",
      nameTextStyle: { color: theme.axis, fontSize: 10 },
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.axis, fontSize: 11 },
      splitLine: { lineStyle: { color: theme.split } },
    },
    series: [
      {
        name: "已关注 UP",
        type: "scatter",
        data: followedPts.map(toPoint),
        symbolSize: (val: number[]) => Math.max(9, Math.min(26, 7 + (val[2] ?? 50) * 0.16)),
        itemStyle: { color: theme.palette[0], opacity: 0.85 },
      },
      {
        name: "未关注 UP",
        type: "scatter",
        data: wildPts.map(toPoint),
        symbolSize: (val: number[]) => Math.max(9, Math.min(26, 7 + (val[2] ?? 50) * 0.16)),
        itemStyle: { color: theme.palette[3], opacity: 0.85 },
      },
    ],
  };
}

/** Longitudinal multi-week views (bar) + estimated hours (line) dual-axis chart. */
export function multiWeekTrendComboOption(
  theme: ChartTheme,
  weeks: Array<{ label: string; views: number; hours: number; avg_completion_pct: number | null }>
): EChartsOption {
  return {
    animation: Motion(theme),
    grid: { left: 46, right: 46, top: 32, bottom: 28 },
    tooltip: { ...baseTooltip(theme), trigger: "axis" },
    legend: {
      data: ["周观看记录数", "估算时长(小时)"],
      top: 0,
      textStyle: { color: theme.axis, fontSize: 11 },
    },
    xAxis: {
      type: "category",
      data: weeks.map((w) => w.label),
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.axis, fontSize: 11 },
      axisTick: { show: false },
    },
    yAxis: [
      {
        type: "value",
        minInterval: 1,
        axisLabel: { color: theme.axis, fontSize: 11 },
        splitLine: { lineStyle: { color: theme.split } },
      },
      {
        type: "value",
        axisLabel: { color: theme.axis, fontSize: 10, formatter: "{value}h" },
        splitLine: { show: false },
      },
    ],
    series: [
      {
        name: "周观看记录数",
        type: "bar",
        data: weeks.map((w) => w.views),
        itemStyle: { color: theme.palette[0], borderRadius: [4, 4, 0, 0] },
        barMaxWidth: 28,
      },
      {
        name: "估算时长(小时)",
        type: "line",
        yAxisIndex: 1,
        data: weeks.map((w) => w.hours),
        smooth: true,
        symbol: "circle",
        symbolSize: 6,
        lineStyle: { color: theme.palette[2], width: 2.5 },
        itemStyle: { color: theme.palette[2] },
      },
    ],
  };
}

/** Multi-week primary-group stacked area / 100% share evolution chart. */
export function multiWeekGroupAreaOption(
  theme: ChartTheme,
  labels: string[],
  groups: string[],
  byGroup: Record<string, number[]>,
  normalized = false
): EChartsOption {
  const totals = labels.map((_, idx) =>
    groups.reduce((acc, g) => acc + (byGroup[g]?.[idx] ?? 0), 0)
  );
  return {
    animation: Motion(theme),
    grid: { left: 46, right: 16, top: 34, bottom: 28 },
    tooltip: { ...baseTooltip(theme), trigger: "axis" },
    legend: {
      type: "scroll",
      data: groups,
      top: 0,
      textStyle: { color: theme.axis, fontSize: 11 },
    },
    xAxis: {
      type: "category",
      boundaryGap: false,
      data: labels,
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.axis, fontSize: 11 },
      axisTick: { show: false },
    },
    yAxis: {
      type: "value",
      max: normalized ? 100 : undefined,
      axisLabel: {
        color: theme.axis,
        fontSize: 11,
        formatter: normalized ? "{value}%" : "{value}",
      },
      splitLine: { lineStyle: { color: theme.split } },
    },
    series: groups.map((g, i) => ({
      name: g,
      type: "line" as const,
      stack: "grp",
      smooth: true,
      symbol: "none",
      lineStyle: { width: 1.5, color: theme.palette[i % theme.palette.length] },
      itemStyle: { color: theme.palette[i % theme.palette.length] },
      areaStyle: { color: theme.palette[i % theme.palette.length], opacity: 0.35 },
      data: labels.map((_, idx) => {
        const raw = byGroup[g]?.[idx] ?? 0;
        if (!normalized) return raw;
        const tot = totals[idx];
        return tot > 0 ? Math.round((raw / tot) * 1000) / 10 : 0;
      }),
    })),
  };
}
