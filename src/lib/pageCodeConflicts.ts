import { inspectLegacyCodes, pageCodeSlot } from "./pageCodeFormat";
import type { Notebook } from "./types";

type ConflictPage = {
  id: string;
  code: string;
  subject: string;
  author: string;
  createdAt: string;
};

export type PageCodeConflict = { code: string; pages: readonly ConflictPage[] };

type LegacyPrefix = { code: string; prefix: string };
type NotebookCodeIndex = { conflicts: Map<string, PageCodeConflict>; prefixes: Map<string, LegacyPrefix & { checkSuffix: boolean }> };
// Workspace updates replace the notebook object. All cards in the same snapshot share one scan.
const byNotebook = new WeakMap<Notebook, NotebookCodeIndex>();

function notebookCodeIndex(notebook: Notebook | undefined) {
  if (!notebook?.codeSeries?.length) return undefined;
  let index = byNotebook.get(notebook);
  if (!index) {
    index = { conflicts: new Map(), prefixes: new Map() };
    const pages = new Map(notebook.pages.map(page => [page.id, page]));
    // Once assigned, the structured code takes precedence over anything still in the title.
    const titles = notebook.pages.map(page => ({ id: page.id, title: page.pageCode || page.title }));
    for (const series of notebook.codeSeries) {
      const groups = new Map<string, ConflictPage[]>();
      for (const row of inspectLegacyCodes(titles, series).rows) {
        if (row.issue === "Check format") continue;
        const key = row.issue === "Check suffix" ? row.code.toLowerCase() : pageCodeSlot(row.number, row.part, row.revision);
        const page = pages.get(row.id)!;
        if (!page.pageCode) index.prefixes.set(row.id, {
          code: row.code, prefix: page.title.slice(0, page.title.length - row.subject.length), checkSuffix: row.issue === "Check suffix",
        });
        const group = groups.get(key) ?? [];
        group.push({
          id: page.id,
          code: row.code,
          subject: page.pageCode ? page.title : row.subject,
          author: [page.ownerFirstName, page.ownerLastName].filter(Boolean).join(" "),
          createdAt: page.createdAt,
        });
        groups.set(key, group);
      }
      for (const group of groups.values()) {
        if (group.length < 2) continue;
        group.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
        for (const page of group) index.conflicts.set(page.id, { code: page.code, pages: group });
      }
    }
    byNotebook.set(notebook, index);
  }
  return index;
}

export function pageCodeConflict(notebook: Notebook | undefined, pageId: string) {
  return notebookCodeIndex(notebook)?.conflicts.get(pageId);
}

// Protected and as-yet-unconverted titles retain their exact spelling in the stored record.
export function legacyTitleParts(notebook: Notebook | undefined, pageId: string, title: string) {
  const index = notebookCodeIndex(notebook);
  const parts = index?.prefixes.get(pageId);
  if (!parts || (parts.checkSuffix && !index?.conflicts.has(pageId)) || !title.startsWith(parts.prefix)) return undefined;
  const prefix = parts.prefix.endsWith(parts.code) && title[parts.prefix.length] === " " ? parts.prefix + " " : parts.prefix;
  return { code: parts.code, prefix, subject: title.slice(prefix.length) };
}

export function titleWithLegacyPrefix(parts: LegacyPrefix | undefined, subject: string) {
  if (!parts) return subject;
  const space = subject && parts.prefix.endsWith(parts.code) ? " " : "";
  return parts.prefix + space + subject;
}
