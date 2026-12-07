import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { resolvePageReferenceTargets, suggestPageReferences } from "@/lib/pageReferences";
import { formatReferenceLabel, pageReferenceBatchSize } from "@/lib/pageReferenceTypes";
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
    const targets = resolvePageReferenceTargets(user.id, ids);
    const labels = Object.fromEntries([...targets].map(([id, target]) => [id, formatReferenceLabel(target)]));
    return NextResponse.json({ targets: Object.fromEntries(targets), labels },
      { headers: { "Cache-Control": "private, no-store" } });
  }
  return NextResponse.json({
    pages: suggestPageReferences(user.id, params.get("q") ?? "", params.get("currentPageId") ?? ""),
  }, { headers: { "Cache-Control": "private, no-store" } });
}
