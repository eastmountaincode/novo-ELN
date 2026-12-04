import { inspectLegacyCodes } from "./pageCodeFormat";
import type { Notebook } from "./types";

type ConflictPage = {
  id: string;
  code: string;
  subject: string;
  author: string;
  createdAt: string;
};

export type PageCodeConflict = { code: string; pages: readonly ConflictPage[] };

// Workspace updates replace the notebook object. All cards in the same snapshot share one scan.
const byNotebook = new WeakMap<Notebook, Map<string, PageCodeConflict>>();

export function pageCodeConflict(notebook: Notebook | undefined, pageId: string) {
  if (!notebook?.codeSeries?.length) return undefined;
  let byPage = byNotebook.get(notebook);
  if (!byPage) {
    byPage = new Map();
    const pages = new Map(notebook.pages.map(page => [page.id, page]));
    // Once assigned, the structured code takes precedence over anything still in the title.
    const titles = notebook.pages.map(page => ({ id: page.id, title: page.pageCode || page.title }));
    for (const series of notebook.codeSeries) {
      const groups = new Map<string, ConflictPage[]>();
      for (const row of inspectLegacyCodes(titles, series).rows) {
        if (row.issue === "Check format") continue;
        const key = row.issue === "Check suffix" ? row.code.toLowerCase() : `${row.number}/${row.part}`;
        const page = pages.get(row.id)!;
        const group = groups.get(key) ?? [];
        group.push({
          id: page.id,
          code: row.code,
          subject: (page.pageCode ? page.title : row.subject) || row.code,
          author: [page.ownerFirstName, page.ownerLastName].filter(Boolean).join(" "),
          createdAt: page.createdAt,
        });
        groups.set(key, group);
      }
      for (const group of groups.values()) {
        if (group.length < 2) continue;
        group.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
        for (const page of group) byPage.set(page.id, { code: page.code, pages: group });
      }
    }
    byNotebook.set(notebook, byPage);
  }
  return byPage.get(pageId);
}
