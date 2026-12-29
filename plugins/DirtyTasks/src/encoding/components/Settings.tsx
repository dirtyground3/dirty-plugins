import { React, hub, ui, runTask } from "../../runtime";
import { loadSettings, saveSettings, useSaveError } from "../../settings";
import { copy, newId, newRule, normalize, planKey, validation } from "../domain/rules";
import { FINISHED, PLANNING, RECOVERABLE, previewDescription, runDescription } from "../domain/workflow";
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
    settings.status.state === "loading"
      ? "Loading…"
      : settings.status.state === "saving"
        ? "Saving…"
        : !dirty || settings.status.state === "saved"
          ? "Saved"
          : settings.status.state === "pending"
            ? "Pending save"
            : "Save failed";
  const [workflowError, setError] = useState("");
  const error = useSaveError(settings) || workflowError;
  const mounted = useRef(true);
  const detecting = useRef(false);
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [preview, setPreview] = useState<WorkflowRecord | null>(null);
  const [previewId, setPreviewId] = useState("");
  const [run, setRun] = useState<WorkflowRecord | null>(null);
  const [runId, setRunId] = useState("");
  const [history, setHistory] = useState<WorkflowRecord[]>([]);
  const [page, setPage] = useState(1);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [openRule, setOpenRule] = useState("");
  const [removing, setRemoving] = useState("");
  let capture = hub.captureEnabled(window.location.search);
  function load() {
    setError("");
    return settings.reload();
  }
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  useEffect(() => {
    // The preview itself is stored; reopen it after the tab was closed.
    operation("latestPreview")
      .then(latest => {
        if (mounted.current && latest && latest.id) setPreviewId(current => current || latest.id);
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (props.active === false) return;
    let active = true,
      running = false;
    function refresh() {
      if (running) return;
      running = true;
      Promise.all([
        operation("listRuns"),
        previewId ? operation("getPreview", { id: previewId, page }) : Promise.resolve(null),
        runId ? operation("getRun", { id: runId, page }) : Promise.resolve(null),
      ])
        .then(values => {
          if (!active) return;
          setHistory(values[0]);
          setPreview(values[1]);
          setRun(values[2]);
          if (!runId) {
            let current = values[0].find(r => FINISHED.indexOf(r.status) < 0);
            if (current) setRunId(current.id);
          }
        })
        .catch(failure => {
          if (active) setError(failure.message);
        })
        .finally(() => {
          running = false;
        });
    }
    refresh();
    let timer = setInterval(refresh, 2000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [previewId, runId, page, props.active]);
  function changed(next: SettingsValue) {
    const affectsPreview = planKey(draft) !== planKey(next);
    function apply(value: SettingsValue) {
      setDraft(value);
      if (affectsPreview) {
        setPreviewId("");
        setPreview(null);
        setExcluded([]);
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
          setPreviewId((value as WorkflowRecord).id);
          setPage(1);
          setOpenRule("");
        }
        if (mode === "startRun") {
          setRunId((value as WorkflowRecord).id);
          setPreviewId("");
        }
        if (args && args.id === runId) return operation("getRun", { id: runId, page }).then(setRun);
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
  let readyCount = (preview && preview.counts && preview.counts.ready) || 0;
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
  return (
    <div className={"dirty-tasks-encoding" + (capture ? " dirty-tasks-encoding-capture" : "")}>
      <div className="dirty-ui-toolbar">
        <h3>Rules</h3>
        <ui.SaveStatus
          state={
            invalid && settings.status.state !== "loading" ? "invalid" : error ? "error" : dirty ? "pending" : "saved"
          }
          message={settings.status.state === "loading" ? status : invalid || status}
        />
        <span className="dirty-ui-spacer" />
        <ui.Button onClick={addRule}>Add rule</ui.Button>
        <ui.Button
          tone="primary"
          busy={busy === "preview"}
          disabled={Boolean(busy) || dirty || Boolean(invalid) || !draft.rules.some(rule => rule.enabled)}
          onClick={() => {
            act("preview");
          }}
        >
          Preview
        </ui.Button>
      </div>
      {error && (
        <ui.StateView
          title="Encoding needs attention"
          detail={capture ? "Details hidden" : error}
          actions={<ui.Button onClick={load}>Reload saved settings</ui.Button>}
        />
      )}
      {!draft.rules.length ? (
        <ui.StateView
          title="Start with a rule"
          detail="A rule picks scenes with a Stash filter and encodes them with a profile. Nothing runs until you preview and confirm."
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
                trigger={props.renderTrigger?.(r)}
                index={index}
                capture={capture}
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
          description={previewDescription(preview)}
          onPage={setPage}
          capture={capture}
          excluded={excluded}
          onExclude={(id, remove) => {
            setExcluded(current =>
              remove ? current.concat(id).filter((v, i, a) => a.indexOf(v) === i) : current.filter(v => v !== id),
            );
          }}
          actions={
            PLANNING.indexOf(preview.status) >= 0 ? (
              <ui.Button
                busy={busy === "cancelPreview"}
                disabled={Boolean(preview.cancelRequested)}
                onClick={() => {
                  act("cancelPreview", { id: preview.id }).then(() => {
                    setPreview(Object.assign({}, preview, { cancelRequested: true }));
                  });
                }}
              >
                {preview.cancelRequested ? "Stopping…" : "Cancel preview"}
              </ui.Button>
            ) : (
              <React.Fragment>
                <ui.Button
                  tone="quiet"
                  onClick={() => {
                    let id = preview.id;
                    setPreviewId("");
                    setPreview(null);
                    setExcluded([]);
                    if (["ready", "cancelled", "failed"].indexOf(preview.status) >= 0)
                      operation("discardPreview", { id }).catch(() => {});
                  }}
                >
                  Discard
                </ui.Button>
                {preview.status === "ready" && (
                  <ui.Button
                    tone="primary"
                    disabled={Boolean(busy) || dirty || !readyCount}
                    onClick={() => act("startRun", { id: previewId, excludedScenes: excluded })}
                  >
                    {!readyCount
                      ? "Nothing to encode"
                      : excluded.length
                        ? "Encode selected files"
                        : (preview?.readyActions?.repair === readyCount ? "Check and repair " : "Encode ") +
                          readyCount +
                          (readyCount === 1 ? " file" : " files")}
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
          onPage={setPage}
          capture={capture}
          title={
            (run.automatic ? "Automatic run" : "Manual run") +
            (run.created ? " · " + new Date(run.created * 1000).toLocaleString() : "")
          }
          description={runDescription(run)}
          busy={Boolean(busy)}
          onFileAction={act}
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
              <ui.Button
                tone="quiet"
                onClick={() => {
                  setRunId("");
                  setRun(null);
                  setPage(1);
                }}
              >
                Close
              </ui.Button>
            )
          }
        />
      )}
      <RunHistory
        history={history}
        onSelect={id => {
          setRunId(id);
          setPage(1);
        }}
      />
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
