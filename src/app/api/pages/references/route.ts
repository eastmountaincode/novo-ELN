import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { resolvePageReferenceLabels, suggestPageReferences } from "@/lib/pageReferences";
import { pageReferenceBatchSize } from "@/lib/pageReferenceTypes";
import { ensureDatabase } from "@/lib/store";

export async function GET(request: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  ensureDatabase();
  const params = new URL(request.url).searchParams;
  const ids = params.getAll("id");
  if (ids.length) {
    if (ids.length > pageReferenceBatchSize || ids.some(id => !id || id.length > 128)) {
      return NextResponse.json({ error: "Invalid page references." }, { status: 400 });
    }
    return NextResponse.json({ labels: Object.fromEntries(resolvePageReferenceLabels(user.id, ids)) },
      { headers: { "Cache-Control": "private, no-store" } });
  }
  return NextResponse.json({
    pages: suggestPageReferences(user.id, params.get("q") ?? "", params.get("currentPageId") ?? ""),
  }, { headers: { "Cache-Control": "private, no-store" } });
}
