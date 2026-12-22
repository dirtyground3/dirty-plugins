import {
  filterError,
  levelError,
  performerUpdateIncomplete,
  renameRuleError,
  ruleError,
  settingsFromConfiguration,
} from "./domain/settings";
import type { DestinationOverrides, Preview, PreviewFilter, Settings } from "./types";
import type { TaskHistory } from "../history";
export const TRIGGER_LABELS = { manual: "", scan: "Scan", identify: "Identify", schedule: "Schedule" };
export interface WorkflowDependencies {
  history?: TaskHistory;
  getSettings(): Promise<Record<string, unknown>>;
  runPreview(settings: Settings, overrides: DestinationOverrides): Promise<Preview>;
  configurePlugin(settings: Settings): Promise<unknown>;
  queueExecution(strategyHash: string, planDigest: string): Promise<string>;
  notify(message: string): void;
}
export interface WorkflowState {
  draft: Settings;
  savedSettings: Settings;
  preview: Preview | null;
  overrides: DestinationOverrides;
  busy: "" | "save" | "tags" | "preview" | "apply";
  catalogueError: string;
  status: string;
  error: string;
  previewFilter: PreviewFilter;
  previewPage: number;
  openRow: string;
  rejectedLevel: { rule: number; index: number; message: string } | null;
  showFiles: boolean;
  confirming: boolean;
  approve: boolean;
  destroyed: boolean;
}
/** File organization deliberately retains manual saves and explicit reviewed-plan confirmation. */
export function createWorkflow(configuration: unknown, dependencies: WorkflowDependencies) {
  const initial = settingsFromConfiguration(configuration);
  const state: WorkflowState = {
    draft: initial,
    savedSettings: initial,
    preview: null,
    overrides: {},
    busy: "",
    catalogueError: "",
    status: "",
    error: "",
    previewFilter: "all",
    previewPage: 1,
    openRow: "",
    rejectedLevel: null,
    showFiles: false,
    confirming: false,
    approve: true,
    destroyed: false,
  };
  const listeners = new Set<() => void>();
  let version = 0,
    loadRequest = 0,
    interacted = false;
  const signature = ({
    automationMode: _mode,
    approvedStrategyHash: _hash,
    approvedPlanDigest: _digest,
    ...settings
  }: Settings) => JSON.stringify(settings);
  const dirty = () => signature(state.draft) !== signature(state.savedSettings);
  // Both editors share a server revision. Only include saved values from the other tab.
  const tags = ({
    tagUpdateEnabled,
    taggerEndpoint,
    tagUpdateMode,
    performerUpdateEnabled,
    performerEndpoint,
    performerUpdateMode,
    performerSkippedFields,
  }: Settings) => ({
    tagUpdateEnabled,
    taggerEndpoint,
    tagUpdateMode,
    performerUpdateEnabled,
    performerEndpoint,
    performerUpdateMode,
    performerSkippedFields,
  });
  // Both actions share storage with the strategy. Save each complete action even
  // while the other one is incomplete.
  function catalogueDraft() {
    const { draft, savedSettings } = state;
    const scene = draft.tagUpdateEnabled && !draft.taggerEndpoint ? savedSettings : draft;
    const performer = performerUpdateIncomplete(draft) ? savedSettings : draft;
    return {
      ...savedSettings,
      tagUpdateEnabled: scene.tagUpdateEnabled,
      taggerEndpoint: scene.taggerEndpoint,
      tagUpdateMode: scene.tagUpdateMode,
      performerUpdateEnabled: performer.performerUpdateEnabled,
      performerEndpoint: performer.performerEndpoint,
      performerUpdateMode: performer.performerUpdateMode,
      performerSkippedFields: performer.performerSkippedFields,
    };
  }
  const pendingCatalogue = () => signature(catalogueDraft()) !== signature(state.savedSettings);
  const strategyDraft = () => ({ ...state.draft, ...tags(state.savedSettings) });
  const strategyDirty = () => signature(strategyDraft()) !== signature(state.savedSettings);
  const tagsDirty = () => JSON.stringify(tags(state.draft)) !== JSON.stringify(tags(state.savedSettings));
  const invalidRules = () =>
    Boolean(state.rejectedLevel) ||
    (state.draft.moveEnabled && !state.draft.moveRules.length) ||
    state.draft.moveRules.some(rule => ruleError(rule, state.draft.moveRules.length)) ||
    // Patterns are needed only while renaming is on; filters always, like the move rules.
    (state.draft.renameEnabled && !state.draft.renameRules.length) ||
    state.draft.renameRules.some(rule =>
      state.draft.renameEnabled
        ? renameRuleError(rule, state.draft.renameRules.length)
        : filterError(rule, state.draft.renameRules.length),
    );
  const overridesPending = () => {
    const saved = state.preview?.overrides || {};
    return (
      Object.keys(state.overrides).length !== Object.keys(saved).length ||
      Object.entries(state.overrides).some(([id, root]) => saved[id] !== root)
    );
  };
  const hasOverrides = () => Object.keys(state.overrides).length > 0;
  // Approval belongs only to the current saved rules, regardless of how the user restored them.
  function syncApproval() {
    const matches = !strategyDirty();
    state.draft = {
      ...state.draft,
      approvedStrategyHash: matches ? state.savedSettings.approvedStrategyHash : "",
      approvedPlanDigest: matches ? state.savedSettings.approvedPlanDigest : "",
    };
  }
  function publish() {
    Array.from(listeners).forEach(listener => listener());
  }
  function view(
    update: Partial<
      Pick<
        WorkflowState,
        "previewFilter" | "previewPage" | "openRow" | "showFiles" | "confirming" | "approve" | "rejectedLevel"
      >
    >,
  ) {
    if (!state.destroyed) {
      Object.assign(state, update);
      publish();
    }
  }
  function changed(update: Partial<Settings>, affectsStrategy = true) {
    if (state.destroyed) return;
    const before = Object.fromEntries(Object.keys(update).map(key => [key, state.draft[key]]));
    dependencies.history?.record<Partial<Settings>>(affectsStrategy ? "organization" : "tags", before, update, value =>
      applyEdit(value, affectsStrategy),
    );
    applyEdit(update, affectsStrategy);
  }
  function applyEdit(update: Partial<Settings>, affectsStrategy: boolean) {
    if (state.destroyed) return;
    interacted = true;
    state.draft = { ...state.draft, ...update };
    if (affectsStrategy) {
      version++;
      state.rejectedLevel = null;
      syncApproval();
      state.preview = null;
      state.overrides = {};
      state.confirming = false;
      state.previewFilter = "all";
      state.previewPage = 1;
      state.showFiles = false;
      state.status = "";
      state.error = "";
    } else state.catalogueError = "";
    publish();
  }
  function layout(rule: number) {
    return state.draft.moveRules[rule];
  }
  function setLevels(hierarchyLevels: string[], rule: number) {
    changed({
      moveRules: state.draft.moveRules.map((item, index) => (index === rule ? { ...item, hierarchyLevels } : item)),
    });
  }
  function updateLevel(index: number, value: string, rule: number) {
    const levels = layout(rule).hierarchyLevels.slice();
    const message = levelError(value);
    // Reject the whole edit, including a paste, without changing the saved strategy or undo history.
    // A legacy value with several invalid characters can still be corrected one character at a time.
    if (message && !levelError(levels[index])) {
      view({ rejectedLevel: { rule, index, message } });
      return;
    }
    levels[index] = value;
    setLevels(levels, rule);
  }
  function moveLevel(index: number, direction: number, rule: number) {
    const nextIndex = index + direction,
      levels = layout(rule).hierarchyLevels.slice();
    if (nextIndex < 0 || nextIndex >= levels.length) return;
    [levels[index], levels[nextIndex]] = [levels[nextIndex], levels[index]];
    setLevels(levels, rule);
  }
  function removeLevel(index: number, rule: number) {
    setLevels(
      layout(rule).hierarchyLevels.filter((_level, levelIndex) => levelIndex !== index),
      rule,
    );
  }
  function addLevel(rule: number) {
    setLevels([...layout(rule).hierarchyLevels, "{title}"], rule);
  }
  function overrideDestination(fileId: string, root: string) {
    if (state.destroyed || state.busy || !state.preview) return;
    const next = { ...state.overrides };
    if (root) next[fileId] = root;
    else delete next[fileId];
    state.overrides = next;
    state.confirming = false;
    state.error = "";
    publish();
  }
  function clearOverrides() {
    if (state.destroyed || state.busy) return;
    state.overrides = {};
    state.confirming = false;
    state.error = "";
    publish();
  }
  async function load() {
    const request = ++loadRequest;
    try {
      const settings = await dependencies.getSettings();
      if (!state.destroyed && !interacted && request === loadRequest) {
        state.draft = settingsFromConfiguration(settings);
        state.savedSettings = state.draft;
        publish();
      }
    } catch {
      /* The hub-provided configuration remains a usable fallback. */
    }
  }
  function begin(kind: WorkflowState["busy"]) {
    if (state.destroyed || state.busy) return false;
    interacted = true;
    state.busy = kind;
    if (kind === "tags") state.catalogueError = "";
    else {
      state.status = "";
      state.error = "";
    }
    publish();
    return true;
  }
  function failed(failure: unknown) {
    if (!state.destroyed) {
      state.error = failure instanceof Error ? failure.message : String(failure);
      state.status = "";
    }
  }
  function finished() {
    if (!state.destroyed) {
      // A preview can normalize the draft, and a pending save can replace the approved rules.
      syncApproval();
      state.busy = "";
      publish();
    }
  }
  async function savePart(part: "save" | "tags") {
    if ((part === "save" && invalidRules()) || !begin(part)) return;
    const draft = part === "tags" ? catalogueDraft() : strategyDraft();
    try {
      await dependencies.configurePlugin(draft);
      if (!state.destroyed) {
        state.savedSettings = { ...draft, automationMode: state.draft.automationMode };
        if (part === "save") state.status = "Strategy saved.";
      }
    } catch (failure) {
      if (part === "tags") state.catalogueError = failure instanceof Error ? failure.message : String(failure);
      else failed(failure);
    } finally {
      finished();
    }
  }
  async function generatePreview() {
    if (invalidRules() || !begin("preview")) return;
    state.confirming = false;
    const draft = strategyDraft(),
      revision = version;
    state.status = "";
    try {
      const updating = overridesPending();
      const result = await dependencies.runPreview(draft, state.overrides);
      if (!state.destroyed && revision === version) {
        state.preview = result;
        state.overrides = result.overrides || {};
        // Server normalization is authoritative and does not persist the draft.
        if (result?.settings)
          state.draft = {
            ...settingsFromConfiguration(result.settings),
            ...tags(state.draft),
            automationMode: state.draft.automationMode,
          };
        state.previewFilter = "all";
        state.previewPage = 1;
        state.showFiles = updating;
        state.openRow = "";
      }
    } catch (failure) {
      if (revision === version) failed(failure);
    } finally {
      finished();
    }
  }
  function changePreviewFilter(value: PreviewFilter) {
    view({ previewFilter: value, previewPage: 1, showFiles: true });
  }
  function openConfirmation() {
    if (state.preview && !state.busy && !overridesPending()) view({ approve: !hasOverrides(), confirming: true });
  }
  function discard() {
    if (state.busy) return;
    state.preview = null;
    state.overrides = {};
    view({ showFiles: false, confirming: false });
  }
  function setRunMode(automationMode: Settings["automationMode"]) {
    if (
      state.destroyed ||
      (state.draft.automationMode === automationMode && state.savedSettings.automationMode === automationMode)
    )
      return;
    state.draft = { ...state.draft, automationMode };
    state.savedSettings = { ...state.savedSettings, automationMode };
    publish();
  }
  async function applyPlan(runNow: boolean) {
    const preview = state.preview,
      draft = strategyDraft(),
      revision = version;
    if (!preview || overridesPending() || (hasOverrides() && !runNow) || !begin("apply")) return;
    const automated = draft.automationMode !== "manual" && state.approve && !hasOverrides();
    const approvedSettings = automated
      ? { ...draft, approvedStrategyHash: preview.strategy_hash, approvedPlanDigest: preview.plan_digest }
      : draft;
    try {
      await dependencies.configurePlugin(approvedSettings);
      if (state.destroyed) return;
      state.savedSettings = { ...approvedSettings, automationMode: state.draft.automationMode };
      if (revision !== version) {
        state.status = "Strategy saved. Generate a new preview before running the changed strategy.";
        return;
      }
      state.draft = { ...state.savedSettings, ...tags(state.draft) };
      const jobId = runNow ? await dependencies.queueExecution(preview.strategy_hash, preview.plan_digest) : null;
      if (state.destroyed) return;
      state.confirming = false;
      const automationText =
        automated && state.draft.automationMode !== "manual" ? " Scheduled organization actions are approved." : "";
      state.status = jobId
        ? "Queued as Stash job " + jobId + "; progress is in Tasks." + automationText
        : "Strategy saved." + automationText;
      dependencies.notify(jobId ? "DirtyTasks execution queued." : "DirtyTasks strategy saved.");
      if (jobId) {
        state.preview = null;
        state.overrides = {};
      }
    } catch (failure) {
      failed(failure);
    } finally {
      finished();
    }
  }
  return {
    state,
    dirty,
    strategyDirty,
    tagsDirty,
    invalidRules,
    overridesPending,
    hasOverrides,
    overrideDestination,
    clearOverrides,
    layout,
    view,
    changed,
    updateLevel,
    moveLevel,
    removeLevel,
    addLevel,
    load,
    saveStrategy: () => savePart("save"),
    pendingCatalogue,
    saveTags: () => pendingCatalogue() && savePart("tags"),
    generatePreview,
    changePreviewFilter,
    openConfirmation,
    discard,
    setRunMode,
    applyPlan,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    destroy() {
      if (state.destroyed) return;
      state.destroyed = true;
      loadRequest++;
      publish();
      listeners.clear();
    },
  };
}
export type Workflow = ReturnType<typeof createWorkflow>;
