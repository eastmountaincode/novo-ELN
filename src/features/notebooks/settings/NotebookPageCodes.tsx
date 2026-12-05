"use client";

import { Hash } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { inspectLegacyCodes } from "@/lib/pageCodeFormat";
import { pageCodeConflict } from "@/lib/pageCodeConflicts";
import { PageCodeWarning } from "@/features/pages/PageCodeWarning";
import type { Notebook } from "@/lib/types";

const fieldClass = "h-9 w-full border border-slate-300 bg-white px-2 text-sm text-slate-900 disabled:bg-slate-50";
const buttonClass = "h-9 border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:border-slate-500 disabled:opacity-50";

export function NotebookPageCodes({ notebook, canEdit, onChanged }: { notebook: Notebook; canEdit: boolean; onChanged: () => Promise<void> }) {
  const series = notebook.codeSeries ?? [];
  const active = series.find(s => s.isDefault);
  const [prefix, setPrefix] = useState(active?.prefix ?? "");
  const [suffix, setSuffix] = useState(active?.suffix ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [applied, setApplied] = useState<number | null>(null);
  const [filter, setFilter] = useState("");
  const [reviewOnly, setReviewOnly] = useState(false);
  const [limit, setLimit] = useState(10);
  const existing = series.find(s => s.prefix.toLowerCase() === prefix.toLowerCase() && s.suffix.toLowerCase() === suffix.toLowerCase());
  const { previewRows, highest } = useMemo(() => {
    const { rows, highest } = inspectLegacyCodes(notebook.pages, { prefix, suffix });
    const legacyRows = rows.filter(row => row.issue || !row.protectedReason).map(row => ({
      ...row, canSeparate: !row.protectedReason && (!row.issue || row.issue === "Duplicate page code" || row.issue === "Page code already assigned"),
    }));
    const assignedConflicts = existing ? notebook.pages.flatMap(page => {
      if (!page.pageCode || page.codeSeriesId !== existing.id || !pageCodeConflict(notebook, page.id)) return [];
      return [{ id: page.id, code: page.pageCode, title: page.title, subject: page.title, issue: "Duplicate page code", canSeparate: false }];
    }) : [];
    return { previewRows: [...legacyRows, ...assignedConflicts], highest };
  }, [notebook, existing, prefix, suffix]);
  const review = previewRows.filter(row => row.issue).length;
  const eligible = previewRows.length - review;
  const toSeparate = previewRows.filter(row => row.canSeparate).length;
  const query = filter.trim().toLowerCase();
  const visible = previewRows.filter(row => (!reviewOnly || row.issue) && `${row.code} ${row.title}`.toLowerCase().includes(query));
  const nextCode = (existing?.prefix ?? prefix) + (Math.max(existing?.lastNumber ?? 0, highest) + 1) + (existing?.suffix ?? suffix);

  async function save(disable: boolean) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/notebooks/${notebook.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pageCodeFormat: disable ? null : { prefix, suffix } }),
      });
      if (!response.ok) throw new Error((await response.json()).error || "Could not save page codes.");
      await onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save page codes.");
    } finally {
      setBusy(false);
    }
  }
  async function applyToExistingPages() {
    if (!existing?.isDefault || busy || !toSeparate) return;
    setBusy(true);
    setError("");
    setApplied(null);
    try {
      const response = await fetch(`/api/notebooks/${notebook.id}/page-codes/apply`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seriesId: existing.id }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not apply page codes.");
      setApplied(result.applied);
      await onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not apply page codes.");
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save(false);
  }

  return (
    <section className="border border-slate-200 bg-white p-4">
      <h2 id="page-code-heading" className="mb-3 flex items-center gap-2 text-base font-semibold text-slate-950"><Hash size={17} className="text-slate-500" />Page codes</h2>
      <form aria-labelledby="page-code-heading" onSubmit={submit} className="space-y-3">
        {series.length > 0 && (
          <label className="block text-sm text-slate-700">Series
            <select className={fieldClass + " mt-1"} disabled={!canEdit || busy} value={existing?.id ?? ""} onChange={event => {
              const chosen = series.find(s => s.id === event.target.value);
              setPrefix(chosen?.prefix ?? ""); setSuffix(chosen?.suffix ?? ""); setFilter(""); setLimit(10);
            }}>
              {series.map(s => <option key={s.id} value={s.id}>{s.prefix}{s.lastNumber + 1}{s.suffix}{s.isDefault ? " (default)" : ""}</option>)}
              <option value="">New series</option>
            </select>
          </label>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm text-slate-700">Prefix
            <input className={fieldClass + " mt-1"} value={prefix} maxLength={48} required disabled={!canEdit || busy} onChange={e => setPrefix(e.target.value)} placeholder="SortSeq-Expt" />
          </label>
          <label className="block text-sm text-slate-700">Suffix (optional)
            <input className={fieldClass + " mt-1"} value={suffix} maxLength={24} disabled={!canEdit || busy} onChange={e => setSuffix(e.target.value)} />
          </label>
        </div>
        {prefix && <p className="text-sm text-slate-600">Next new page <strong className="ml-1 text-slate-900">{nextCode}</strong></p>}
        {canEdit && <div className="flex flex-wrap gap-2">
          <button className={buttonClass} disabled={busy || !prefix.trim() || existing?.isDefault} type="submit">{active ? "Set default series" : "Enable page codes"}</button>
          {active && <button className={buttonClass} type="button" disabled={busy} onClick={() => void save(true)}>Turn off page codes</button>}
        </div>}
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      </form>
      {prefix && <details className="mt-4 border-t border-slate-200 pt-3">
        <summary className="w-fit cursor-pointer select-none text-sm font-medium text-slate-700">Preview existing titles</summary>
        <p className="my-3 text-sm text-slate-600">{eligible} unambiguous {eligible === 1 ? "title" : "titles"}, {review} to review.</p>
        {canEdit && existing?.isDefault && toSeparate > 0 && <button type="button" className={buttonClass + " mb-3"} disabled={busy} onClick={() => void applyToExistingPages()}>Separate page codes from {toSeparate} {toSeparate === 1 ? "title" : "titles"}</button>}
        {applied !== null && <p role="status" className="mb-3 text-sm text-slate-700">Separated page codes from {applied} {applied === 1 ? "title" : "titles"}.</p>}
        {previewRows.length > 0 && <>
          <div className="mb-2 flex flex-wrap items-center gap-3">
            <input className={fieldClass + " max-w-64"} type="search" aria-label="Find an existing title" placeholder="Find an existing title" value={filter} onChange={e => { setFilter(e.target.value); setLimit(10); }} />
            <label className="inline-flex items-center gap-1.5 text-sm text-slate-600"><input type="checkbox" checked={reviewOnly} onChange={e => { setReviewOnly(e.target.checked); setLimit(10); }} />Review only</label>
          </div>
          <table className="w-full text-left text-xs"><thead className="text-slate-500"><tr><th scope="col" className="py-1.5 pr-3">Page code</th><th scope="col">Subject</th></tr></thead>
            <tbody>{visible.slice(0, limit).map(row => <tr key={row.id} className="border-t border-slate-100 align-top">
              <td className="py-1.5 pr-3 text-slate-700">{row.code}</td>
              <td className="py-1.5 break-words text-slate-700">
                {row.issue && <span className="block font-semibold">
                  {existing && (row.issue === "Duplicate page code" || row.issue === "Page code already assigned")
                    ? <PageCodeWarning notebook={notebook} pageId={row.id} linkText={row.issue} />
                    : row.issue}
                </span>}
                {(row.issue === "Check format" || row.issue === "Check suffix" ? row.title : row.subject) || <span className="italic text-slate-500">No subject</span>}
              </td>
            </tr>)}</tbody>
          </table>
          {!visible.length && <p className="py-2 text-sm text-slate-500">No matching titles.</p>}
          {visible.length > limit && <button type="button" className={buttonClass + " mt-2"} onClick={() => setLimit(limit + 20)}>Show more</button>}
        </>}
      </details>}
    </section>
  );
}
