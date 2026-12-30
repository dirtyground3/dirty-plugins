/** The paint that display.css gives the icons other plugins draw in one colour. */
const PAINT = "dui-two-colours";

/**
 * Two colours of the theme, one above the other, which follow it by themselves. Solid icons are split by their own
 * size; one drawn with lines has several parts, so it is split by the 24 units such icons are drawn in.
 */
export function addTwoColours() {
  const stops = [
    ["0.55", "--dui-icon-top"],
    ["0.55", "--dui-accent"],
  ].map(([offset, color]) => `<stop offset="${offset}" style="stop-color: var(${color})"/>`);
  const holder = document.createElement("div");
  // Not display: none, with which browsers paint nothing.
  holder.innerHTML =
    '<svg aria-hidden="true" width="0" height="0" style="position: absolute">' +
    `<linearGradient id="${PAINT}" x2="0" y2="1">${stops.join("")}</linearGradient>` +
    `<linearGradient id="${PAINT}-lines" gradientUnits="userSpaceOnUse" x2="0" y2="24">${stops.join("")}</linearGradient>` +
    "</svg>";
  document.body.append(holder);
}

/** A copy of an icon of the bar; away from there, only this class says that it has the two colours. */
export function copyIcon(icon: Element | null): Element | null {
  if (!icon) return null;
  const copy = icon.cloneNode(true) as Element;
  const isPainted = [icon, ...Array.from(icon.querySelectorAll("*"))].some(part => {
    const { fill, stroke } = getComputedStyle(part);
    return (fill + stroke).includes(PAINT);
  });
  if (isPainted) copy.classList.add(PAINT);
  return copy;
}
