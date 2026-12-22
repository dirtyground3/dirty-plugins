import { React, ui } from "../../runtime";
import type { ReactNode, ChangeEvent } from "react";
import type { NumericDraft, Option } from "../types";
/** One row of a list: the label, then the control. The help is its tooltip, so rows stay one line. */
export function field(
  id: string,
  label: string,
  value: NumericDraft,
  change: (value: string) => void,
  options?: Option[],
  help?: string,
  action?: ReactNode,
) {
  let props = {
    value,
    title: help,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      change(event.target.value);
    },
    className: "form-control" + (options ? " dirty-ui-select" : ""),
  };
  let control = options ? (
    <select {...props}>
      {options.map(item => (
        <option key={item[0]} value={item[0]}>
          {item[1]}
        </option>
      ))}
    </select>
  ) : (
    <input {...Object.assign(props, { type: /-(width|height|rate)$/.test(id) ? "number" : "text", step: "any" })} />
  );
  return (
    <ui.Field id={id} label={label} action={action}>
      {control}
    </ui.Field>
  );
}
/** A range input between two words, with its value beside it. Field adds the ID. */
export function Slider(props: {
  id?: string;
  "aria-describedby"?: string;
  value: number;
  min: number;
  max: number;
  low: string;
  high: string;
  text: string;
  title: string;
  onChange(event: ChangeEvent<HTMLInputElement>): void;
}) {
  const { low, high, text, ...input } = props;
  return (
    <div className="dirty-tasks-encoding-slider">
      <span className="dirty-tasks-encoding-slider-low">{low}</span>
      <input type="range" step={1} aria-valuetext={text} {...input} />
      <span className="dirty-tasks-encoding-slider-high">{high}</span>
      <output htmlFor={props.id}>{text}</output>
    </div>
  );
}
export function hidden(text: string) {
  return <span className="sr-only">{text}</span>;
}
