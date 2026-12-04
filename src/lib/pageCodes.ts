import { randomUUID } from "node:crypto";
import { inspectLegacyCodes, type PageCodeFormat, type PageCodeSeries } from "./pageCodeFormat";
import { execSql, isPostgresDatabase, queryOne, querySql, sql, type SqlRow } from "./sqlite";

export function ensurePageCodeSchema() {
  execSql(`
    CREATE TABLE IF NOT EXISTS page_code_series (
      id TEXT PRIMARY KEY,
      notebook_id TEXT REFERENCES notebooks(id) ON DELETE SET NULL,
      prefix TEXT NOT NULL, suffix TEXT NOT NULL,
      last_number INTEGER NOT NULL DEFAULT 0 CHECK (last_number >= 0),
      is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS page_code_formats ON page_code_series(notebook_id, lower(prefix), lower(suffix));
    CREATE UNIQUE INDEX IF NOT EXISTS page_code_default ON page_code_series(notebook_id) WHERE is_default = 1;
    CREATE TABLE IF NOT EXISTS page_code_families (
      series_id TEXT NOT NULL REFERENCES page_code_series(id),
      number INTEGER NOT NULL CHECK (number > 0),
      last_part INTEGER NOT NULL CHECK (last_part > 0),
      PRIMARY KEY (series_id, number)
    );
    CREATE TABLE IF NOT EXISTS page_codes (
      page_id TEXT UNIQUE REFERENCES pages(id) ON DELETE SET NULL,
      issuing_notebook_id TEXT NOT NULL,
      series_id TEXT NOT NULL, number INTEGER NOT NULL, part INTEGER NOT NULL,
      code TEXT NOT NULL,
      source_page_id TEXT REFERENCES pages(id) ON DELETE SET NULL,
      PRIMARY KEY (series_id, number, part),
      FOREIGN KEY (series_id, number) REFERENCES page_code_families(series_id, number)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS page_codes_label ON page_codes(issuing_notebook_id, lower(code));
    CREATE INDEX IF NOT EXISTS page_codes_source ON page_codes(source_page_id);
  `);
}

export function toCodeSeries(row: SqlRow): PageCodeSeries {
  return { id: row.id, prefix: row.prefix, suffix: row.suffix, isDefault: row.is_default === "1", lastNumber: Number(row.last_number) };
}

function legacyPages(notebookId: string) {
  return querySql(`SELECT p.id, p.title FROM pages p LEFT JOIN page_codes pc ON pc.page_id = p.id
    WHERE p.notebook_id = ${sql(notebookId)} AND pc.page_id IS NULL`).map(p => ({ id: p.id, title: p.title }));
}

function keepGreater(column: string, value: string) {
  return `CASE WHEN ${column} > ${value} THEN ${column} ELSE ${value} END`;
}

// Serialize choosing a default and reserving historical numbers with page creation.
// SQLite's BEGIN IMMEDIATE already holds the write lock at this point.
export function lockCodeNotebookSql(notebookId: string) {
  return isPostgresDatabase() ? `SELECT id FROM notebooks WHERE id = ${sql(notebookId)} FOR UPDATE;` : "";
}

function guardSql(condition: string) {
  return `CREATE TEMP TABLE code_guard (value INTEGER CONSTRAINT code_state_changed CHECK (value = 1));
    INSERT INTO code_guard VALUES (CASE WHEN (${condition}) THEN 1 ELSE 0 END);`;
}

function potentiallyOverlappingFormats(a: PageCodeFormat, b: PageCodeFormat) {
  const [shortHead, longHead] = [a.prefix.toLowerCase(), b.prefix.toLowerCase()].sort((x, y) => x.length - y.length);
  const [shortTail, longTail] = [a.suffix.toLowerCase(), b.suffix.toLowerCase()].sort((x, y) => x.length - y.length);
  return longHead.startsWith(shortHead) && /^\d*$/.test(longHead.slice(shortHead.length))
    && longTail.endsWith(shortTail) && /^[a-z\d]*$/.test(longTail.slice(0, longTail.length - shortTail.length));
}

export function configureCodeSeries(notebookId: string, format: PageCodeFormat | null) {
  const scope = `notebook_id = ${sql(notebookId)}`;
  const revision = queryOne(`SELECT content_revision FROM notebooks WHERE id = ${sql(notebookId)}`)?.content_revision;
  const begin = `BEGIN IMMEDIATE; ${lockCodeNotebookSql(notebookId)}
    ${guardSql(`EXISTS (SELECT 1 FROM notebooks WHERE id = ${sql(notebookId)} AND content_revision = ${Number(revision)})`)}
    UPDATE notebooks SET content_revision = content_revision + 1 WHERE id = ${sql(notebookId)};
    UPDATE page_code_series SET is_default = 0 WHERE ${scope} AND is_default = 1;`;
  if (!format) {
    execSql(`${begin} COMMIT;`);
    return;
  }
  const { prefix, suffix } = format;
  if (!prefix.trim() || prefix !== prefix.trimStart() || prefix.length > 48 || suffix.length > 24 || /[\u0000-\u001f\u007f]/.test(prefix + suffix)) {
    throw new Error("Enter a prefix of up to 48 characters and a suffix of up to 24 characters.");
  }
  const otherFormats = querySql(`SELECT * FROM page_code_series WHERE ${scope}
    AND NOT (lower(prefix) = lower(${sql(prefix)}) AND lower(suffix) = lower(${sql(suffix)}))`);
  if (otherFormats.some(row => potentiallyOverlappingFormats(toCodeSeries(row), format))) {
    throw new Error("Choose a prefix or suffix that distinguishes this series from the existing series.");
  }
  const { families, highest } = inspectLegacyCodes(legacyPages(notebookId), format);
  const matching = `${scope} AND lower(prefix) = lower(${sql(prefix)}) AND lower(suffix) = lower(${sql(suffix)})`;
  const activeId = `(SELECT id FROM page_code_series WHERE ${matching})`;
  const seeds = [...families].map(([number, part]) => `(${activeId}, ${number}, ${part})`);
  execSql(`${begin}
    INSERT INTO page_code_series (id, notebook_id, prefix, suffix, last_number, is_default)
    SELECT ${sql(randomUUID())}, ${sql(notebookId)}, ${sql(prefix)}, ${sql(suffix)}, ${highest}, 1
    WHERE NOT EXISTS (SELECT 1 FROM page_code_series WHERE ${matching});
    UPDATE page_code_series SET is_default = 1, last_number = ${keepGreater("last_number", String(highest))} WHERE ${matching};
    ${seeds.length ? `INSERT INTO page_code_families (series_id, number, last_part) VALUES ${seeds.join(",")}
      ON CONFLICT(series_id, number) DO UPDATE SET last_part = ${keepGreater("page_code_families.last_part", "excluded.last_part")};` : ""}
    COMMIT;
  `);
}

type Issue = { seriesId: string; sourceId?: string; number?: number; reservedPart?: number; defaultOnly?: boolean; sourceTitle?: string };

export function pageCodeIssue(notebookId: string, sourceId?: string, selectedSeriesId?: string): Issue | null {
  const series = querySql(`SELECT * FROM page_code_series WHERE notebook_id = ${sql(notebookId)}`).map(toCodeSeries);
  const active = series.find(s => s.isDefault);
  if (!active) {
    if (sourceId || selectedSeriesId) throw new Error("Page codes are disabled for this notebook.");
    return null;
  }
  if (!sourceId) {
    const choice = selectedSeriesId ? series.find(s => s.id === selectedSeriesId) : active;
    if (!choice) throw new Error("Choose a series in this notebook.");
    return { seriesId: choice.id, defaultOnly: !selectedSeriesId };
  }
  const source = queryOne(`SELECT p.id, pc.series_id, pc.number FROM pages p LEFT JOIN page_codes pc ON pc.page_id = p.id
    WHERE p.id = ${sql(sourceId)} AND p.notebook_id = ${sql(notebookId)}`);
  if (!source) throw new Error("Choose a source page in this notebook.");
  if (source.series_id && series.some(s => s.id === source.series_id)) {
    return { seriesId: source.series_id, sourceId, number: Number(source.number) };
  }
  const historical = legacyPages(notebookId);
  const matches = series.flatMap(s => {
    const { rows, families } = inspectLegacyCodes(historical, s);
    const row = rows.find(r => r.id === sourceId);
    return row ? [{ seriesId: s.id, sourceId, number: row.number, reservedPart: families.get(row.number), sourceTitle: row.title, issue: row.issue }] : [];
  });
  if (matches.length !== 1 || matches[0].issue) throw new Error("This page does not have an unambiguous code in this notebook.");
  return matches[0];
}

export function guardIssueSql(notebookId: string, issue: Issue | null) {
  const scope = `notebook_id = ${sql(notebookId)}`;
  const enabled = `EXISTS (SELECT 1 FROM page_code_series WHERE ${scope} AND is_default = 1)`;
  if (!issue) return guardSql(`NOT ${enabled}`);
  const validSeries = `EXISTS (SELECT 1 FROM page_code_series WHERE ${scope} AND id = ${sql(issue.seriesId)} ${issue.defaultOnly ? "AND is_default = 1" : ""})`;
  const validSource = issue.sourceId ? `AND EXISTS (SELECT 1 FROM pages WHERE id = ${sql(issue.sourceId)} AND ${scope}
    ${issue.sourceTitle !== undefined ? `AND title = ${sql(issue.sourceTitle)}` : ""})` : "";
  return guardSql(`${enabled} AND ${validSeries} ${validSource}`);
}

// All reads of an incremented counter and both inserts run inside the page's transaction.
// Retaining the family counters also retires codes when their pages are deleted.
export function issuePageCodeSql(pageId: string, issue: Issue | null) {
  if (!issue) return "";
  const series = sql(issue.seriesId);
  if (!issue.sourceId) return `
    UPDATE page_code_series SET last_number = last_number + 1 WHERE id = ${series};
    INSERT INTO page_code_families (series_id, number, last_part)
      SELECT id, last_number, 1 FROM page_code_series WHERE id = ${series};
    INSERT INTO page_codes (page_id, issuing_notebook_id, series_id, number, part, code)
      SELECT ${sql(pageId)}, notebook_id, id, last_number, 1, prefix || CAST(last_number AS TEXT) || suffix
      FROM page_code_series WHERE id = ${series};
  `;
  const number = Number(issue.number);
  const reserve = issue.reservedPart ? `
    UPDATE page_code_series SET last_number = ${keepGreater("last_number", String(number))} WHERE id = ${series};
    INSERT INTO page_code_families (series_id, number, last_part) VALUES (${series}, ${number}, ${issue.reservedPart})
      ON CONFLICT(series_id, number) DO UPDATE SET last_part = ${keepGreater("page_code_families.last_part", "excluded.last_part")};
  ` : "";
  return `
    ${reserve}
    UPDATE page_code_families SET last_part = last_part + 1 WHERE series_id = ${series} AND number = ${number};
    WITH RECURSIVE letters(n, label) AS (
      SELECT last_part, CAST('' AS TEXT) FROM page_code_families WHERE series_id = ${series} AND number = ${number}
      UNION ALL SELECT (n - 1) / 26, substr('ABCDEFGHIJKLMNOPQRSTUVWXYZ', ((n - 1) % 26) + 1, 1) || label FROM letters WHERE n > 0
    )
    INSERT INTO page_codes (page_id, issuing_notebook_id, series_id, number, part, code, source_page_id)
      SELECT ${sql(pageId)}, s.notebook_id, s.id, f.number, f.last_part, s.prefix || CAST(f.number AS TEXT) || letters.label || s.suffix, ${sql(issue.sourceId)}
      FROM page_code_series s JOIN page_code_families f ON f.series_id = s.id CROSS JOIN letters
      WHERE s.id = ${series} AND f.number = ${number} AND letters.n = 0;
  `;
}
