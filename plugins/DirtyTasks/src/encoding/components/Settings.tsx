import { React, PluginApi, hub, ui, runTask } from "../../runtime";
import { loadSettings, saveSettings, useSaveError } from "../../settings";
import { copy, newId, newRule, normalize, planKey, validation } from "../domain/rules";
import {
  FINISHED,
  PLANNING,
  RECOVERABLE,
  countFiles,
  goesOn,
  previewDescription,
  runDescription,
} from "../domain/workflow";
import { RuleRow } from "./RuleRow";
import { Performance } from "./Performance";
import { Profiles } from "./Profiles";
import { Results } from "./Results";
import { RunHistory } from "./RunHistory";
import { WorkflowDialogs } from "./WorkflowDialogs";
import type {
  SettingsProps,
  SettingsValue,
  WorkflowRecord,
  Capabilities,
  Profile,
  Rule,
  OperationMode,
  Operation,
} from "../types";

const operation: Operation = (mode, args) => runTask("encoding", mode, args);

export function Settings(props: SettingsProps) {
  const { useState, useRef, useEffect } = React;
  const settings = hub.react.useSettingsDraft<SettingsValue, Partial<SettingsValue>, SettingsValue, unknown>({
    initialValue: normalize(props.configuration || {}),
    load: () => loadSettings("encoding"),
    onLoaded: () => props.history?.reset("encoding"),
    normalize,
    validate: validation,
    comparable: JSON.stringify,
    serialize: copy,
    save: value => saveSettings("encoding", value),
    delay: 500,
    onDirtyChange: props.onDirtyChange,
    onSaved: () => setError(""),
  });
  const { draft, setDraft, dirty, invalid } = settings;
  const status =
    settings.status.state === "saving"
      ? "Saving…"
      : !dirty || settings.status.state === "saved"
        ? "Saved"
        : settings.status.state === "pending"
          ? "Pending save"
          : "Save failed";
  const [workflowError, setError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const saveError = useSaveError(settings);
  const error = saveError || workflowError || refreshError;
  const mounted = useRef(true);
  // Rules count their scenes once this tab was opened, and not again on each return to it.
  const opened = useRef(false);
  if (props.active !== false) opened.current = true;
  const detecting = useRef(false);
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [preview, setPreview] = useState<WorkflowRecord | null>(null);
  const [previewId, setPreviewId] = useState("");
  const [run, setRun] = useState<WorkflowRecord | null>(null);
  const [runId, setRunId] = useState("");
  const [history, setHistory] = useState<WorkflowRecord[]>([]);
  const [previewPage, setPreviewPage] = useState(1);
  const [previewExcluded, setPreviewExcluded] = useState<string[]>([]);
  const [runPage, setRunPage] = useState(1);
  const [runExcluded, setRunExcluded] = useState<string[]>([]);
  const shownRun = useRef("");
  shownRun.current = runId + " " + runPage;
  const [busy, setBusy] = useState("");
  const [openRule, setOpenRule] = useState("");
  const [removing, setRemoving] = useState("");
  let capture = hub.captureEnabled(window.location.search);
  function load() {
    setError("");
    refresh.current();
    return settings.reload();
  }
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  // The preview itself is stored; open one from before this tab was opened or from another page.
  const findPreview = useRef(() => {});
  findPreview.current = () => {
    if (previewId || dirty) return;
    operation("latestPreview")
      .then(latest => {
        if (mounted.current && latest && latest.id) setPreviewId(current => current || latest.id);
      })
      .catch(() => {});
  };
  const refresh = useRef<(poll?: boolean) => void>(() => {});
  useEffect(() => {
    if (props.active === false) return;
    let active = true,
      running = false,
      again = false;
    function ask(poll?: boolean) {
      // What happened during a request may be missing from its answer, and nothing else would ask later.
      if (running) {
        again = again || !poll;
        return;
      }
      running = true;
      Promise.all([
        operation("listRuns"),
        previewId ? operation("getPreview", { id: previewId, page: previewPage }) : Promise.resolve(null),
        runId ? operation("getRun", { id: runId, page: runPage }) : Promise.resolve(null),
      ])
        .then(values => {
          if (!active) return;
          setRefreshError("");
          setHistory(values[0]);
          if (previewId && !values[1])
            showPreview(""); // cancelled, or replaced by a newer one
          else setPreview(values[1]);
          setRun(values[2]);
          if (!runId) {
            let current = values[0].find(r => FINISHED.indexOf(r.status) < 0 || r.fileActionPending);
            if (current) setRunId(current.id);
          }
        })
        .catch(failure => {
          if (active) setRefreshError(failure.message);
        })
        .finally(() => {
          running = false;
          if (active && again) {
            again = false;
            ask();
          }
        });
    }
    refresh.current = ask;
    ask();
    return () => {
      active = false;
      refresh.current = () => {};
    };
  }, [previewId, runId, previewPage, runPage, props.active]);
  const live =
    Boolean(refreshError || run?.fileActions?.error || (runId && !run)) ||
    Boolean(previewId && (!preview || PLANNING.includes(preview.status))) ||
    history.concat(run || []).some(goesOn);
  useEffect(() => {
    if (props.active === false || !live) return;
    const timer = setInterval(() => refresh.current(true), 2000);
    return () => clearInterval(timer);
  }, [live, props.active]);
  // While nothing goes on, a job or coming back to the window tells that something may have changed.
  useEffect(() => {
    if (props.active === false) return;
    const onFocus = () => {
      refresh.current();
      findPreview.current();
    };
    findPreview.current();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [props.active]);
  const event = PluginApi.GQL.useJobsSubscribeSubscription().data?.jobsSubscribe;
  const job = event?.job;
  useEffect(() => {
    if (props.active === false || !job?.description?.includes("DirtyTasks: encoding:")) return;
    refresh.current();
    findPreview.current();
  }, [event?.type, job?.id, job?.status, job?.description]);
  function changed(next: SettingsValue) {
    const affectsPreview = planKey(draft) !== planKey(next);
    function apply(value: SettingsValue) {
      setDraft(value);
      if (affectsPreview) {
        showPreview("");
        setRemoving("");
      }
    }
    props.history?.record("encoding", draft, next, apply);
    apply(next);
  }
  function updateRule(index: number, value: Rule) {
    let next = copy(draft);
    next.rules[index] = value;
    changed(next);
  }
  function updateProfile(value: Profile) {
    changed({ ...draft, profiles: draft.profiles.map(item => (item.id === value.id ? value : item)) });
  }
  function addProfile(value: Profile, after?: Profile) {
    const profiles = draft.profiles.slice();
    const index = after ? profiles.findIndex(item => item.id === after.id) : -1;
    profiles.splice(index < 0 ? profiles.length : index + 1, 0, value);
    changed({ ...draft, profiles });
  }
  function act(mode: OperationMode, args?: Record<string, unknown>) {
    setBusy(mode);
    setError("");
    return operation(mode, args)
      .then(value => {
        if (mode === "preview") {
          showPreview((value as WorkflowRecord).id);
          setOpenRule("");
        }
        if (mode === "startRun" || mode === "startRepair") {
          showRun((value as WorkflowRecord).id);
          if (mode === "startRun") showPreview("");
          return value;
        }
        if (args && args.id === runId)
          return operation("getRun", { id: runId, page: runPage }).then(value => {
            if (shownRun.current === runId + " " + runPage) setRun(value);
          });
        return value;
      })
      .catch(failure => {
        setError(failure.message || String(failure));
      })
      .finally(() => {
        setBusy("");
      });
  }
  function addRule() {
    let next = copy(draft),
      rule = newRule(next.profiles);
    next.rules.push(rule);
    changed(next);
    setOpenRule(rule.id);
  }
  function showPreview(id: string) {
    setPreviewId(id);
    setPreview(null);
    setPreviewPage(1);
    setPreviewExcluded([]);
  }
  function showRun(id: string) {
    setRunId(id);
    setRun(null);
    setRunPage(1);
    setRunExcluded([]);
  }
  const exclude = (update: typeof setRunExcluded) => (id: string, remove: boolean) =>
    update(current => (remove ? [...new Set([...current, id])] : current.filter(item => item !== id)));
  const files = (excluded: string[], count: number) => (excluded.length ? "selected files" : countFiles(count));
  const readyCount = preview?.counts?.ready || 0;
  const checkCount = preview?.readyActions?.repair || 0;
  const foundCount = preview?.repairable || 0;
  const repairable = (run && FINISHED.includes(run.status) && run.repairable) || 0;
  const removingRule = draft.rules.find(r => r.id === removing),
    removingProfile = draft.profiles.find(p => p.id === removing);
  const detection = {
    capabilities: caps,
    onDetect: () => {
      if (detecting.current) return;
      detecting.current = true;
      operation("capabilities")
        .then(value => {
          if (mounted.current) setCaps(value as Capabilities);
        })
        // The next editor tries again; meanwhile a saved GPU stays selectable.
        .catch(() => {
          detecting.current = false;
        });
    },
  };
  let runActive = run && FINISHED.indexOf(run.status) < 0;
  const runActing = Boolean(run?.fileAction && ["queued", "running"].includes(run.fileAction.status));
  const working = Boolean(runId && (!run || runActive));
  const attention = error && (
    <ui.StateView
      title="Encoding needs attention"
      detail={capture ? "Details hidden" : error}
      actions={<ui.Button onClick={load}>Reload saved settings</ui.Button>}
    />
  );
  if (!settings.ready) return attention || <ui.StateView title="Loading encoding settings…" />;
  return (
    <div className={"dirty-tasks-encoding" + (capture ? " dirty-tasks-encoding-capture" : "")}>
      <div className="dirty-ui-toolbar">
        <h3>Rules</h3>
        <ui.SaveStatus
          state={invalid ? "invalid" : saveError ? "error" : dirty ? "pending" : "saved"}
          message={invalid || status}
        />
        <span className="dirty-ui-spacer" />
        <ui.Button onClick={addRule}>Add rule</ui.Button>
        <ui.Button
          tone="primary"
          title="Shows a preview first. Nothing changes until you confirm."
          busy={busy === "preview"}
          disabled={Boolean(busy) || dirty || Boolean(invalid) || !draft.rules.some(rule => rule.enabled)}
          onClick={() => {
            act("preview");
          }}
        >
          Run…
        </ui.Button>
      </div>
      {attention}
      {!draft.rules.length ? (
        <ui.StateView
          title="Start with a rule"
          detail="A rule picks scenes with a Stash filter and encodes them with a profile. Run… shows a preview first; nothing changes until you confirm."
          actions={
            <ui.Button tone="primary" onClick={addRule}>
              Add rule
            </ui.Button>
          }
        />
      ) : (
        <div className="dirty-ui-row-list">
          {draft.rules.map((r, index) => {
            return (
              <RuleRow
                key={r.id}
                rule={r}
                index={index}
                capture={capture}
                counting={opened.current}
                last={index === draft.rules.length - 1}
                profiles={draft.profiles}
                open={openRule === r.id}
                onToggle={() => {
                  setOpenRule(openRule === r.id ? "" : r.id);
                }}
                onChange={value => {
                  updateRule(index, value);
                }}
                onMove={direction => {
                  let next = copy(draft),
                    other = index + direction;
                  let temp = next.rules[index];
                  next.rules[index] = next.rules[other];
                  next.rules[other] = temp;
                  changed(next);
                }}
                onDuplicate={() => {
                  let next = copy(draft),
                    duplicate = copy(r);
                  duplicate.id = newId("rule");
                  duplicate.enabled = false;
                  duplicate.name += " copy";
                  next.rules.splice(index + 1, 0, duplicate);
                  changed(next);
                  setOpenRule(duplicate.id);
                }}
                onRemove={() => {
                  setRemoving(r.id);
                }}
              />
            );
          })}
        </div>
      )}
      <div className="dirty-tasks-encoding-group">
        <Profiles
          profiles={draft.profiles}
          rules={draft.rules}
          {...detection}
          onAdd={addProfile}
          onChange={updateProfile}
          onRemove={setRemoving}
          onError={message => hub.ui.notify(message, "error")}
        />
        <Performance
          value={draft.performance}
          capture={capture}
          onChange={performance => changed({ ...draft, performance })}
          rules={draft.rules}
          onRule={rule =>
            updateRule(
              draft.rules.findIndex(item => item.id === rule.id),
              rule,
            )
          }
        />
      </div>
      {preview && (
        <Results
          kind="preview"
          record={preview}
          title="Preview"
          status={previewDescription(preview)}
          onPage={setPreviewPage}
          capture={capture}
          excluded={previewExcluded}
          onExclude={exclude(setPreviewExcluded)}
          actions={
            PLANNING.indexOf(preview.status) >= 0 ? (
              <ui.Button
                busy={busy === "cancelPreview"}
                disabled={Boolean(preview.cancelRequested)}
                onClick={() => {
                  act("cancelPreview", { id: preview.id }).then(() => refresh.current());
                }}
              >
                {preview.cancelRequested ? "Stopping…" : "Cancel preview"}
              </ui.Button>
            ) : (
              <React.Fragment>
                <ui.Button
                  tone="quiet"
                  busy={busy === "discardPreview"}
                  disabled={Boolean(busy)}
                  onClick={() => {
                    act("discardPreview", { id: preview.id }).then(() => refresh.current());
                  }}
                >
                  Discard
                </ui.Button>
                {preview.status === "ready" && checkCount > 0 && (
                  <ui.Button
                    tone={checkCount === readyCount && !foundCount ? "primary" : "secondary"}
                    disabled={Boolean(busy) || dirty || working}
                    onClick={() => act("startRun", { id: previewId, excludedScenes: previewExcluded, checkOnly: true })}
                  >
                    {"Check " + files(previewExcluded, checkCount)}
                  </ui.Button>
                )}
                {preview.status === "ready" && foundCount > 0 && (
                  <ui.Button
                    tone="primary"
                    busy={busy === "startRepair"}
                    disabled={Boolean(busy) || dirty || working}
                    onClick={() =>
                      act("startRepair", { id: previewId, excludedScenes: previewExcluded, expected: foundCount })
                    }
                  >
                    {"Repair " + files(previewExcluded, foundCount)}
                  </ui.Button>
                )}
                {preview.status === "ready" && (checkCount < readyCount || (!readyCount && !foundCount)) && (
                  <ui.Button
                    tone={foundCount ? "secondary" : "primary"}
                    disabled={Boolean(busy) || dirty || working || !readyCount}
                    onClick={() => act("startRun", { id: previewId, excludedScenes: previewExcluded })}
                  >
                    {readyCount ? "Encode " + files(previewExcluded, readyCount - checkCount) : "Nothing to do"}
                  </ui.Button>
                )}
              </React.Fragment>
            )
          }
        />
      )}
      {run && (
        <Results
          kind="run"
          record={run}
          onPage={setRunPage}
          capture={capture}
          title={
            (run.checkOnly ? "Check" : "Run") +
            (run.created ? " · " + new Date(run.created * 1000).toLocaleString() : "")
          }
          status={runDescription(run)}
          busy={Boolean(busy)}
          onFileAction={act}
          excluded={runExcluded}
          onExclude={repairable ? exclude(setRunExcluded) : undefined}
          onClose={runActive || runActing ? undefined : () => showRun("")}
          actions={
            runActive ? (
              <React.Fragment>
                {run.status === "recovery" ? (
                  <React.Fragment>
                    <ui.Button
                      disabled={Boolean(busy)}
                      onClick={() => {
                        act("retryRecovery", { id: run.id });
                      }}
                    >
                      Retry recovery
                    </ui.Button>
                    <ui.Button disabled={Boolean(busy)} onClick={() => act("cancelRun", { id: run.id })}>
                      Cancel run
                    </ui.Button>
                  </React.Fragment>
                ) : (
                  <React.Fragment>
                    {run.status === "paused" ? (
                      <ui.Button
                        tone="primary"
                        busy={busy === "resumeRun"}
                        disabled={Boolean(busy)}
                        onClick={() => {
                          act("resumeRun", { id: run.id });
                        }}
                      >
                        Resume
                      </ui.Button>
                    ) : (
                      <ui.Button
                        busy={busy === "pauseRun"}
                        disabled={Boolean(busy) || Boolean(run.pauseRequested)}
                        onClick={() => {
                          act("pauseRun", { id: run.id });
                        }}
                      >
                        {run.pauseRequested ? "Pausing…" : "Pause"}
                      </ui.Button>
                    )}
                    <ui.Button
                      disabled={Boolean(busy)}
                      onClick={() => {
                        act("cancelRun", { id: run.id });
                      }}
                    >
                      Cancel run
                    </ui.Button>
                  </React.Fragment>
                )}
                {run.status !== "recovery" && RECOVERABLE.indexOf(run.status) >= 0 && (
                  <ui.ActionMenu
                    ariaLabel="More run actions"
                    items={[
                      {
                        label: "Recover interrupted run",
                        disabled: Boolean(busy),
                        onSelect: () => {
                          act("retryRecovery", { id: run.id });
                        },
                      },
                    ]}
                  />
                )}
              </React.Fragment>
            ) : (
              repairable > 0 && (
                <ui.Button
                  tone="primary"
                  busy={busy === "startRepair"}
                  disabled={Boolean(busy) || dirty}
                  onClick={() => act("startRepair", { id: run.id, excludedScenes: runExcluded, expected: repairable })}
                >
                  {"Repair " + files(runExcluded, repairable)}
                </ui.Button>
              )
            )
          }
        />
      )}
      <RunHistory history={history} onSelect={showRun} />
      <WorkflowDialogs
        removing={
          removingRule
            ? { kind: "rule", name: removingRule.name }
            : removingProfile && { kind: "profile", name: removingProfile.name }
        }
        onCloseRemove={() => {
          setRemoving("");
        }}
        onRemove={() => {
          changed({
            ...draft,
            rules: draft.rules.filter(r => r.id !== removing),
            profiles: draft.profiles.filter(p => p.id !== removing),
          });
          setRemoving("");
        }}
      />
    </div>
  );
}
