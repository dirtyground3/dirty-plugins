import { PerformerCardWidget } from "./Cards";
import { Chart, State, axes, metric, widgetHeader } from "./Chart";
import { highlightsWidget } from "./Highlights";
import { careersWidget } from "./Careers";
import { discoverWidget } from "./Discover";
import { missingWidget } from "./Missing";
import { skimWidget } from "./Skim";
import { upgradesWidget } from "./Upgrades";
import { playActivityWidget } from "./Plays";
import { LibraryTotals } from "./Totals";
import { docsCaptureEnabled } from "../domain/filters";
import { aggregateAges, aggregateBirthdays, scenesAtAge } from "../domain/ages";
import { formatCount, formatShare } from "../domain/totals";
import {
  aggregate,
  aggregateConstellation,
  aggregateCountRating,
  aggregatePerformerSceneRatings,
  aggregateQualityEfficiency,
  aggregateRatings,
  aggregateScatter,
  aggregateStudioTree,
  aggregateStudios,
  aggregateTagClusters,
  aggregateTagDna,
  birthdayDayLabel,
  constellationLayout,
  constellationScenes,
  countRatingLabel,
  countryIndex,
  countryPerformers,
  originMapOption,
  qualityEfficiencySeriesData,
  ratingBars,
  sceneRating,
  studioPath,
  tagBarSeriesData,
  tagDnaMetricLabel,
  tagDnaScenes,
  tagDnaSeriesData,
} from "../domain/analytics";
import { WIDGETS, contentSize, resourceKey } from "../domain/dashboard";
import {
  performerSceneRatingSeriesData,
  ratingOption,
  studioTreeOption,
  tagBarOption,
  tagClusterOption,
} from "../domain/chartOptions";
import {
  aggregateGrowth,
  forecastGrowth,
  formatBytes,
  growthAxis,
  growthBucket,
  growthBucketEnd,
  scenesInPeriod,
} from "../domain/growth";
import { React, world } from "../runtime";
import { themeColor } from "../settings";
import type * as R from "react";
import type {
  BirthdayEntry,
  Capacity,
  ChartEvent,
  ChartOption,
  DashboardSelection,
  DashboardWidgetModel,
  ResourceState,
  StatsPerformer,
  StatsScene,
} from "../types";
type StatsEntity = StatsScene & StatsPerformer;
type Select = ((selection: DashboardSelection) => void) | undefined;
/** Opens what a click on a chart points at, if it points at anything. */
function show(select: Select, entity: DashboardSelection["entity"], title: string, rows: Array<{ id: string }>) {
  const ids = Array.from(new Set(rows.map(row => String(row.id))));
  if (ids.length) select?.({ entity, title, ids });
}
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
export function ratingWidget(
  items: StatsEntity[],
  widget: DashboardWidgetModel,
  entity: string,
  select?: Select,
): R.ReactElement | null {
  const stats = aggregateRatings(items, widget.options.rounding);
  const rated = stats.rows.filter(row => row.name !== "Unrated").reduce((sum, row) => sum + row.value, 0);
  const plural = entity + "s";
  const bars = ratingBars(stats.rows, widget.options.rounding, false);
  const base = ratingOption(bars, stats.total, plural);
  const option: ChartOption = {
    ...base,
    backgroundColor: "transparent",
    grid: { ...base.grid, left: 2, right: 2, top: 20, bottom: 2 },
  };
  return (
    <React.Fragment>
      {widgetHeader(widget, metric(plural, stats.total), metric("rated", formatShare(rated, stats.total)))}
      {bars.length ? (
        <Chart
          option={option}
          label={entity + " rating distribution"}
          onPlot={([index]) =>
            show(
              select,
              entity === "scene" ? "scenes" : "performers",
              (entity === "scene" ? "Scenes" : "Performers") + " rated " + bars[index]?.name + "/10",
              items.filter(item => sceneRating(item, widget.options.rounding) === bars[index]?.name),
            )
          }
        />
      ) : (
        <State title={"No rated " + plural} detail="Ratings you give in Stash will show here." />
      )}
    </React.Fragment>
  );
}

export function originWidget(
  performers: StatsPerformer[],
  widget: DashboardWidgetModel,
  select?: Select,
): R.ReactElement | null {
  const countries = countryIndex(world ? world.features : []);
  const stats = aggregate(performers, countries);
  if (!world)
    return (
      <State
        title="World map unavailable"
        detail="The bundled map data could not be loaded. Reload the Stash page."
        role="alert"
      />
    );
  const option: ChartOption = originMapOption(stats, world.features, {
    map: "dirtyStatsDashboardWorld",
    showLegend: widget.size === "large",
    showNumbers: widget.size === "large" && widget.options.showNumbers,
    roam: widget.size === "large",
  });
  return (
    <React.Fragment>
      {widget.size !== "small"
        ? widgetHeader(
            widget,
            metric("performers", stats.total),
            metric("countries", stats.rows.length),
            metric("top country", stats.rows.length ? stats.rows[0].name : "—"),
          )
        : null}
      <Chart
        option={option}
        map={true}
        label="Performer origin world map. Hover a country for its exact count."
        onSelect={event =>
          event.name &&
          show(select, "performers", "Performers from " + event.name, countryPerformers(performers, event.name))
        }
      />
    </React.Fragment>
  );
}

const GROWTH_TITLES: Record<string, string> = {
  created_at: "Scenes added in ",
  mod_time: "Files modified in ",
  scene_date: "Scenes from ",
};
export function growthWidget(
  scenes: StatsScene[],
  capacity: Capacity | null,
  widget: DashboardWidgetModel,
  capacityError?: string,
  select?: Select,
): R.ReactElement | null {
  const stats = aggregateGrowth(scenes, null, widget.options.dateBasis, widget.options.grouping);
  const daily = aggregateGrowth(scenes, null, widget.options.dateBasis, "day");
  const forecast = forecastGrowth(daily, capacity && capacity.total);
  const showCapacity = widget.options.showCapacity && capacity && capacity.total > 0,
    showForecast = widget.options.showForecast && forecast.points;
  const option: ChartOption = {
    backgroundColor: "transparent",
    useUTC: true,
    grid: {
      left: 8,
      right: 14,
      top: 12,
      bottom: widget.size === "large" ? 45 : 20,
      containLabel: widget.size !== "small",
    },
    tooltip: { trigger: "axis", renderMode: "richText", valueFormatter: formatBytes },
    xAxis: {
      type: "time",
      axisLabel: { show: widget.size !== "small", color: themeColor("muted"), hideOverlap: true },
      axisLine: { lineStyle: { color: themeColor("border") } },
    },
    yAxis: {
      type: "value",
      min: 0,
      ...growthAxis(showCapacity || showForecast ? Math.max(stats.bytes, capacity!.total) : stats.bytes),
      axisLabel: {
        show: widget.size !== "small",
        color: themeColor("muted"),
        formatter: formatBytes,
      },
      splitLine: { show: widget.size !== "small", lineStyle: { color: themeColor("grid") } },
    },
    dataZoom: widget.size === "large" ? [{ type: "inside" }, { type: "slider", bottom: 5, height: 16 }] : [],
    series: [
      {
        type: "line",
        step: "end",
        showSymbol: false,
        lineStyle: { color: themeColor("primary"), width: 2 },
        areaStyle: { color: themeColor("primary"), opacity: 0.15 },
        data: stats.points,
        markLine: {
          silent: true,
          symbol: "none",
          data: showCapacity
            ? [
                {
                  yAxis: capacity.total,
                  label: {
                    position: "insideStartTop",
                    color: themeColor("text"),
                    fontSize: 10,
                    formatter: "Capacity " + formatBytes(capacity.total),
                  },
                  lineStyle: { color: themeColor("muted"), type: "dashed" },
                },
              ]
            : [],
        },
      },
    ],
  };
  if (showForecast)
    option.series.push({
      name: "Forecast",
      type: "line",
      showSymbol: false,
      lineStyle: { color: themeColor("accent"), type: "dashed", width: 2 },
      data: forecast.points,
    });
  return (
    <React.Fragment>
      {widgetHeader(
        widget,
        metric("library size", formatBytes(stats.bytes)),
        metric("included scenes", stats.included),
        widget.size === "large" && widget.options.showForecast && forecast.reachedAt
          ? metric("capacity estimate", new Date(forecast.reachedAt).toISOString().slice(0, 10))
          : stats.excluded
            ? metric("excluded", stats.excluded)
            : null,
      )}
      {capacityError && (widget.options.showCapacity || widget.options.showForecast) ? (
        <State title="Source capacity unavailable" detail={capacityError} />
      ) : null}
      {stats.points.length ? (
        <Chart
          option={option}
          label="Cumulative content growth"
          onPlot={([time]) => {
            const { dateBasis, grouping } = widget.options;
            // A month can be a pixel wide, so a click means the nearest one with content. The forecast has none.
            const nearest = stats.points.reduce((best, point) =>
              Math.abs(point[0] - time) < Math.abs(best[0] - time) ? point : best,
            )[0];
            if (time > stats.points[stats.points.length - 1][0]) return;
            const start = growthBucket(nearest, grouping);
            const name = new Date(start)
              .toISOString()
              .slice(0, grouping === "year" ? 4 : grouping === "month" ? 7 : 10);
            const period = [start, growthBucketEnd(start, grouping)];
            show(select, "scenes", GROWTH_TITLES[dateBasis] + name, scenesInPeriod(scenes, dateBasis, period));
          }}
        />
      ) : (
        <State title="No dated content" detail="No files have usable dates and sizes." />
      )}
    </React.Fragment>
  );
}

export function ageWidget(scenes: StatsScene[], widget: DashboardWidgetModel, select?: Select): R.ReactElement | null {
  const stats = aggregateAges(scenes);
  const summary = [];
  if (widget.options.showSceneCount) summary.push(metric("scenes", stats.countedScenes));
  if (widget.options.showModeAge)
    summary.push(
      metric(
        "mode age",
        stats.modeAge == null ? "—" : stats.modeAge,
        stats.modeCount ? formatCount(stats.modeCount) + " scenes" : "",
      ),
    );
  if (widget.options.showMedianAge)
    summary.push(metric("median age", stats.medianAge == null ? "—" : Number(stats.medianAge.toFixed(1))));
  if (widget.options.showAverageAge)
    summary.push(metric("average age", stats.averageAge == null ? "—" : Number(stats.averageAge.toFixed(1))));
  const option: ChartOption = {
    backgroundColor: "transparent",
    grid: {
      left: 8,
      right: 8,
      top: 8,
      bottom: widget.size === "large" ? 38 : 18,
      containLabel: widget.size !== "small",
    },
    tooltip: { trigger: "axis", renderMode: "richText" },
    xAxis: {
      type: "category",
      name: widget.size === "large" ? "Age" : "",
      data: stats.rows.map(row => row.age),
      axisLabel: { show: widget.size !== "small", color: themeColor("muted"), interval: "auto" },
      axisLine: { lineStyle: { color: themeColor("border") } },
    },
    yAxis: {
      type: "value",
      name: widget.size === "large" ? "Scenes" : "",
      minInterval: 1,
      axisLabel: { show: widget.size !== "small", color: themeColor("muted") },
      splitLine: { show: widget.size !== "small", lineStyle: { color: themeColor("grid") } },
    },
    dataZoom: widget.size === "large" ? [{ type: "inside" }] : [],
    series: [{ type: "bar", data: stats.rows.map(row => row.count), itemStyle: { color: themeColor("primary") } }],
  };
  return (
    <React.Fragment>
      {summary.length ? widgetHeader(widget, ...summary) : null}
      {stats.rows.length ? (
        <Chart
          option={option}
          label="Scenes by performer age at scene date"
          onPlot={([index]) => {
            const row = stats.rows[index];
            if (row) show(select, "scenes", "Scenes with a performer aged " + row.age, scenesAtAge(scenes, row.age));
          }}
        />
      ) : (
        <State title="No age data" detail="Scene dates and full performer birthdates are required." />
      )}
    </React.Fragment>
  );
}

export function scatterWidget(
  points: ChartOption[],
  widget: DashboardWidgetModel,
  names: string[],
  highlighted: number | null,
  entity: DashboardSelection["entity"],
  select?: Select,
): R.ReactElement | null {
  const chartAxes = axes(widget.size, names[0], names[1]);
  const option: ChartOption = {
    backgroundColor: "transparent",
    grid: chartAxes.grid,
    xAxis: chartAxes.xAxis,
    yAxis: chartAxes.yAxis,
    tooltip: { trigger: "item", renderMode: "richText" },
    series: [
      {
        type: "scatter",
        symbolSize: widget.size === "small" ? 5 : 8,
        progressive: 4000,
        data: points,
        itemStyle: { color: themeColor("primary"), opacity: 0.75 },
      },
    ],
  };
  return (
    <React.Fragment>
      {widgetHeader(
        widget,
        metric("points", points.length),
        highlighted != null ? metric("highlighted", highlighted) : null,
      )}
      {points.length ? (
        <Chart
          option={option}
          label={names[0] + " versus " + names[1]}
          onSelect={event => show(select, entity, event.data.name, [event.data])}
        />
      ) : (
        <State title="No rated data" detail="No matching records contain the required values." />
      )}
    </React.Fragment>
  );
}

export function performerScatterWidget(
  performers: StatsPerformer[],
  widget: DashboardWidgetModel,
  select?: Select,
): R.ReactElement | null {
  const stats = aggregateScatter(performers, widget.options.minRating, widget.options.maxScenes);
  const points = stats.points.map(point => ({
    id: point.id,
    name: point.name,
    value: [point.rating, point.scenes],
    itemStyle: { color: point.highlight ? themeColor("accent") : themeColor("primary") },
  }));
  return scatterWidget(points, widget, ["Rating", "Scenes"], stats.highlights, "performers", select);
}

export function performerSceneRatingsWidget(
  performers: StatsPerformer[],
  widget: DashboardWidgetModel,
  select?: Select,
): R.ReactElement | null {
  const stats = aggregatePerformerSceneRatings(performers);
  const chartAxes = axes(widget.size, "Performer rating (out of 10)", "Average scene rating (out of 10)");
  const option: ChartOption = {
    backgroundColor: "transparent",
    grid: chartAxes.grid,
    xAxis: { ...chartAxes.xAxis, min: 0, max: 10 },
    yAxis: { ...chartAxes.yAxis, min: 0, max: 10 },
    tooltip: {
      trigger: "item",
      renderMode: "richText",
      formatter: (p: ChartEvent) =>
        p.data.name +
        "\nPerformer rating " +
        p.value[0] +
        "/10\nAverage scene rating " +
        p.value[1].toFixed(2) +
        "/10\n" +
        p.data.ratedScenes +
        " rated scenes",
    },
    series: [
      {
        type: "scatter",
        symbolSize: widget.size === "small" ? 5 : 8,
        progressive: 4000,
        data: performerSceneRatingSeriesData(stats, null),
        markLine: {
          silent: true,
          symbol: "none",
          label: { show: false },
          lineStyle: { type: "dotted", color: themeColor("accent"), width: 1.5 },
          data: [[{ coord: [0, 0] }, { coord: [10, 10] }]],
        },
      },
    ],
  };
  return (
    <React.Fragment>
      {widgetHeader(widget, metric("performers", stats.points.length))}
      {stats.points.length ? (
        <Chart
          option={option}
          label="Performer rating versus average scene rating"
          onSelect={event => show(select, "performers", event.data.name, [event.data])}
        />
      ) : (
        <State title="No rated data" detail="Performers need both a rating and at least one rated scene." />
      )}
    </React.Fragment>
  );
}

export function countRatingWidget(
  scenes: StatsScene[],
  widget: DashboardWidgetModel,
  select?: Select,
): R.ReactElement | null {
  const stats = aggregateCountRating(scenes, widget.options.metric);
  const points = stats.points.map(point => ({ id: point.id, name: point.title, value: [point.rating, point.count] }));
  return scatterWidget(
    points,
    widget,
    ["Scene rating", countRatingLabel(widget.options.metric)],
    null,
    "scenes",
    select,
  );
}

export function qualityEfficiencyWidget(
  scenes: StatsScene[],
  widget: DashboardWidgetModel,
  select?: Select,
): R.ReactElement | null {
  const stats = aggregateQualityEfficiency(scenes);
  const chartAxes = axes(widget.size, "Minutes per GiB", "Scene rating");
  chartAxes.yAxis.max = 10;
  const bestEfficiency = stats.points.reduce((best, point) => Math.max(best, point.efficiency), 0);
  const option: ChartOption = {
    backgroundColor: "transparent",
    grid: chartAxes.grid,
    xAxis: chartAxes.xAxis,
    yAxis: chartAxes.yAxis,
    tooltip: {
      trigger: "item",
      renderMode: "richText",
      formatter: (p: ChartEvent) =>
        p.data.title +
        "\nRating " +
        p.value[1].toFixed(1) +
        "/10\n" +
        p.value[0].toFixed(1) +
        " min/GiB\n" +
        formatBytes(p.data.bytes),
    },
    series: [{ name: "Scenes", type: "scatter", progressive: 4000, data: qualityEfficiencySeriesData(stats) }],
  };
  return (
    <React.Fragment>
      {widgetHeader(
        widget,
        metric("comparable scenes", stats.points.length),
        metric("best efficiency", bestEfficiency ? bestEfficiency.toFixed(1) + " min/GiB" : "—"),
      )}
      {stats.points.length ? (
        <Chart
          option={option}
          label="Scene quality versus storage efficiency; bubble area represents file size"
          onSelect={event => show(select, "scenes", event.data.title, [event.data])}
        />
      ) : (
        <State title="No comparable scenes" detail="A rating plus file size and duration are required." />
      )}
    </React.Fragment>
  );
}

export function studioTreeWidget(
  scenes: StatsScene[],
  widget: DashboardWidgetModel,
  select?: Select,
): R.ReactElement | null {
  const stats = aggregateStudioTree(scenes);
  const option = studioTreeOption(stats.nodes, stats.total);
  const [series] = option.series;
  return (
    <React.Fragment>
      {widgetHeader(widget, metric("studios", stats.studios), metric("scenes", stats.total))}
      {stats.nodes.length ? (
        <Chart
          option={{
            ...option,
            backgroundColor: "transparent",
            // The full view zooms into a studio; here a click opens its scenes.
            series: [{ ...series, nodeClick: false, label: { ...series.label, show: widget.size === "large" } }],
          }}
          label="Multi-level pie chart of scenes per studio"
          onSelect={event =>
            show(
              select,
              "scenes",
              "Scenes from " + event.name,
              scenes.filter(scene => studioPath(scene.studio).some(studio => studio.id === event.data?.id)),
            )
          }
        />
      ) : (
        <State title="No studios" detail="None of the matching scenes has a studio." />
      )}
    </React.Fragment>
  );
}

export function studioWidget(
  scenes: StatsScene[],
  widget: DashboardWidgetModel,
  select?: Select,
): R.ReactElement | null {
  const stats = aggregateStudios(scenes);
  const points = stats.points.filter(point => point.rating != null && point.scenes >= widget.options.minScenes);
  const maxBytes = Math.max.apply(null, [1].concat(points.map(point => point.bytes)));
  const data = points.map(point => ({
    id: point.id,
    name: point.name,
    bytes: point.bytes,
    value: [point.scenes, Math.round(point.rating! * 10) / 10],
    symbolSize: 8 + 28 * Math.sqrt(point.bytes / maxBytes),
  }));
  const chartAxes = axes(widget.size, "Scenes", "Average rating");
  chartAxes.yAxis.max = 10;
  const option: ChartOption = {
    backgroundColor: "transparent",
    grid: chartAxes.grid,
    xAxis: chartAxes.xAxis,
    yAxis: chartAxes.yAxis,
    tooltip: {
      trigger: "item",
      renderMode: "richText",
      formatter: (p: ChartEvent) =>
        p.name + "\n" + formatCount(p.value[0]) + " scenes\nRating " + p.value[1] + "/10\n" + formatBytes(p.data.bytes),
    },
    series: [
      {
        type: "scatter",
        data,
        label: {
          show: widget.size === "large" && points.length <= 20,
          formatter: "{b}",
          color: themeColor("text"),
          position: "right",
        },
        itemStyle: { color: themeColor("primary"), opacity: 0.8 },
      },
    ],
  };
  return (
    <React.Fragment>
      {widgetHeader(widget, metric("studios", points.length), metric("scene storage", formatBytes(stats.totalBytes)))}
      {data.length ? (
        <Chart
          option={option}
          label="Studio scene count versus average rating"
          onSelect={event =>
            show(
              select,
              "scenes",
              "Scenes from " + event.name,
              scenes.filter(scene => String(scene.studio?.id) === event.data.id),
            )
          }
        />
      ) : (
        <State title="No rated studios" detail="No studios meet this widget's minimum scene count." />
      )}
    </React.Fragment>
  );
}

export function tagDnaWidget(
  scenes: StatsScene[],
  widget: DashboardWidgetModel,
  select?: Select,
): R.ReactElement | null {
  const stats = aggregateTagDna(scenes);
  const data = tagDnaSeriesData(stats, widget.options.metric, widget.options.maxTags, null);
  const view = widget.options.view;
  const bars = view === "bars" ? tagBarSeriesData(stats, widget.options.maxTags, null) : null;
  const treemap: ChartOption = {
    backgroundColor: "transparent",
    tooltip: {
      trigger: "item",
      renderMode: "richText",
      formatter: (p: ChartEvent) => {
        const metric =
          widget.options.metric === "play_count"
            ? "Views per scene " + p.data.playsPerScene.toFixed(1)
            : p.data.rating == null
              ? "No rated scenes"
              : "Average rating " + p.data.rating.toFixed(1) + "/10";
        return p.name + "\n" + formatCount(p.value) + " scene" + (p.value === 1 ? "" : "s") + "\n" + metric;
      },
    },
    series: [
      {
        type: "treemap",
        roam: widget.size === "large",
        nodeClick: false,
        breadcrumb: { show: false },
        top: 2,
        right: 2,
        bottom: 2,
        left: 2,
        squareRatio: 1.1,
        label: {
          show: true,
          color: "#fff",
          textBorderColor: "rgba(0,0,0,.5)",
          textBorderWidth: 2,
          overflow: "truncate",
          formatter: widget.size === "small" ? "{b}" : "{b}\n{c}",
        },
        emphasis: { itemStyle: { borderColor: "#fff", borderWidth: 3 } },
        data,
      },
    ],
  };
  const compactLimit = widget.size === "small" ? 30 : widget.size === "medium" ? 60 : 0;
  const clusterLimit = compactLimit
    ? Math.min(compactLimit, Number(widget.options.maxTags) || compactLimit)
    : widget.options.maxTags;
  const option: ChartOption =
    view === "clusters"
      ? {
          ...tagClusterOption(aggregateTagClusters(scenes, stats, clusterLimit), widget.size === "large"),
          backgroundColor: "transparent",
        }
      : bars
        ? {
            ...tagBarOption(bars, widget.size === "small" ? 6 : widget.size === "medium" ? 10 : 25),
            backgroundColor: "transparent",
          }
        : treemap;
  return (
    <React.Fragment>
      {widgetHeader(
        widget,
        metric("tags", stats.tags),
        metric("tagged scenes", stats.taggedScenes),
        widget.size === "large" ? metric("untagged", stats.untaggedScenes) : null,
      )}
      {(bars || data).length ? (
        <Chart
          option={option}
          label={
            view === "clusters"
              ? "Tag DNA cluster plot of tags that often appear on the same scenes"
              : bars
                ? "Tag DNA bar chart of average rating, colored by scene count"
                : "Tag DNA treemap sized by scene count and colored by " +
                  tagDnaMetricLabel(widget.options.metric).toLowerCase()
          }
          onSelect={event => {
            if (event.data?.id)
              show(select, "scenes", "Scenes tagged " + event.name, tagDnaScenes(scenes, event.data.id));
          }}
        />
      ) : (
        <State
          title={bars ? "No rated tags" : "No tagged scenes"}
          detail={bars ? "No matching tag has a rated scene." : "No matching scenes contain tags."}
        />
      )}
    </React.Fragment>
  );
}

export function constellationWidget(
  scenes: StatsScene[],
  widget: DashboardWidgetModel,
  select?: Select,
): R.ReactElement | null {
  const configuredLimit = Number(widget.options.maxPerformers);
  const limit =
    configuredLimit === 0
      ? 0
      : widget.size === "small"
        ? Math.min(30, configuredLimit)
        : widget.size === "medium"
          ? Math.min(60, configuredLimit)
          : configuredLimit;
  const stats = aggregateConstellation(scenes, limit, widget.options.minShared);
  const largest = Math.max.apply(null, [1].concat(stats.nodes.map(node => node.value)));
  const layout = constellationLayout(stats.nodes.length);
  const scale = widget.size === "small" ? 0.4 : widget.size === "medium" ? 0.55 : 0.75;
  const option: ChartOption = {
    backgroundColor: "transparent",
    tooltip: { trigger: "item", renderMode: "richText" },
    series: [
      {
        type: "graph",
        layout: "force",
        roam: widget.size === "large",
        draggable: widget.size === "large",
        // No margins: they would stretch the network when the window changes shape.
        zoom: layout.zoom * scale * 1.15,
        labelLayout: { hideOverlap: true },
        data: stats.nodes.map((node, index) => ({
          id: node.id,
          name: node.name,
          value: node.value,
          symbolSize: scale * (layout.symbolMin + layout.symbolRange * Math.sqrt(node.value / largest)),
          itemStyle: { color: node.genderColor, shadowBlur: 18 * scale, shadowColor: node.genderColor },
          label: {
            show: widget.size === "large" && index < layout.labelLimit,
            color: themeColor("text"),
            position: "right",
          },
        })),
        links: stats.links.map(link => ({
          source: link.source,
          target: link.target,
          value: link.value,
          lineStyle: {
            color: "source",
            curveness: 0.18,
            opacity: Math.min(1, layout.edgeOpacity * 2),
            width: 1 + Math.log(link.value) / Math.log(2),
          },
        })),
        force: {
          initLayout: "circular",
          repulsion: layout.repulsion,
          edgeLength: layout.edgeLength,
          // Closer than on the page, where there is room for the outliers to drift.
          gravity: layout.gravity * 4,
          layoutAnimation: true,
        },
        emphasis: { focus: "adjacency" },
      },
    ],
  };
  return (
    <React.Fragment>
      {widgetHeader(
        widget,
        metric("performers", stats.totalPerformers),
        metric("connections", stats.links.length),
        metric("scenes", stats.totalScenes),
      )}
      {stats.nodes.length ? (
        <Chart
          option={option}
          label="Cast constellation network"
          onSelect={({ data, dataType }) => {
            const ids: string[] = dataType === "edge" ? [data.source, data.target] : [data.id];
            const names = ids.map(id => stats.nodes.find(node => node.id === id)?.name);
            show(
              select,
              "scenes",
              "Scenes with " + names.join(" and "),
              constellationScenes(scenes, { ids, label: "", type: "", key: "" }),
            );
          }}
        />
      ) : (
        <State title="No cast connections" detail="No performer connections meet this widget's threshold." />
      )}
    </React.Fragment>
  );
}

export function monthCalendar(entries: BirthdayEntry[], year: number, month: number): R.ReactElement | null {
  const counts: Record<number, number> = {},
    days = new Date(Date.UTC(year, month, 0)).getUTCDate(),
    start = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(),
    cells = [];
  entries.forEach(entry => {
    if (entry.month === month) counts[entry.day] = (counts[entry.day] || 0) + 1;
  });
  for (let blank = 0; blank < start; blank += 1)
    cells.push(<span key={"b" + blank} className="dirty-stats-dashboard-calendar-blank" />);
  for (let day = 1; day <= days; day += 1)
    cells.push(
      <span
        key={day}
        className={"dirty-stats-dashboard-calendar-day" + (counts[day] ? " has-birthday" : "")}
        title={counts[day] ? counts[day] + " birthday" + (counts[day] === 1 ? "" : "s") : ""}
      >
        {day}
        {counts[day] > 1 ? <small>{counts[day]}</small> : null}
      </span>,
    );
  return (
    <section className="dirty-stats-dashboard-calendar-month" aria-label={MONTHS[month - 1] + " birthdays"}>
      <h4>{MONTHS[month - 1]}</h4>
      <div className="dirty-stats-dashboard-calendar-grid">{cells}</div>
    </section>
  );
}

function birthdayList(entries: BirthdayEntry[]) {
  const pictures = !docsCaptureEnabled(window.location.search);
  return (
    <ol className="dirty-stats-dashboard-upcoming">
      {entries.map(entry => {
        return (
          <li key={entry.id} className={entry.deceased ? "is-deceased" : ""}>
            {pictures && entry.image ? <img src={entry.image} alt="" loading="lazy" /> : null}
            <strong>{entry.name}</strong>
            <span>
              {birthdayDayLabel(entry.month, entry.day) +
                (entry.daysUntil === 0
                  ? " · today"
                  : " · " + entry.daysUntil + " day" + (entry.daysUntil === 1 ? "" : "s")) +
                (entry.deceased ? " · in memoriam" : "")}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function birthdayWidget(performers: StatsPerformer[], widget: DashboardWidgetModel): R.ReactElement | null {
  const stats = aggregateBirthdays(performers);
  const upcoming = stats.entries
    .slice()
    .sort((left, right) => left.daysUntil - right.daysUntil || left.name.localeCompare(right.name))
    .slice(0, widget.options.upcomingCount);
  const now = new Date(),
    year = now.getUTCFullYear();
  if (widget.size === "small")
    return (
      <React.Fragment>
        {widgetHeader(widget, metric("birthdays", stats.valid), metric("next 30 days", stats.upcoming))}
        {birthdayList(upcoming.slice(0, widget.options.showHeader ? 3 : 4))}
      </React.Fragment>
    );
  const months = widget.size === "medium" ? [now.getUTCMonth() + 1] : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  return (
    <React.Fragment>
      {widgetHeader(
        widget,
        metric("birthdays", stats.valid),
        metric("next 30 days", stats.upcoming),
        stats.today ? metric("today", stats.today) : null,
      )}
      {birthdayList(upcoming)}
      <div className="dirty-stats-dashboard-calendars">
        {months.map(month => monthCalendar(stats.entries, year, month))}
      </div>
    </React.Fragment>
  );
}

const RENDERERS: Record<
  string,
  (rows: StatsEntity[], widget: DashboardWidgetModel, select: Select, resource: ResourceState) => R.ReactElement | null
> = {
  performerCards: (rows, widget) => <PerformerCardWidget widget={widget} rows={rows} />,
  playActivity: playActivityWidget,
  highlights: highlightsWidget,
  skim: skimWidget,
  upgrades: upgradesWidget,
  missing: missingWidget,
  careers: careersWidget,
  discover: discoverWidget,
  origin: originWidget,
  growth: (rows, widget, select, resource) =>
    growthWidget(rows, resource.capacity, widget, resource.capacityError, select),
  ages: ageWidget,
  ratings: (rows, widget, select) => ratingWidget(rows, widget, "scene", select),
  performerRatings: (rows, widget, select) => ratingWidget(rows, widget, "performer", select),
  performerScatter: performerScatterWidget,
  performerSceneRatings: performerSceneRatingsWidget,
  countRating: countRatingWidget,
  qualityEfficiency: qualityEfficiencyWidget,
  studios: studioWidget,
  studioTree: studioTreeWidget,
  tags: tagDnaWidget,
  constellation: constellationWidget,
  birthdays: birthdayWidget,
};

export function renderWidget(
  widget: DashboardWidgetModel,
  resources: Record<string, ResourceState>,
  select?: Select,
): R.ReactElement | null {
  const resource = resources[resourceKey(widget)];
  if (!resource || resource.loading)
    return <State title={"Loading " + WIDGETS[widget.statistic].label.toLowerCase() + "…"} />;
  if (resource.error) return <State title="Could not load this widget" detail={resource.error} role="alert" />;
  const rows = resource.rows || [];
  if (widget.statistic === "libraryTotals")
    return resource.totals ? (
      <LibraryTotals stats={resource.totals} />
    ) : (
      <State title="Could not load this widget" role="alert" />
    );
  return RENDERERS[widget.statistic](rows, { ...widget, size: contentSize(widget.size) }, select, resource);
}
