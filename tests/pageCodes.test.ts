import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { eligibleFollowUps, inspectLegacyCodes } from "../src/lib/pageCodeFormat";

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
  expect(rows.find(r => r.id === "compound")?.issue).toBe("Check suffix");
  expect(rows.find(r => r.id === "duplicate1")?.issue).toBe("Duplicate code");
  expect(rows.find(r => r.id === "base")?.subject).toBe("Baseline");
  expect(eligibleFollowUps(book.pages, book.codeSeries!)).toEqual(new Set(["base", "b"]));
  expect(() => store.createPage("editor", "book", "duplicate1")).toThrow(/unambiguous/);
  expect(snapshot()).toEqual(before);
  expect(() => store.createPage("viewer", "book")).toThrow(/Forbidden/);
  expect(() => store.updateNotebookPageCodes("viewer", "book", null)).toThrow(/Forbidden/);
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

it("keeps series independent, handles fixed suffixes and letters beyond Z, and supports searching and referencing by code or subject", async () => {
  const store = await import("../src/lib/store");
  const { execSql } = await import("../src/lib/sqlite");
  const { updateSearchIndexForPage, searchWorkspace } = await import("../src/lib/search");
  const { suggestPageReferences } = await import("../src/lib/pageReferences");
  execSql("INSERT INTO pages(id,notebook_id,title,owner_id) VALUES ('last','book','Trial.9Z-raw Legacy','owner');");
  store.updateNotebookPageCodes("owner", "book", format);
  const seriesId = store.getWorkspace("editor").notebooks[0].codeSeries![0].id;
  store.updateNotebookPageCodes("owner", "book", {prefix: "Trial.", suffix: "-raw"});
  const id = store.createPage("editor", "book", "last");
  store.updatePage("editor", id, { title: "Control measurements" });
  const code = "Trial.9AA-raw";
  expect(store.getPage("owner", id).pageCode).toBe(code);
  expect(store.getPage("owner", store.createPage("editor", "book", undefined, seriesId)).pageCode).toBe("Run-24");
  updateSearchIndexForPage(id);
  for (const term of [code, "Control"]) {
    const hit = searchWorkspace("viewer", term).find(r => r.pageId === id);
    expect(hit).toMatchObject({ pageCode: code, title: "Control measurements" });
    expect(term === code ? hit?.highlights?.code : hit?.highlights?.title).toHaveLength(1);
    expect(suggestPageReferences("viewer", term)[0]).toMatchObject({ id, title: code + " Control measurements" });
  }
  store.updateNotebookPageCodes("owner", "book", null);
  expect(store.getPage("owner", store.createPage("editor", "book")).pageCode).toBeUndefined();
  expect(store.getPage("owner", id).pageCode).toBe(code);
});
