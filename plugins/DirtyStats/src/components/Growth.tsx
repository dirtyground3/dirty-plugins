import { ChartPage, SettingCheck, SettingSelect, useChartPage, usePageChart } from "./ChartPage";
import { StatsState } from "./Primitives";
import { growthOption } from "../domain/chartOptions";
import { fetchCapacity } from "../domain/data";
import {
  aggregateGrowth,
  forecastGrowth,
  formatBytes,
  growthBucket,
  growthBucketEnd,
  growthDataZoomRange,
  periodGrowth,
  scenesInPeriod,
} from "../domain/growth";
import { React } from "../runtime";
import { themeColor, useStatsSetting } from "../settings";
import type * as R from "react";
import type { PageProps } from "../props";
import type { Capacity, ChartOption, StatsPerformer, StatsScene } from "../types";

const DATE_BASES: Record<string, { option: string; label: string }> = {
  created_at: { option: "Created at", label: "scene creation date" },
  mod_time: { option: "File modified at", label: "file modification date" },
  scene_date: { option: "Scene date", label: "scene date" },
};
const GROUPINGS: Record<string, string> = { day: "Day", month: "Month", year: "Year" };
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

export function GrowthPage(props: PageProps): R.ReactElement | null {
  const [dateBasis] = useStatsSetting("growthDateBasis");
  const [grouping] = useStatsSetting("growthGrouping");
  const [showCapacity] = useStatsSetting("growthShowCapacity");
  const [showForecast] = useStatsSetting("growthShowForecast");
  // The selection is a period: a first click sets the anchor, the second completes the period.
  const page = useChartPage<StatsScene & StatsPerformer, number[]>({
    filter: props.filter,
    entity: "scenes",
    query:
      "query DirtyStatsGrowth($filter:FindFilterType!,$sceneFilter:SceneFilterType){findScenes(filter:$filter,scene_filter:$sceneFilter){count scenes{id created_at date files{id size mod_time}}}}",
    resetOn: [dateBasis, grouping],
  });
  const { rows: scenes, loading, error, chartRef, chartTheme, selected: period, setSelected: setPeriod } = page;
  const [anchor, setAnchor] = React.useState<number | null>(null);
  const periodZoomRef = React.useRef<number[] | null>(null);
  const [capacity, setCapacity] = React.useState<Capacity | null>(null);
  const [capacityError, setCapacityError] = React.useState("");
  React.useEffect(() => {
    let active = true;
    setCapacity(null);
    setCapacityError("");
    fetchCapacity()
      .then(result => {
        if (active) setCapacity(result);
      })
      .catch(err => {
        if (active) setCapacityError(err.message);
      });
    return () => {
      active = false;
    };
  }, [page.refreshes]);
  const selectionRef = React.useRef<((day: number) => void) | null>(null);
  function rememberPeriodZoom() {
    const chart = chartRef.current;
    periodZoomRef.current = chart && chart.getOption ? growthDataZoomRange(chart.getOption()) : null;
  }
  selectionRef.current = (day: number) => {
    rememberPeriodZoom();
    day = growthBucket(day, grouping);
    if (anchor == null) {
      setPeriod(null);
      setAnchor(day);
    } else {
      setPeriod([Math.min(anchor, day), growthBucketEnd(Math.max(anchor, day), grouping)]);
      setAnchor(null);
    }
  };
  React.useEffect(() => {
    setAnchor(null);
  }, [page.queryKey, dateBasis, grouping]);
  const selectedScenes = React.useMemo(() => scenesInPeriod(scenes, dateBasis, period), [scenes, dateBasis, period]);
  const stats = React.useMemo(() => aggregateGrowth(scenes, null, dateBasis, grouping), [scenes, dateBasis, grouping]);
  const daily = React.useMemo(() => aggregateGrowth(scenes, null, dateBasis), [scenes, dateBasis]);
  const forecast = React.useMemo(
    () => forecastGrowth(daily, capacity && capacity.total, null, period),
    [daily, capacity, period],
  );
  usePageChart(
    page,
    {
      shown: true,
      option: () => growthOption(stats, grouping),
      clicks: chart => {
        let pointerDown: number[] | null = null;
        const zr = chart.getZr();
        zr.on("mousedown", event => {
          pointerDown = [event.offsetX, event.offsetY];
        });
        zr.on("click", event => {
          const pixel = [event.offsetX, event.offsetY];
          if (pointerDown && Math.hypot(pixel[0] - pointerDown[0], pixel[1] - pointerDown[1]) > 5) return;
          if (!stats.points.length || !chart.containPixel({ gridIndex: 0 }, pixel)) return;
          const value = chart.convertFromPixel({ gridIndex: 0 }, pixel);
          if (!value || !Number.isFinite(value[0])) return;
          const day =
            Math.floor(
              Math.max(stats.points[0][0], Math.min(stats.points[stats.points.length - 1][0], value[0])) / 86400000,
            ) * 86400000;
          selectionRef.current?.(day);
        });
      },
      beforeDispose: chart => {
        const zoom = chart.getOption ? growthDataZoomRange(chart.getOption()) : null;
        if (zoom) periodZoomRef.current = zoom;
      },
    },
    [stats],
  );
  React.useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const preservedZoom = periodZoomRef.current;
    const capacityLine: ChartOption[] =
      showCapacity && capacity && capacity.total > 0
        ? [
            {
              yAxis: capacity.total,
              lineStyle: { color: themeColor("muted"), type: "dashed" },
              label: {
                show: true,
                position: "insideEndTop",
                color: themeColor("text"),
                fontSize: 10,
                formatter: (capacity.errors.length ? "Known capacity: " : "Capacity: ") + formatBytes(capacity.total),
              },
            },
          ]
        : [];
    chart.setOption({
      yAxis: {
        max:
          capacityLine.length || (showForecast && forecast.points)
            ? Math.max(stats.bytes, capacity!.total) * 1.05
            : null,
      },
      series: [
        {
          markLine: {
            silent: true,
            symbol: "none",
            label: { show: false },
            lineStyle: { color: themeColor("accent"), type: "dashed" },
            data: capacityLine.concat(anchor == null ? [] : [{ xAxis: anchor }]),
          },
          markArea: {
            silent: true,
            label: { show: false },
            itemStyle: { color: themeColor("accent"), opacity: 0.2 },
            data: period ? [[{ xAxis: period[0] }, { xAxis: period[1] + 86400000 }]] : [],
          },
        },
        {
          name: "Forecast",
          type: "line",
          showSymbol: false,
          lineStyle: { color: themeColor("accent"), type: "dashed", width: 2 },
          itemStyle: { color: themeColor("accent") },
          data: showForecast && forecast.points ? forecast.points : [],
        },
      ],
    });
    if (preservedZoom && chart.dispatchAction) {
      const zooms = (chart.getOption().dataZoom || []).map((_zoom: unknown, index: number) => ({
        dataZoomIndex: index,
        startValue: preservedZoom[0],
        endValue: preservedZoom[1],
      }));
      if (zooms.length) chart.dispatchAction({ type: "dataZoom", silent: true, batch: zooms });
    }
    periodZoomRef.current = null;
  }, [period, anchor, stats, loading, error, capacity, showCapacity, showForecast, forecast, chartTheme]);
  const selecting = Boolean(period) || anchor != null;
  return (
    <ChartPage
      page={page}
      alwaysPanel={true}
      summary={
        loading
          ? "Loading scenes..."
          : stats.included +
            " scenes · " +
            formatBytes(stats.bytes) +
            (stats.excluded ? " · " + stats.excluded + " excluded" : "")
      }
      notice={
        capacityError && (showCapacity || showForecast) ? (
          <StatsState detail={capacityError} role="status" title="Source capacity unavailable" />
        ) : null
      }
      failure="scenes"
      label="Scene content growth"
      shown={stats.included}
      controls={
        <React.Fragment>
          <SettingSelect name="growthDateBasis" label="Date basis" format={value => DATE_BASES[value].option} />
          <SettingCheck
            name="growthShowCapacity"
            label="Show capacity"
            title={capacityError ? "Source capacity unavailable: " + capacityError : undefined}
          />
          <SettingCheck
            name="growthShowForecast"
            label="Show forecast"
            title={
              forecast.reason ||
              (forecast.reachedAt ? "Estimated capacity date: " + isoDay(forecast.reachedAt) + " (UTC)" : undefined)
            }
          />
          <SettingSelect name="growthGrouping" label="Group by" format={value => GROUPINGS[value]} />
          {!loading && !error && selecting ? (
            <span className="dirty-stats-period-status" role="status">
              {period
                ? isoDay(period[0]) +
                  " to " +
                  isoDay(period[1]) +
                  " (UTC) · " +
                  formatBytes(periodGrowth(stats.points, period)) +
                  " added · " +
                  selectedScenes.length +
                  " scenes"
                : "Start: " + isoDay(anchor!) + " (UTC). Click the end date to complete the period."}
            </span>
          ) : null}
        </React.Fragment>
      }
      filename={"DirtyStats-content-growth-" + dateBasis + ".png"}
      image={"Cumulative scene file size over time, grouped by " + DATE_BASES[dateBasis].label + " in UTC."}
      empty={<StatsState title="No scenes with a valid selected date and file size match these filters." />}
      scenes={selectedScenes}
      selecting={selecting}
      clear={() => {
        rememberPeriodZoom();
        setPeriod(null);
        setAnchor(null);
      }}
      clearLabel="Clear period"
    />
  );
}
