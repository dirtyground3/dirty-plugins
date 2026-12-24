import { charts, React } from "../runtime";
import { themeColor } from "../settings";
import type { ChartInstance, ChartOption, StatsChartDependencies, StatsChartDescriptor } from "../types";

/**
 * Native ECharts events belong to the chart and are released by dispose().
 * The adapter owns browser listeners, observers and the export reference.
 * @param {StatsChartDescriptor} descriptor
 * @param {StatsChartDependencies} dependencies
 */
export function mountChart(descriptor: StatsChartDescriptor, dependencies: StatsChartDependencies) {
  let chart: ChartInstance | null = null,
    observer: ResizeObserver | null = null,
    disposed = false;
  function resize() {
    if (!chart || chart.isDisposed()) return;
    chart.resize();
    if (descriptor.resize) descriptor.resize(chart);
  }
  function cleanup() {
    if (disposed) return;
    disposed = true;
    if (observer) observer.disconnect();
    dependencies.events.removeEventListener("resize", resize);
    try {
      if (chart && descriptor.beforeDispose) descriptor.beforeDispose(chart);
    } finally {
      try {
        if (chart) chart.dispose();
      } finally {
        if (descriptor.chartRef) descriptor.chartRef.current = null;
      }
    }
  }
  try {
    if (descriptor.beforeInit) descriptor.beforeInit();
    chart = dependencies.init(descriptor.node, { renderer: "canvas" });
    if (descriptor.chartRef) descriptor.chartRef.current = chart;
    descriptor.configure(chart);
    if (dependencies.Observer) {
      observer = new dependencies.Observer(resize);
      observer.observe(descriptor.node);
    }
    dependencies.events.addEventListener("resize", resize);
  } catch (error) {
    cleanup();
    // Keep the original host error, including errors from another JS realm.
    descriptor.onError(error as Error);
  }
  return cleanup;
}

/** Spreads settled node positions over the whole chart, whatever shape the simulation gave them. */
export function fitPositions(positions: number[][], width: number, height: number) {
  const span = (axis: number, size: number) => {
    const values = positions.map(position => position[axis]),
      low = values.reduce((min, value) => Math.min(min, value), Infinity),
      high = values.reduce((max, value) => Math.max(max, value), -Infinity);
    return (value: number) => (high > low ? ((value - low) / (high - low)) * size : size / 2);
  };
  const x = span(0, width),
    y = span(1, height);
  return positions.map(position => [x(position[0]), y(position[1])]);
}

const SETTLE_CHECK_MS = 300;
/** Large graphs drift for half a minute; their shape is clear long before that. */
const MAX_SETTLE_CHECKS = 15;

/**
 * ECharts draws a force layout where the simulation leaves it, often beyond the chart.
 * Once the nodes stop moving, or after a few seconds, this keeps their positions, scaled to fill the chart.
 * Panning or zooming before that leaves the view to the user.
 */
export function pinForceLayout(chart: ChartInstance, series: ChartOption, apply: (option: ChartOption) => void) {
  let timer = 0,
    checks = 0,
    previous: number[][] = [];
  function stop() {
    window.clearTimeout(timer);
    chart.off("graphroam", stop);
  }
  function check() {
    if (chart.isDisposed()) return;
    const nodes = chart.getModel().getSeriesByIndex(0).getData();
    const positions: number[][] = series.data.map((_node: unknown, index: number) =>
      Array.from(nodes.getItemLayout(index) || []),
    );
    const settled = positions.every(
      (position, index) =>
        previous[index] && Math.hypot(position[0] - previous[index][0], position[1] - previous[index][1]) < 2,
    );
    // The simulation hardly advances in a hidden tab, so that time does not count.
    if (!window.document?.hidden) checks += 1;
    if (!settled && checks < MAX_SETTLE_CHECKS) {
      previous = positions;
      timer = window.setTimeout(check, SETTLE_CHECK_MS);
      return;
    }
    stop();
    const fitted = fitPositions(positions, chart.getWidth(), chart.getHeight());
    apply({
      series: [
        {
          layout: "none",
          zoom: 0.94,
          data: series.data.map((node: ChartOption, index: number) => ({
            ...node,
            x: fitted[index][0],
            y: fitted[index][1],
          })),
        },
      ],
    });
  }
  chart.on("graphroam", stop);
  timer = window.setTimeout(check, SETTLE_CHECK_MS);
  return stop;
}

/** ECharts with reduced motion honored and exports on the current theme background. */
export function initStatsChart(node: HTMLElement, options?: ChartOption) {
  if (!charts) throw new Error("The chart library is not loaded. Reload the Stash page.");
  const chart = charts.init(node, null, options || { renderer: "canvas" }),
    setOption = chart.setOption.bind(chart),
    getDataURL = chart.getDataURL.bind(chart);
  let stopPinning: (() => void) | null = null;
  chart.setOption = (option, replace) => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) option.animation = false;
    setOption(option, replace);
    const series = option.series?.[0];
    if (series?.layout !== "force") return;
    stopPinning?.();
    stopPinning = pinForceLayout(chart, series, setOption);
  };
  chart.getDataURL = options => getDataURL({ ...options, backgroundColor: themeColor("bg") });
  return chart;
}

/** Calls back with the axis values of every click inside the axes, but not at the end of a drag. */
export function onPlotClick(chart: ChartInstance, callback: (value: number[]) => void) {
  let pressed: number[] | null = null;
  const zr = chart.getZr();
  zr.on("mousedown", event => {
    pressed = [event.offsetX, event.offsetY];
  });
  zr.on("click", event => {
    const pixel = [event.offsetX, event.offsetY];
    if (pressed && Math.hypot(pixel[0] - pressed[0], pixel[1] - pressed[1]) > 5) return;
    if (!chart.containPixel({ gridIndex: 0 }, pixel)) return;
    const value = chart.convertFromPixel({ gridIndex: 0 }, pixel);
    if (value && Number.isFinite(value[0])) callback(value);
  });
}

/** @param {() => StatsChartDescriptor | undefined} describe @param {unknown[]} keys */
export function useChart(describe: () => StatsChartDescriptor | undefined, keys: unknown[]) {
  React.useEffect(() => {
    const descriptor = describe();
    if (descriptor)
      return mountChart(descriptor, {
        init: initStatsChart,
        events: window,
        Observer: typeof ResizeObserver === "function" ? ResizeObserver : undefined,
      });
  }, keys);
}
