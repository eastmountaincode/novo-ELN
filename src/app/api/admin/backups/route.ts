import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth";
import { readBackupStatus } from "@/lib/backupStatus";

export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (user.role !== "admin") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  try {
    return NextResponse.json({ status: await readBackupStatus() }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch {
    return NextResponse.json({ error: "Unable to load backup status." }, { status: 503 });
  }
}
