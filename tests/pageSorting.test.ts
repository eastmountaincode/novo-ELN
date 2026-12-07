import { expect, it } from "vitest";
import { sortNotebookPages } from "../src/features/pages/pageSorting";
import type { Notebook, PageEntry } from "../src/lib/types";

it("sorts assigned and historical page codes numerically, with uncoded pages at the end", () => {
  const pages = [
    { id: "uncoded", title: "A discussion", updatedAt: "2026-12-05 13:00:00" },
    { id: "ten", title: "Measured first", pageCode: "Expt10", updatedAt: "2026-12-04 12:00:00" },
    { id: "d10", title: "Expt2D10 Tenth revision", updatedAt: "2026-12-03 12:00:00" },
    { id: "older", title: "Earlier duplicate", pageCode: "Expt2", updatedAt: "2026-12-02 12:00:00" },
    { id: "d2", title: "Expt2D2 Second revision", updatedAt: "2026-12-01 12:00:00" },
    { id: "newer", title: "More recent duplicate", pageCode: "Expt2", updatedAt: "2026-12-04 12:00:00" },
    { id: "plain", title: "Meeting", updatedAt: "2026-12-02 12:00:00" },
  ] as PageEntry[];
  const notebook = {
    pages,
    codeSeries: [{ id: "s", prefix: "Expt", suffix: "", isDefault: true, lastNumber: 10 }],
  } as Notebook;

  expect(sortNotebookPages(pages, "pageCode", notebook).map(page => page.id))
    .toEqual(["newer", "older", "d2", "d10", "ten", "uncoded", "plain"]);
});
