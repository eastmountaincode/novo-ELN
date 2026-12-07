import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { invalidPageCodeMessage } from "@/lib/pageCodeFormat";
import { PageCodeEditError } from "@/lib/pageCodes";
import { updatePageCode } from "@/lib/store";

export async function PATCH(request: Request, context: { params: Promise<{ pageId: string }> }) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null);
  if (typeof body?.expectedCode !== "string" || typeof body?.code !== "string"
    || body.code.length > 128 || body.expectedCode.length > 128) {
    return NextResponse.json({ error: invalidPageCodeMessage }, { status: 400 });
  }
  const { pageId } = await context.params;
  try {
    return NextResponse.json(updatePageCode(user.id, pageId, body.expectedCode, body.code));
  } catch (error) {
    if (error instanceof PageCodeEditError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof Error && error.message === "Forbidden") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (error instanceof Error && error.message === "Page is locked.") return NextResponse.json({ error: error.message }, { status: 423 });
    return NextResponse.json({ error: "Could not save the page code." }, { status: 500 });
  }
}
