import { NextResponse } from "next/server";
import { visibleRenamedPageCodes } from "@/lib/pageCodes";
import { currentUser } from "@/lib/auth";
import { deleteNotebook, renameNotebook, updateNotebookColor, updateNotebookPageTitleTemplate, updateNotebookPageCodes } from "@/lib/store";

export async function PATCH(request: Request, context: { params: Promise<{ notebookId: string }> }) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { notebookId } = await context.params;
  const body = (await request.json().catch(() => null)) as { name?: string; color?: string; pageTitleTemplate?: string; pageTitleTemplateEnabled?: unknown; pageCodeFormat?: { prefix?: unknown; suffix?: unknown } | null } | null;
  try {
    if (body?.name !== undefined) {
      if (!body.name.trim()) return NextResponse.json({ error: "Notebook name is required" }, { status: 400 });
      renameNotebook(user.id, notebookId, body.name);
    }
    if (body?.color !== undefined) updateNotebookColor(user.id, notebookId, body.color);
    if (body?.pageTitleTemplate !== undefined || body?.pageTitleTemplateEnabled !== undefined) {
      updateNotebookPageTitleTemplate(user.id, notebookId, body?.pageTitleTemplate ?? "", body?.pageTitleTemplateEnabled === true);
    }
    if (body?.pageCodeFormat !== undefined) {
      const format = body.pageCodeFormat;
      if (typeof format?.prefix !== "string" || (format.suffix !== undefined && format.suffix !== "")) {
        return NextResponse.json({ error: "Enter a page code prefix, or leave it blank for numbers only." }, { status: 400 });
      }
      const codeSeries = updateNotebookPageCodes(user.id, notebookId, { prefix: format.prefix.trim(), suffix: "" });
      return NextResponse.json({ ok: true, codeSeries, pages: visibleRenamedPageCodes(user.id, notebookId) });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (body?.pageCodeFormat !== undefined && error instanceof Error && "status" in error) {
      return NextResponse.json({ error: "The notebook changed while saving. Refresh it and try again." }, { status: 409 });
    }
    const message = error instanceof Error ? error.message : "Could not update notebook";
    return NextResponse.json({ error: message }, { status: message === "Forbidden" ? 403 : 400 });
  }
}

export async function DELETE(_request: Request, context: { params: Promise<{ notebookId: string }> }) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { notebookId } = await context.params;
  try {
    deleteNotebook(user.id, notebookId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not delete notebook";
    return NextResponse.json({ error: message }, { status: message === "Forbidden" || message === "Only owners can manage sharing." ? 403 : 400 });
  }
}
