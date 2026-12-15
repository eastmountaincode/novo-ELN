import { beforeEach, describe, expect, it, vi } from "vitest";

const databaseMocks = vi.hoisted(() => ({
  queryOne: vi.fn(),
  querySql: vi.fn(),
}));

vi.mock("../src/lib/sqlite", () => ({
  execSql: vi.fn(),
  isPostgresDatabase: () => true,
  queryOne: databaseMocks.queryOne,
  querySql: databaseMocks.querySql,
  sql: (value: unknown) => `'${String(value).replace(/'/g, "''")}'`,
}));

describe("Postgres search candidates", () => {
  beforeEach(() => {
    databaseMocks.queryOne.mockReset();
    databaseMocks.querySql.mockReset();
    databaseMocks.queryOne.mockReturnValue({ role: "admin" });
    databaseMocks.querySql.mockReturnValue([
      {
        page_id: "old-exact-page",
        notebook_id: "binders-ii",
        notebook_name: "Binders-II",
        title: "Adora2B-GFP expression/localization test",
        body: "Adora2B-GFP localization results",
        tags: "",
        attachments: "",
        updated_at: "2016-04-07 13:44:50",
      },
    ]);
  });

  it("filters by required token coverage before limiting and ranks exact phrases first", async () => {
    const { searchWorkspace } = await import("../src/lib/search");

    const results = searchWorkspace("admin-user", "Adora2B-GFP", 30, "full");
    const statement = String(databaseMocks.querySql.mock.calls[0]?.[0] ?? "");

    expect(results.map((result) => result.pageId)).toContain("old-exact-page");
    expect(statement).toContain("AS matched_token_count");
    expect(statement).toContain(") >= 2");
    expect(statement).toContain("regexp_replace");
    expect(statement).toContain("%adora2b gfp%");
    expect(statement).toMatch(/ORDER BY\s+exact_page_code DESC,\s+exact_phrase_match DESC,\s+title_matched_token_count DESC,/);
  });

  it("prefers a matching title and shows a passage or filename for other matches", async () => {
    const { searchWorkspace } = await import("../src/lib/search");
    const title = "Review-82 Sample inventory";
    databaseMocks.querySql.mockReturnValue([{
      page_id: "review-82", notebook_id: "reviews", notebook_name: "Reviews",
      title, body: `${title}\n[image: Review-82_scan.jpg]\nChecked the sample labels against the inventory.`,
      attachments: "Review-82_scan.jpg\nworksheet.xlsx", tags: "", updated_at: "2026-10-19 19:59:00",
    }]);

    const [titleHit] = searchWorkspace("admin-user", "Review-82");
    expect(titleHit.snippetField).toBe("title");
    expect(titleHit.highlights?.title).toEqual([[0, 9]]);
    expect(titleHit.highlights?.snippet).toEqual([]);
    const [bodyHit] = searchWorkspace("admin-user", "sample labels");
    expect(bodyHit.snippetField).toBe("body");
    expect(bodyHit.highlights?.title).toEqual([]);
    expect(bodyHit.snippet).toBe("Checked the sample labels against the inventory.");
    expect(bodyHit.highlights?.snippet.map(([start, end]) => bodyHit.snippet.slice(start, end))).toEqual(["sample labels"]);
    expect(searchWorkspace("admin-user", "worksheet.xlsx")[0].snippetField).toBe("attachments");
    const [fileHit] = searchWorkspace("admin-user", "Review-82", 30, "fast", { fields: ["attachments"] });
    expect(fileHit.snippetField).toBe("attachments");
    expect(fileHit.highlights?.title).toEqual([]);
  });

  it("uses the full accessible count and a stable order for each single-term batch", async () => {
    const { searchWorkspacePage } = await import("../src/lib/search");
    databaseMocks.querySql.mockReturnValueOnce([{
      page_id: "p-37", notebook_id: "misc", notebook_name: "Miscellaneous",
      title: "Core", body: "", attachments: "", tags: "", result_count: "47",
      created_at: "2026-05-22 13:20:02", updated_at: "2026-10-08 15:21:06",
    }]);
    const page = searchWorkspacePage("admin-user", "core", { notebookId: "misc", limit: 20, offset: 20 });
    const statement = databaseMocks.querySql.mock.calls[0][0];
    expect(statement).toContain("COUNT(*) OVER () AS result_count");
    expect(statement).toMatch(/datetime\(f.updated_at\) DESC,\s+datetime\(p.created_at\) DESC,\s+f.page_id ASC\s+LIMIT 20 OFFSET 20/);
    expect(page.total).toBe(47);
    expect(page.results[0].createdAt).toBe("2026-05-22 13:20:02");
  });

  it("counts only filtered hits and slices after scoring multi-term results", async () => {
    const { searchWorkspacePage } = await import("../src/lib/search");
    const row = {
      notebook_id: "misc", notebook_name: "Miscellaneous", title: "Core review",
      body: "", attachments: "", tags: "", updated_at: "2026-11-03", created_at: "2026-04-01",
    };
    databaseMocks.querySql.mockReturnValueOnce([
      { ...row, page_id: "old" },
      { ...row, page_id: "excluded", body: "draft" },
      { ...row, page_id: "new", created_at: "2026-05-01" },
      { ...row, page_id: "body", title: "Other", body: "Core review", updated_at: "2026-12-01" },
    ]);
    const page = searchWorkspacePage("admin-user", "core review", { limit: 1, offset: 1, excludeTerms: ["draft"] });
    expect(page.total).toBe(3);
    expect(page.results.map(r => r.pageId)).toEqual(["old"]);
  });
});
