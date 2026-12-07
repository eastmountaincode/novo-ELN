import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { createPage, getPage } from "@/lib/store";

export async function POST(request: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { notebookId?: string; sourcePageId?: string; seriesId?: unknown } | null;
  if (!body?.notebookId) return NextResponse.json({ error: "notebookId is required" }, { status: 400 });
  if (typeof body.notebookId !== "string" || (body.sourcePageId !== undefined && typeof body.sourcePageId !== "string")) {
    return NextResponse.json({ error: "Invalid page request." }, { status: 400 });
  }
  if (body.seriesId !== undefined) {
    return NextResponse.json({ error: "New pages use the notebook’s saved page code format. Refresh and try again." }, { status: 400 });
  }
  try {
    const pageId = createPage(user.id, body.notebookId, body.sourcePageId);
    return NextResponse.json({ pageId, page: getPage(user.id, pageId) });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not create page";
    if (error instanceof Error && "status" in error) {
      return NextResponse.json({ error: "Could not reserve a page code. Refresh the notebook and try again." }, { status: 409 });
    }
    return NextResponse.json({ error: message }, { status: message === "Forbidden" ? 403 : 400 });
  }
}
