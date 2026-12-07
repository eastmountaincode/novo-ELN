import { pageCodeEntries, pageSubjectSql } from "./pageCodes";
import { queryOne, querySql, sql } from "./sqlite";
import { bodyToEditorDocument } from "./editor";
import { visitPageReferences, type PageReferenceSuggestion } from "./pageReferenceTypes";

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
  `).map((row) => ({ id: row.id, title: row.code ? `${row.code} ${row.title || "Untitled"}` : row.title, notebookName: row.notebook_name, updatedAt: row.updated_at }));
}

export function exportedReferenceLabels(userId: string, body: string) {
  const ids = new Set<string>();
  visitPageReferences(bodyToEditorDocument(body), id => ids.add(id));
  if (!ids.size) return new Map<string, string>();
  const rows = querySql(`SELECT p.id, ${pageSubjectSql} AS title, pc.code FROM pages p
    LEFT JOIN ${pageCodeEntries} pc ON pc.page_id=p.id
    WHERE p.id IN (${[...ids].map(sql).join(",")}) AND (
      EXISTS (SELECT 1 FROM users WHERE id=${sql(userId)} AND role='admin' AND is_active=1)
      OR EXISTS (SELECT 1 FROM notebook_members WHERE user_id=${sql(userId)} AND notebook_id=p.notebook_id))`);
  return new Map(rows.map(row => [row.id, (row.code ? row.code + " " : "") + (row.title || "Untitled")]));
}
