import { PerformerCards, SceneCards } from "./Cards";
import { StatsState, chartImage, exportButton, pageToolbar } from "./Primitives";
import { performerVariables, sceneVariables } from "../domain/analytics";
import { useChart } from "../domain/charts";
import { usePageData } from "../domain/data";
import { React } from "../runtime";
import { STATS_SETTING_SPECS, useChartTheme, useStatsSetting } from "../settings";
import type * as R from "react";
import type { PageProps, PerformerCardsProps } from "../props";
import type {
  ChartInstance,
  ChartOption,
  SettingValue,
  StatsEntityLoad,
  StatsPerformer,
  StatsScene,
  StatsSettings,
} from "../types";

interface ChartPageOptions<T> extends Omit<StatsEntityLoad<T>, "variables"> {
  filter: PageProps["filter"];
  /** Replaces the native filter's own paging, for example with smaller pages. */
  variables?: StatsEntityLoad<T>["variables"];
  /** The selection is also cleared when one of these changes, not only with the filter. */
  resetOn?: unknown[];
  /** Refresh clears the selection too, for groups that may be empty after it. */
  resetOnRefresh?: boolean;
}

/** What every statistic page keeps: the rows its native filter matches, a selection, and its chart. */
export function useChartPage<T = StatsScene & StatsPerformer, S = string>(options: ChartPageOptions<T>) {
  const { filter, resetOn = [], resetOnRefresh, variables, ...load } = options;
  const chartTheme = useChartTheme();
  const data = usePageData<T>();
  const [chartError, setChartError] = React.useState("");
  const [selected, setSelected] = React.useState<S | null>(null);
  const [refreshes, setRefreshes] = React.useState(0);
  const node = React.useRef<HTMLDivElement>(null);
  const chartRef = React.useRef<ChartInstance | null>(null);
  const filterVariables = options.entity === "performers" ? performerVariables : sceneVariables;
  const queryKey = JSON.stringify(filterVariables(filter, 1));
  React.useEffect(() => {
    setSelected(null);
  }, [queryKey, resetOnRefresh ? refreshes : 0, ...resetOn]);
  data.useLoad({ ...load, variables: variables || (page => filterVariables(filter, page)) }, [
    options.query,
    queryKey,
    refreshes,
  ]);
  return {
    filter,
    entity: options.entity,
    rows: data.rows,
    loading: data.loading,
    error: data.error,
    queryKey,
    refreshes,
    refresh: () => setRefreshes(refreshes + 1),
    selected,
    setSelected,
    /** Select an item, or clear the selection when it is already selected. */
    toggle: (item: S) => setSelected(current => (current === item ? null : item)),
    chartTheme,
    chartError,
    setChartError,
    node,
    chartRef,
  };
}
type ChartPageState<S> = Omit<ReturnType<typeof useChartPage<unknown, S>>, "rows">;

interface PageChart {
  /** Nothing is drawn while this is empty. */
  shown: unknown;
  option(): ChartOption;
  /** The series data with the current selection marked, applied without redrawing the chart. */
  seriesData?(): unknown[];
  /** What clicking the chart does; by default it selects the clicked item by ID. */
  clicks?(chart: ChartInstance): void;
  beforeDispose?(chart: ChartInstance): void;
}

/** Draws the page's chart once its rows are loaded, and again when a key or the theme changes. */
export function usePageChart<S>(page: ChartPageState<S>, chart: PageChart, keys: unknown[]) {
  const drawn = [...keys, page.loading, page.error, page.chartTheme];
  useChart(() => {
    if (page.loading || page.error || !page.node.current || !chart.shown) return;
    return {
      node: page.node.current,
      chartRef: page.chartRef,
      configure: instance => {
        if (chart.clicks) chart.clicks(instance);
        else
          instance.on("click", event => {
            if (event.componentType === "series" && event.data?.id) page.toggle(event.data.id);
          });
        instance.setOption(chart.option());
        page.setChartError("");
      },
      beforeDispose: chart.beforeDispose,
      onError: error => page.setChartError(error.message),
    };
  }, drawn);
  React.useEffect(() => {
    if (chart.seriesData) page.chartRef.current?.setOption({ series: [{ data: chart.seriesData() }] });
  }, [page.selected, ...drawn]);
}

interface ChartPageProps<S> {
  page: ChartPageState<S>;
  /** Toolbar text. */
  summary: string;
  /** What could not be loaded, for example "scenes". */
  failure: string;
  /** Names the chart panel. */
  label: string;
  image: string;
  imageClass?: string;
  filename: string;
  shown: unknown;
  /** Keeps the panel and its controls while loading and without matches. */
  alwaysPanel?: boolean;
  /** Shown under the toolbar, for problems other than the page's own load. */
  notice?: R.ReactNode;
  controls?: R.ReactNode;
  empty: R.ReactNode;
  about?: R.ReactNode;
  /** What the chart leaves out. */
  omitted?: R.ReactNode;
  /** The cards below the chart: one of these lists. */
  scenes?: StatsScene[];
  performers?: PerformerCardsProps["performers"];
  title?: string;
  selecting?: boolean;
  clear?(): void;
  clearLabel: string;
}

/** The layout every chart page shares: toolbar, chart panel, explanation and matching cards. */
export function ChartPage<S>(props: ChartPageProps<S>): R.ReactElement | null {
  const { page, clearLabel } = props;
  const ready = !page.loading && !page.error;
  const selecting = props.selecting ?? page.selected != null;
  const clear = props.clear || (() => page.setSelected(null));
  const cards = {
    filter: page.filter,
    title: props.title,
    selection: selecting,
    clearSelection: clear,
    clearLabel,
  };
  return (
    <section className="dirty-stats-content">
      {pageToolbar(props.summary, page.loading, page.refresh)}
      {props.notice}
      {page.error ? (
        <StatsState
          detail={page.error + " Use Refresh to retry."}
          role="alert"
          title={"Could not load " + props.failure}
        />
      ) : null}
      {props.alwaysPanel || (ready && props.shown) ? (
        <section className="dirty-stats-map-panel dirty-ui-panel" aria-label={props.label}>
          <div className="dirty-stats-map-controls">
            {selecting ? (
              <button className="btn btn-secondary dirty-ui-button" onClick={clear}>
                {clearLabel}
              </button>
            ) : null}
            {props.controls}
            {exportButton(page.chartRef, props.filename, !ready || Boolean(page.chartError))}
          </div>
          {ready ? chartImage(page.node, props.imageClass || "dirty-stats-growth-chart", props.image) : null}
        </section>
      ) : null}
      {page.chartError ? <StatsState detail={page.chartError} role="alert" title="Chart unavailable" /> : null}
      {ready && !props.shown ? props.empty : null}
      {props.about ? <p>{props.about}</p> : null}
      {ready && props.omitted ? <p role="status">{props.omitted}</p> : null}
      {ready && props.scenes ? <SceneCards {...cards} scenes={props.scenes} /> : null}
      {ready && props.performers ? <PerformerCards {...cards} performers={props.performers} /> : null}
    </section>
  );
}

type OptionName = Exclude<keyof typeof STATS_SETTING_SPECS, "visualTheme">;

/** A chart setting as a labelled list of its allowed values. */
export function SettingSelect<K extends OptionName>(props: {
  name: K;
  label: string;
  format?(value: StatsSettings[K]): string | number;
}): R.ReactElement | null {
  const [value, setValue] = useStatsSetting(props.name);
  const options: readonly SettingValue[] = STATS_SETTING_SPECS[props.name].options;
  return (
    <label className="dirty-stats-date-basis">
      {props.label}
      <select
        className="form-control dirty-ui-select dirty-stats-statistic"
        value={String(value)}
        onChange={event => setValue(event.target.value)}
      >
        {options.map(option => (
          <option key={String(option)} value={String(option)}>
            {props.format ? props.format(option as StatsSettings[K]) : String(option)}
          </option>
        ))}
      </select>
    </label>
  );
}

/** A chart setting that is on or off. */
export function SettingCheck(props: { name: OptionName; label: string; title?: string }): R.ReactElement | null {
  const [value, setValue] = useStatsSetting(props.name);
  return (
    <label className="dirty-stats-numbers" title={props.title}>
      <input type="checkbox" checked={Boolean(value)} onChange={event => setValue(event.target.checked)} />
      {" " + props.label}
    </label>
  );
}
