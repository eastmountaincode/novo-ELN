import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { dataDir } from "@/lib/paths";

export type BackupReceipt = {
  archive: string;
  at: string;
};

export type BackupStatus = {
  checkedAt: string;
  local: BackupReceipt | null;
  mirror: BackupReceipt | null;
  verified: BackupReceipt | null;
};

function parseTime(value: unknown) {
  if (typeof value !== "string" || !/(Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : null;
}

function parseReceipt(value: unknown): BackupReceipt | null {
  if (!value || typeof value !== "object" || !("archive" in value) || !("at" in value)) return null;
  if (typeof value.archive !== "string" || !/^[\w.:-]{1,128}$/.test(value.archive)) return null;
  const at = parseTime(value.at);
  return at ? { archive: value.archive, at } : null;
}

export async function readBackupStatus(): Promise<BackupStatus | null> {
  const path = process.env.ELN_BACKUP_STATUS_PATH ?? join(dataDir, "backup-status.json");
  const data: unknown = JSON.parse(await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "null";
    throw error;
  }));
  if (!data || typeof data !== "object" || !("checkedAt" in data)) return null;
  const checkedAt = parseTime(data.checkedAt);
  if (!checkedAt) return null;
  return {
    checkedAt,
    local: parseReceipt("local" in data ? data.local : null),
    mirror: parseReceipt("mirror" in data ? data.mirror : null),
    verified: parseReceipt("verified" in data ? data.verified : null),
  };
}
