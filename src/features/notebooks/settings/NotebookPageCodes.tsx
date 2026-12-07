"use client";

import { Hash } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import type { PageCodeFormat } from "@/lib/pageCodeFormat";

type Props = {
  notebookId: string;
  savedFormat?: PageCodeFormat;
  canEdit: boolean;
  onChanged: () => Promise<void>;
};

const fieldClass = "mt-1 h-9 w-full border border-slate-300 bg-white px-2 text-sm text-slate-900 disabled:bg-slate-50";
const buttonClass = "h-9 border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:border-slate-500 disabled:opacity-50";

export function NotebookPageCodes({ notebookId, savedFormat, canEdit, onChanged }: Props) {
  const id = useId();
  const [prefix, setPrefix] = useState(savedFormat?.prefix ?? "");
  const [suffix, setSuffix] = useState(savedFormat?.suffix ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const unchanged = savedFormat?.prefix === prefix && savedFormat?.suffix === suffix;

  async function save(format: PageCodeFormat | null) {
    if (!canEdit || saving) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch(`/api/notebooks/${notebookId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pageCodeFormat: format }),
      });
      if (!response.ok) throw new Error((await response.json()).error || "Could not save the page code format.");
      await onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the page code format.");
    } finally {
      setSaving(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!unchanged) void save({ prefix, suffix });
  }

  return (
    <section className="border border-slate-200 bg-white p-4">
      <h2 id={id} className="mb-3 flex items-center gap-2 text-base font-semibold text-slate-950">
        <Hash size={17} aria-hidden="true" className="text-slate-500" />
        Page codes
      </h2>
      <form aria-labelledby={id} onSubmit={submit} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={id + "-prefix"} className="block text-sm text-slate-700">Prefix</label>
            <input id={id + "-prefix"} name="prefix" className={fieldClass} autoComplete="off" autoCapitalize="none" spellCheck={false}
              value={prefix} maxLength={48} required disabled={!canEdit || saving} placeholder="SortSeq-Expt"
              onChange={event => { setPrefix(event.target.value); setError(""); }} />
          </div>
          <div>
            <label htmlFor={id + "-suffix"} className="block text-sm text-slate-700">Suffix (optional)</label>
            <input id={id + "-suffix"} name="suffix" className={fieldClass} autoComplete="off" autoCapitalize="none" spellCheck={false}
              value={suffix} maxLength={24} disabled={!canEdit || saving}
              onChange={event => { setSuffix(event.target.value); setError(""); }} />
          </div>
        </div>
        {canEdit && <div className="flex flex-wrap gap-2">
          <button className={buttonClass} type="submit" disabled={saving || unchanged}>
            {savedFormat ? "Save page code format" : "Enable page codes"}
          </button>
          {savedFormat && <button className={buttonClass} type="button" disabled={saving} onClick={() => void save(null)}>
            Turn off page codes
          </button>}
        </div>}
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      </form>
    </section>
  );
}
