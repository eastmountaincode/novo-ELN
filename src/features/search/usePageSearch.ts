"use client";

import { useEffect, useMemo, useState } from "react";
import type { Notebook, PageEntry, Project, SearchResultPage } from "@/lib/types";
import {
  hasSearchResultCriteria,
  mergeSearchResultLists,
  searchApiUrl,
  searchCacheKey,
  type SearchAdvancedFilters,
} from "./searchModel";

const batchSize = 20;

type Options = {
  open: boolean;
  query: string;
  filters: SearchAdvancedFilters;
  notebookId?: string;
  pageCodeRevision: number;
  pageLookup: ReadonlyMap<string, { page: PageEntry; project: Project; notebook: Notebook }>;
};

function initialState(key: string) {
  return { key, results: [] as SearchResultPage["results"], total: 0, offset: 0, pending: true, failed: false };
}

export function usePageSearch({ open, query, filters, notebookId, pageCodeRevision, pageLookup }: Options) {
  const trimmed = query.trim();
  const active = Boolean(trimmed || hasSearchResultCriteria(filters));
  const key = pageCodeRevision + "/" + searchCacheKey({ query: trimmed, filters, notebookId });
  const [state, setState] = useState(() => initialState(key));
  if (key !== state.key) setState(initialState(key));

  const { offset, pending } = state;
  const url = searchApiUrl({ query: trimmed, filters, notebookId, limit: batchSize, offset });
  useEffect(() => {
    if (!open || !active || !pending) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error("Search failed");
        const batch: SearchResultPage = await response.json();
        if (controller.signal.aborted) return;
        setState(current => {
          if (current.key !== key || current.offset !== offset) return current;
          const results = mergeSearchResultLists(current.results, batch.results);
          return {
            key, results, total: batch.total, offset: offset + batch.results.length,
            pending: false, failed: false,
          };
        });
      } catch {
        if (!controller.signal.aborted) {
          setState(current => current.key === key ? { ...current, pending: false, failed: true } : current);
        }
      }
    }
    const timer = window.setTimeout(load, offset === 0 ? 180 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, active, pending, key, url, offset]);

  const results = useMemo(
    () => state.results.map(result => ({ ...result, ...pageLookup.get(result.pageId) })),
    [state.results, pageLookup],
  );
  return {
    key, active, results, total: state.total, pending, failed: state.failed, hasMore: offset < state.total,
    loadMore: () => setState(current => ({ ...current, pending: true, failed: false })),
  };
}

export type PageSearch = ReturnType<typeof usePageSearch>;
