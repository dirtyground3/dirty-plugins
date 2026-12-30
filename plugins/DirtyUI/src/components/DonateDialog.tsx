import { React, ui } from "../runtime";

const PAGE = "https://opencollective.com/stashapp";
/** Stash's own donation button, as the menu bar's settings name it. */
export const DONATE = `[href="${PAGE}"]`;

/** Asked once the donation button is hidden, which it stays. */
export function DonateDialog({ onClose }: { onClose(): void }) {
  const yes = React.useRef<HTMLButtonElement>(null);
  return (
    <ui.Dialog
      ariaLabel="Did you consider donating?"
      onClose={onClose}
      className="dirty-ui-panel dui-donate"
      initialFocusRef={yes}
    >
      <h2>Did you consider donating?</h2>
      <a href={PAGE} target="_blank" rel="noreferrer">
        {PAGE.replace("https://", "")}
      </a>
      <div className="dirty-ui-control-row">
        <ui.Button tone="primary" buttonRef={yes} onClick={onClose}>
          Yes
        </ui.Button>
      </div>
    </ui.Dialog>
  );
}
