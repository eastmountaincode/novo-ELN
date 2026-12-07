import type { JSONContent } from "@tiptap/core";

export const unavailablePageReferenceLabel = "Unavailable page";
export const pageReferenceBatchSize = 64;

export type PageReferenceTarget = { title: string; pageCode?: string };
export type PageReferenceDisplay = "pageCode" | "title";

export function referenceDisplay(value: unknown): PageReferenceDisplay | undefined {
  return value === "pageCode" || value === "title" ? value : undefined;
}

export function displayForQuery(query: string, target: PageReferenceTarget): PageReferenceDisplay {
  const term = query.trim().toLowerCase();
  const code = target.pageCode?.toLowerCase();
  const title = target.title.trimStart().toLowerCase();
  if (term && code?.startsWith(term) && (code === term || !title.startsWith(term))) return "pageCode";
  return "title";
}

export function formatReferenceLabel(target: PageReferenceTarget, display?: PageReferenceDisplay) {
  const title = target.title || "Untitled";
  if (!target.pageCode || display === "title") return title;
  if (display === "pageCode") return target.pageCode;
  return `${target.pageCode} ${title}`; // Existing references keep their combined label.
}

export type PageReferenceSuggestion = PageReferenceTarget & {
  id: string;
  notebookName: string;
  updatedAt: string;
};

export function pageReferenceHref(id: string) {
  return `/?page=${encodeURIComponent(id)}`;
}

export type PageReferenceLookup = (pageId: string, display?: PageReferenceDisplay) => string | undefined;

export function visitPageReferences(node: JSONContent, visit: (id: string, node: JSONContent) => void) {
  if (node.type === "pageReference" && typeof node.attrs?.id === "string") visit(node.attrs.id, node);
  node.content?.forEach(child => visitPageReferences(child, visit));
}
