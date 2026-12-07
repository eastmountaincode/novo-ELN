"use client";

import { Hash } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import type { PageCodeSeries } from "@/lib/pageCodeFormat";

type Props = {
  notebookId: string;
  codeSeries?: PageCodeSeries[];
  canEdit: boolean;
  onSaved: (notebookId: string, codeSeries: PageCodeSeries[]) => void;
};

const fieldClass = "mt-1 h-9 w-full border border-slate-300 bg-white px-2 text-sm text-slate-900 disabled:bg-slate-50";
const buttonClass = "h-9 border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:border-slate-500 disabled:opacity-50";

export function NotebookPageCodes({ notebookId, codeSeries, canEdit, onSaved }: Props) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const savedPrefix = codeSeries?.find(format => format.isDefault)?.prefix;
  const previousPrefix = codeSeries?.length === 1 ? codeSeries[0].prefix : "";
  const prefix = draft ?? savedPrefix ?? previousPrefix;
  const canSave = prefix.trim().length > 0 && prefix !== savedPrefix;

  async function save(nextPrefix: string | null) {
    if (!canEdit || saving) return;
    setSaving(true);
    setError("");
    setStatus("");
    try {
      const response = await fetch(`/api/notebooks/${notebookId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pageCodeFormat: nextPrefix === null ? null : { prefix: nextPrefix } }),
      });
      const result = (await response.json().catch(() => null)) as { codeSeries?: PageCodeSeries[]; error?: string } | null;
      if (!response.ok || !Array.isArray(result?.codeSeries)) {
        throw new Error(result?.error ?? "Could not save the page code format.");
      }
      setDraft(nextPrefix === null ? prefix : null);
      onSaved(notebookId, result.codeSeries);
      setStatus(nextPrefix === null ? "Page codes turned off." : "Page code prefix saved.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the page code format.");
    } finally {
      setSaving(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canSave) void save(prefix);
  }

  return (
    <section className="border border-slate-200 bg-white p-4">
      <h2 id={id} className="mb-3 flex items-center gap-2 text-base font-semibold text-slate-950">
        <Hash size={17} aria-hidden="true" className="text-slate-500" />
        Page codes
      </h2>
      <form aria-labelledby={id} aria-busy={saving} onSubmit={submit} className="space-y-3">
        <div className="max-w-xs">
          <label htmlFor={id + "-prefix"} className="block text-sm text-slate-700">Prefix</label>
          <input id={id + "-prefix"} name="prefix" className={fieldClass}
            autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
            value={prefix} maxLength={48} required disabled={!canEdit || saving} placeholder="SortSeq-Expt"
            onChange={event => { setDraft(event.target.value); setError(""); }} />
        </div>
        {canEdit && <div className="flex flex-wrap gap-2">
          <button className={buttonClass} type="submit" disabled={saving || !canSave}>
            Save prefix
          </button>
          <button className={buttonClass} type="button" disabled={saving || !savedPrefix} onClick={() => void save(null)}>
            Turn off page codes
          </button>
        </div>}
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      </form>
      <p role="status" className="sr-only">{status}</p>
    </section>
  );
}
