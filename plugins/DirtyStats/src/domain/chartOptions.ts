import {
  constellationLayout,
  countRatingLabel,
  countRatingSeriesData,
  qualityEfficiencySeriesData,
  repeatOffenderSeriesData,
  scatterGuideLines,
  scatterSeriesData,
  studioSeriesData,
  tagBarSeriesData,
  tagClusterPositions,
} from "./analytics";
import { formatBytes } from "./growth";
import { themeColor, chartColors } from "../settings";
import type {
  ChartEvent,
  ChartOption,
  StatsConstellationLink,
  StatsConstellationNode,
  StatsCountRatingPoint,
  StatsPerformerSceneRatingPoint,
  StatsQualityPoint,
  StatsRepeatRow,
  StatsScatterPoint,
  StatsStudioNode,
  StatsStudioPoint,
  StatsTagClusters,
  StatsTagDatum,
} from "../types";

/** The background, plot area and tooltip the axis charts share. */
function plot(formatter: (p: ChartEvent) => string | undefined, grid: ChartOption = {}) {
  return {
    backgroundColor: themeColor("bg"),
    grid: { left: 12, right: 24, top: 22, bottom: 60, containLabel: true, ...grid },
    tooltip: { trigger: "item", renderMode: "richText", formatter },
  };
}

/** A number axis from zero, named in the middle; `options` adds or replaces any part. */
function yValueAxis(name: string, options: ChartOption = {}): ChartOption {
  return {
    type: "value",
    name,
    nameLocation: "middle",
    nameGap: 45,
    min: 0,
    nameTextStyle: { color: themeColor("muted") },
    axisLabel: { color: themeColor("muted") },
    splitLine: { lineStyle: { color: themeColor("grid") } },
    ...options,
  };
}

function xValueAxis(name: string, options: ChartOption = {}): ChartOption {
  return yValueAxis(name, { nameGap: 28, axisLine: { lineStyle: { color: themeColor("border") } }, ...options });
}

export function constellationOption(stats: { nodes: StatsConstellationNode[]; links: StatsConstellationLink[] }) {
  const largest = Math.max.apply(
    null,
    stats.nodes.map(item => item.value),
  );
  const layout = constellationLayout(stats.nodes.length);
  const categoryMap = new Map();
  stats.nodes.forEach(item => {
    if (!categoryMap.has(item.gender))
      categoryMap.set(item.gender, { name: item.genderLabel, itemStyle: { color: item.genderColor } });
  });
  const categories = Array.from(categoryMap.values()),
    categoryIndexes = new Map(Array.from(categoryMap.keys()).map((key, index) => [key, index]));
  return {
    backgroundColor: themeColor("bg"),
    legend: {
      type: "scroll",
      top: 8,
      left: 10,
      right: 10,
      selectedMode: false,
      data: categories.map(category => category.name),
      textStyle: { color: themeColor("text"), fontSize: 10 },
      itemWidth: 11,
      itemHeight: 11,
      pageTextStyle: { color: themeColor("text") },
    },
    tooltip: {
      trigger: "item",
      renderMode: "richText",
      formatter: (p: ChartEvent) => {
        if (p.dataType === "edge")
          return (
            p.data.sourceName +
            " + " +
            p.data.targetName +
            "\n" +
            p.data.value +
            " shared scene" +
            (p.data.value === 1 ? "" : "s")
          );
        return (
          p.data.name +
          "\n" +
          p.data.genderLabel +
          "\n" +
          p.data.value +
          " matching scene" +
          (p.data.value === 1 ? "" : "s") +
          "\n" +
          p.data.collaborators +
          " displayed collaborator" +
          (p.data.collaborators === 1 ? "" : "s")
        );
      },
    },
    series: [
      {
        type: "graph",
        layout: "force",
        top: 40,
        left: 12,
        right: 12,
        bottom: 12,
        zoom: layout.zoom,
        roam: true,
        draggable: true,
        selectedMode: "single",
        categories,
        data: stats.nodes.map((item, index) =>
          Object.assign({}, item, {
            category: categoryIndexes.get(item.gender),
            symbolSize: layout.symbolMin + layout.symbolRange * Math.sqrt(item.value / largest),
            itemStyle: { borderColor: "#d8fffb", borderWidth: 1 },
            label: { show: index < layout.labelLimit },
          }),
        ),
        links: stats.links.map(link =>
          Object.assign({}, link, {
            lineStyle: {
              width: 1 + Math.log(link.value) / Math.log(2),
              opacity: layout.edgeOpacity + Math.min(0.42, link.value / 22),
              color: themeColor("secondary"),
              curveness: 0.06,
            },
          }),
        ),
        force: {
          initLayout: "circular",
          repulsion: layout.repulsion,
          gravity: layout.gravity,
          edgeLength: layout.edgeLength,
          friction: 0.6,
          layoutAnimation: true,
        },
        label: { position: "right", color: themeColor("text"), fontSize: 11, formatter: "{b}" },
        emphasis: {
          focus: "adjacency",
          label: { show: true },
          itemStyle: { borderColor: "#fff", borderWidth: 2 },
          lineStyle: { opacity: 0.9, color: themeColor("accent") },
        },
      },
    ],
  };
}

export function growthOption(stats: { included: number; points: number[][] }, grouping: string) {
  return {
    backgroundColor: themeColor("bg"),
    useUTC: true,
    grid: { left: 12, right: 20, top: 22, bottom: 60, containLabel: true },
    tooltip: {
      trigger: "axis",
      renderMode: "richText",
      formatter: (items: ChartEvent[]) =>
        items
          .map(item => {
            const point = item.value;
            return (
              new Date(point[0])
                .toISOString()
                .slice(
                  0,
                  item.seriesName === "Forecast" ? 10 : grouping === "year" ? 4 : grouping === "month" ? 7 : 10,
                ) +
              " (UTC)\n" +
              formatBytes(point[1]) +
              (item.seriesName === "Forecast" ? " forecast" : " cumulative")
            );
          })
          .join("\n"),
    },
    xAxis: {
      type: "time",
      axisLabel: { color: themeColor("muted"), hideOverlap: true },
      axisLine: { lineStyle: { color: themeColor("border") } },
    },
    yAxis: {
      type: "value",
      min: 0,
      axisLabel: { color: themeColor("muted"), formatter: formatBytes },
      splitLine: { lineStyle: { color: themeColor("grid") } },
    },
    dataZoom: [
      { type: "inside" },
      {
        type: "slider",
        bottom: 8,
        height: 18,
        borderColor: themeColor("secondary"),
        textStyle: { color: themeColor("muted") },
      },
    ],
    series: [
      {
        name: "Cumulative size",
        type: "line",
        step: "end",
        showSymbol: stats.included === 1,
        lineStyle: { color: themeColor("primary"), width: 2 },
        itemStyle: { color: themeColor("primary") },
        areaStyle: { color: themeColor("primary"), opacity: 0.15 },
        data: stats.points,
      },
    ],
  };
}

export function ageOption(stats: { rows: Array<{ age: number; count: number }> }) {
  return {
    backgroundColor: themeColor("bg"),
    grid: { left: 48, right: 20, top: 22, bottom: 55, containLabel: true },
    tooltip: {
      trigger: "axis",
      renderMode: "richText",
      axisPointer: { type: "shadow" },
      formatter: (items: ChartEvent[]) => "Age " + items[0].name + " years\n" + items[0].value + " scenes",
    },
    xAxis: {
      type: "category",
      name: "Age (years)",
      nameLocation: "middle",
      nameGap: 28,
      nameTextStyle: { color: themeColor("muted") },
      data: stats.rows.map(row => String(row.age)),
      axisLabel: { color: themeColor("muted"), hideOverlap: true },
      axisLine: { lineStyle: { color: themeColor("border") } },
    },
    yAxis: yValueAxis("Scenes", { nameGap: 35, minInterval: 1 }),
    dataZoom: [{ type: "inside" }],
    series: [
      {
        name: "Scenes",
        type: "bar",
        barCategoryGap: "5%",
        itemStyle: { color: themeColor("primary") },
        data: stats.rows.map(row => row.count),
      },
    ],
  };
}

export function ratingOption(stats: { rows: Array<{ name: string; value: number }> }, entity: string) {
  return {
    backgroundColor: themeColor("bg"),
    tooltip: {
      trigger: "item",
      renderMode: "richText",
      formatter: (p: ChartEvent) =>
        (p.name === "Unrated" ? p.name : "Rating " + p.name + "/10") +
        "\n" +
        p.value +
        " " +
        entity +
        " (" +
        p.percent +
        "%)",
    },
    legend: {
      type: "scroll",
      bottom: 8,
      textStyle: { color: themeColor("text"), fontSize: 11 },
      itemWidth: 12,
      itemHeight: 12,
      pageTextStyle: { color: themeColor("text") },
    },
    series: [
      {
        type: "pie",
        radius: [0, "72%"],
        center: ["50%", "46%"],
        selectedMode: "single",
        label: { show: false },
        labelLine: { show: false },
        itemStyle: { borderColor: themeColor("bg"), borderWidth: 2 },
        data: stats.rows,
      },
    ],
  };
}

export function scatterOption(
  stats: { points: StatsScatterPoint[] },
  selected: string | null,
  maxScenes: number,
  minRating: number,
) {
  return {
    ...plot(
      (p: ChartEvent) =>
        p.data.name + "\nRating " + p.value[0] + "/10\n" + p.value[1] + " scene" + (p.value[1] === 1 ? "" : "s"),
    ),
    xAxis: xValueAxis("Rating (out of 10)", { max: 10 }),
    yAxis: yValueAxis("Scenes", {
      minInterval: 1,
      max: (value: { max: number }) => (maxScenes > 0 ? Math.max(value.max, maxScenes) : value.max),
    }),
    series: [
      {
        type: "scatter",
        symbolSize: 9,
        progressive: 4000,
        data: scatterSeriesData(stats, selected),
        markLine: {
          silent: true,
          symbol: "none",
          label: { color: themeColor("text"), fontSize: 10 },
          lineStyle: { color: themeColor("accent"), type: "dashed" },
          data: scatterGuideLines(minRating, maxScenes)
            .filter(guide => guide.active)
            .map(guide =>
              guide.axis === "x"
                ? { xAxis: guide.value, label: { formatter: "Rating " + guide.value + "+" } }
                : { yAxis: guide.value, label: { formatter: guide.value + " scenes" } },
            ),
        },
      },
    ],
  };
}

export function performerSceneRatingSeriesData(
  stats: { points: StatsPerformerSceneRatingPoint[] },
  selected: string | null,
) {
  return stats.points.map(point => ({
    ...point,
    value: [point.rating, point.averageRating],
    itemStyle: {
      color: themeColor("primary"),
      opacity: 0.85,
      borderColor: point.id === selected ? "#fff" : "transparent",
      borderWidth: point.id === selected ? 2 : 0,
    },
  }));
}

export function performerSceneRatingOption(
  stats: { points: StatsPerformerSceneRatingPoint[] },
  selected: string | null,
) {
  const base = scatterOption({ points: [] }, null, 0, 0);
  return {
    ...base,
    grid: { ...base.grid, left: 24, top: 32 },
    tooltip: {
      trigger: "item",
      renderMode: "richText",
      formatter: (p: ChartEvent) =>
        p.data.name +
        "\nPerformer rating " +
        p.value[0] +
        "/10" +
        "\nAverage scene rating " +
        p.value[1].toFixed(2) +
        "/10" +
        "\n" +
        p.data.ratedScenes +
        " rated scenes" +
        "\n" +
        p.data.unratedScenes +
        " unrated scenes excluded",
    },
    xAxis: { ...base.xAxis, name: "Performer rating (out of 10)" },
    yAxis: {
      ...base.xAxis,
      name: "Average scene rating (out of 10)",
      nameGap: 45,
    },
    series: [
      {
        type: "scatter",
        symbolSize: 9,
        progressive: 4000,
        data: performerSceneRatingSeriesData(stats, selected),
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
}

export function countRatingOption(stats: { points: StatsCountRatingPoint[] }, metric: string, selected: string | null) {
  return {
    ...plot(
      (p: ChartEvent) =>
        p.data.title +
        "\nScene rating " +
        p.value[0] +
        "/10\n" +
        p.value[1] +
        " " +
        countRatingLabel(metric).toLowerCase(),
    ),
    xAxis: xValueAxis("Scene rating (out of 10)", { max: 10 }),
    yAxis: yValueAxis(countRatingLabel(metric), { minInterval: 1 }),
    series: [
      {
        type: "scatter",
        symbolSize: 9,
        progressive: 4000,
        data: countRatingSeriesData(stats, selected),
        emphasis: { itemStyle: { borderColor: "#fff", borderWidth: 2 } },
      },
    ],
  };
}

export function repeatOffenderOption(stats: { rows: StatsRepeatRow[]; totalScenes: number }, selected: string | null) {
  return {
    ...plot(
      (p: ChartEvent) => {
        if (!p.data || !p.data.id) return p.seriesName;
        return (
          p.data.title +
          "\nRank " +
          p.data.rank +
          " of " +
          stats.totalScenes +
          "\n" +
          p.data.views +
          " recorded view" +
          (p.data.views === 1 ? "" : "s") +
          "\nTop " +
          p.value[0].toFixed(1) +
          "% account for " +
          p.value[1].toFixed(1) +
          "% of views"
        );
      },
      { left: 18, right: 28, top: 24, bottom: 68 },
    ),
    xAxis: xValueAxis("Scenes, ranked by views (%)", {
      nameGap: 32,
      max: 100,
      axisLabel: { color: themeColor("muted"), formatter: "{value}%" },
    }),
    yAxis: yValueAxis("Cumulative share of views", {
      nameGap: 48,
      max: 100,
      axisLabel: { color: themeColor("muted"), formatter: "{value}%" },
    }),
    dataZoom: [
      { type: "inside", xAxisIndex: 0 },
      { type: "slider", xAxisIndex: 0, bottom: 8, height: 18 },
    ],
    series: [
      {
        name: "Cumulative views",
        type: "line",
        showSymbol: stats.totalScenes <= 200,
        symbolSize: 5,
        sampling: "lttb",
        lineStyle: { color: themeColor("primary"), width: 3 },
        itemStyle: { color: themeColor("primary") },
        areaStyle: { color: themeColor("primary"), opacity: 0.16 },
        data: repeatOffenderSeriesData(stats, selected),
        markArea: {
          silent: true,
          label: { show: true, color: themeColor("text"), formatter: "Top 5%" },
          itemStyle: { color: themeColor("accent"), opacity: 0.1 },
          data: [[{ xAxis: 0 }, { xAxis: 5 }]],
        },
      },
      {
        name: "Equal distribution",
        type: "line",
        showSymbol: false,
        silent: true,
        lineStyle: { color: themeColor("border"), type: "dashed", width: 1 },
        data: [
          [0, 0],
          [100, 100],
        ],
      },
    ],
  };
}

export function qualityEfficiencyOption(stats: { points: StatsQualityPoint[] }, tooltip: (params: any) => string) {
  return {
    ...plot(tooltip),
    xAxis: xValueAxis("Storage efficiency (playable minutes per GiB)", { nameGap: 32 }),
    yAxis: yValueAxis("Scene rating (out of 10)", { max: 10 }),
    series: [{ name: "Scenes", type: "scatter", progressive: 4000, data: qualityEfficiencySeriesData(stats) }],
  };
}

export function studioOption(points: StatsStudioPoint[], maxBytes: number, selected: string | null) {
  return {
    ...plot(
      (p: ChartEvent) =>
        p.data.name +
        "\n" +
        p.value[0] +
        " scene" +
        (p.value[0] === 1 ? "" : "s") +
        "\nAverage rating " +
        p.value[1].toFixed(1) +
        "/10\n" +
        formatBytes(p.data.bytes) +
        (p.data.unrated ? "\n" + p.data.unrated + " unrated" : ""),
    ),
    xAxis: xValueAxis("Scenes", { minInterval: 1 }),
    yAxis: yValueAxis("Average rating (out of 10)", { max: 10 }),
    series: [
      {
        type: "scatter",
        data: studioSeriesData(points, maxBytes, selected),
        emphasis: { itemStyle: { borderColor: "#fff", borderWidth: 2 } },
      },
    ],
  };
}

/** A multi-level pie: a studio's own scenes are the gap its sub-studios leave in the next ring. */
export function studioTreeOption(nodes: StatsStudioNode[], total: number) {
  return {
    backgroundColor: themeColor("bg"),
    color: chartColors().palette,
    tooltip: {
      trigger: "item",
      renderMode: "richText",
      formatter: (p: ChartEvent) => {
        if (!p.data || !p.data.id) return "";
        const share = Math.round((p.data.value / total) * 1000) / 10;
        return (
          p.data.name +
          "\n" +
          p.data.value +
          " scene" +
          (p.data.value === 1 ? "" : "s") +
          " (" +
          share +
          "%)" +
          (p.data.children.length && p.data.direct ? "\n" + p.data.direct + " directly in this studio" : "")
        );
      },
    },
    series: [
      {
        type: "sunburst",
        radius: ["0%", "96%"],
        sort: null,
        nodeClick: "rootToNode",
        data: nodes,
        itemStyle: { borderColor: themeColor("bg"), borderWidth: 0.5 },
        label: {
          color: "#fff",
          textBorderColor: "rgba(0,0,0,.5)",
          textBorderWidth: 2,
          minAngle: 6,
          overflow: "truncate",
          width: 90,
        },
        emphasis: { focus: "ancestor" },
        levels: [
          {},
          // Radial labels converge toward the middle, so the inner ring needs wider segments.
          { itemStyle: { opacity: 1 }, label: { minAngle: 12 } },
          ...[0.85, 0.7, 0.55].map(opacity => ({ itemStyle: { opacity } })),
        ],
      },
    ],
  };
}

function tagDnaTooltipText(data: StatsTagDatum, metric: string) {
  const line =
    metric === "play_count"
      ? "Views per scene " + data.playsPerScene.toFixed(1) + "\n" + data.plays + " total views"
      : data.rating == null
        ? "No rated scenes"
        : "Average rating " +
          data.rating.toFixed(1) +
          "/10\n" +
          data.rated +
          " rated" +
          (data.unrated ? ", " + data.unrated + " unrated" : "");
  return data.name + "\n" + data.value + " scene" + (data.value === 1 ? "" : "s") + "\n" + line;
}

export function tagBarOption(data: ReturnType<typeof tagBarSeriesData>, visible = 25) {
  const scrolls = data.length > visible;
  return {
    backgroundColor: themeColor("bg"),
    grid: { left: 12, right: scrolls ? 54 : 34, top: 10, bottom: 34, containLabel: true },
    tooltip: {
      trigger: "item",
      renderMode: "richText",
      formatter: (p: ChartEvent) => tagDnaTooltipText({ ...p.data, value: p.data.scenes }, "rating"),
    },
    xAxis: {
      type: "value",
      name: "Average rating",
      nameLocation: "middle",
      nameGap: 24,
      nameTextStyle: { color: themeColor("muted") },
      min: 0,
      max: 10,
      axisLabel: { color: themeColor("muted") },
      splitLine: { lineStyle: { color: themeColor("grid") } },
    },
    yAxis: {
      type: "category",
      inverse: true,
      data: data.map(item => item.name),
      axisTick: { show: false },
      axisLine: { lineStyle: { color: themeColor("border") } },
      axisLabel: { color: themeColor("text"), interval: 0, width: 150, overflow: "truncate" },
    },
    dataZoom: scrolls
      ? [
          {
            type: "slider",
            yAxisIndex: 0,
            right: 8,
            width: 14,
            startValue: 0,
            endValue: visible - 1,
            showDetail: false,
            brushSelect: false,
          },
          // No wheel handling, so the wheel still scrolls the page past the chart.
          { type: "inside", yAxisIndex: 0, zoomOnMouseWheel: false, moveOnMouseWheel: false },
        ]
      : [],
    series: [
      {
        type: "bar",
        data,
        barMaxWidth: 28,
        label: {
          show: true,
          position: "right",
          color: themeColor("text"),
          formatter: (p: ChartEvent) => p.value.toFixed(1),
        },
      },
    ],
  };
}

export function tagClusterOption(stats: StatsTagClusters, detailed = true) {
  const palette = chartColors().palette,
    layout = constellationLayout(stats.nodes.length),
    largest = Math.max.apply(null, [1].concat(stats.nodes.map(item => item.value))),
    positions = tagClusterPositions(stats.nodes),
    labelled = new Set<number>();
  const categories = stats.clusters.map((cluster, index) => ({
    name: cluster.name,
    itemStyle: {
      color: cluster.name === "No close tags" ? themeColor("grid") : palette[index % palette.length],
    },
  }));
  return {
    backgroundColor: themeColor("bg"),
    legend: detailed
      ? {
          type: "scroll",
          top: 8,
          left: 10,
          right: 10,
          selectedMode: false,
          data: categories.map(category => category.name),
          textStyle: { color: themeColor("text"), fontSize: 10 },
          itemWidth: 11,
          itemHeight: 11,
          pageTextStyle: { color: themeColor("text") },
        }
      : { show: false },
    tooltip: {
      trigger: "item",
      renderMode: "richText",
      formatter: (p: ChartEvent) =>
        p.dataType === "edge"
          ? p.data.sourceName +
            " + " +
            p.data.targetName +
            "\n" +
            p.data.shared +
            " shared scene" +
            (p.data.shared === 1 ? "" : "s")
          : tagDnaTooltipText(p.data, "rating") + "\nCluster: " + stats.clusters[p.data.cluster].name,
    },
    series: [
      {
        type: "graph",
        layout: "none",
        top: detailed ? 44 : 8,
        left: 16,
        right: 70,
        bottom: 12,
        roam: true,
        categories,
        data: stats.nodes.map((item, index) => {
          // Nodes are largest first, so this names each cluster's most common tag; hovering names the rest.
          const leads = !labelled.has(item.cluster);
          labelled.add(item.cluster);
          return {
            ...item,
            x: positions[index][0],
            y: positions[index][1],
            category: item.cluster,
            symbolSize: layout.symbolMin + layout.symbolRange * Math.sqrt(item.value / largest),
            itemStyle: { borderColor: themeColor("bg"), borderWidth: 1 },
            label: { show: detailed && leads },
          };
        }),
        // Links between clusters only appear when hovering a tag.
        links: stats.links.map(link => ({
          ...link,
          lineStyle: {
            width: 0.5 + 2 * link.value,
            opacity: link.sameCluster ? 0.2 : 0,
            color: themeColor("secondary"),
            curveness: 0.06,
          },
        })),
        label: { position: "right", color: themeColor("text"), fontSize: 11, formatter: "{b}" },
        emphasis: {
          focus: "adjacency",
          label: { show: true },
          itemStyle: { borderColor: themeColor("selection"), borderWidth: 3 },
          lineStyle: { opacity: 0.9, color: themeColor("accent") },
        },
      },
    ],
  };
}

export function tagDnaOption(data: StatsTagDatum[], metric: string) {
  return {
    backgroundColor: themeColor("bg"),
    tooltip: {
      trigger: "item",
      renderMode: "richText",
      formatter: (p: ChartEvent) => tagDnaTooltipText(p.data, metric),
    },
    series: [
      {
        type: "treemap",
        roam: true,
        nodeClick: false,
        breadcrumb: { show: false },
        top: 4,
        right: 4,
        bottom: 4,
        left: 4,
        squareRatio: 1.1,
        visualMin: 0,
        label: {
          show: true,
          color: "#fff",
          textBorderColor: "rgba(0,0,0,.5)",
          textBorderWidth: 2,
          overflow: "truncate",
          formatter: (p: ChartEvent) => p.name + "\n" + p.value,
        },
        emphasis: { label: { show: true }, itemStyle: { borderColor: "#fff", borderWidth: 3 } },
        data,
      },
    ],
  };
}
