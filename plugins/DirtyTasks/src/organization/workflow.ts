import {
  filterError,
  levelError,
  missingPerformerChoice,
  missingSceneChoice,
  renameRuleError,
  ruleError,
  settingsFromConfiguration,
} from "./domain/settings";
import type { Preview, PreviewFilter, Settings } from "./types";
import type { TaskHistory } from "../history";
export interface WorkflowDependencies {
  history?: TaskHistory;
  getSettings(): Promise<Record<string, unknown>>;
  runPreview(settings: Settings): Promise<Preview>;
  /** Answers with the settings as they were stored. */
  configurePlugin(settings: Settings): Promise<{ settings?: Record<string, unknown> } | void>;
  queueExecution(strategyHash: string, planDigest: string): Promise<string>;
  notify(message: string): void;
}
export interface WorkflowState {
  draft: Settings;
  savedSettings: Settings;
  preview: Preview | null;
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
  previewNeeded: boolean;
  destroyed: boolean;
}
/** File organization deliberately retains manual saves and explicit reviewed-plan confirmation. */
export function createWorkflow(configuration: unknown, dependencies: WorkflowDependencies) {
  const initial = settingsFromConfiguration(configuration);
  const state: WorkflowState = {
    draft: initial,
    savedSettings: initial,
    preview: null,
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
    previewNeeded: false,
    destroyed: false,
  };
  const listeners = new Set<() => void>();
  let version = 0,
    loadRequest = 0;
  const signature = ({ automationMode: _mode, approvedStrategyHash: _hash, ...settings }: Settings) =>
    JSON.stringify(settings);
  // Both editors share a server revision. Only include saved values from the other tab.
  const tags = ({
    tagUpdateEnabled,
    taggerEndpoint,
    tagUpdateMode,
    tagCreateMissing,
    performerUpdateEnabled,
    performerEndpoint,
    performerUpdateMode,
    performerSkippedFields,
  }: Settings) => ({
    tagUpdateEnabled,
    taggerEndpoint,
    tagUpdateMode,
    tagCreateMissing,
    performerUpdateEnabled,
    performerEndpoint,
    performerUpdateMode,
    performerSkippedFields,
  });
  // Both actions share storage with the strategy. Save each complete action even
  // while the other one is incomplete.
  function catalogueDraft() {
    const { draft, savedSettings } = state;
    const scene = missingSceneChoice(draft) ? savedSettings : draft;
    const performer = missingPerformerChoice(draft) ? savedSettings : draft;
    return {
      ...savedSettings,
      tagUpdateEnabled: scene.tagUpdateEnabled,
      taggerEndpoint: scene.taggerEndpoint,
      tagUpdateMode: scene.tagUpdateMode,
      tagCreateMissing: scene.tagCreateMissing,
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
    state.draft.moveRules.some((rule, index, rules) => ruleError(rule, index === rules.length - 1)) ||
    // Patterns are needed only while renaming is on; filters always, like the move rules.
    (state.draft.renameEnabled && !state.draft.renameRules.length) ||
    state.draft.renameRules.some((rule, index, rules) =>
      (state.draft.renameEnabled ? renameRuleError : filterError)(rule, index === rules.length - 1),
    );
  // Rule names only label the rules, so the server leaves them out of an approval too.
  const unnamed = <T extends { name: string }>(rules: T[]) => rules.map(rule => ({ ...rule, name: "" }));
  const planned = (settings: Settings) =>
    signature({
      ...settings,
      moveRules: unnamed(settings.moveRules),
      renameRules: unnamed(settings.renameRules),
    });
  // Approval belongs only to the current saved rules, regardless of how the user restored them.
  function syncApproval() {
    const matches = planned(strategyDraft()) === planned(state.savedSettings);
    state.draft = { ...state.draft, approvedStrategyHash: matches ? state.savedSettings.approvedStrategyHash : "" };
  }
  const automated = () =>
    state.draft.automationMode !== "manual" && (state.draft.moveEnabled || state.draft.renameEnabled);
  // Automatic runs never ask, so rules that run by themselves are saved only together with their approval.
  function needsApproval() {
    const { draft, preview } = state;
    return (
      automated() &&
      (!draft.approvedStrategyHash || Boolean(preview && preview.strategy_hash !== draft.approvedStrategyHash))
    );
  }
  function publish() {
    Array.from(listeners).forEach(listener => listener());
  }
  function view(
    update: Partial<
      Pick<
        WorkflowState,
        "previewFilter" | "previewPage" | "openRow" | "showFiles" | "confirming" | "previewNeeded" | "rejectedLevel"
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
    state.draft = { ...state.draft, ...update };
    if (affectsStrategy) {
      version++;
      state.rejectedLevel = null;
      syncApproval();
      state.preview = null;
      state.confirming = false;
      state.previewNeeded = false;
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
  // Shows what is stored now; what the user changed since `base` stays on top of it.
  function adopt(stored: Settings, base: Settings) {
    const edited = Object.entries(state.draft).filter(
      ([key, value]) => JSON.stringify(value) !== JSON.stringify(base[key]),
    );
    state.savedSettings = stored;
    state.draft = { ...stored, ...Object.fromEntries(edited) };
  }
  async function store(settings: Settings, base: Settings) {
    const result = await dependencies.configurePlugin(settings);
    if (state.destroyed) return;
    // The server may correct values, such as a filename length that is too short.
    const stored = result?.settings ? settingsFromConfiguration(result.settings) : settings;
    adopt({ ...stored, automationMode: state.draft.automationMode }, base);
  }
  async function load() {
    const request = ++loadRequest;
    try {
      const loaded = settingsFromConfiguration(await dependencies.getSettings());
      if (state.destroyed || request !== loadRequest) return;
      const before = signature(strategyDraft());
      adopt(loaded, state.savedSettings);
      syncApproval();
      if (signature(strategyDraft()) !== before) {
        version++;
        state.preview = null;
        state.confirming = false;
      }
      publish();
    } catch {
      /* The hub-provided configuration remains a usable fallback. */
    }
  }
  function begin(kind: WorkflowState["busy"]) {
    if (state.destroyed || state.busy) return false;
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
      await store(draft, draft);
      if (part === "save") state.status = "Strategy saved.";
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
      const result = await dependencies.runPreview(draft);
      if (!state.destroyed && revision === version) {
        state.preview = result;
        // Server normalization is authoritative and does not persist the draft.
        if (result?.settings)
          state.draft = {
            ...settingsFromConfiguration(result.settings),
            ...tags(state.draft),
            automationMode: state.draft.automationMode,
          };
        state.previewFilter = "all";
        state.previewPage = 1;
        state.showFiles = false;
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
    if (state.busy) return;
    if (state.preview) view({ confirming: true });
    else if (needsApproval()) view({ previewNeeded: true });
  }
  function previewForApproval() {
    view({ previewNeeded: false });
    return generatePreview();
  }
  function discard() {
    if (state.busy) return;
    state.preview = null;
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
    if (!preview || !begin("apply")) return;
    const approving = automated();
    const approvedSettings = approving ? { ...draft, approvedStrategyHash: preview.strategy_hash } : draft;
    try {
      await store(approvedSettings, draft);
      if (state.destroyed) return;
      if (revision !== version) {
        state.status = "Strategy saved without your last changes. Press Run… again.";
        return;
      }
      const jobId = runNow ? await dependencies.queueExecution(preview.strategy_hash, preview.plan_digest) : null;
      if (state.destroyed) return;
      state.confirming = false;
      const automationText =
        approving && state.draft.automationMode !== "manual" ? " Automatic runs are approved." : "";
      state.status = jobId
        ? "Queued as Stash job " + jobId + "; progress is in Tasks." + automationText
        : "Strategy saved." + automationText;
      dependencies.notify(jobId ? "DirtyTasks execution queued." : "DirtyTasks strategy saved.");
      if (jobId) state.preview = null;
    } catch (failure) {
      failed(failure);
    } finally {
      finished();
    }
  }
  return {
    state,
    strategyDirty,
    automated,
    needsApproval,
    tagsDirty,
    invalidRules,
    layout,
    view,
    changed,
    updateLevel,
    moveLevel,
    removeLevel,
    addLevel,
    load,
    saveStrategy: async () => (needsApproval() ? openConfirmation() : savePart("save")),
    pendingCatalogue,
    saveTags: () => pendingCatalogue() && savePart("tags"),
    generatePreview,
    previewForApproval,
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
