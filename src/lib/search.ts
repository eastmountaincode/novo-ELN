import { bodyToEditorText } from "./editor";
import { createSearchPresentation, splitSearchPageCode } from "./searchPresentation";
import { pageCodeEntries, pageSubjectSql } from "./pageCodes";
import { execSql, isPostgresDatabase, queryOne, querySql, sql } from "./sqlite";
import type { SearchField, SearchMatchType, SearchResult, SearchResultPage } from "./types";

type SearchablePage = {
  pageId: string;
  notebookId: string;
  title: string;
  body: string;
  tags: string;
  attachments: string;
  notebookName: string;
  updatedAt: string;
};

type SearchMode = "full" | "fast" | "approx";
type SearchFtsMode = "strict" | "relaxed" | "approx";
type TokenExpansion = { token: string; terms: string[] };
type SearchScope = { notebookId?: string; includeTerms?: string[]; excludeTerms?: string[]; tags?: string[]; fields?: string[] };

const searchIndexQueueBatchSize = 25;
const approximateCandidateLimit = 800;
const approximateAlternativesPerToken = 5;
const defaultSearchFields: SearchField[] = ["title", "body", "tags", "attachments"];
const searchFields: SearchField[] = ["title", "body", "tags", "attachments"];
let searchIndexDrainScheduled = false;
let searchIndexDrainRunning = false;

export function rebuildSearchIndex() {
  execSql(`
    DELETE FROM search_pages_fts;
  `);
  insertSearchRows(getAllSearchablePages());
}

export function updateSearchIndexForPage(pageId: string) {
  updateSearchIndexForPages([pageId]);
}

export function updateSearchIndexForNotebook(notebookId: string) {
  const pageRows = querySql(`SELECT id FROM pages WHERE notebook_id = ${sql(notebookId)}`);
  updateSearchIndexForPages(pageRows.map((row) => row.id));
}

export function queueSearchIndexForPage(pageId: string) {
  queueSearchIndexForPages([pageId]);
}

export function queueSearchIndexForNotebook(notebookId: string) {
  execSql(`
    INSERT INTO search_index_queue (page_id, queued_at)
    SELECT p.id, strftime('%s', 'now')
    FROM pages p
    WHERE p.notebook_id = ${sql(notebookId)}
    ON CONFLICT(page_id) DO UPDATE SET queued_at = excluded.queued_at;
  `);
  scheduleSearchIndexDrain();
}

export function queueSearchIndexForPages(pageIds: string[]) {
  const uniquePageIds = uniqueIds(pageIds);
  if (!uniquePageIds.length) return;
  execSql(uniquePageIds.map((pageId) => `
    INSERT INTO search_index_queue (page_id, queued_at)
    VALUES (${sql(pageId)}, strftime('%s', 'now'))
    ON CONFLICT(page_id) DO UPDATE SET queued_at = excluded.queued_at;
  `).join("\n"));
  scheduleSearchIndexDrain();
}

export function scheduleSearchIndexDrain(delayMs = 100) {
  if (searchIndexDrainScheduled || searchIndexDrainRunning) return;
  searchIndexDrainScheduled = true;
  const timer = setTimeout(drainSearchIndexQueue, delayMs);
  timer.unref?.();
}

function updateSearchIndexForPages(pageIds: string[]) {
  const uniquePageIds = uniqueIds(pageIds);
  if (!uniquePageIds.length) return;
  const pageIdList = inList(uniquePageIds);
  execSql(`DELETE FROM search_pages_fts WHERE page_id IN (${pageIdList});`);
  insertSearchRows(getSearchablePages(`WHERE p.id IN (${pageIdList})`));
}

function drainSearchIndexQueue() {
  if (searchIndexDrainRunning) return;
  searchIndexDrainScheduled = false;
  searchIndexDrainRunning = true;
  let shouldContinue = false;
  try {
    const rows = querySql(`
      SELECT page_id
      FROM search_index_queue
      ORDER BY queued_at ASC
      LIMIT ${searchIndexQueueBatchSize}
    `);
    const pageIds = rows.map((row) => row.page_id);
    if (pageIds.length) {
      updateSearchIndexForPages(pageIds);
      execSql(`DELETE FROM search_index_queue WHERE page_id IN (${inList(pageIds)});`);
    }
    shouldContinue = pageIds.length === searchIndexQueueBatchSize && hasQueuedSearchIndexPages();
  } catch (error) {
    console.error("Search index queue failed", error);
    shouldContinue = true;
  } finally {
    searchIndexDrainRunning = false;
  }
  if (shouldContinue) scheduleSearchIndexDrain(shouldContinue ? 500 : 100);
}

function hasQueuedSearchIndexPages() {
  return Number(queryOne("SELECT COUNT(*) AS count FROM search_index_queue")?.count ?? 0) > 0;
}

export function deleteSearchIndexForPage(pageId: string) {
  execSql(`
    DELETE FROM search_index_queue WHERE page_id = ${sql(pageId)};
    DELETE FROM search_pages_fts WHERE page_id = ${sql(pageId)};
  `);
}

export function deleteSearchIndexForNotebook(notebookId: string) {
  execSql(`
    DELETE FROM search_index_queue WHERE page_id IN (SELECT id FROM pages WHERE notebook_id = ${sql(notebookId)});
    DELETE FROM search_pages_fts WHERE notebook_id = ${sql(notebookId)};
  `);
}

function uniqueIds(ids: string[]) {
  return [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
}

function inList(ids: string[]) {
  return uniqueIds(ids).map(sql).join(", ") || "NULL";
}

function insertSearchRows(rows: SearchablePage[]) {
  if (!rows.length) return;
  execSql(rows.map((row) => `
    INSERT INTO search_pages_fts (page_id, notebook_id, title, body, tags, attachments, updated_at)
    VALUES (${sql(row.pageId)}, ${sql(row.notebookId)}, ${sql(row.title)}, ${sql(row.body)}, ${sql(row.tags)}, ${sql(row.attachments)}, ${sql(row.updatedAt)});
  `).join("\n"));
}

export function searchWorkspace(userId: string, rawQuery: string, limit = 30, mode: SearchMode = "full", scope: SearchScope = {}): SearchResult[] {
  return searchWorkspacePage(userId, rawQuery, { limit, mode, ...scope }).results;
}

type SearchOptions = SearchScope & { limit?: number; offset?: number; mode?: SearchMode };
type SearchWindow = { limit: number; offset: number };

function pageOf(matches: SearchResult[], { offset, limit }: SearchWindow): SearchResultPage {
  return { results: matches.slice(offset, offset + limit), total: matches.length };
}

export function searchWorkspacePage(userId: string, rawQuery: string, options: SearchOptions = {}): SearchResultPage {
  const { limit = 30, offset = 0, mode = "full" } = options;
  const window = {
    limit: Number.isSafeInteger(limit) ? Math.max(1, Math.min(limit, 100)) : 30,
    offset: Number.isSafeInteger(offset) ? Math.max(0, offset) : 0,
  };
  const scope = normalizeSearchScope(options);
  const includeQuery = (scope.includeTerms ?? []).filter((term) => !term.includes("*")).join(" ");
  const query = [rawQuery.trim(), includeQuery].filter(Boolean).join(" ");
  const page = searchIndexedPages(userId, query, window, mode, scope);
  if (!page.results.length) return page;

  const codes = new Map(querySql(`SELECT page_id, code FROM ${pageCodeEntries} pc WHERE page_id IN (${inList(page.results.map(r => r.pageId))})`)
    .map(row => [row.page_id, row.code]));
  const results = page.results.map(result => {
    const code = codes.get(result.pageId);
    if (!code || (result.title !== code && !result.title.startsWith(code + " "))) return result;
    return splitSearchPageCode(result, code, result.title.slice(code.length + 1));
  });
  return { results, total: page.total };
}

function searchIndexedPages(userId: string, query: string, window: SearchWindow, mode: SearchMode, scope: SearchScope): SearchResultPage {
  if (!query) {
    if (!hasAdvancedSearchFilters(scope)) return { results: [], total: 0 };
    return searchFilteredPages(userId, window, scope);
  }
  if (isPostgresDatabase()) return searchPostgres(userId, query, window, scope);

  // SQLite exact and fuzzy hits overlap. Count and page only after merging by page ID.
  const primary = mode === "approx" ? [] : searchFast(userId, query, scope);
  const fuzzy = mode === "fast" ? [] : searchApproximate(userId, query, scope);
  return pageOf(mergeSearchResults(primary, fuzzy), window);
}

function exactPageCodeRank(query: string, scope: SearchScope) {
  if (!/\d/.test(query) || !scope.fields?.includes("title")) return "0";
  return `CASE WHEN f.page_id IN (SELECT pc.page_id FROM ${pageCodeEntries} pc WHERE lower(pc.code) = ${sql(query.toLowerCase())}) THEN 1 ELSE 0 END`;
}

function searchPostgres(userId: string, query: string, window: SearchWindow, scope: SearchScope): SearchResultPage {
  const tokens = tokenize(query);
  if (!tokens.length) return { results: [], total: 0 };
  const present = createSearchPresentation(query, tokens, scope);
  const accessCondition = searchAccessCondition(userId, "n", "nm");
  const notebookCondition = scope.notebookId ? `AND f.notebook_id = ${sql(scope.notebookId)}` : "";
  const advancedCondition = advancedSearchSqlCondition(scope);
  const textExpression = searchableSqlExpression(scope.fields);
  const tokenConditions = tokens.map((token) => `${textExpression} LIKE ${sql(postgresTokenLikePattern(token))} ESCAPE '\\'`);
  const minimumMatchCount = relaxedMinimumMatchCount(tokens.length);
  const tokenMatchCountExpression = tokenConditions.map((condition) => `(CASE WHEN ${condition} THEN 1 ELSE 0 END)`).join(" + ");
  const titleExpression = searchableSqlExpression(["title"]);
  const titleMatchCountExpression = tokens
    .map((token) => `(CASE WHEN ${titleExpression} LIKE ${sql(postgresTokenLikePattern(token))} ESCAPE '\\' THEN 1 ELSE 0 END)`)
    .join(" + ");
  const normalizedQuery = normalizeSearchText(query);
  const normalizedTextExpression = `trim(regexp_replace(${textExpression}, '[^a-z0-9_]+', ' ', 'g'))`;
  const exactPhraseExpression = normalizedQuery
    ? `(CASE WHEN ${normalizedTextExpression} LIKE ${sql(postgresTokenLikePattern(normalizedQuery))} ESCAPE '\\' THEN 1 ELSE 0 END)`
    : "0";
  // For a single literal token every hit has full coverage and the same phrase
  // boost. SQL already has the final order, so only fetch the requested bodies.
  // Multi-term scoring and include/exclude patterns must run before pagination.
  const pageInSql = tokens.length === 1 && tokens[0] === query.toLowerCase()
    && !scope.includeTerms?.length && !scope.excludeTerms?.length;
  const from = `
    FROM search_pages_fts f
    JOIN pages p ON p.id = f.page_id AND p.notebook_id = f.notebook_id
    JOIN notebooks n ON n.id = f.notebook_id
    LEFT JOIN notebook_members nm ON nm.notebook_id = n.id AND nm.user_id = ${sql(userId)}
    WHERE ${accessCondition}
      ${notebookCondition}
      ${advancedCondition}
      AND (${tokenMatchCountExpression}) >= ${minimumMatchCount}`;
  const rows = querySql(`
    SELECT
      f.page_id, f.notebook_id, f.title, n.name AS notebook_name,
      f.body, f.tags, f.attachments, p.created_at, f.updated_at,
      ${pageInSql ? "COUNT(*) OVER () AS result_count," : ""}
      ${tokenMatchCountExpression} AS matched_token_count,
      ${titleMatchCountExpression} AS title_matched_token_count,
      ${pageInSql ? "1" : exactPhraseExpression} AS exact_phrase_match,
      ${exactPageCodeRank(query, scope)} AS exact_page_code
    ${from}
    ORDER BY
      exact_page_code DESC,
      exact_phrase_match DESC,
      title_matched_token_count DESC,
      matched_token_count DESC,
      datetime(f.updated_at) DESC,
      datetime(p.created_at) DESC,
      f.page_id ASC
    ${pageInSql ? `LIMIT ${window.limit} OFFSET ${window.offset}` : ""}
  `);

  const matches = rows
    .filter(row => rowMatchesAdvancedFilters(row, scope))
    .map(row => {
      const searchableText = searchableTextForScope(row, scope.fields);
      const matchedTokenCount = countMatchedTokens(tokens, searchableText);
      const score = Number(row.exact_page_code) === 1 ? 9 : scoreFtsResult({
        query, tokens, title: row.title, searchableText, bm25Score: 0,
      });
      return { row, score, matchedTokenCount };
    })
    .filter(hit => hit.matchedTokenCount >= minimumMatchCount)
    .sort((a, b) => b.score - a.score
      || Date.parse(b.row.updated_at) - Date.parse(a.row.updated_at)
      || Date.parse(b.row.created_at) - Date.parse(a.row.created_at)
      || a.row.page_id.localeCompare(b.row.page_id));

  let total = matches.length;
  if (pageInSql) {
    // An offset past the last result has no window row carrying the count.
    if (!rows.length && window.offset) total = Number(queryOne(`SELECT COUNT(*) AS total ${from}`)?.total ?? 0);
    else total = Number(rows[0]?.result_count ?? matches.length);
  }
  const batch = pageInSql ? matches : matches.slice(window.offset, window.offset + window.limit);
  const results = batch.map(({ row, score }): SearchResult => ({
    pageId: row.page_id,
    projectId: "workspace",
    notebookId: row.notebook_id,
    title: row.title,
    projectName: "Notebooks",
    notebookName: row.notebook_name,
    ...present(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    matchType: countMatchedTokens(tokens, row.title) >= minimumMatchCount ? "title"
      : countMatchedTokens(tokens, row.attachments) >= minimumMatchCount ? "attachment" : "content",
    score,
  }));
  return { results, total };
}

function compareSearchResults(a: SearchResult, b: SearchResult) {
  return b.score - a.score
    || Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
    || Date.parse(b.createdAt) - Date.parse(a.createdAt)
    || a.pageId.localeCompare(b.pageId);
}

function searchFast(userId: string, query: string, scope: SearchScope) {
  const exactSubstringResults = searchExactSubstring(userId, query, scope);
  const strictResults = searchFts(userId, query, "strict", "", undefined, scope);
  const relaxedResults = searchFts(userId, query, "relaxed", "", undefined, scope);
  return mergeSearchResults(mergeSearchResults(exactSubstringResults, strictResults), relaxedResults)
    .sort(compareSearchResults);
}

function searchApproximate(userId: string, query: string, scope: SearchScope): SearchResult[] {
  const tokens = tokenize(query);
  if (!tokens.length) return [];

  const expansions = tokens.map(expandSearchToken);
  const hasApproximateTerms = expansions.some((expansion) => expansion.terms.some((term) => term !== expansion.token));
  if (!hasApproximateTerms) return [];

  const match = buildExpandedFtsQuery(expansions);
  if (!match) return [];

  const matchTokens = uniqueIds(expansions.flatMap((expansion) => expansion.terms));
  return searchFts(userId, query, "approx", match, matchTokens, scope).map((result) => ({
    ...result,
    matchType: "fuzzy",
  }));
}

function searchFts(userId: string, query: string, mode: SearchFtsMode, customMatch = "", matchTokens?: string[], scope: SearchScope = {}): SearchResult[] {
  const queryTokens = tokenize(query);
  const tokens = matchTokens?.length ? matchTokens : queryTokens;
  const present = createSearchPresentation(query, tokens, scope);
  const match = buildScopedFtsQuery(customMatch || buildFtsQuery(queryTokens, mode === "strict" ? "strict" : "relaxed"), scope.fields);
  if (!match) return [];
  const literal = `%${query.toLowerCase()}%`;
  const accessCondition = searchAccessCondition(userId, "n", "nm");
  const notebookCondition = scope.notebookId ? `AND f.notebook_id = ${sql(scope.notebookId)}` : "";
  const advancedCondition = advancedSearchSqlCondition(scope);
  const rows = querySql(`
    SELECT
      f.page_id,
      f.notebook_id,
      f.title,
      n.name AS notebook_name,
      f.body,
      f.tags,
      f.attachments,
      p.created_at,
      f.updated_at,
      bm25(search_pages_fts, 0.0, 0.0, 8.0, 2.0, 2.0, 3.0, 0.0) AS bm25_score,
      CASE
        WHEN lower(f.title) LIKE ${sql(literal)} THEN 'title'
        WHEN lower(f.attachments) LIKE ${sql(literal)} THEN 'attachment'
        ELSE 'content'
      END AS match_type
    FROM search_pages_fts f
    JOIN pages p ON p.id = f.page_id AND p.notebook_id = f.notebook_id
    JOIN notebooks n ON n.id = f.notebook_id
    LEFT JOIN notebook_members nm ON nm.notebook_id = n.id AND nm.user_id = ${sql(userId)}
    WHERE ${accessCondition}
      ${notebookCondition}
      ${advancedCondition}
      AND search_pages_fts MATCH ${sql(match)}
    ORDER BY
      bm25_score ASC,
      datetime(f.updated_at) DESC, datetime(p.created_at) DESC, f.page_id ASC
  `);

  const minimumMatchCount = relaxedMinimumMatchCount(queryTokens.length);
  return rows
    .filter((row) => rowMatchesAdvancedFilters(row, scope))
    .map((row): SearchResult & { matchedTokenCount: number } => {
      const searchableText = searchableTextForScope(row, scope.fields);
      const matchedTokenCount = countMatchedTokens(tokens, searchableText);
      const titleMatchedTokenCount = countMatchedTokens(tokens, row.title);
      const matchType = mode === "approx" ? "fuzzy" : titleMatchedTokenCount >= relaxedMinimumMatchCount(queryTokens.length) ? "title" : row.match_type;
      return {
        pageId: row.page_id,
        projectId: "workspace",
        notebookId: row.notebook_id,
        title: row.title,
        projectName: "Notebooks",
        notebookName: row.notebook_name,
        ...present(row),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        matchType: matchType as SearchMatchType,
        score: scoreFtsResult({
          query,
          tokens: mode === "approx" ? tokens : queryTokens,
          title: row.title,
          searchableText,
          bm25Score: Number(row.bm25_score),
        }),
        matchedTokenCount,
      };
    })
    .filter((result) => mode === "strict" || result.matchedTokenCount >= minimumMatchCount)
    .sort(compareSearchResults)
    .map((result) => ({
      pageId: result.pageId,
      projectId: result.projectId,
      notebookId: result.notebookId,
      title: result.title,
      projectName: result.projectName,
      notebookName: result.notebookName,
      snippet: result.snippet,
      snippetField: result.snippetField,
      highlights: result.highlights,
      createdAt: result.createdAt,
      updatedAt: result.updatedAt,
      matchType: result.matchType,
      score: result.score,
    }));
}

function searchFilteredPages(userId: string, window: SearchWindow, scope: SearchScope): SearchResultPage {
  const present = createSearchPresentation("", [], scope);
  const accessCondition = searchAccessCondition(userId, "n", "nm");
  const notebookCondition = scope.notebookId ? `AND f.notebook_id = ${sql(scope.notebookId)}` : "";
  const advancedCondition = advancedSearchSqlCondition(scope, { includeTextCandidates: true });
  const rows = querySql(`
    SELECT
      f.page_id,
      f.notebook_id,
      f.title,
      n.name AS notebook_name,
      f.body,
      f.tags,
      f.attachments,
      p.created_at,
      f.updated_at
    FROM search_pages_fts f
    JOIN pages p ON p.id = f.page_id AND p.notebook_id = f.notebook_id
    JOIN notebooks n ON n.id = f.notebook_id
    LEFT JOIN notebook_members nm ON nm.notebook_id = n.id AND nm.user_id = ${sql(userId)}
    WHERE ${accessCondition}
      ${notebookCondition}
      ${advancedCondition}
    ORDER BY datetime(f.updated_at) DESC, datetime(p.created_at) DESC, f.page_id ASC
  `);

  const matches = rows.filter((row) => rowMatchesAdvancedFilters(row, scope));
  const results = matches.slice(window.offset, window.offset + window.limit).map((row): SearchResult => {
    return {
      pageId: row.page_id,
      projectId: "workspace",
      notebookId: row.notebook_id,
      title: row.title,
      projectName: "Notebooks",
      notebookName: row.notebook_name,
      ...present(row),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      matchType: attachmentTermsMatch(scope.includeTerms ?? [], row.attachments) ? "attachment" : "content",
      score: 1,
    };
  });
  return { results, total: matches.length };
}

function searchExactSubstring(userId: string, query: string, scope: SearchScope): SearchResult[] {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return [];
  const present = createSearchPresentation(query, tokenize(query), scope);
  const accessCondition = searchAccessCondition(userId, "n", "nm");
  const notebookCondition = scope.notebookId ? `AND f.notebook_id = ${sql(scope.notebookId)}` : "";
  const advancedCondition = advancedSearchSqlCondition(scope);
  const textExpression = searchableSqlExpression(scope.fields);
  const rows = querySql(`
    SELECT
      f.page_id,
      f.notebook_id,
      f.title,
      n.name AS notebook_name,
      f.body,
      f.tags,
      f.attachments,
      p.created_at,
      f.updated_at,
      ${exactPageCodeRank(query, scope)} AS exact_page_code
    FROM search_pages_fts f
    JOIN pages p ON p.id = f.page_id AND p.notebook_id = f.notebook_id
    JOIN notebooks n ON n.id = f.notebook_id
    LEFT JOIN notebook_members nm ON nm.notebook_id = n.id AND nm.user_id = ${sql(userId)}
    WHERE ${accessCondition}
      ${notebookCondition}
      ${advancedCondition}
      AND ${textExpression} LIKE ${sql(termCandidateLikePattern(query))} ESCAPE '\\'
    ORDER BY exact_page_code DESC, datetime(f.updated_at) DESC, datetime(p.created_at) DESC, f.page_id ASC
  `);

  return rows
    .filter((row) => rowMatchesAdvancedFilters(row, scope))
    .filter((row) => fieldMatchesSearchQuery(row, scope.fields, query))
    .map((row): SearchResult => {
      const titleMatch = scopedFieldMatches(row, scope.fields, "title", query);
      const attachmentMatch = scopedFieldMatches(row, scope.fields, "attachments", query);
      return {
        pageId: row.page_id,
        projectId: "workspace",
        notebookId: row.notebook_id,
        title: row.title,
        projectName: "Notebooks",
        notebookName: row.notebook_name,
        ...present(row),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        matchType: titleMatch ? "title" : attachmentMatch ? "attachment" : "content",
        score: Number(row.exact_page_code) === 1 ? 9 : titleMatch ? 8 : attachmentMatch ? 6 : 5,
      };
    })
    .sort(compareSearchResults);
}

function expandSearchToken(token: string): TokenExpansion {
  if (token.length < 3) return { token, terms: [token] };
  const firstCharacter = token[0].replace(/[\[\]{}()*?+.,\\^$|#\s-]/g, "");
  if (!firstCharacter) return { token, terms: [token] };
  const minimumLength = Math.max(2, token.length - 1);
  const maximumLength = token.length + 2;
  const maximumDistance = token.length <= 4 ? 2 : token.length <= 8 ? 2 : 3;

  try {
    const candidates = querySql(`
      SELECT term, doc
      FROM search_pages_vocab
      WHERE length(term) BETWEEN ${minimumLength} AND ${maximumLength}
        AND term GLOB ${sql(`${firstCharacter}*`)}
      ORDER BY doc DESC
      LIMIT ${approximateCandidateLimit}
    `);
    const alternatives = candidates
      .map((candidate) => ({
        term: String(candidate.term),
        distance: levenshteinDistance(token, String(candidate.term)),
        documentCount: Number(candidate.doc ?? 0),
      }))
      .filter((candidate) => candidate.term !== token && candidate.distance > 0 && candidate.distance <= maximumDistance)
      .sort((a, b) => a.distance - b.distance || b.documentCount - a.documentCount)
      .slice(0, approximateAlternativesPerToken)
      .map((candidate) => candidate.term);
    return { token, terms: uniqueIds([token, ...alternatives]) };
  } catch (error) {
    console.error("Search vocabulary lookup failed", error);
    return { token, terms: [token] };
  }
}

function mergeSearchResults(primary: SearchResult[], fuzzy: SearchResult[]) {
  const merged = new Map<string, SearchResult>();
  for (const result of primary) merged.set(result.pageId, result);
  for (const result of fuzzy) {
    const existing = merged.get(result.pageId);
    if (!existing) merged.set(result.pageId, result);
  }
  return [...merged.values()];
}

function getAllSearchablePages(): SearchablePage[] {
  return getSearchablePages();
}

function getSearchablePages(whereClause = ""): SearchablePage[] {
  const tagAggregate = isPostgresDatabase() ? "string_agg(DISTINCT t.label, ',')" : "group_concat(DISTINCT t.label)";
  const attachmentAggregate = isPostgresDatabase() ? "string_agg(DISTINCT a.original_name, ',')" : "group_concat(DISTINCT a.original_name)";
  return mapSearchRows(querySql(`
    SELECT
      p.id AS page_id,
      p.notebook_id,
      COALESCE(pc.code || ' ', '') || ${pageSubjectSql} AS title,
      p.body,
      p.updated_at,
      n.name AS notebook_name,
      COALESCE(${tagAggregate}, '') AS tags,
      COALESCE(${attachmentAggregate}, '') AS attachments
    FROM pages p
    LEFT JOIN ${pageCodeEntries} pc ON pc.page_id = p.id
    JOIN notebooks n ON n.id = p.notebook_id
    LEFT JOIN page_tags pt ON pt.page_id = p.id
    LEFT JOIN tags t ON t.id = pt.tag_id
    LEFT JOIN attachments a ON a.page_id = p.id
    ${whereClause}
    GROUP BY p.id, p.notebook_id, p.title, pc.code, p.body, p.updated_at, n.name
  `));
}

function mapSearchRows(rows: Record<string, string>[]): SearchablePage[] {
  return rows.map((row) => ({
    pageId: row.page_id,
    notebookId: row.notebook_id,
    title: row.title,
    body: bodyToEditorText(row.body),
    tags: row.tags,
    attachments: row.attachments,
    notebookName: row.notebook_name,
    updatedAt: row.updated_at,
  }));
}

function searchAccessCondition(userId: string, _notebookAlias: string, memberAlias: string) {
  const user = queryOne(`SELECT role FROM users WHERE id = ${sql(userId)} LIMIT 1`);
  if (user?.role === "admin") return "1=1";
  return `${memberAlias}.user_id IS NOT NULL`;
}

function normalizeSearchScope(scope: SearchScope): SearchScope {
  return {
    notebookId: scope.notebookId?.trim() || undefined,
    includeTerms: normalizeTermFilters(scope.includeTerms ?? []),
    excludeTerms: normalizeTermFilters(scope.excludeTerms ?? []),
    tags: uniqueIds((scope.tags ?? []).map((tag) => tag.trim()).filter(Boolean)),
    fields: normalizeSearchFields(scope.fields ?? defaultSearchFields),
  };
}

function normalizeSearchFields(fields: string[]) {
  const normalized = uniqueIds(fields).filter((field): field is SearchField => searchFields.includes(field as SearchField));
  return normalized.length ? normalized : defaultSearchFields;
}

function normalizeTermFilters(values: string[]) {
  return uniqueIds(values.map((value) => value.trim().replace(/\s+/g, " ")).filter(Boolean)).slice(0, 12);
}

function hasAdvancedSearchFilters(scope: SearchScope) {
  return Boolean(scope.includeTerms?.length || scope.excludeTerms?.length || scope.tags?.length);
}

function advancedSearchSqlCondition(scope: SearchScope, options: { includeTextCandidates?: boolean } = {}) {
  const textExpression = searchableSqlExpression(scope.fields);
  const conditions: string[] = [];
  if (options.includeTextCandidates) {
    for (const term of scope.includeTerms ?? []) {
      conditions.push(`${textExpression} LIKE ${sql(termCandidateLikePattern(term))} ESCAPE '\\'`);
    }
  }
  for (const tag of scope.tags ?? []) {
    conditions.push(`EXISTS (
      SELECT 1
      FROM page_tags search_filter_tag
      JOIN tags search_filter_tag_value ON search_filter_tag_value.id = search_filter_tag.tag_id
      WHERE search_filter_tag.page_id = f.page_id
        AND lower(search_filter_tag_value.label) = ${sql(tag.toLowerCase())}
    )`);
  }
  return conditions.length ? `AND ${conditions.join("\n      AND ")}` : "";
}

function termCandidateLikePattern(term: string) {
  const lowerTerm = term.toLowerCase();
  const escaped = lowerTerm
    .replace(/\\/g, "\\\\")
    .replace(/%/g, "\\%")
    .replace(/_/g, "\\_")
    .replace(/\*/g, "%");
  return `%${escaped}%`;
}

function postgresTokenLikePattern(term: string) {
  const escaped = term
    .toLowerCase()
    .replace(/\\/g, "\\\\")
    .replace(/%/g, "\\%")
    .replace(/_/g, "\\_");
  return `%${escaped}%`;
}

function rowMatchesAdvancedFilters(row: Record<string, string>, scope: SearchScope) {
  const searchableText = searchableTextForScope(row, scope.fields);
  return (scope.includeTerms ?? []).every((term) => termMatchesSearchText(searchableText, term))
    && (scope.excludeTerms ?? []).every((term) => !termMatchesSearchText(searchableText, term));
}

function attachmentTermsMatch(terms: string[], attachments: string) {
  return terms.some((term) => termMatchesSearchText(attachments, term));
}

function termMatchesSearchText(text: string, rawTerm: string) {
  const phrase = normalizeTermPhrase(rawTerm);
  if (!phrase) return true;
  if (phrase.includes(" ")) {
    if (phrase.includes("*")) {
      const source = phrase.split("*").map(escapeRegExp).join(".*");
      return new RegExp(source, "i").test(normalizeSearchText(text));
    }
    return normalizeSearchText(text).includes(phrase);
  }
  const term = normalizeTermPattern(rawTerm);
  if (!term) return true;
  const words = tokenize(text);
  if (term.includes("*")) {
    const source = `^${term.split("*").map(escapeRegExp).join(".*")}$`;
    const matcher = new RegExp(source, "i");
    return words.some((word) => matcher.test(word));
  }
  return words.some((word) => word.startsWith(term) || word.includes(term));
}

function fieldMatchesSearchQuery(row: Record<string, string>, fields: string[] | undefined, query: string) {
  return normalizeSearchText(searchableTextForScope(row, fields)).includes(normalizeSearchText(query));
}

function scopedFieldMatches(row: Record<string, string>, fields: string[] | undefined, field: SearchField, query: string) {
  const scopedFields = normalizeSearchFields(fields ?? defaultSearchFields);
  return scopedFields.includes(field) && normalizeSearchText(String(row[field] ?? "")).includes(normalizeSearchText(query));
}

function normalizeTermPattern(term: string) {
  return term
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9_*]/g, "");
}

function normalizeTermPhrase(term: string) {
  return term
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9_*\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeSearchText(text: string) {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9_*\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildFtsQuery(tokens: string[], mode: "strict" | "relaxed") {
  if (!tokens.length) return "";
  const operator = mode === "strict" ? " AND " : " OR ";
  return tokens.map((token) => `${escapeFtsToken(token)}*`).join(operator);
}

function buildExpandedFtsQuery(expansions: TokenExpansion[]) {
  return expansions
    .map((expansion) => {
      const terms = uniqueIds(expansion.terms).map((term) => `${escapeFtsToken(term)}*`);
      if (!terms.length) return "";
      return terms.length === 1 ? terms[0] : `(${terms.join(" OR ")})`;
    })
    .filter(Boolean)
    .join(" AND ");
}

function buildScopedFtsQuery(match: string, fields: string[] | undefined) {
  if (!match) return "";
  const scopedFields = normalizeSearchFields(fields ?? defaultSearchFields);
  if (scopedFields.length === searchFields.length) return match;
  return `{${scopedFields.join(" ")}} : (${match})`;
}

function searchableTextForScope(row: Record<string, string>, fields: string[] | undefined) {
  const scopedFields = normalizeSearchFields(fields ?? defaultSearchFields);
  return scopedFields.map((field) => String(row[field] ?? "")).join(" ");
}

function searchableSqlExpression(fields: string[] | undefined) {
  const scopedFields = normalizeSearchFields(fields ?? defaultSearchFields);
  return `lower(${scopedFields.map((field) => `coalesce(f.${field}, '')`).join(" || ' ' || ")})`;
}

function escapeFtsToken(token: string) {
  return token.replace(/"/g, '""');
}

function tokenize(value: string) {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .match(/[a-z0-9_]+/g) ?? [];
}

function countMatchedTokens(queryTokens: string[], field: string) {
  const words = tokenize(field);
  if (!words.length) return 0;
  return queryTokens.filter((token) => words.some((word) => word.startsWith(token) || word.includes(token))).length;
}

function relaxedMinimumMatchCount(tokenCount: number) {
  if (tokenCount <= 1) return 1;
  if (tokenCount <= 3) return 2;
  return Math.ceil(tokenCount * 0.6);
}

function scoreFtsResult(input: { query: string; tokens: string[]; title: string; searchableText: string; bm25Score: number }) {
  const titleMatchedTokens = countMatchedTokens(input.tokens, input.title);
  const matchedTokens = countMatchedTokens(input.tokens, input.searchableText);
  const titleCoverage = titleMatchedTokens / input.tokens.length;
  const coverage = matchedTokens / input.tokens.length;
  const exactPhraseBoost = input.searchableText.toLowerCase().includes(input.query.toLowerCase()) ? 1.8 : 1;
  const bm25Score = Number.isFinite(input.bm25Score) ? input.bm25Score : 0;
  const bm25Component = 1 / (1 + Math.max(0, bm25Score + 20));
  return coverage * 2.4 + titleCoverage * 2.2 + exactPhraseBoost + bm25Component;
}

function levenshteinDistance(a: string, b: string) {
  const dp = Array.from({ length: a.length + 1 }, () => Array<number>(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i += 1) dp[i][0] = i;
  for (let j = 0; j <= b.length; j += 1) dp[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[a.length][b.length];
}
