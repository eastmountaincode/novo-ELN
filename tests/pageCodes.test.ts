import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { formatPageCode, inspectLegacyCodes, numberedPartOfPageCode, parseNumberedPageCode, parsePageCodeEdit } from "../src/lib/pageCodeFormat";
import { legacyTitleParts, pageCodeConflict, titleWithLegacyPrefix } from "../src/lib/pageCodeConflicts";

let dir: string;
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "novo-code-test-"));
  vi.stubEnv("ELN_DATABASE_CLIENT", "sqlite");
  vi.stubEnv("ELN_DATA_DIR", dir);
  vi.stubEnv("ELN_UPLOAD_DIR", path.join(dir, "uploads"));
  vi.stubEnv("ELN_DATABASE_PATH", path.join(dir, "test.sqlite"));
  const { ensureDatabase } = await import("../src/lib/store");
  const { execSql } = await import("../src/lib/sqlite");
  ensureDatabase();
  execSql(`INSERT INTO users(id,email,first_name,password_hash) VALUES
    ('owner','owner@example.test','Owner','unused'),('editor','editor@example.test','Editor','unused'),('viewer','viewer@example.test','Viewer','unused');
    INSERT INTO notebooks(id,name,owner_id) VALUES ('book','First','owner'),('other','Other','owner');
    INSERT INTO notebook_members(notebook_id,user_id,role) VALUES
    ('book','owner','owner'),('book','editor','editor'),('book','viewer','viewer'),('other','owner','owner');
    INSERT INTO pages(id,notebook_id,title,owner_id) VALUES
    ('base','book','Run-23 Baseline','owner'),('b','book','Run-23B Repeat','owner'),
    ('compound','book','Run-22D2 Second set','owner'),('duplicate1','book','Run-20 One','owner'),('duplicate2','book','Run-20 Two','owner');`);
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); fs.rmSync(dir, { recursive: true, force: true }); });

const format = { prefix: "Run-", suffix: "" };

it("flags both historical claimants until their assigned codes differ, even if the old titles stay intact", async () => {
  const store = await import("../src/lib/store");
  store.setPageLocked("owner", "duplicate1", true);
  store.updateNotebookPageCodes("owner", "book", format);
  const book = store.getWorkspace("viewer").notebooks.find(n => n.id === "book")!;
  const first = pageCodeConflict(book, "duplicate1");
  expect(first?.pages.map(page => page.id).sort()).toEqual(["duplicate1", "duplicate2"]);
  expect(pageCodeConflict(book, "duplicate2")?.pages).toBe(first?.pages);
  expect(pageCodeConflict(book, "base")).toBeUndefined();
  expect(pageCodeConflict(book, "b")).toBeUndefined();
  expect(pageCodeConflict(book, "compound")).toBeUndefined();

  const assigned = { ...book, pages: book.pages.map(page => page.id === "duplicate1" ? { ...page, pageCode: "Run-20" } : page) };
  expect(pageCodeConflict(assigned, "duplicate2")?.pages).toHaveLength(2);
  const resolved = { ...assigned, pages: assigned.pages.map(page => page.id === "duplicate2" ? { ...page, pageCode: "Run-24" } : page) };
  expect(pageCodeConflict(resolved, "duplicate1")).toBeUndefined();
  expect(pageCodeConflict(resolved, "duplicate2")).toBeUndefined();
});

it("accepts the full code, number and part, or just a part within the notebook's format", () => {
  const series = { prefix: "Trial.", suffix: "-raw" };
  for (const input of ["trial.23b-raw", "23B", "b"]) {
    expect(parsePageCodeEdit(input, series, 23)).toEqual({ code: "Trial.23B-raw", number: 23, part: 2, revision: 0 });
  }
  expect(parsePageCodeEdit("22AA", series, 23)).toEqual({ code: "Trial.22AA-raw", number: 22, part: 27, revision: 0 });
  for (const input of ["Trial.23ab12-raw", "23AB12", "ab12"]) {
    expect(parsePageCodeEdit(input, series, 23)).toEqual({ code: "Trial.23AB12-raw", number: 23, part: 28, revision: 12 });
  }
  const withSuffix = inspectLegacyCodes([{ id: "p", title: "test-23B2A: Measurements" }], { prefix: "test-", suffix: "A" });
  expect(withSuffix.rows[0]).toMatchObject({ code: "test-23B2A", part: 2, revision: 2, subject: "Measurements", issue: "" });
  for (const title of ["Run-4+5", "Run-43-2", "Run-94*", "Run-22D2B"]) {
    expect(inspectLegacyCodes([{ id: "p", title }], format).rows[0]).toMatchObject({ code: title, issue: "Check format" });
  }
  const ambiguous = [{ id: "one", title: "Run-43 First" }, { id: "two", title: "Run-43-2 Second" }];
  expect(inspectLegacyCodes(ambiguous, format).rows.map(row => row.issue)).toEqual(["", "Check format"]);
  for (const input of ["", "0B", "023B", "2147483647", "Other-23B", "23 three", "B02", "B0", "B2C", "B2147483647"]) {
    expect(parsePageCodeEdit(input, series, 23)).toBeNull();
  }
});

it("edits just the numbered part and composes the page code with the exact notebook prefix", () => {
  for (const series of [format, { prefix: "", suffix: "" }, { prefix: "2", suffix: "" }, { prefix: "🧪.(2)-", suffix: "-raw" }]) {
    const existing = series.prefix + "5A" + series.suffix;
    expect(numberedPartOfPageCode(existing, series)).toBe("5A");
    for (const [entry, expected] of [["6", "6"], ["6a1", "6A1"], ["B", "5B"], ["B2", "5B2"], ["23", "23"]]) {
      const position = parseNumberedPageCode(entry, 5)!;
      const full = formatPageCode(series, position);
      expect(full).toBe(series.prefix + expected + series.suffix);
      expect(parsePageCodeEdit(full, series, 5)).toEqual({ ...position, code: full });
    }
  }
  expect(numberedPartOfPageCode("sort-6a1", { prefix: "Sort-", suffix: "" })).toBe("6a1");
  expect(numberedPartOfPageCode("Sor-4", { prefix: "Sort-", suffix: "" })).toBeNull();
  expect(parseNumberedPageCode("Sor-4", 4)).toBeNull();
  expect(parseNumberedPageCode("", 4)).toBeNull();
  expect(parseNumberedPageCode("B2", 0)).toBeNull();
  expect(parseNumberedPageCode("6a1", 0)).toEqual({ number: 6, part: 1, revision: 1 });
});

it("edits a code on the same page, updates search and references, and allocates the next number correctly", async () => {
  const store = await import("../src/lib/store");
  const { queryOne } = await import("../src/lib/sqlite");
  const { updateSearchIndexForPage, searchWorkspace } = await import("../src/lib/search");
  const { suggestPageReferences } = await import("../src/lib/pageReferences");
  store.updateNotebookPageCodes("owner", "book", format);
  const id = store.createPage("editor", "book");
  store.updatePage("editor", id, { title: "Instrument readings", body: "Page content" });
  updateSearchIndexForPage(id);
  const before = store.getPage("viewer", id);
  const count = () => queryOne("SELECT count(*) AS n FROM pages")!.n;
  const startCount = count();
  const edit = (from: string, value: string) => store.updatePageCode("editor", id, from, value);
  expect(edit("Run-24", "b")).toMatchObject({pageCode: "Run-24B", codeNumber: 24});
  expect(edit("Run-24", "b").pageCode).toBe("Run-24B"); // retry after a lost response
  expect(() => edit("Run-24", "25")).toThrow(/changed/);
  expect(store.getPage("viewer", id)).toMatchObject({id, title: before.title, body: before.body, createdAt: before.createdAt});
  expect(count()).toBe(startCount);
  expect(searchWorkspace("viewer", "Run-24B").find(r => r.pageId === id)?.pageCode).toBe("Run-24B");
  expect(suggestPageReferences("viewer", "Run-24B")[0]).toMatchObject({ id, title: "Instrument readings", pageCode: "Run-24B" });
  expect(queryOne("SELECT count(*) AS n FROM audit_events WHERE action='page.code.updated'")?.n).toBe("1");
  const event = queryOne("SELECT actor_user_id,metadata_json FROM audit_events WHERE action='page.code.updated'");
  expect(event?.actor_user_id).toBe("editor");
  expect(JSON.parse(event!.metadata_json)).toEqual({oldCode: "Run-24", newCode: "Run-24B"});
  expect(edit("Run-24B", "Run-24").pageCode).toBe("Run-24");
  expect(edit("Run-24", "30B").pageCode).toBe("Run-30B");
  expect(store.getPage("viewer", store.createPage("editor", "book")).pageCode).toBe("Run-31");
  expect(store.getPage("viewer", store.createPage("editor", "book", id)).pageCode).toBe("Run-30C");
});

it("keeps exact page codes ahead of newer variations in search and references", async () => {
  const store = await import("../src/lib/store");
  const { execSql } = await import("../src/lib/sqlite");
  const { searchWorkspace, rebuildSearchIndex } = await import("../src/lib/search");
  const { suggestPageReferences } = await import("../src/lib/pageReferences");
  store.updateNotebookPageCodes("owner", "book", format);
  const series = store.getWorkspace("owner").notebooks.find(n => n.id === "book")!.codeSeries![0];
  store.applyNotebookPageCodes("owner", "book", series.id);
  execSql("UPDATE pages SET updated_at='2020-01-01 00:00:00' WHERE id IN ('duplicate1','duplicate2')");
  for (let i = 0; i < 9; i++) {
    const id = store.createPage("owner", "book");
    const page = store.getPage("owner", id);
    store.updatePageCode("owner", id, page.pageCode!, `Run-20${String.fromCharCode(65 + i)}`);
  }
  rebuildSearchIndex();
  const duplicates = ["duplicate1", "duplicate2"];
  expect(searchWorkspace("viewer", "run-20", 2).map(p => p.pageId).sort()).toEqual(duplicates);
  expect(suggestPageReferences("viewer", "RUN-20").slice(0, 2).map(p => p.id).sort()).toEqual(duplicates);
  expect(suggestPageReferences("viewer", "One")[0]?.id).toBe("duplicate1");
  expect(searchWorkspace("viewer", "One")[0]?.pageId).toBe("duplicate1");
});

it("keeps codes unique, including retired codes and unconverted titles, and honors page permissions", async () => {
  const store = await import("../src/lib/store");
  const { queryOne } = await import("../src/lib/sqlite");
  store.updateNotebookPageCodes("owner", "book", format);
  const id = store.createPage("editor", "book");
  const otherId = store.createPage("editor", "book");
  const edit = (value: string) => store.updatePageCode("editor", id, "Run-24", value);
  for (const code of ["Run-23B", "20", "25"]) expect(() => edit(code)).toThrow(/already in use/);
  store.deletePage("editor", otherId);
  expect(() => edit("25")).toThrow(/reserved/);
  for (const invalid of ["No match", "dW4f", "Run-03A", "3A01", "3ABCD"]) {
    expect(() => edit(invalid)).toThrow("This page code is invalid.");
  }
  expect(() => store.updatePageCode("viewer", id, "Run-24", "B")).toThrow(/Forbidden/);
  store.setPageLocked("owner", id, true);
  expect(() => edit("B")).toThrow(/locked/);
  expect(store.getPage("viewer", id).pageCode).toBe("Run-24");
  expect(queryOne("SELECT count(*) AS n FROM audit_events WHERE action='page.code.updated'")?.n).toBe("0");
});

it("lets an existing duplicate take the unused A code without releasing any other code", async () => {
  const store = await import("../src/lib/store");
  const { ensurePageCodeSchema } = await import("../src/lib/pageCodes");
  const { execSql, queryOne } = await import("../src/lib/sqlite");
  const [series] = store.updateNotebookPageCodes("owner", "book", format);
  store.applyNotebookPageCodes("owner", "book", series.id);
  const base = store.createPage("owner", "book");
  const retired = store.createPage("owner", "book");
  store.deletePage("owner", retired);
  // Simulate saved records from before the base and A codes had distinct slots.
  execSql(`UPDATE page_codes SET part=1 WHERE part=0;
    UPDATE historical_page_codes SET part=1 WHERE part=0;`);
  ensurePageCodeSchema();
  ensurePageCodeSchema();

  expect(store.updatePageCode("editor", "duplicate1", "Run-20", "20a").pageCode).toBe("Run-20A");
  expect(store.getPage("viewer", "duplicate2").pageCode).toBe("Run-20");
  expect(store.getPage("viewer", "duplicate1").title).toBe("One");
  expect(() => store.updatePageCode("owner", "duplicate2", "Run-20", "run-20a")).toThrow(/already in use/);
  expect(() => store.updatePageCode("owner", base, "Run-24", "25")).toThrow(/reserved/);
  expect(queryOne("SELECT part FROM page_codes WHERE code='Run-25' AND page_id IS NULL")?.part).toBe("0");
  expect(store.getPage("owner", store.createPage("owner", "book", base)).pageCode).toBe("Run-24B");
});

it("previews historical families without changing titles, dates or locks, and flags ambiguous codes", async () => {
  const store = await import("../src/lib/store");
  const { querySql } = await import("../src/lib/sqlite");
  store.setPageLocked("owner", "base", true);
  const snapshot = () => querySql("SELECT id, title, updated_at, locked_at FROM pages ORDER BY id");
  const before = snapshot();
  store.updateNotebookPageCodes("editor", "book", format);
  const book = store.getWorkspace("viewer").notebooks[0];
  expect(book.codeSeries?.[0].lastNumber).toBe(23);
  const { rows } = inspectLegacyCodes(book.pages, format);
  expect(rows.find(r => r.id === "compound")).toMatchObject({ issue: "", number: 22, part: 4, revision: 2, subject: "Second set" });
  expect(rows.find(r => r.id === "duplicate1")?.issue).toBe("Duplicate page code");
  expect(rows.find(r => r.id === "base")?.subject).toBe("Baseline");
  expect(rows.filter(row => !row.issue).map(row => row.id).sort()).toEqual(["b", "base", "compound"]);
  expect(() => store.createPage("editor", "book", "duplicate1")).toThrow(/unambiguous/);
  expect(snapshot()).toEqual(before);
  expect(() => store.createPage("viewer", "book")).toThrow(/Forbidden/);
  expect(() => store.updateNotebookPageCodes("viewer", "book", { prefix: "", suffix: "" })).toThrow(/Forbidden/);
});

it("allocates independent pages and follow-ups, retires deleted codes, and preserves codes when moving or renaming", async () => {
  const store = await import("../src/lib/store");
  store.updateNotebookPageCodes("editor", "book", format);
  const create = (source?: string) => store.getPage("owner", store.createPage("editor", "book", source));
  const base = create();
  expect(base).toMatchObject({ pageCode: "Run-24", title: "Untitled" });
  const c = create("base");
  const d = create("b");
  expect(c).toMatchObject({ pageCode: "Run-23C", followUpToId: "base", title: "Untitled" });
  expect(d.pageCode).toBe("Run-23D");
  store.deletePage("editor", d.id);
  expect(create(c.id).pageCode).toBe("Run-23E");
  store.updatePage("editor", base.id, { title: "First run" });
  const b = create(base.id);
  expect(b.pageCode).toBe("Run-24B");
  store.movePage("owner", base.id, "other");
  expect(store.getPage("owner", base.id)).toMatchObject({ pageCode: "Run-24", title: "First run", notebookId: "other" });
  expect(store.getPage("viewer", b.id).followUpToId).toBeUndefined();
  expect(store.getPage("owner", b.id).followUpToId).toBe(base.id);
  store.deletePage("owner", base.id);
  expect(create().pageCode).toBe("Run-25");
  const copy = store.duplicatePage("editor", c.id);
  expect(store.getPage("editor", copy.pageId).pageCode).toBe("Run-26");
});

it("renames all page codes together, preserves identifiers and locked records, and keeps search current", async () => {
  const store = await import("../src/lib/store");
  const { execSql, queryOne } = await import("../src/lib/sqlite");
  const { updateSearchIndexForPage, searchWorkspace } = await import("../src/lib/search");
  const { suggestPageReferences } = await import("../src/lib/pageReferences");
  store.updateNotebookPageCodes("owner", "book", format);
  store.setPageLocked("owner", "compound", true);
  store.applyNotebookPageCodes("editor", "book", store.getWorkspace("editor").notebooks[0].codeSeries![0].id);
  execSql("INSERT INTO pages(id,notebook_id,title,owner_id) VALUES ('uncoded','book','An old note','owner')");
  const initial = store.createPage("editor", "book");
  for (const id of [initial, "compound", "duplicate1"]) updateSearchIndexForPage(id);
  const original = queryOne("SELECT title,updated_at,locked_at FROM pages WHERE id='compound'");
  store.updateNotebookPageCodes("editor", "book", { prefix: "sort-", suffix: "" });
  expect(store.getPage("owner", initial).pageCode).toBe("sort-24");
  expect(store.getPage("viewer", "compound")).toMatchObject({ pageCode: "sort-22D2", title: "Second set" });
  expect(queryOne("SELECT title,updated_at,locked_at FROM pages WHERE id='compound'")).toEqual(original);
  expect(searchWorkspace("viewer", "sort-22D2").find(hit => hit.pageId === "compound"))
    .toMatchObject({pageCode: "sort-22D2", title: "Second set"});
  updateSearchIndexForPage("compound");
  expect(suggestPageReferences("viewer", "sort-22D2")[0]).toMatchObject({ id: "compound", title: "Second set", pageCode: "sort-22D2" });
  expect(store.getPage("owner", "uncoded").pageCode).toBeUndefined();
  expect(store.getPage("owner", store.createPage("owner","book","compound")).pageCode).toBe("sort-22D3");
  expect(store.getPage("owner", store.createPage("owner","book")).pageCode).toBe("sort-25");
  store.updateNotebookPageCodes("editor", "book", { prefix: "", suffix: "" });
  const book = store.getWorkspace("viewer").notebooks.find(n => n.id==="book")!;
  expect(pageCodeConflict(book, "duplicate1")?.pages).toHaveLength(2);
  expect(store.updatePageCode("editor", "duplicate1","20","20A1").pageCode).toBe("20A1");
  expect(store.getPage("owner", "compound").pageCode).toBe("22D2");
  expect(store.getPage("owner", store.createPage("editor", "book")).pageCode).toBe("26");
});

it("consolidates previously independent series into the saved prefix, including retired slots and duplicate numbers", async () => {
  const store = await import("../src/lib/store");
  const { ensurePageCodeSchema } = await import("../src/lib/pageCodes");
  const { execSql } = await import("../src/lib/sqlite");
  store.updateNotebookPageCodes("owner", "book", format);
  const first = store.createPage("editor", "book");
  store.deletePage("editor", store.createPage("editor", "book"));
  execSql(`UPDATE page_code_series SET is_default=0 WHERE notebook_id='book';
    INSERT INTO page_code_series(id,notebook_id,prefix,suffix,last_number,is_default) VALUES ('new','book','Sort-','',24,1);
    INSERT INTO page_code_families VALUES ('new',24,1);
    INSERT INTO pages(id,notebook_id,title,owner_id) VALUES ('second','book','Repeat','owner');
    INSERT INTO page_codes(page_id,issuing_notebook_id,series_id,number,part,code) VALUES ('second','book','new',24,0,'Sort-24');`);
  ensurePageCodeSchema();
  ensurePageCodeSchema();
  const book = store.getWorkspace("viewer").notebooks.find(n=>n.id==="book")!;
  expect(book.codeSeries).toHaveLength(1);
  expect(pageCodeConflict(book,first)?.pages).toHaveLength(2);
  expect(store.getPage("owner", first).pageCode).toBe("Sort-24");
  expect(() => store.updatePageCode("editor",first,"Sort-24","25")).toThrow(/reserved/);
  expect(store.getPage("owner",store.createPage("editor","book")).pageCode).toBe("Sort-26");
});

it("resumes a paused format and assigns a code to an older editable page", async () => {
  const store = await import("../src/lib/store");
  const { ensurePageCodeSchema } = await import("../src/lib/pageCodes");
  const { execSql } = await import("../src/lib/sqlite");
  const [series] = store.updateNotebookPageCodes("owner", "book", format);
  execSql(`UPDATE page_code_series SET is_default=0 WHERE notebook_id='book';
    INSERT INTO pages(id,notebook_id,title,owner_id) VALUES ('uncoded','book','Old title','owner'),('other-uncoded','book','Other title','owner');`);
  ensurePageCodeSchema();
  expect(store.getPage("viewer", "uncoded")).toMatchObject({ title: "Old title" });
  expect(store.getPage("viewer", "uncoded").pageCode).toBeUndefined();
  expect(() => store.updatePageCode("viewer", "uncoded", "", "24")).toThrow(/Forbidden/);
  store.setPageLocked("owner", "uncoded", true);
  expect(() => store.updatePageCode("editor", "uncoded", "", "24")).toThrow(/locked/);
  store.setPageLocked("owner", "uncoded", false);
  expect(store.updatePageCode("editor", "uncoded", "", "24"))
    .toMatchObject({ pageCode: "Run-24", codeSeriesId: series.id });
  expect(store.updatePageCode("editor", "uncoded", "", "24").pageCode).toBe("Run-24");
  expect(store.getPage("viewer", "uncoded").title).toBe("Old title");
  expect(() => store.updatePageCode("editor", "other-uncoded", "", "24")).toThrow(/already in use/);
  expect(store.getPage("viewer", store.createPage("editor", "book")).pageCode).toBe("Run-25");
  const { notebookId, pageId } = store.createNotebook("owner", "New notebook");
  expect(store.getPage("owner", pageId).pageCode).toBe("1");
  expect(store.getPage("owner", store.createPage("owner", notebookId)).pageCode).toBe("2");
});

it("adopts editable titles in place, retains duplicate labels and original titles, and leaves protected pages intact", async () => {
  const store = await import("../src/lib/store");
  const { execSql, queryOne, querySql } = await import("../src/lib/sqlite");
  const { updateSearchIndexForPage, searchWorkspace } = await import("../src/lib/search");
  const { suggestPageReferences } = await import("../src/lib/pageReferences");
  store.setPageLocked("owner", "base", true);
  execSql(`UPDATE pages SET body='Original notes', updated_at='2020-02-03 12:00:00' WHERE id='b';
    INSERT INTO pages(id,notebook_id,title,owner_id) VALUES
      ('code-only','book','Run-24','owner'),('plain','book','Unrelated title','owner'),
      ('first','book','Run-25 First','owner'),('also-first','book','Run-25A Another','owner');`);
  store.updateNotebookPageCodes("owner", "book", format);
  const seriesId = store.getWorkspace("editor").notebooks[0].codeSeries![0].id;
  updateSearchIndexForPage("b");
  expect(() => store.applyNotebookPageCodes("viewer", "book", seriesId)).toThrow(/Forbidden/);
  expect(() => store.applyNotebookPageCodes("owner", "other", seriesId)).toThrow();
  expect(store.applyNotebookPageCodes("editor", "book", seriesId)).toBe(7);
  expect(store.applyNotebookPageCodes("editor", "book", seriesId)).toBe(0);
  expect(store.getPage("viewer", "b")).toMatchObject({ pageCode: "Run-23B", title: "Repeat", body: "Original notes", updatedAt: "2020-02-03 12:00:00" });
  expect(store.getPage("viewer", "code-only")).toMatchObject({ pageCode: "Run-24", title: "" });
  expect(store.getWorkspace("viewer").notebooks[0].pages.find(p => p.id === "b")).toMatchObject({ pageCode: "Run-23B", title: "Repeat" });
  expect(querySql("SELECT page_id FROM page_codes ORDER BY page_id").map(p => p.page_id)).toEqual(["also-first", "b", "code-only", "compound", "first"]);
  expect(querySql("SELECT page_id, code FROM historical_page_codes ORDER BY page_id")).toEqual([
    { page_id: "duplicate1", code: "Run-20" }, { page_id: "duplicate2", code: "Run-20" },
  ]);
  expect(store.getPage("viewer", "base").title).toBe("Run-23 Baseline");
  const event = queryOne("SELECT actor_user_id,metadata_json FROM audit_events WHERE page_id='b' AND action='page.code.assigned'");
  expect(event?.actor_user_id).toBe("editor");
  expect(JSON.parse(event!.metadata_json)).toMatchObject({oldTitle: "Run-23B Repeat",newTitle: "Repeat",pageCode: "Run-23B"});
  expect(searchWorkspace("viewer", "Run-23B").find(r => r.pageId === "b")).toMatchObject({pageCode: "Run-23B",title: "Repeat"});
  expect(suggestPageReferences("viewer","Repeat")[0].id).toBe("b");
  expect(store.getPage("owner",store.createPage("owner","book","b")).pageCode).toBe("Run-23C");
  expect(store.getPage("owner",store.createPage("owner","book")).pageCode).toBe("Run-26");
});

it("keeps duplicate codes separate from editable subjects, searchable, and flagged until they differ", async () => {
  const store = await import("../src/lib/store");
  const { queryOne } = await import("../src/lib/sqlite");
  const { searchWorkspace, updateSearchIndexForPage } = await import("../src/lib/search");
  const { suggestPageReferences } = await import("../src/lib/pageReferences");
  store.updateNotebookPageCodes("owner", "book", format);
  const book = () => store.getWorkspace("viewer").notebooks.find(n => n.id === "book")!;
  const seriesId = book().codeSeries![0].id;
  for (const page of ["duplicate1", "duplicate2"]) updateSearchIndexForPage(page);
  const original = store.getPage("viewer", "duplicate1");
  store.applyNotebookPageCodes("editor", "book", seriesId);
  expect(store.getPage("viewer", "duplicate1")).toMatchObject({ title: "One", pageCode: "Run-20", updatedAt: original.updatedAt, createdAt: original.createdAt });
  expect(store.getPage("viewer", "duplicate2")).toMatchObject({ title: "Two", pageCode: "Run-20" });
  expect(pageCodeConflict(book(), "duplicate1")?.pages.map(p => p.id).sort()).toEqual(["duplicate1", "duplicate2"]);
  const hits = searchWorkspace("viewer", "Run-20").filter(hit => hit.pageCode === "Run-20");
  expect(hits.map(hit => hit.title).sort()).toEqual(["One", "Two"]);
  for (const hit of hits) {
    expect(hit.highlights?.code?.length).toBeGreaterThan(0);
    expect(hit.highlights?.title).toEqual([]);
  }
  expect(suggestPageReferences("viewer", "Run-20").map(p => p.title).sort()).toEqual(["One", "Two"]);
  expect(store.updatePage("editor", "duplicate2", {title: "Renamed"})).toBe(true);
  expect(store.getPage("viewer", "duplicate2")).toMatchObject({ title: "Renamed", pageCode: "Run-20" });
  expect(() => store.updatePageCode("editor", "duplicate2", "Run-20", "23B")).toThrow(/already in use/);
  expect(store.updatePageCode("editor", "duplicate2", "Run-20", "B").pageCode).toBe("Run-20B");
  expect(store.updatePageCode("editor", "duplicate2", "Run-20", "B").pageCode).toBe("Run-20B");
  expect(pageCodeConflict(book(), "duplicate1")).toBeUndefined();
  expect(pageCodeConflict(book(), "duplicate2")).toBeUndefined();
  expect(store.getPage("viewer", "duplicate1")).toMatchObject({title: "One", pageCode: "Run-20"});
  expect(queryOne("SELECT title FROM search_pages_fts WHERE page_id='duplicate2'")?.title).toBe("Run-20B Renamed");
  expect(store.applyNotebookPageCodes("editor", "book", seriesId)).toBe(0);
});

it("displays the split on a locked historical title and keeps the original separator through subject edits", async () => {
  const store = await import("../src/lib/store");
  store.updatePage("editor", "duplicate1", {title: "  Run-20:  One"});
  store.setPageLocked("owner", "duplicate1", true);
  store.updateNotebookPageCodes("owner", "book", format);
  const book = () => store.getWorkspace("viewer").notebooks.find(n => n.id === "book")!;
  store.applyNotebookPageCodes("owner", "book", book().codeSeries![0].id);
  const record = store.getPage("viewer", "duplicate1");
  expect(record.title).toBe("  Run-20:  One");
  const parts = legacyTitleParts(book(), record.id, record.title);
  expect(parts).toMatchObject({code: "Run-20", subject: "One"});
  expect(titleWithLegacyPrefix(parts, "Two")).toBe("  Run-20:  Two");
  expect(pageCodeConflict(book(), record.id)?.pages).toHaveLength(2);
  expect(titleWithLegacyPrefix({code: "Run-20", prefix: "Run-20"}, "Subject")).toBe("Run-20 Subject");
});

it("preserves numbered revisions, flags only true duplicates, and advances each letter independently", async () => {
  const store = await import("../src/lib/store");
  const { execSql } = await import("../src/lib/sqlite");
  const { searchWorkspace, updateSearchIndexForPage } = await import("../src/lib/search");
  execSql(`INSERT INTO pages(id, notebook_id, title, owner_id) VALUES
    ('parent','book','Run-22D Parent','owner'), ('first-revision','book','Run-22D1 Original','owner'),
    ('other-second','book','Run-22D2 Also second','owner'), ('third','book','Run-22D3 Third','owner')`);
  store.setPageLocked("owner", "third", true);
  updateSearchIndexForPage("compound");
  store.updateNotebookPageCodes("owner", "book", format);
  const book = () => store.getWorkspace("viewer").notebooks.find(n => n.id === "book")!;
  expect(legacyTitleParts(book(), "third", "Run-22D3 Third")).toMatchObject({code: "Run-22D3", subject: "Third"});
  const follow = (id: string) => store.getPage("owner", store.createPage("editor", "book", id));
  expect(follow("third").pageCode).toBe("Run-22D4");
  store.applyNotebookPageCodes("editor", "book", book().codeSeries![0].id);
  expect(store.getPage("owner", "third").title).toBe("Run-22D3 Third");
  expect(pageCodeConflict(book(), "compound")?.pages.map(p => p.id).sort()).toEqual(["compound", "other-second"]);
  expect(pageCodeConflict(book(), "parent")).toBeUndefined();
  expect(pageCodeConflict(book(), "first-revision")).toBeUndefined();
  expect(store.getPage("owner", "compound")).toMatchObject({pageCode: "Run-22D2", title: "Second set"});
  const fifth = follow("compound");
  expect(fifth).toMatchObject({pageCode: "Run-22D5", followUpToId: "compound"});
  store.deletePage("editor", fifth.id);
  expect(follow("compound").pageCode).toBe("Run-22D6");
  expect(follow("parent").pageCode).toBe("Run-22E");
  expect(() => store.updatePageCode("editor", "compound", "Run-22D2", "D3")).toThrow(/already in use/);
  expect(store.updatePageCode("editor", "compound", "Run-22D2", "G2").pageCode).toBe("Run-22G2");
  expect(pageCodeConflict(book(), "other-second")).toBeUndefined();
  expect(searchWorkspace("viewer", "Run-22G2").find(hit => hit.pageId === "compound")?.pageCode).toBe("Run-22G2");
  expect(follow("compound").pageCode).toBe("Run-22G3");
});

it("leaves an ambiguous dash-number title intact without claiming the shorter page code", async () => {
  const store = await import("../src/lib/store");
  const { execSql } = await import("../src/lib/sqlite");
  execSql("INSERT INTO pages(id,notebook_id,title,owner_id) VALUES ('dashed','book','Run-43-2 Sample','owner')");
  store.updateNotebookPageCodes("owner", "book", format);
  const page = store.createPage("editor", "book");
  expect(store.updatePageCode("editor", page, "Run-44", "43").pageCode).toBe("Run-43");
  const book = store.getWorkspace("viewer").notebooks.find(n => n.id === "book")!;
  expect(pageCodeConflict(book, page)).toBeUndefined();
  store.applyNotebookPageCodes("editor", "book", book.codeSeries![0].id);
  expect(store.getPage("viewer", "dashed")).toMatchObject({ title: "Run-43-2 Sample" });
  expect(store.getPage("viewer", "dashed").pageCode).toBeUndefined();
});

it("preserves Unicode subjects and indexes the split once, including when a retired code is typed in another legacy title", async () => {
  const store = await import("../src/lib/store");
  const { execSql, queryOne } = await import("../src/lib/sqlite");
  const { updateSearchIndexForPage } = await import("../src/lib/search");
  execSql(`INSERT INTO pages(id,notebook_id,title,owner_id) VALUES ('unicode','book','  🧪-7B:  Δ measurement','owner')`);
  store.updateNotebookPageCodes("editor","book",{prefix:"🧪-",suffix:""});
  const seriesId = store.getWorkspace("editor").notebooks[0].codeSeries![0].id;
  updateSearchIndexForPage("unicode");
  expect(store.applyNotebookPageCodes("editor","book",seriesId)).toBe(1);
  expect(store.getPage("viewer","unicode")).toMatchObject({pageCode:"🧪-7B",title:"Δ measurement"});
  expect(queryOne("SELECT title FROM search_pages_fts WHERE page_id='unicode'")?.title).toBe("🧪-7B Δ measurement");
  store.deletePage("editor","unicode");
  execSql(`INSERT INTO pages(id,notebook_id,title,owner_id) VALUES ('retired','book','🧪-7B Another','owner')`);
  expect(store.applyNotebookPageCodes("editor","book",seriesId)).toBe(0);
  expect(store.getPage("viewer","retired").title).toBe("🧪-7B Another");
});

it("keeps legacy page codes searchable and editable outside the experiment sequence", async () => {
  const store = await import("../src/lib/store");
  const { execSql } = await import("../src/lib/sqlite");
  const { suggestPageReferences } = await import("../src/lib/pageReferences");
  const { updateSearchIndexForPage, searchWorkspace } = await import("../src/lib/search");
  const { sortNotebookPages } = await import("../src/features/pages/pageSorting");
  store.updateNotebookPageCodes("owner", "book", format);
  const book = () => store.getWorkspace("viewer").notebooks.find(n => n.id === "book")!;
  const series = book().codeSeries![0];
  for (const [index, id] of ["old1", "old2"].entries()) {
    execSql(`INSERT INTO pages(id, notebook_id, title, owner_id) VALUES ('${id}','book','Archive','owner');
      INSERT INTO legacy_page_codes(page_id, issuing_notebook_id, series_id, legacy_number) VALUES ('${id}','book','${series.id}',${index+1});`);
    updateSearchIndexForPage(id);
  }
  expect(store.getPage("viewer", "old1")).toMatchObject({ pageCode: "Run-L1", codeNumber: 0 });
  expect(suggestPageReferences("viewer", "Run-L1")[0].id).toBe("old1");
  expect(searchWorkspace("viewer", "Run-L1").some(row => row.pageId === "old1")).toBe(true);
  const next = store.createPage("editor", "book", "old1");
  expect(store.getPage("viewer", next)).toMatchObject({ pageCode: "Run-24", followUpToId: "old1" });
  expect(sortNotebookPages(book().pages, "pageCode", book()).map(p => p.id).indexOf(next))
    .toBeLessThan(sortNotebookPages(book().pages, "pageCode", book()).map(p => p.id).indexOf("old1"));
  expect(() => store.updatePageCode("editor", "old1", "Run-L1", "L2")).toThrow(/already in use/);
  expect(store.updatePageCode("editor", "old1", "Run-L1", "L9").pageCode).toBe("Run-L9");
  store.updateNotebookPageCodes("owner", "book", { prefix: "New-", suffix: "" });
  expect(store.getPage("viewer", "old1").pageCode).toBe("New-L9");
  expect(suggestPageReferences("viewer", "New-L9")[0].id).toBe("old1");
  expect(store.updatePageCode("editor", "old1", "New-L9", "6A1").pageCode).toBe("New-6A1");
  expect(store.updatePageCode("editor", "old1", "New-L9", "6A1").pageCode).toBe("New-6A1");
  expect(store.getPage("viewer", store.createPage("editor", "book")).pageCode).toBe("New-25");
});
