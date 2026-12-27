/** Text that takes as many lines as it needs, wherever it is. */
const LINES = /(Description|TagNames|FilePath|Aliases|Counts)$/;

/** Whether this part of the card has less room than it needs: it is cut off, squeezed or beyond the picture. */
export function isTight(cards: HTMLElement, part: string, enlarged: boolean) {
  const element = cards.querySelector<HTMLElement>(`[data-part="${part}"]`);
  if (!element || element.dataset.label) return false;
  const box = element.getBoundingClientRect();
  const picture = element.closest(".dui-areas")?.getBoundingClientRect();
  if (
    picture &&
    Math.max(picture.left - box.left, box.right - picture.right, picture.top - box.top, box.bottom - picture.bottom) > 2
  )
    return true;
  // A long title ends after the chosen number of lines at any size, so that alone is nothing to tell.
  const isCut = ({ clientHeight, scrollHeight }: Element) => clientHeight > 0 && scrollHeight > clientHeight * 1.2;
  if (part === "sceneTitle" || part === "sceneDescription") return enlarged && Array.from(element.children).some(isCut);
  if (LINES.test(part) || (part === "scenePerformers" && !element.querySelector("img"))) return false;
  const { maxWidth, width } = element.style;
  Object.assign(element.style, { maxWidth: "none", width: "max-content" });
  const needed = element.getBoundingClientRect().width;
  Object.assign(element.style, { maxWidth, width });
  return needed > box.width + 2;
}
