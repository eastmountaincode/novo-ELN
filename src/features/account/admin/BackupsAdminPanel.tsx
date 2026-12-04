import { HardDrive } from "lucide-react";
import { useEffect, useState } from "react";
import { AdminLoadingState, AdminPanelHeader } from "@/features/account/admin/AdminPanelLayout";
import type { BackupReceipt, BackupStatus } from "@/lib/backupStatus";
import { formatDateTime } from "@/lib/dateTime";

const staleAfterMs = 36 * 60 * 60 * 1000;

type LoadResult =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; status: BackupStatus | null; loadedAt: number };

export function BackupsAdminPanel() {
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<LoadResult>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/admin/backups", { signal: controller.signal });
        if (!response.ok) throw new Error("Backup status unavailable");
        const { status } = await response.json() as { status: BackupStatus | null };
        if (!controller.signal.aborted) setResult({ kind: "ready", status, loadedAt: Date.now() });
      } catch {
        if (!controller.signal.aborted) setResult({ kind: "error" });
      }
    }
    void load();
    return () => controller.abort();
  }, [request]);

  return (
    <section className="max-w-2xl border border-slate-200 bg-white">
      <AdminPanelHeader
        icon={HardDrive}
        title="Backups"
        action={
          <button
            type="button"
            disabled={result.kind === "loading"}
            onClick={() => {
              setResult({ kind: "loading" });
              setRequest((value) => value + 1);
            }}
            className="h-9 border border-slate-300 px-3 text-sm text-slate-700 hover:bg-slate-50 disabled:text-slate-400"
          >
            Refresh
          </button>
        }
      />
      {result.kind === "loading" ? <AdminLoadingState>Loading backup status...</AdminLoadingState> : null}
      {result.kind === "error" ? <p role="status" className="p-5 text-sm text-slate-600">Unable to load backup status.</p> : null}
      {result.kind === "ready" && !result.status ? <p className="p-5 text-sm text-slate-600">Backup status is unavailable.</p> : null}
      {result.kind === "ready" && result.status ? <StatusDetails status={result.status} loadedAt={result.loadedAt} /> : null}
    </section>
  );
}

function StatusDetails({ status, loadedAt }: { status: BackupStatus; loadedAt: number }) {
  const { checkedAt, local, mirror, verified } = status;
  const stale = loadedAt - Date.parse(checkedAt) > staleAfterMs;
  const backupOverdue = local !== null && loadedAt - Date.parse(local.at) > staleAfterMs;
  const mirrorNote = local && mirror
    ? (local.archive === mirror.archive ? "Matches latest recorded backup" : "Different archive from latest recorded backup")
    : undefined;
  const verificationNote = mirror && verified && mirror.archive !== verified.archive
    ? "Earlier archive"
    : undefined;

  return (
    <div className="p-5">
      {stale ? <p className="mb-3 text-sm font-medium text-amber-800">Backup status is out of date.</p> : null}
      <dl className="divide-y divide-slate-100 text-sm">
        <StatusRow label="Backup on CCIB Web 2" receipt={local} note={backupOverdue ? "Last backup is over 36 hours old" : undefined} />
        <StatusRow label="Copy on CCIB Backup 2" receipt={mirror} note={mirrorNote} />
        <StatusRow label="Last full check on Backup 2" receipt={verified} note={verificationNote} />
      </dl>
      <p className="mt-4 text-xs text-slate-500">Status checked <StatusTime at={checkedAt} /></p>
    </div>
  );
}

function StatusRow({ label, receipt, note }: { label: string; receipt: BackupReceipt | null; note?: string }) {
  return (
    <div className="grid gap-1 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] sm:gap-4">
      <dt className="font-medium text-slate-900">{label}</dt>
      <dd className="min-w-0">
        {receipt ? (
          <>
            <span className="text-slate-900"><StatusTime at={receipt.at} /></span>
            <div className="mt-1 break-all font-mono text-xs text-slate-500">{receipt.archive}</div>
            {note ? <div className="mt-1 text-xs text-slate-600">{note}</div> : null}
          </>
        ) : <span className="text-slate-500">No record</span>}
      </dd>
    </div>
  );
}

function StatusTime({ at }: { at: string }) {
  return <time dateTime={at}>{formatDateTime(at)}</time>;
}
