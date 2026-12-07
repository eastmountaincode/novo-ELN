import { timestampForSort } from "@/lib/clientSorting";
import { legacyTitleParts } from "@/lib/pageCodeConflicts";
import type { Notebook, PageEntry } from "@/lib/types";

export type PageSortKey = "updated" | "created" | "title" | "pageCode";

const naturalOrder = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export function sortNotebookPages(pages: readonly PageEntry[], sortKey: PageSortKey, notebook?: Notebook) {
  if (sortKey === "pageCode") {
    return pages.map(page => ({
      page,
      code: page.pageCode || legacyTitleParts(notebook, page.id, page.title)?.code,
      updated: timestampForSort(page.updatedAt),
    })).sort((left, right) => {
      if (left.code && right.code) {
        const legacyOrder = Number(left.page.codeNumber === 0) - Number(right.page.codeNumber === 0);
        return legacyOrder || naturalOrder.compare(right.code, left.code) || right.updated - left.updated;
      }
      if (left.code || right.code) return left.code ? -1 : 1;
      return right.updated - left.updated;
    }).map(({ page }) => page);
  }

  if (sortKey === "title") {
    return [...pages].sort((left, right) => naturalOrder.compare(left.title || "Untitled", right.title || "Untitled"));
  }

  const field = sortKey === "created" ? "createdAt" : "updatedAt";
  return [...pages].sort((left, right) => timestampForSort(right[field]) - timestampForSort(left[field]));
}
