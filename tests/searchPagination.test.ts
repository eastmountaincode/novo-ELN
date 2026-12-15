import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

describe("search pagination", () => {
  let userId: string;
  let notebookId: string;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "novo-search-"));

  beforeAll(async () => {
    vi.resetModules();
    vi.stubEnv("ELN_DATA_DIR", path.join(root, "data"));
    vi.stubEnv("ELN_UPLOAD_DIR", path.join(root, "uploads"));
    vi.stubEnv("ELN_DATABASE_PATH", path.join(root, "data", "test.sqlite3"));
    vi.stubEnv("ELN_SESSION_SECRET", "test-session-secret-for-search-tests");
    const { createUser, createNotebook, getWorkspace } = await import("../src/lib/store");
    const { execSql, sql } = await import("../src/lib/sqlite");
    const { rebuildSearchIndex } = await import("../src/lib/search");
    const account = { firstName: "Test", password: "Secret-password-2026!" };
    userId = createUser({ ...account, email: "reader@example.local" }).id;
    const otherId = createUser({ ...account, email: "other@example.local" }).id;
    notebookId = getWorkspace(userId).notebooks[0].id;
    const second = createNotebook(userId).notebookId;
    const hidden = getWorkspace(otherId).notebooks[0].id;

    // Each pair shares both timestamps. Only the final page is outside this user's notebooks.
    const values = Array.from({ length: 326 }, (_, index) => {
      const book = index < 47 ? notebookId : index < 325 ? second : hidden;
      const created = new Date(Date.UTC(2026, 0, 1 + Math.floor(index / 2))).toISOString();
      const id = "hit-" + String(index).padStart(3, "0");
      return "(" + [id, book, "Batchtest", index % 2 ? "odd" : "even", book === hidden ? otherId : userId, created, "2026-11-03 12:00:00"].map(sql).join(",") + ")";
    });
    execSql("INSERT INTO pages(id, notebook_id, title, body, owner_id, created_at, updated_at) VALUES " + values.join(","));
    rebuildSearchIndex();
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("returns each notebook hit once in creation order with stable ties", async () => {
    const { searchWorkspacePage } = await import("../src/lib/search");
    const pages = [0, 20, 40, 60].map(offset => searchWorkspacePage(userId, "batchtest", { notebookId, offset, limit: 20 }));
    expect(pages.map(p => p.total)).toEqual([47, 47, 47, 47]);
    expect(pages.map(p => p.results.length)).toEqual([20, 20, 7, 0]);
    const all = pages.flatMap(p => p.results);
    expect(new Set(all.map(p => p.pageId)).size).toBe(47);
    expect(all[0].createdAt).toBe("2026-01-24T00:00:00.000Z");
    expect(all.slice(19, 21).map(p => p.pageId)).toEqual(["hit-026", "hit-027"]);
  });

  it("includes hits past 300 and omits inaccessible notebooks from the global total", async () => {
    const { searchWorkspacePage } = await import("../src/lib/search");
    const page = searchWorkspacePage(userId, "batchtest", { offset: 320, limit: 20 });
    expect(page.total).toBe(325);
    expect(page.results.map(p => p.pageId)).toEqual(["hit-005", "hit-002", "hit-003", "hit-000", "hit-001"]);
  });

  it("applies advanced filters before counting and paging", async () => {
    const { searchWorkspacePage } = await import("../src/lib/search");
    for (const query of ["batchtest", ""]) {
      const page = searchWorkspacePage(userId, query, { notebookId, offset: 20, limit: 20, includeTerms: ["batch*"], excludeTerms: ["odd"] });
      expect(page.total).toBe(24);
      expect(page.results.map(p => p.pageId)).toEqual(["hit-006", "hit-004", "hit-002", "hit-000"]);
    }
  });
});
