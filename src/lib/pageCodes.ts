import { randomUUID } from "node:crypto";
import { formatPageCode, inspectLegacyCodes, invalidPageCodeMessage, pageCodeSlot, parsePageCodeEdit, type LegacyCodeRow, type NotebookPageCodeChange, type PageCodeFormat, type PageCodeSeries } from "./pageCodeFormat";
import { execSql, isPostgresDatabase, queryOne, querySql, sql, type SqlRow } from "./sqlite";

// Issued codes keep their unique constraints. Historical pages can each retain the same label.
export const pageCodeEntries = `(
  SELECT page_id, issuing_notebook_id, series_id, number, part, revision, code, source_page_id, 0 AS historical, CAST(NULL AS TEXT) AS history_id FROM page_codes
  UNION ALL
  SELECT page_id, issuing_notebook_id, series_id, number, part, revision, code, source_page_id, 1, id FROM historical_page_codes
  UNION ALL
  SELECT l.page_id, l.issuing_notebook_id, l.series_id, 0, 0, 0, s.prefix || 'L' || CAST(l.legacy_number AS TEXT) || s.suffix,
    NULL, 0, NULL FROM legacy_page_codes l JOIN page_code_series s ON s.id=l.series_id
)`;

// Some imported titles must retain the exact wording that was locked or signed.
export const pageSubjectSql = `COALESCE((SELECT substr(p.title, length(h.title_head) + 1)
  FROM page_code_title_heads h WHERE h.page_id=p.id AND substr(p.title,1,length(h.title_head))=h.title_head), p.title)`;

const revisionColumn = "revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0)";
const issuedTable = `CREATE TABLE IF NOT EXISTS page_codes (
  page_id TEXT UNIQUE REFERENCES pages(id) ON DELETE SET NULL,
  issuing_notebook_id TEXT NOT NULL,
  series_id TEXT NOT NULL, number INTEGER NOT NULL, part INTEGER NOT NULL,
  ${revisionColumn}, code TEXT NOT NULL,
  source_page_id TEXT REFERENCES pages(id) ON DELETE SET NULL,
  PRIMARY KEY (series_id, number, part, revision),
  FOREIGN KEY (series_id, number) REFERENCES page_code_families(series_id, number)
)`;
const issuedIndexes = `
  CREATE UNIQUE INDEX IF NOT EXISTS page_codes_label ON page_codes(issuing_notebook_id, lower(code));
  CREATE INDEX IF NOT EXISTS page_codes_source ON page_codes(source_page_id);`;

function upgradePageCodeSlots() {
  if (isPostgresDatabase()) {
    const hasRevision = "SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='page_codes' AND column_name='revision'";
    if (queryOne(hasRevision)) return;
    execSql(`BEGIN;
      LOCK TABLE page_codes, historical_page_codes IN ACCESS EXCLUSIVE MODE;
      DO $upgrade$ BEGIN
        IF NOT EXISTS (${hasRevision}) THEN
          ALTER TABLE page_codes ADD COLUMN ${revisionColumn}, DROP CONSTRAINT page_codes_pkey,
            ADD PRIMARY KEY (series_id, number, part, revision);
          ALTER TABLE historical_page_codes ADD COLUMN ${revisionColumn};
        END IF;
      END $upgrade$;
      COMMIT;`);
    return;
  }
  const hasRevision = "SELECT 1 FROM pragma_table_info('page_codes') WHERE name='revision'";
  if (queryOne(hasRevision)) return;
  // SQLite requires a table rebuild to extend a primary key. Existing reservations,
  // including rows for deleted pages, are the original unnumbered revisions.
  const columns = "page_id, issuing_notebook_id, series_id, number, part, code, source_page_id";
  try {
    execSql(`BEGIN IMMEDIATE;
      ${guardSql(`NOT EXISTS (${hasRevision})`)}
      ALTER TABLE page_codes RENAME TO page_codes_before_revisions;
      ${issuedTable};
      INSERT INTO page_codes (${columns}) SELECT ${columns} FROM page_codes_before_revisions;
      DROP TABLE page_codes_before_revisions;
      ${issuedIndexes}
      ALTER TABLE historical_page_codes ADD COLUMN ${revisionColumn};
      COMMIT;`);
  } catch (error) {
    if (!String((error as { stderr?: unknown }).stderr).includes("code_state_changed") || !queryOne(hasRevision)) throw error;
  }
}

function separateBasePageCodeSlots() {
  // Unlettered codes used to share part 1 with explicit A codes.
  const updates = ["page_codes", "historical_page_codes"].map(table => `
    UPDATE ${table} AS pc SET part = 0
    WHERE pc.part = 1 AND pc.revision = 0 AND EXISTS (
      SELECT 1 FROM page_code_series s WHERE s.id = pc.series_id
        AND lower(pc.code) = lower(s.prefix || CAST(pc.number AS TEXT) || s.suffix)
    );`);
  execSql(`BEGIN IMMEDIATE;${updates.join("\n")}COMMIT;`);
}

function ensureDefaultCodeSeriesSql(notebookId?: string) {
  const scope = notebookId ? `n.id = ${sql(notebookId)} AND` : "";
  const missing = `${scope} NOT EXISTS (
    SELECT 1 FROM page_code_series s WHERE s.notebook_id = n.id AND s.is_default = 1
  )`;
  return `
    ${isPostgresDatabase() ? `SELECT n.id FROM notebooks n WHERE ${missing} ORDER BY n.id FOR UPDATE;` : ""}
    UPDATE page_code_series SET is_default = 1 WHERE id IN (
      SELECT COALESCE(MAX(CASE WHEN s.prefix = '' AND s.suffix = '' THEN s.id END),
        CASE WHEN COUNT(*) = 1 THEN MAX(s.id) END)
      FROM page_code_series s JOIN notebooks n ON n.id = s.notebook_id WHERE ${missing}
      GROUP BY s.notebook_id
    );
    INSERT INTO page_code_series (id, notebook_id, prefix, suffix, is_default)
      SELECT 'numeric:' || n.id, n.id, '', '', 1 FROM notebooks n WHERE ${missing}
      ON CONFLICT DO NOTHING;`;
}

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
    CREATE TABLE IF NOT EXISTS legacy_page_codes (
      page_id TEXT UNIQUE REFERENCES pages(id) ON DELETE SET NULL,
      issuing_notebook_id TEXT NOT NULL, series_id TEXT NOT NULL REFERENCES page_code_series(id),
      legacy_number INTEGER NOT NULL CHECK (legacy_number BETWEEN 1 AND 2147483646),
      PRIMARY KEY (series_id, legacy_number)
    );
    CREATE TABLE IF NOT EXISTS page_code_families (
      series_id TEXT NOT NULL REFERENCES page_code_series(id),
      number INTEGER NOT NULL CHECK (number > 0),
      last_part INTEGER NOT NULL CHECK (last_part > 0),
      PRIMARY KEY (series_id, number)
    );
    CREATE TABLE IF NOT EXISTS page_code_revision_counters (
      series_id TEXT NOT NULL, number INTEGER NOT NULL, part INTEGER NOT NULL,
      last_revision INTEGER NOT NULL CHECK (last_revision BETWEEN 1 AND 2147483646),
      PRIMARY KEY (series_id, number, part),
      FOREIGN KEY (series_id, number) REFERENCES page_code_families(series_id, number)
    );
    ${issuedTable};
    ${issuedIndexes}
    CREATE INDEX IF NOT EXISTS pages_with_references ON pages(notebook_id) WHERE instr(body, '"pageReference"') > 0;
    CREATE TABLE IF NOT EXISTS page_code_title_heads (
      page_id TEXT PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE, title_head TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS historical_page_codes (
      id TEXT PRIMARY KEY,
      page_id TEXT UNIQUE REFERENCES pages(id) ON DELETE SET NULL,
      issuing_notebook_id TEXT NOT NULL, series_id TEXT NOT NULL,
      number INTEGER NOT NULL, part INTEGER NOT NULL, ${revisionColumn}, code TEXT NOT NULL,
      FOREIGN KEY (series_id, number) REFERENCES page_code_families(series_id, number)
    );
    CREATE INDEX IF NOT EXISTS historical_page_codes_label ON historical_page_codes(issuing_notebook_id, lower(code));
    CREATE INDEX IF NOT EXISTS historical_page_codes_slot ON historical_page_codes(series_id, number, part);
  `);
  if (isPostgresDatabase()) {
    execSql("ALTER TABLE historical_page_codes ADD COLUMN IF NOT EXISTS source_page_id TEXT REFERENCES pages(id) ON DELETE SET NULL;");
  } else if (!queryOne("SELECT 1 FROM pragma_table_info('historical_page_codes') WHERE name='source_page_id'")) {
    execSql("ALTER TABLE historical_page_codes ADD COLUMN source_page_id TEXT REFERENCES pages(id) ON DELETE SET NULL;");
  }
  upgradePageCodeSlots();
  separateBasePageCodeSlots();
  execSql(`BEGIN IMMEDIATE;${ensureDefaultCodeSeriesSql()}COMMIT;`);
  // Previous versions opened a separate series on every prefix change.
  for (const row of querySql(`SELECT s.notebook_id FROM page_code_series s
    WHERE s.is_default=1 AND EXISTS (SELECT 1 FROM page_code_series old
      WHERE old.notebook_id=s.notebook_id AND old.id<>s.id)`)) {
    configureCodeSeries(row.notebook_id);
  }
}

export function toCodeSeries(row: SqlRow): PageCodeSeries {
  return { id: row.id, prefix: row.prefix, suffix: row.suffix, isDefault: row.is_default === "1", lastNumber: Number(row.last_number) };
}

function legacyPages(notebookId: string) {
  return querySql(`SELECT p.id, p.title FROM pages p LEFT JOIN ${pageCodeEntries} pc ON pc.page_id = p.id
    WHERE p.notebook_id = ${sql(notebookId)} AND pc.page_id IS NULL`).map(p => ({ id: p.id, title: p.title }));
}

function keepGreater(column: string, value: string) {
  return `CASE WHEN ${column} > ${value} THEN ${column} ELSE ${value} END`;
}

function reserveFamiliesSql(series: string, families: Map<number, number>) {
  if (!families.size) return "";
  // The first automatically assigned follow-up is B even when only the base code exists.
  const seeds = [...families].map(([number, part]) => `(${series}, ${number}, ${Math.max(1, part)})`);
  return `INSERT INTO page_code_families (series_id, number, last_part) VALUES ${seeds.join(",")}
    ON CONFLICT(series_id, number) DO UPDATE SET last_part = ${keepGreater("page_code_families.last_part", "excluded.last_part")};`;
}

type PageCodePosition = { number: number; part: number; revision: number };

function reserveRevisionsSql(series: string, positions: readonly PageCodePosition[]) {
  const highest = new Map<string, PageCodePosition>();
  for (const position of positions) {
    if (!position.revision) continue;
    const key = `${position.number}/${position.part}`;
    if (position.revision > (highest.get(key)?.revision ?? 0)) highest.set(key, position);
  }
  if (!highest.size) return "";
  const seeds = [...highest.values()].map(p => `(${series}, ${p.number}, ${p.part}, ${p.revision})`);
  return `INSERT INTO page_code_revision_counters (series_id, number, part, last_revision) VALUES ${seeds.join(",")}
    ON CONFLICT(series_id, number, part) DO UPDATE SET last_revision =
      ${keepGreater("page_code_revision_counters.last_revision", "excluded.last_revision")};`;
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

export function configureCodeSeries(notebookId: string, requested?: PageCodeFormat, userId?: string) {
  const book = sql(notebookId);
  activeCodeSeries(notebookId);
  const revision = queryOne(`SELECT content_revision FROM notebooks WHERE id=${book}`)!.content_revision;
  const formats = querySql(`SELECT * FROM page_code_series WHERE notebook_id=${book} ORDER BY is_default DESC, id`);
  const active = formats[0];
  const series = sql(active.id);
  const format = requested ?? toCodeSeries(active);
  const { prefix, suffix } = format;
  if (prefix !== prefix.trimStart() || prefix.length > 48 || suffix.length > 24 || /[\u0000-\u001f\u007f]/.test(prefix + suffix)) {
    throw new Error("Enter a prefix of up to 48 characters.");
  }
  if (formats.length === 1 && active.prefix === prefix && active.suffix === suffix) return;

  const pages = legacyPages(notebookId);
  const embedded = new Map<string, LegacyCodeRow>();
  for (const old of formats) {
    for (const row of inspectLegacyCodes(pages, toCodeSeries(old)).rows) {
      if (row.issue !== "Check format" && row.issue !== "Check suffix" && !embedded.has(row.id)) embedded.set(row.id, row);
    }
  }
  const unassigned = inspectLegacyCodes(pages.filter(p => !embedded.has(p.id)), format);
  const oldSeries = `SELECT id FROM page_code_series WHERE notebook_id=${book} AND id<>${series}`;
  const families = new Map(unassigned.families);
  const positions: PageCodePosition[] = [...unassigned.rows];
  // Include counters even if their original pages have been renamed, moved or deleted.
  for (const row of querySql(`SELECT number, max(last_part) AS part FROM page_code_families
    WHERE series_id IN (${oldSeries}) GROUP BY number`)) {
    families.set(+row.number, Math.max(families.get(+row.number) ?? 1, +row.part));
  }
  for (const row of querySql(`SELECT number, part, max(last_revision) AS revision FROM page_code_revision_counters
    WHERE series_id IN (${oldSeries}) GROUP BY number, part`)) {
    positions.push({ number: +row.number, part: +row.part, revision: +row.revision });
  }
  for (const row of embedded.values()) {
    families.set(row.number, Math.max(families.get(row.number) ?? 1, row.part));
    positions.push(row);
  }
  let highest = formats.reduce((max, row) => Math.max(max, +row.last_number), unassigned.highest);
  for (const number of families.keys()) highest = Math.max(highest, number);
  const retained = querySql(`SELECT pc.* FROM ${pageCodeEntries} pc
    WHERE pc.issuing_notebook_id=${book} AND pc.number > 0
    ORDER BY pc.historical, CASE WHEN pc.series_id=${series} THEN 0 ELSE 1 END, pc.series_id, pc.page_id`);
  const issuedSlots = new Set<string>();
  const issued: string[] = [], historical: string[] = [];
  for (const row of retained) {
    const position = { number: +row.number, part: +row.part, revision: +row.revision };
    const slot = pageCodeSlot(position.number, position.part, position.revision);
    const values = [sql(row.page_id || null), book, series, position.number, position.part, position.revision,
      sql(formatPageCode(format, position)), sql(row.source_page_id || null)].join(",");
    if (row.historical === "0" && !issuedSlots.has(slot)) {
      issuedSlots.add(slot);
      issued.push(`(${values})`);
    } else {
      historical.push(`(${sql(row.history_id || randomUUID())},${values})`);
    }
  }
  const heads: string[] = [];
  for (const row of embedded.values()) {
    const head = row.title.slice(0, row.title.length - row.subject.length);
    heads.push(`(${sql(row.id)},${sql(head)})`);
    historical.push(`(${sql(randomUUID())},${sql(row.id)},${book},${series},${row.number},${row.part},${row.revision},${sql(formatPageCode(format, row))},NULL)`);
  }
  const authorized = userId ? `AND (EXISTS (SELECT 1 FROM users WHERE id=${sql(userId)} AND role='admin')
    OR EXISTS (SELECT 1 FROM notebook_members WHERE notebook_id=${book} AND user_id=${sql(userId)} AND role IN ('editor','owner')))` : "";
  const columns = "page_id, issuing_notebook_id, series_id, number, part, revision, code, source_page_id";
  execSql(`BEGIN IMMEDIATE;
    ${lockCodeNotebookSql(notebookId)}
    ${guardSql(`EXISTS (SELECT 1 FROM notebooks WHERE id=${book} AND content_revision=${Number(revision)} ${authorized})`)}
    ${reserveFamiliesSql(series, families)}
    ${reserveRevisionsSql(series, positions)}
    DELETE FROM page_codes WHERE issuing_notebook_id=${book};
    DELETE FROM historical_page_codes WHERE issuing_notebook_id=${book};
    DELETE FROM page_code_revision_counters WHERE series_id IN (${oldSeries});
    DELETE FROM page_code_families WHERE series_id IN (${oldSeries});
    UPDATE legacy_page_codes SET series_id=${series} WHERE series_id IN (${oldSeries});
    DELETE FROM page_code_series WHERE id IN (${oldSeries});
    UPDATE page_code_series SET prefix=${sql(prefix)}, suffix=${sql(suffix)}, last_number=${highest} WHERE id=${series};
    ${issued.length ? `INSERT INTO page_codes (${columns}) VALUES ${issued.join(",")};` : ""}
    ${historical.length ? `INSERT INTO historical_page_codes (id,${columns}) VALUES ${historical.join(",")};` : ""}
    ${heads.length ? `INSERT INTO page_code_title_heads (page_id,title_head) VALUES ${heads.join(",")};` : ""}
    CREATE TEMP TABLE renamed_code_titles AS SELECT p.id, pc.code || ' ' || ${pageSubjectSql} AS title
      FROM ${pageCodeEntries} pc JOIN pages p ON p.id=pc.page_id WHERE pc.issuing_notebook_id=${book};
    CREATE UNIQUE INDEX renamed_code_titles_id ON renamed_code_titles(id);
    UPDATE search_pages_fts SET title=(SELECT t.title FROM renamed_code_titles t WHERE t.id=search_pages_fts.page_id)
      WHERE page_id IN (SELECT id FROM renamed_code_titles) AND title<>(SELECT t.title FROM renamed_code_titles t WHERE t.id=search_pages_fts.page_id);
    INSERT INTO search_index_queue(page_id,queued_at) SELECT id,strftime('%s','now') FROM renamed_code_titles t
      WHERE NOT EXISTS (SELECT 1 FROM search_pages_fts f WHERE f.page_id=t.id) ON CONFLICT(page_id) DO NOTHING;
    UPDATE notebooks SET content_revision=content_revision+1 WHERE id=${book};
    ${userId ? `INSERT INTO audit_events(id,entity_type,entity_id,notebook_id,actor_user_id,action,summary,metadata_json)
      VALUES (${sql(randomUUID())},'notebook',${book},${book},${sql(userId)},'notebook.page_codes.updated','changed the page code prefix',
        ${sql(JSON.stringify({ previousPrefix: active.prefix, format }))});` : ""}
    COMMIT;`);
}

export function visibleRenamedPageCodes(userId: string, notebookId: string): NotebookPageCodeChange["pages"] {
  const actor = sql(userId);
  return querySql(`SELECT p.id, pc.code, pc.number, pc.series_id, h.page_id AS has_head, ${pageSubjectSql} AS subject
    FROM ${pageCodeEntries} pc JOIN pages p ON p.id=pc.page_id LEFT JOIN page_code_title_heads h ON h.page_id=p.id
    WHERE pc.issuing_notebook_id=${sql(notebookId)} AND (
      EXISTS (SELECT 1 FROM users WHERE id=${actor} AND role='admin')
      OR EXISTS (SELECT 1 FROM notebook_members WHERE user_id=${actor} AND notebook_id=p.notebook_id))`)
    .map(row => ({ id: row.id, pageCode: row.code, codeNumber: +row.number, codeSeriesId: row.series_id,
      ...(row.has_head ? { subject: row.subject } : {}) }));
}

export function adoptLegacyPageCodes(userId: string, notebookId: string, seriesId: string) {
  const book = sql(notebookId);
  const series = sql(seriesId);
  const actor = sql(userId);
  const selected = queryOne(`SELECT s.prefix, s.suffix, n.content_revision FROM page_code_series s
    JOIN notebooks n ON n.id=s.notebook_id WHERE n.id=${book} AND s.id=${series} AND s.is_default=1`);
  if (!selected) throw new Error("Choose the notebook’s current page code format.");
  const pages = querySql(`SELECT p.id, p.title, p.locked_at, pc.code,
    (SELECT max(created_at) FROM page_signatures WHERE page_id=p.id) AS finalized_at
    FROM pages p LEFT JOIN ${pageCodeEntries} pc ON pc.page_id=p.id WHERE p.notebook_id=${book}`)
    .map(p => ({ id: p.id, title: p.title, lockedAt: p.locked_at, finalizedAt: p.finalized_at, pageCode: p.code }));
  const { rows, families, highest } = inspectLegacyCodes(pages, { prefix: selected.prefix, suffix: selected.suffix });
  // Moved and deleted pages also hold their original codes.
  const reserved = querySql(`SELECT series_id, number, part, revision, code FROM ${pageCodeEntries} pc WHERE issuing_notebook_id=${book}`);
  const labels = new Set(reserved.map(r => r.code.toLowerCase()));
  const slots = new Set(reserved.filter(r => r.series_id === seriesId).map(r => pageCodeSlot(Number(r.number), Number(r.part), Number(r.revision))));
  const candidates = rows.filter(r => !r.protectedReason && (
    r.issue === "Duplicate page code" || r.issue === "Page code already assigned" ||
    (!r.issue && !labels.has(r.code.toLowerCase()) && !slots.has(pageCodeSlot(r.number, r.part, r.revision)))
  ));
  if (!candidates.length) return 0;
  const values = candidates.map(r => {
    // SQL substr counts characters. JS slice counts UTF-16 code units.
    const subjectStart = Array.from(r.title.slice(0, r.title.length - r.subject.length)).length + 1;
    return `(${sql(r.id)}, ${sql(r.title)}, ${sql(r.code)}, ${r.number}, ${r.part}, ${r.revision}, ${subjectStart}, ${r.issue ? 1 : 0}, ${sql(randomUUID())})`;
  });
  const json = isPostgresDatabase() ? "json_build_object" : "json_object";
  const indexedTitle = "(SELECT c.code || ' ' || c.subject FROM code_matches c WHERE c.id=search_pages_fts.page_id)";
  execSql(`BEGIN IMMEDIATE;
    ${lockCodeNotebookSql(notebookId)}
    CREATE TEMP TABLE code_candidates (id TEXT PRIMARY KEY, original_title TEXT, code TEXT, number INTEGER, part INTEGER, revision INTEGER, subject_start INTEGER, historical INTEGER, event_id TEXT);
    INSERT INTO code_candidates VALUES ${values.join(",")};
    ${isPostgresDatabase() ? "SELECT p.id FROM pages p JOIN code_candidates c ON c.id=p.id ORDER BY p.id FOR UPDATE OF p;" : ""}
    CREATE TEMP TABLE code_matches AS
      SELECT c.id, c.code, c.number, c.part, c.revision, c.historical, c.event_id, p.title AS old_title, substr(p.title,c.subject_start) AS subject
      FROM code_candidates c JOIN pages p ON p.id=c.id
      WHERE p.notebook_id=${book} AND p.title=c.original_title AND COALESCE(p.locked_at,'')=''
        AND NOT EXISTS (SELECT 1 FROM page_signatures ps WHERE ps.page_id=p.id)
        AND NOT EXISTS (SELECT 1 FROM ${pageCodeEntries} pc WHERE pc.page_id=p.id);
    CREATE UNIQUE INDEX code_matches_id ON code_matches(id);
    ${guardSql(`(SELECT count(*) FROM code_matches)=${candidates.length} AND EXISTS (
      SELECT 1 FROM notebooks n JOIN page_code_series s ON s.notebook_id=n.id WHERE n.id=${book}
        AND n.content_revision=${Number(selected.content_revision)} AND s.id=${series} AND s.is_default=1
        AND (EXISTS (SELECT 1 FROM users WHERE id=${actor} AND role='admin')
          OR EXISTS (SELECT 1 FROM notebook_members WHERE notebook_id=n.id AND user_id=${actor} AND role IN ('editor','owner'))))`)}
    ${reserveFamiliesSql(series, families)}
    ${reserveRevisionsSql(series, rows)}
    UPDATE page_code_series SET last_number=${keepGreater("last_number", String(highest))} WHERE id=${series};
    INSERT INTO page_codes(page_id, issuing_notebook_id, series_id, number, part, revision, code)
      SELECT id, ${book}, ${series}, number, part, revision, code FROM code_matches WHERE historical=0;
    INSERT INTO historical_page_codes(id, page_id, issuing_notebook_id, series_id, number, part, revision, code)
      SELECT id, id, ${book}, ${series}, number, part, revision, code FROM code_matches WHERE historical=1;
    INSERT INTO audit_events(id, entity_type, entity_id, page_id, notebook_id, actor_user_id, action, summary, metadata_json)
      SELECT event_id, 'page', id, id, ${book}, ${actor}, 'page.code.assigned', 'separated the page code from the title',
        CAST(${json}('oldTitle',old_title,'newTitle',subject,'pageCode',code,'seriesId',${series}) AS TEXT) FROM code_matches;
    UPDATE pages SET title=(SELECT subject FROM code_matches c WHERE c.id=pages.id) WHERE id IN (SELECT id FROM code_matches);
    UPDATE search_pages_fts SET title=${indexedTitle} WHERE page_id IN (SELECT id FROM code_matches) AND title<>${indexedTitle};
    INSERT INTO search_index_queue(page_id,queued_at) SELECT c.id,strftime('%s','now') FROM code_matches c
      WHERE NOT EXISTS (SELECT 1 FROM search_pages_fts f WHERE f.page_id=c.id) ON CONFLICT(page_id) DO NOTHING;
    COMMIT;`);
  return candidates.length;
}

export class PageCodeEditError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export function savePageCode(userId: string, pageId: string, expectedCode: string, value: string) {
  const page = sql(pageId);
  const actor = sql(userId);
  const current = queryOne(`SELECT COALESCE(pc.code, '') AS code, pc.number, s.id AS series_id, pc.historical, s.prefix, s.suffix, p.notebook_id,
      p.updated_at, n.content_revision, s.notebook_id AS series_notebook_id,
      EXISTS (SELECT 1 FROM page_signatures ps WHERE ps.page_id=p.id) AS finalized
    FROM pages p JOIN notebooks n ON n.id=p.notebook_id LEFT JOIN ${pageCodeEntries} pc ON pc.page_id=p.id
    JOIN page_code_series s ON s.id=pc.series_id OR (pc.series_id IS NULL AND s.notebook_id=p.notebook_id AND s.is_default=1)
    WHERE p.id=${page}`);
  if (!current) throw new PageCodeEditError("Refresh this notebook and try again.", 409);
  if (current.notebook_id !== current.series_notebook_id) throw new PageCodeEditError("This page code belongs to the page’s original notebook.", 409);
  if (["1", "t"].includes(current.finalized)) throw new PageCodeEditError("This page is finalized.", 423);
  const conflict = "The page or its notebook changed. Refresh and try again.";
  const format = { prefix: current.prefix, suffix: current.suffix };
  const number = Number(current.number);
  const assigning = !current.code;
  const wasLegacy = !!current.code && number === 0;
  const next = parsePageCodeEdit(value, format, number, wasLegacy);
  if (!next) throw new PageCodeEditError(invalidPageCodeMessage, 400);
  const currentResult = { pageCode: current.code, codeNumber: number, codeSeriesId: current.series_id, updatedAt: current.updated_at };
  if (current.code !== expectedCode) {
    // A retry of a completed request can safely return its result.
    const expected = parsePageCodeEdit(expectedCode, format, number, true);
    const retried = expected ? parsePageCodeEdit(value, format, expected.number, !!expected.legacyNumber) : expectedCode === "" ? next : null;
    if (retried?.code !== current.code) throw new PageCodeEditError(conflict, 409);
    return currentResult;
  }
  if (next.code === current.code || value.trim() === current.code) {
    return currentResult;
  }
  const book = sql(current.notebook_id);
  const series = sql(current.series_id);
  const label = sql(next.code);
  const unavailable = `${next.code} is already in use or reserved in this notebook.`;
  const reserved = queryOne(`SELECT 1 FROM ${pageCodeEntries} pc LEFT JOIN pages assigned ON assigned.id=pc.page_id
    WHERE (pc.page_id IS NULL OR pc.page_id<>${page}) AND (
      ((pc.issuing_notebook_id=${book} OR assigned.notebook_id=${book}) AND lower(pc.code)=lower(${label}))
      OR (${next.number}>0 AND pc.series_id=${series} AND pc.number=${next.number} AND pc.part=${next.part} AND pc.revision=${next.revision})) LIMIT 1`);
  const legacy = inspectLegacyCodes(legacyPages(current.notebook_id), format);
  if (reserved || legacy.rows.some(row => row.id !== pageId && row.issue !== "Check format" && row.issue !== "Check suffix"
      && row.number === next.number && row.part === next.part && row.revision === next.revision)) {
    throw new PageCodeEditError(unavailable, 409);
  }

  const writePosition = next.legacyNumber
    ? `UPDATE legacy_page_codes SET legacy_number=${next.legacyNumber} WHERE page_id=${page};`
    : `
      ${reserveFamiliesSql(series, new Map([[next.number, next.part]]))}
      ${reserveRevisionsSql(series, [next])}
      UPDATE page_code_series SET last_number=${keepGreater("last_number", String(next.number))} WHERE id=${series};
      ${assigning || current.historical === "1" || wasLegacy ? `
        INSERT INTO page_codes(page_id, issuing_notebook_id, series_id, number, part, revision, code, source_page_id)
          VALUES (${page}, ${book}, ${series}, ${next.number}, ${next.part}, ${next.revision}, ${label},
            (SELECT source_page_id FROM historical_page_codes WHERE page_id=${page}));
        DELETE FROM historical_page_codes WHERE page_id=${page};
        ${wasLegacy ? `UPDATE legacy_page_codes SET page_id=NULL WHERE page_id=${page};` : ""}`
        : `UPDATE page_codes SET code=${label}, number=${next.number}, part=${next.part}, revision=${next.revision} WHERE page_id=${page};`}`;

  const savedCodeCondition = assigning
    ? `pc.page_id IS NULL AND EXISTS (SELECT 1 FROM page_code_series WHERE id=${series} AND is_default=1)`
    : `pc.series_id=${series} AND pc.code=${sql(expectedCode)}`;
  try {
    execSql(`BEGIN IMMEDIATE;
      ${lockCodeNotebookSql(current.notebook_id)}
      ${isPostgresDatabase() ? `SELECT id FROM pages WHERE id=${page} FOR UPDATE;` : ""}
      ${guardSql(`EXISTS (SELECT 1 FROM pages p JOIN notebooks n ON n.id=p.notebook_id LEFT JOIN ${pageCodeEntries} pc ON pc.page_id=p.id
        WHERE p.id=${page} AND p.notebook_id=${book} AND ${savedCodeCondition}
          AND n.content_revision=${Number(current.content_revision)} AND COALESCE(p.locked_at,'')=''
          AND NOT EXISTS (SELECT 1 FROM page_signatures ps WHERE ps.page_id=p.id)
          AND (EXISTS (SELECT 1 FROM users WHERE id=${actor} AND role='admin')
            OR EXISTS (SELECT 1 FROM notebook_members WHERE notebook_id=${book} AND user_id=${actor} AND role IN ('owner','editor'))))`)}
      ${writePosition}
      UPDATE pages SET updated_at=datetime('now') WHERE id=${page};
      UPDATE notebooks SET updated_at=datetime('now'), content_revision=content_revision+1 WHERE id=${book};
      INSERT INTO audit_events(id,entity_type,entity_id,page_id,notebook_id,actor_user_id,action,summary,metadata_json)
        VALUES (${sql(randomUUID())},'page',${page},${page},${book},${actor},
          ${sql(assigning ? "page.code.assigned" : "page.code.updated")},
          ${sql(assigning ? `assigned page code ${next.code}` : `changed page code from ${current.code} to ${next.code}`)},
          ${sql(JSON.stringify(assigning ? { pageCode: next.code, seriesId: current.series_id } : { oldCode: current.code, newCode: next.code }))});
      UPDATE search_pages_fts SET title=${label} || ' ' || (SELECT ${pageSubjectSql} FROM pages p WHERE p.id=${page}),
        updated_at=(SELECT updated_at FROM pages WHERE id=${page}) WHERE page_id=${page};
      INSERT INTO search_index_queue(page_id,queued_at) SELECT ${page},strftime('%s','now')
        WHERE NOT EXISTS (SELECT 1 FROM search_pages_fts WHERE page_id=${page}) ON CONFLICT(page_id) DO NOTHING;
      COMMIT;`);
  } catch (error) {
    const detail = String((error as { stderr?: unknown }).stderr ?? "");
    if (/code_state_changed/.test(detail)) throw new PageCodeEditError(conflict, 409);
    if (/UNIQUE constraint failed: (?:legacy_)?page_codes|duplicate key value violates unique constraint "(?:legacy_)?page_codes/.test(detail)) {
      throw new PageCodeEditError(unavailable, 409);
    }
    throw error;
  }
  const saved = queryOne(`SELECT pc.code, pc.number, p.updated_at FROM ${pageCodeEntries} pc JOIN pages p ON p.id=pc.page_id WHERE p.id=${page}`);
  if (!saved) throw new PageCodeEditError(conflict, 409);
  return { pageCode: saved.code, codeNumber: Number(saved.number), codeSeriesId: current.series_id, updatedAt: saved.updated_at };
}

type Issue = {
  seriesId: string; sourceId?: string; number?: number; reservedPart?: number;
  sourceTitle?: string; sourceCode?: string; nested?: { part: number; revision: number; stem: string };
};

function nextRevisionSource(position: PageCodePosition & { code: string }, format: PageCodeFormat, legacy: readonly PageCodePosition[]) {
  if (!position.revision) return undefined;
  const revision = legacy.reduce((highest, row) => row.number === position.number && row.part === position.part
    ? Math.max(highest, row.revision) : highest, position.revision);
  const suffixLength = String(position.revision).length + format.suffix.length;
  return { part: position.part, revision, stem: position.code.slice(0, -suffixLength) };
}

function activeCodeSeries(notebookId: string) {
  const select = `SELECT id, prefix, suffix FROM page_code_series WHERE notebook_id = ${sql(notebookId)} AND is_default = 1`;
  let active = queryOne(select);
  if (!active) {
    execSql(`BEGIN IMMEDIATE;${ensureDefaultCodeSeriesSql(notebookId)}COMMIT;`);
    active = queryOne(select);
  }
  if (!active) throw new Error("Notebook not found.");
  return active;
}

export function pageCodeIssue(notebookId: string, sourceId?: string): Issue {
  const active = activeCodeSeries(notebookId);
  if (!sourceId) return { seriesId: active.id };
  const format = { prefix: active.prefix, suffix: active.suffix };
  const source = queryOne(`SELECT p.id, pc.series_id, pc.number, pc.part, pc.revision, pc.code FROM pages p LEFT JOIN ${pageCodeEntries} pc ON pc.page_id = p.id
    WHERE p.id = ${sql(sourceId)} AND p.notebook_id = ${sql(notebookId)}`);
  if (!source) throw new Error("Choose a source page in this notebook.");
  if (source.series_id) {
    if (source.series_id !== active.id) throw new Error("This page uses a different page code format from the notebook’s current format.");
    const number = Number(source.number);
    if (!number) return { seriesId: active.id, sourceId, sourceCode: source.code };
    const position = { number, part: Number(source.part), revision: Number(source.revision), code: source.code };
    const legacy = position.revision ? inspectLegacyCodes(legacyPages(notebookId), format).rows : [];
    return { seriesId: active.id, sourceId, sourceCode: source.code, number, nested: nextRevisionSource(position, format, legacy) };
  }
  const { rows, families } = inspectLegacyCodes(legacyPages(notebookId), format);
  const row = rows.find(r => r.id === sourceId);
  if (!row || row.issue) throw new Error("This page does not have an unambiguous page code in the notebook’s current format.");
  return { seriesId: active.id, sourceId, number: row.number, reservedPart: families.get(row.number), sourceTitle: row.title,
    nested: nextRevisionSource(row, format, rows) };
}

export function guardIssueSql(notebookId: string, issue: Issue) {
  const scope = `notebook_id = ${sql(notebookId)}`;
  const series = `SELECT 1 FROM page_code_series WHERE ${scope}`;
  const active = `${series} AND is_default = 1`;
  const validSeries = `EXISTS (${active} AND id = ${sql(issue.seriesId)})`;
  const validSource = issue.sourceId ? `AND EXISTS (SELECT 1 FROM pages WHERE id = ${sql(issue.sourceId)} AND ${scope}
    ${issue.sourceTitle !== undefined ? `AND title = ${sql(issue.sourceTitle)} AND NOT EXISTS (SELECT 1 FROM ${pageCodeEntries} pc WHERE pc.page_id=${sql(issue.sourceId)})` : ""}
    ${issue.sourceCode !== undefined ? `AND EXISTS (SELECT 1 FROM ${pageCodeEntries} pc WHERE pc.page_id=${sql(issue.sourceId)} AND pc.series_id=${sql(issue.seriesId)} AND pc.code=${sql(issue.sourceCode)})` : ""})` : "";
  return guardSql(`${validSeries} ${validSource}`);
}

// All reads of an incremented counter and both inserts run inside the page's transaction.
// Retaining the family counters also retires codes when their pages are deleted.
export function initializeNotebookPageCodesSql(notebookId: string, firstPageId?: string) {
  const seriesId = `numeric:${notebookId}`;
  return `
    INSERT INTO page_code_series (id, notebook_id, prefix, suffix, is_default)
    VALUES (${sql(seriesId)}, ${sql(notebookId)}, '', '', 1);
    ${firstPageId ? issuePageCodeSql(firstPageId, { seriesId }) : ""}`;
}

export function issuePageCodeSql(pageId: string, issue: Issue) {
  const series = sql(issue.seriesId);
  if (issue.number === undefined) return `
    WITH RECURSIVE next_code(number) AS (
      SELECT last_number + 1 FROM page_code_series WHERE id = ${series}
      UNION ALL
      SELECT c.number + 1 FROM next_code c JOIN page_code_series s ON s.id = ${series}
      WHERE EXISTS (SELECT 1 FROM pages p JOIN ${pageCodeEntries} pc ON pc.page_id = p.id
        WHERE p.notebook_id = s.notebook_id AND pc.series_id <> s.id
          AND lower(pc.code) = lower(s.prefix || CAST(c.number AS TEXT) || s.suffix))
    )
    UPDATE page_code_series SET last_number = (SELECT max(number) FROM next_code) WHERE id = ${series};
    INSERT INTO page_code_families (series_id, number, last_part)
      SELECT id, last_number, 1 FROM page_code_series WHERE id = ${series};
    INSERT INTO page_codes (page_id, issuing_notebook_id, series_id, number, part, code, source_page_id)
      SELECT ${sql(pageId)}, notebook_id, id, last_number, 0, prefix || CAST(last_number AS TEXT) || suffix, ${sql(issue.sourceId)}
      FROM page_code_series WHERE id = ${series};
  `;
  const number = Number(issue.number);
  const reserve = issue.reservedPart ? `
    UPDATE page_code_series SET last_number = ${keepGreater("last_number", String(number))} WHERE id = ${series};
    INSERT INTO page_code_families (series_id, number, last_part) VALUES (${series}, ${number}, ${issue.reservedPart})
      ON CONFLICT(series_id, number) DO UPDATE SET last_part = ${keepGreater("page_code_families.last_part", "excluded.last_part")};
  ` : "";
  if (issue.nested) {
    const { part, revision, stem } = issue.nested;
    return `${reserve}
      ${reserveRevisionsSql(series, [{ number, part, revision }])}
      UPDATE page_code_revision_counters SET last_revision=last_revision+1
        WHERE series_id=${series} AND number=${number} AND part=${part};
      INSERT INTO page_codes(page_id, issuing_notebook_id, series_id, number, part, revision, code, source_page_id)
        SELECT ${sql(pageId)}, s.notebook_id, s.id, c.number, c.part, c.last_revision,
          ${sql(stem)} || CAST(c.last_revision AS TEXT) || s.suffix, ${sql(issue.sourceId)}
        FROM page_code_series s JOIN page_code_revision_counters c ON c.series_id=s.id
        WHERE s.id=${series} AND c.number=${number} AND c.part=${part};`;
  }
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
