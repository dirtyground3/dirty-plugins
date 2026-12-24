import type * as R from "react";
import type { SharedProps } from "../../DirtyPlugins/src/types";
import type { SavedFilter, StatsFilter } from "./runtime";
import type {
  BirthdayEntry,
  BirthdaySelection,
  ChartEvent,
  ChartOption,
  DashboardSelection,
  DashboardWidgetModel,
  ResourceState,
  SettingValue,
  StatsPerformer,
  StatsScene,
} from "./types";
export interface PageProps {
  filter: StatsFilter;
  performerMode?: boolean;
}
/** A page without Stash's filter bar shows the page menu itself. */
export interface UnfilteredPageProps {
  selector: R.ReactNode;
}
export interface PerformerCardsProps {
  performers: Array<StatsPerformer & { deceased?: boolean }>;
  filter?: StatsFilter;
  title?: string;
  country?: string;
  selection?: boolean;
  clearCountry?: () => void;
  clearSelection?: () => void;
  clearLabel?: string;
}
export interface SceneCardsProps {
  scenes: StatsScene[];
  filter: StatsFilter;
  title?: string;
  selection?: boolean;
  clearSelection?: () => void;
  clearLabel?: string;
}
export interface BirthdayCalendarProps {
  entries: BirthdayEntry[];
  year: number;
  selected: BirthdaySelection | null;
  nowMonth: number;
  nowDay: number;
  onSelect(month: number, day: number): void;
}
export interface SelectorProps {
  value: string;
  page?: R.RefObject<HTMLElement>;
}
export interface FilterCaptureProps {
  filter: StatsFilter;
  entity?: string;
}
export type StateProps = SharedProps;
export interface ChartProps {
  option: ChartOption;
  label: string;
  map?: boolean;
  /** Called with the clicked bar, dot, country or line of the series. */
  onSelect?(event: ChartEvent): void;
  /** Called with the axis values of a click anywhere inside the axes, so thin bars are easy to hit. */
  onPlot?(value: number[]): void;
}
export interface CardWidgetProps {
  widget: DashboardWidgetModel;
  rows: StatsPerformer[];
}
export interface SelectProps {
  label: string;
  value: SettingValue;
  values: SettingValue[];
  className?: string;
  labels?: Record<string, string>;
  onChange(value: SettingValue): void;
}
export interface NumberProps {
  label: string;
  value: number;
  min: number;
  max: number;
  invalidLabel: string;
  className?: string;
  onChange(value: number): void;
}
export interface CheckProps {
  label: string;
  value: boolean;
  onChange(value: boolean): void;
}
export interface FilterControlProps {
  filter: SavedFilter;
  entity: string;
  onChange(): void;
}
export interface WidgetOptionsProps {
  widget: Omit<DashboardWidgetModel, "filter"> & { filter: SavedFilter | null };
  kind?: "toggles" | "fields";
  onChange(options: DashboardWidgetModel["options"]): void;
}
export interface FilterChooserProps {
  entity: string;
  filterKey: string;
  onChange(filter: SavedFilter): void;
}
export interface FilterDialogProps {
  labelId: string;
  title: string;
  /** Names the close button. */
  closeLabel?: string;
  onClose(): void;
  children?: R.ReactNode;
}
export interface DashboardWidgetProps {
  widget: DashboardWidgetModel;
  index: number;
  resources: Record<string, ResourceState>;
  editing?: boolean;
  dragging?: boolean;
  onDragStart(event: R.PointerEvent<HTMLButtonElement>): void;
  onDragKeyDown(event: R.KeyboardEvent<HTMLButtonElement>): void;
  onRemove(): void;
  onTitle(title: string): void;
  onSize(size: string): void;
  onFilter(): void;
  onOptions(options: DashboardWidgetModel["options"]): void;
  /** Opens the scenes or performers behind a chart. Must be stable: the widget's body is memoized. */
  onSelect?(selection: DashboardSelection): void;
}
export interface DashboardPageProps {
  selector?: R.ReactNode;
}
