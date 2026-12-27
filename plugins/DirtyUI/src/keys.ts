const SHOWN = "data-dui-keys";

/**
 * The keyboard brings up the hover state of an arranged card too, unless it is on something only the other state has.
 * An attribute tells it: a style with :has() would slow down pointing at any card.
 */
export function startKeys() {
  let shown: Element | null = null;
  const show = (card: Element | null) => {
    if (card === shown) return;
    shown?.removeAttribute(SHOWN);
    card?.setAttribute(SHOWN, "");
    shown = card;
  };
  document.addEventListener("focusin", event => {
    const target = event.target as Element;
    show(target.matches(":focus-visible") && !target.closest(".dui-rest") ? target.closest(".dui-own") : null);
  });
  // On its way to another element of the card nothing may hide that one.
  document.addEventListener("focusout", event => {
    if (!event.relatedTarget) show(null);
  });
}
