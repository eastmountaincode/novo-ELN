import { pageCodeEntries, pageSubjectSql } from "./pageCodes";
import { queryOne, querySql, sql } from "./sqlite";
import { bodyToEditorDocument } from "./editor";
import { formatReferenceLabel, unavailablePageReferenceLabel, visitPageReferences, type PageReferenceTarget, type PageReferenceLookup, type PageReferenceSuggestion } from "./pageReferenceTypes";

export function suggestPageReferences(userId: string, query: string, currentPageId = ""): PageReferenceSuggestion[] {
  const user = queryOne(`SELECT role FROM users WHERE id = ${sql(userId)} AND is_active = 1 LIMIT 1`);
  if (!user) return [];
  const term = query.trimStart().slice(0, 120).toLowerCase();
  const prefix = term.replace(/[\\%_]/g, "\\$&");
  // Read pages directly so a rename or save is visible without waiting for the search index.
  return querySql(`
    SELECT p.id, ${pageSubjectSql} AS title, pc.code, n.name AS notebook_name, p.updated_at
    FROM pages p
    LEFT JOIN ${pageCodeEntries} pc ON pc.page_id = p.id
    JOIN notebooks n ON n.id = p.notebook_id
    WHERE ${user.role === "admin" ? "1=1" : `EXISTS (
      SELECT 1 FROM notebook_members nm
      WHERE nm.notebook_id = p.notebook_id AND nm.user_id = ${sql(userId)}
    )`}
      AND p.id <> ${sql(currentPageId)}
      AND (lower(ltrim(${pageSubjectSql})) LIKE ${sql(`${prefix}%`)} ESCAPE '\\'
        OR lower(pc.code) LIKE ${sql(`${prefix}%`)} ESCAPE '\\')
    ORDER BY CASE WHEN lower(pc.code) = ${sql(term)} THEN 0 ELSE 1 END,
      datetime(p.updated_at) DESC, p.updated_at DESC, p.id ASC
    LIMIT 8
  `).map((row) => ({ id: row.id, title: row.title, pageCode: row.code || undefined, notebookName: row.notebook_name, updatedAt: row.updated_at }));
}

export function exportedReferenceLabels(userId: string, body: string): PageReferenceLookup {
  const ids = new Set<string>();
  visitPageReferences(bodyToEditorDocument(body), id => ids.add(id));
  const targets = resolvePageReferenceTargets(userId, [...ids]);
  return (id, display) => {
    const target = targets.get(id);
    return target && formatReferenceLabel(target, display);
  };
}

export function resolvePageReferenceTargets(userId: string, ids: string[]) {
  const targets = new Map<string, PageReferenceTarget>(ids.map(id => [id, { title: unavailablePageReferenceLabel }]));
  if (!targets.size) return targets;
  const rows = querySql(`SELECT p.id, ${pageSubjectSql} AS title, pc.code FROM pages p
    LEFT JOIN ${pageCodeEntries} pc ON pc.page_id=p.id
    JOIN users u ON u.id=${sql(userId)} AND u.is_active=1
    WHERE p.id IN (${[...targets.keys()].map(sql).join(",")}) AND (u.role='admin'
      OR EXISTS (SELECT 1 FROM notebook_members WHERE user_id=u.id AND notebook_id=p.notebook_id))`);
  for (const row of rows) targets.set(row.id, { title: row.title || "Untitled", pageCode: row.code || undefined });
  return targets;
}
