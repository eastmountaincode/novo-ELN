import { expect, it } from "vitest";
import { pageScrollDelta } from "../src/features/pages/pageNavigation";

const position = { top: 356, height: 146, previousTop: 191, listHeight: 550, padding: 10 };

it("leaves clicked cards in place even when only part of the card is visible", () => {
  for (const top of [-50, 10, 356, 509]) {
    expect(pageScrollDelta("card", { ...position, top })).toBe(0);
  }
});

it("leaves the preceding card visible when jumping to a page from elsewhere", () => {
  const delta = pageScrollDelta("jump", position);
  expect(position.previousTop - delta).toBe(position.padding);
  expect(position.top - delta).toBe(175);
  expect(pageScrollDelta("jump", { ...position, top: 1356, previousTop: 1191 })).toBe(delta + 1000);
});

it("keeps the selected card near the top even with a tall preceding card or short viewport", () => {
  const compact = { ...position, listHeight: 360 };
  expect(position.top - pageScrollDelta("jump", compact)).toBe(60);
  expect(position.top - pageScrollDelta("jump", { ...compact, height: 320 })).toBe(30);
  expect(position.top - pageScrollDelta("jump", { ...compact, height: 400 })).toBe(10);
});

it("keeps the normal padding above the first card", () => {
  expect(pageScrollDelta("jump", { ...position, top: 10, previousTop: undefined })).toBe(0);
});

it("only scrolls keyboard selections far enough to reveal the card", () => {
  expect(pageScrollDelta("keyboard", position)).toBe(0);
  expect(pageScrollDelta("keyboard", { ...position, top: -15 })).toBe(-25);
  expect(pageScrollDelta("keyboard", { ...position, top: 414 })).toBe(20);
});
