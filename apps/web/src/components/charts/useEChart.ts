// Lazy ECharts integration with CSS token support and smooth in-place updates.

import { useEffect, useRef, type RefObject } from "react";
import type { EChartsOption } from "echarts";

type EChartsModule = typeof import("echarts/core");
type EChartsInstance = ReturnType<EChartsModule["init"]>;

export interface PointClickInfo {
  seriesIndex: number;
  dataIndex: number;
  name: string;
  value: unknown;
}

let echartsPromise: Promise<EChartsModule> | null = null;

async function loadECharts(): Promise<EChartsModule> {
  if (!echartsPromise) {
    echartsPromise = Promise.all([
      import("echarts/core"),
      import("echarts/charts"),
      import("echarts/components"),
      import("echarts/renderers"),
    ]).then(([core, charts, components, renderers]) => {
      core.use([
        charts.BarChart,
        charts.LineChart,
        charts.HeatmapChart,
        charts.PieChart,
        charts.RadarChart,
        charts.ScatterChart,
        components.GridComponent,
        components.TooltipComponent,
        components.LegendComponent,
        components.DataZoomComponent,
        components.TitleComponent,
        components.MarkLineComponent,
        components.VisualMapComponent,
        components.RadarComponent,
        renderers.CanvasRenderer,
      ]);
      return core;
    });
  }
  return echartsPromise;
}

function cssVar(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

export interface ChartTheme {
  palette: string[];
  axis: string;
  split: string;
  text: string;
  heatEmpty: string;
  reducedMotion: boolean;
}

export function readChartTheme(): ChartTheme {
  return {
    palette: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => cssVar(`--chart-${i}`, "#ec4899")),
    axis: cssVar("--chart-axis", "#8b8b98"),
    split: cssVar("--chart-split", "rgba(139,139,152,0.18)"),
    text: cssVar("--lumi-text", "#ececf1"),
    heatEmpty: cssVar("--chart-heat-empty", "rgba(139,139,152,0.08)"),
    reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  };
}

export function baseTooltip(theme: ChartTheme) {
  return {
    trigger: "axis" as const,
    backgroundColor: cssVar("--chart-tooltip-bg", "rgba(14, 16, 23, 0.95)"),
    borderColor: cssVar("--chart-tooltip-border", cssVar("--lumi-border", "#232330")),
    textStyle: { color: cssVar("--chart-tooltip-text", theme.text), fontSize: 12 },
    confine: true,
  };
}

export function useEChart(
  containerRef: RefObject<HTMLDivElement | null>,
  optionFactory: (theme: ChartTheme) => EChartsOption,
  deps: unknown[],
  onPointClick?: (info: PointClickInfo) => void,
): void {
  const chartRef = useRef<EChartsInstance | null>(null);
  const optionRef = useRef(optionFactory);
  optionRef.current = optionFactory;
  const clickRef = useRef(onPointClick);
  clickRef.current = onPointClick;

  useEffect(() => {
    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;
    let themeObserver: MutationObserver | null = null;

    loadECharts().then((echarts) => {
      if (disposed || !containerRef.current) return;
      const chart = echarts.init(containerRef.current);
      chartRef.current = chart;
      chart.setOption(optionRef.current(readChartTheme()));
      chart.on("click", (params: { seriesIndex?: number; dataIndex?: number; name?: string; value?: unknown }) => {
        clickRef.current?.({
          seriesIndex: params.seriesIndex ?? 0,
          dataIndex: params.dataIndex ?? 0,
          name: params.name ?? "",
          value: params.value,
        });
      });
      resizeObserver = new ResizeObserver(() => chart.resize());
      resizeObserver.observe(containerRef.current);
      themeObserver = new MutationObserver(() => {
        chart.setOption(optionRef.current(readChartTheme()), { notMerge: true });
      });
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    });

    return () => {
      disposed = true;
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      chartRef.current?.dispose();
      chartRef.current = null;
    };
  }, [containerRef]);

  useEffect(() => {
    if (chartRef.current) {
      chartRef.current.setOption(optionRef.current(readChartTheme()), { notMerge: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps]);
}
