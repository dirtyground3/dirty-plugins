import { boxFilterLabel } from "../../domain/boxes";
import { boxOptions } from "../../domain/settings";
import { React, ui } from "../../runtime";
import { Field, RankButton } from "../Primitives";
import { BoxFilterDialog } from "./BoxFilterDialog";
import type { RankSettingsSectionProps } from "../../types";
export function BoxEditor(props: RankSettingsSectionProps) {
  const draft = props.draft;
  const changed = props.changed!;
  const setEditingCohort = props.setEditingCohort!;
  const toggleCohort = props.toggleCohort!;
  const updateBox = props.updateBox!;
  const addBox = props.addBox!;
  const removeBox = props.removeBox!;
  const setFilterBoxId = props.setFilterBoxId!;
  const counts = props.boxCounts || {};
  const filterBox = draft.genderBoxes.find(box => box.id === props.filterBoxId);
  return (
    <React.Fragment>
      <ui.SettingsSection
        title="Boxes"
        description="Performers only battle and rank against others in the same box. A box holds the performers that match its Stash filter, and has its own categories and ratings. Renaming a box or changing its filter keeps its ratings; new boxes start unrated."
      >
        <div className="dirty-rank-category-list">
          {draft.genderBoxes.map(box => {
            const nameError = !String(box.name || "").trim()
              ? "Enter a box name."
              : draft.genderBoxes.some(
                    other =>
                      other.id !== box.id &&
                      String(other.name || "")
                        .trim()
                        .toLowerCase() ===
                        String(box.name || "")
                          .trim()
                          .toLowerCase(),
                  )
                ? "Choose a unique box name."
                : "";
            const count = counts[box.id];
            return (
              <div className="dirty-rank-category-editor dirty-rank-box-editor" key={box.id} data-box-id={box.id}>
                <Field id={"dirty-rank-box-name-" + box.id} label="Box name" error={nameError}>
                  <input
                    className="form-control"
                    id={"dirty-rank-box-name-" + box.id}
                    value={box.name}
                    maxLength={80}
                    type="text"
                    onChange={event => {
                      updateBox(box.id, { name: event.target.value });
                    }}
                  />
                </Field>
                <div className="dirty-rank-box-filter d-flex flex-wrap align-items-center">
                  <span className="dirty-rank-box-filter-label">Performers</span>
                  <strong className="dirty-rank-box-filter-summary">{boxFilterLabel(box.filter)}</strong>
                  {count !== undefined && (
                    <span className="dirty-rank-box-count">
                      {count.toLocaleString() + (count === 1 ? " performer" : " performers")}
                    </span>
                  )}
                  <RankButton
                    onClick={() => {
                      setFilterBoxId(box.id);
                    }}
                  >
                    Edit filter
                  </RankButton>
                </div>
                <div className="dirty-rank-data-tools d-flex flex-wrap align-items-center">
                  <ui.SettingsToggle
                    checked={box.enabled}
                    label="Enable this box"
                    disabled={box.enabled && draft.enabledCohorts.length === 1}
                    onChange={(value: boolean) => {
                      toggleCohort(box.id, value);
                    }}
                  />
                  <RankButton
                    onClick={() => {
                      setEditingCohort(box.id);
                      props.showCategories?.();
                    }}
                  >
                    Edit categories
                  </RankButton>
                  <RankButton
                    disabled={draft.genderBoxes.length <= 1 || (box.enabled && draft.enabledCohorts.length === 1)}
                    onClick={() => {
                      removeBox(box.id);
                    }}
                    title="Remove this box from the options; its stored ratings are retained"
                  >
                    Remove box
                  </RankButton>
                </div>
              </div>
            );
          })}
        </div>
        <RankButton
          disabled={draft.genderBoxes.length >= 24}
          onClick={() => {
            setFilterBoxId(addBox());
          }}
        >
          + Add box
        </RankButton>
        {draft.enabledCohorts.length > 1 && (
          <div className="dirty-rank-settings-grid dirty-rank-settings-grid-compact" style={{ marginTop: "0.9rem" }}>
            <Field id="dirty-rank-default-cohort" label="Default box">
              <select
                className="form-control"
                id="dirty-rank-default-cohort"
                onChange={event => {
                  changed({ defaultCohort: event.target.value });
                }}
                value={draft.defaultCohort}
              >
                {boxOptions(draft, true).map(item => {
                  return (
                    <option key={item[0]} value={item[0]}>
                      {item[1]}
                    </option>
                  );
                })}
              </select>
            </Field>
          </div>
        )}
      </ui.SettingsSection>
      {filterBox && (
        <BoxFilterDialog
          key={filterBox.id}
          box={filterBox}
          onApply={filter => {
            updateBox(filterBox.id, { filter });
          }}
          onClose={() => {
            setFilterBoxId("");
          }}
        />
      )}
    </React.Fragment>
  );
}
