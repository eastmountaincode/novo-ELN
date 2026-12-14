export type PageSelectionSource = "card" | "keyboard" | "jump";

type CardPosition = {
  top: number;
  height: number;
  previousTop?: number;
  listHeight: number;
  padding: number;
};

// Distances are relative to the visible part of the navigator.
export function pageScrollDelta(source: PageSelectionSource, position: CardPosition) {
  if (source === "card") return 0;

  const { top, height, previousTop, listHeight, padding } = position;
  const lowestTop = Math.max(padding, listHeight - height - padding);
  if (source === "keyboard") {
    // Move only far enough to reveal the next card.
    return top - Math.max(padding, Math.min(top, lowestTop));
  }

  // Keep one preceding card for context when it fits in the top third.
  // On shorter screens leave a smaller inset so the selected note stays near the top.
  const previousSpace = previousTop === undefined ? 0 : top - previousTop;
  const inset = previousSpace + padding <= listHeight / 3 ? previousSpace + padding : listHeight / 6;
  return top - Math.min(lowestTop, Math.max(padding, inset));
}
