-- The Python entry point supplies the pinned original manifest and opens a transaction.
LOCK TABLE notebooks, pages, page_code_series, page_code_families, page_codes,
    page_code_revision_counters, historical_page_codes, legacy_page_codes,
    search_pages_fts, page_code_title_heads, page_signatures, audit_events IN SHARE ROW EXCLUSIVE MODE;

CREATE FUNCTION pg_temp.require(ok boolean, message text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS NOT TRUE THEN RAISE EXCEPTION '%', message; END IF;
END $$;

CREATE TEMP TABLE targets ON COMMIT DROP AS
SELECT m.*, s.id AS series, s.prefix || 'L' || m.ordinal || s.suffix AS new_code
FROM planned m JOIN page_code_series s ON s.notebook_id=m.book AND s.is_default=1 AND s.prefix=m.prefix AND s.suffix='';
SELECT pg_temp.require((SELECT count(*) FROM targets)=238, 'Notebook prefix or default series changed');
CREATE TEMP VIEW entries AS
  SELECT page_id, issuing_notebook_id AS book, series_id, code FROM page_codes
  UNION ALL SELECT page_id, issuing_notebook_id, series_id, code FROM historical_page_codes
  UNION ALL SELECT l.page_id, l.issuing_notebook_id, l.series_id, s.prefix || 'L' || l.legacy_number || s.suffix
    FROM legacy_page_codes l JOIN page_code_series s ON s.id=l.series_id;

SELECT EXISTS (SELECT FROM audit_events WHERE action='page.code.legacy_assigned'
  AND metadata_json::jsonb->>'migrationPreviewSHA256'=:'batch') AS previously_applied \gset
\if :previously_applied
\echo Checking the previously applied batch
\else
SELECT pg_temp.require((SELECT count(*) FROM targets t
  JOIN pages p ON p.id=t.page_id AND p.notebook_id=t.book
  JOIN page_codes c ON c.page_id=p.id AND c.issuing_notebook_id=t.book AND c.series_id=t.series
    AND c.code=t.old_code AND c.number=t.old_number AND c.part=0 AND c.revision=0 AND c.source_page_id IS NULL
  JOIN page_code_families f ON f.series_id=t.series AND f.number=t.old_number AND f.last_part=1
  JOIN audit_events a ON a.page_id=t.page_id AND a.notebook_id=t.book AND a.action='page.code.assigned'
    AND a.metadata_json::jsonb->>'method'='Keep full title' AND a.metadata_json::jsonb->>'pageCode'=t.old_code
    AND a.metadata_json::jsonb->>'migrationPreviewSHA256'=:'original')=238,
  'Current assignments differ from the reviewed migration');
SELECT pg_temp.require(NOT EXISTS (SELECT FROM entries e JOIN targets t ON e.book=t.book AND lower(e.code)=lower(t.new_code)),
  'A proposed legacy page code already exists');
SELECT pg_temp.require(NOT EXISTS (SELECT FROM page_codes c JOIN targets t ON c.source_page_id=t.page_id
  UNION ALL SELECT FROM historical_page_codes c JOIN targets t ON c.source_page_id=t.page_id),
  'An affected page already has a follow-up');
SELECT pg_temp.require(NOT EXISTS (SELECT FROM targets t JOIN audit_events a ON a.page_id=t.page_id
  WHERE a.action='page.code.updated' AND a.created_at >= (SELECT min(created_at) FROM audit_events
    WHERE action='page.code.assigned' AND metadata_json::jsonb->>'migrationPreviewSHA256'=:'original')),
  'A fallback page code was manually edited since migration');

CREATE TEMP TABLE prior_counters ON COMMIT DROP AS
SELECT s.id, s.last_number, max(t.old_number) AS top_fallback, min(t.old_number)-1 AS experiment_high
FROM targets t JOIN page_code_series s ON s.id=t.series GROUP BY s.id,s.last_number;
CREATE TEMP TABLE untouched ON COMMIT DROP AS SELECT * FROM entries e WHERE NOT EXISTS (SELECT FROM targets t WHERE t.page_id=e.page_id);
CREATE TEMP TABLE page_state ON COMMIT DROP AS SELECT p.id,md5(to_jsonb(p)::text) AS digest FROM pages p JOIN targets t ON t.page_id=p.id;
CREATE TEMP TABLE signatures ON COMMIT DROP AS SELECT ps.* FROM page_signatures ps JOIN targets t ON t.page_id=ps.page_id;

INSERT INTO legacy_page_codes(page_id,issuing_notebook_id,series_id,legacy_number)
  SELECT page_id,book,series,ordinal FROM targets;
DELETE FROM page_codes c USING targets t WHERE c.page_id=t.page_id;
-- The foreign keys also prevent releasing a number with any remaining ordinary, historical or revision claim.
DELETE FROM page_code_families f USING targets t WHERE f.series_id=t.series AND f.number=t.old_number;
UPDATE page_code_series s SET last_number=greatest(p.experiment_high,
  (SELECT max(f.number) FROM page_code_families f WHERE f.series_id=s.id),
  CASE WHEN p.last_number>p.top_fallback THEN p.last_number END)
FROM prior_counters p WHERE s.id=p.id;
UPDATE search_pages_fts f SET title=t.new_code || ' ' || CASE
  WHEN h.title_head IS NOT NULL AND left(p.title,length(h.title_head))=h.title_head THEN substr(p.title,length(h.title_head)+1)
  ELSE p.title END
FROM targets t JOIN pages p ON p.id=t.page_id LEFT JOIN page_code_title_heads h ON h.page_id=p.id WHERE f.page_id=t.page_id;
UPDATE notebooks SET content_revision=content_revision+1 WHERE id IN (SELECT book FROM targets);
INSERT INTO audit_events(id,entity_type,entity_id,page_id,notebook_id,action,summary,metadata_json)
SELECT gen_random_uuid()::text,'page',page_id,page_id,book,'page.code.legacy_assigned',
  'changed the page code from ' || old_code || ' to ' || new_code,
  json_build_object('oldCode',old_code,'newCode',new_code,'migrationPreviewSHA256',:'batch','originalMigrationSHA256',:'original')::text
FROM targets;

SELECT pg_temp.require(NOT EXISTS (SELECT * FROM untouched EXCEPT ALL SELECT * FROM entries)
  AND (SELECT count(*) FROM entries)=(SELECT count(*) FROM untouched)+238,'Other page codes changed');
SELECT pg_temp.require((SELECT count(*) FROM page_state s JOIN pages p ON p.id=s.id AND s.digest=md5(to_jsonb(p)::text))=238,
  'Notebook page data or timestamps changed');
SELECT pg_temp.require(NOT EXISTS (SELECT * FROM signatures EXCEPT ALL SELECT * FROM page_signatures)
  AND (SELECT count(*) FROM signatures)=(SELECT count(*) FROM page_signatures p JOIN targets t ON t.page_id=p.page_id),
  'Finalization signatures changed');
\endif

SELECT pg_temp.require((SELECT count(*) FROM targets t JOIN entries e ON e.page_id=t.page_id AND e.code=t.new_code
  JOIN search_pages_fts f ON f.page_id=t.page_id AND starts_with(f.title,t.new_code || ' '))=238,'Missing legacy page codes or search titles');
SELECT pg_temp.require((SELECT count(*) FROM audit_events WHERE action='page.code.legacy_assigned'
  AND metadata_json::jsonb->>'migrationPreviewSHA256'=:'batch')=238,'Unexpected audit count');
SELECT pg_temp.require(NOT EXISTS (SELECT p.id FROM pages p LEFT JOIN entries e ON e.page_id=p.id GROUP BY p.id HAVING count(e.page_id)<>1),
  'A page is missing its page code or has multiple assignments');
SELECT n.name, count(*) AS legacy_pages, s.prefix || (s.last_number+1) AS next_ordinary
FROM targets t JOIN notebooks n ON n.id=t.book JOIN page_code_series s ON s.id=t.series
GROUP BY n.id,n.name,s.prefix,s.last_number ORDER BY n.name;
COMMIT;
