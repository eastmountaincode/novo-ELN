import type { JSONContent } from "@tiptap/core";

export const unavailablePageReferenceLabel = "Unavailable page";
export const pageReferenceBatchSize = 64;

export type PageReferenceSuggestion = {
  id: string;
  title: string;
  notebookName: string;
  updatedAt: string;
};

export function pageReferenceHref(id: string) {
  return `/?page=${encodeURIComponent(id)}`;
}

export type PageReferenceLookup = (pageId: string) => string | undefined;

export function visitPageReferences(node: JSONContent, visit: (id: string, node: JSONContent) => void) {
  if (node.type === "pageReference" && typeof node.attrs?.id === "string") visit(node.attrs.id, node);
  node.content?.forEach(child => visitPageReferences(child, visit));
}
