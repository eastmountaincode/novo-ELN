import { useCallback, useEffect, useMemo, useState } from "react";
import { bodyToEditorDocument } from "@/lib/editor";
import { pageReferenceBatchSize, visitPageReferences, type PageReferenceLookup } from "@/lib/pageReferenceTypes";

export function useLivePageReferenceLabels(body: string, scope: string, workspaceLabel: PageReferenceLookup): PageReferenceLookup {
  const ids = useMemo(() => {
    const found = new Set<string>();
    if (body.includes('"pageReference"')) visitPageReferences(bodyToEditorDocument(body), id => found.add(id));
    return [...found].sort();
  }, [body]);
  // A locally renamed target should immediately supersede a previous server response.
  const key = ids.length ? JSON.stringify([scope, ids.map(id => [id, workspaceLabel(id)])]) : "";
  const [snapshot, setSnapshot] = useState<{ key: string; labels: Map<string, string> } | null>(null);

  useEffect(() => {
    if (!key) return;
    const [, targets]: [string, [string, unknown][]] = JSON.parse(key);
    const controller = new AbortController();
    let pending = false;
    async function refresh() {
      if (document.visibilityState === "hidden" || pending) return;
      pending = true;
      try {
        const labels = new Map<string, string>();
        for (let offset = 0; offset < targets.length; offset += pageReferenceBatchSize) {
          const params = new URLSearchParams(targets.slice(offset, offset + pageReferenceBatchSize).map(([id]) => ["id", id]));
          const result = await fetch(`/api/pages/references?${params}`, { cache: "no-store", signal: controller.signal });
          if (!result.ok) return;
          const data: { labels: Record<string, string> } = await result.json();
          for (const [id, label] of Object.entries(data.labels)) labels.set(id, label);
        }
        if (!controller.signal.aborted) setSnapshot(previous => previous?.key === key &&
          [...labels].every(([id, value]) => previous.labels.get(id) === value) ? previous : { key, labels });
      } catch {
        // Keep the last known labels on a transient disconnect.
      } finally {
        pending = false;
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [key]);

  return useCallback(id => (snapshot?.key === key ? snapshot.labels.get(id) : undefined) ?? workspaceLabel(id),
    [key, snapshot, workspaceLabel]);
}
