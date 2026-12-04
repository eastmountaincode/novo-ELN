import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { applyNotebookPageCodes } from "@/lib/store";

export async function POST(request: Request, context: { params: Promise<{ notebookId: string }> }) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null);
  if (typeof body?.seriesId !== "string" || !body.seriesId) {
    return NextResponse.json({ error: "Choose a saved series." }, { status: 400 });
  }
  const { notebookId } = await context.params;
  try {
    return NextResponse.json({ applied: applyNotebookPageCodes(user.id, notebookId, body.seriesId) });
  } catch (error) {
    if (error instanceof Error && error.message === "Forbidden") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    return NextResponse.json({ error: "Could not apply page codes. Refresh the preview and try again." }, { status: 409 });
  }
}
