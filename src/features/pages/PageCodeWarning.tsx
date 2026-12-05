"use client";

import { ExternalLink, TriangleAlert, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatDateTime } from "@/lib/dateTime";
import { pageCodeConflict, type PageCodeConflict } from "@/lib/pageCodeConflicts";
import type { Notebook } from "@/lib/types";

type Props = { notebook?: Notebook; pageId: string; linkText?: string };

export function PageCodeWarning({ notebook, pageId, linkText }: Props) {
  const conflict = pageCodeConflict(notebook, pageId);
  if (!notebook || !conflict) return linkText ?? null;
  return <WarningButton key={pageId} conflict={conflict} notebookName={notebook.name} linkText={linkText} />;
}

function WarningButton({ conflict, notebookName, linkText }: { conflict: PageCodeConflict; notebookName: string; linkText?: string }) {
  const [open, setOpen] = useState(false);
  const label = linkText
    ? `${linkText}. Compare ${conflict.pages.length} pages with code ${conflict.code}`
    : `Duplicate page code ${conflict.code}. Compare ${conflict.pages.length} pages`;
  return <>
    <button type="button" aria-label={label} title={label} aria-haspopup="dialog"
      className={`cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-current ${linkText
        ? "text-left underline decoration-slate-400 underline-offset-2 hover:decoration-current"
        : "relative inline-flex size-5 shrink-0 items-center justify-center text-amber-700 before:absolute before:-inset-0.5 hover:bg-amber-50"}`}
      onClick={() => setOpen(true)}>
      {linkText ?? <TriangleAlert size={15} aria-hidden="true" className="-translate-y-px" />}
    </button>
    {open && createPortal(<ConflictDialog conflict={conflict} notebookName={notebookName} onClose={() => setOpen(false)} />, document.body)}
  </>;
}

function ConflictDialog({ conflict, notebookName, onClose }: { conflict: PageCodeConflict; notebookName: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const differentLabels = conflict.pages.some(page => page.code.toLowerCase() !== conflict.code.toLowerCase());
  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);

  return (
    <dialog ref={ref} aria-labelledby={heading} aria-describedby={heading + "-summary"} onClose={onClose}
      onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
      className="fixed inset-0 m-auto max-h-[80dvh] w-[28rem] max-w-[calc(100%_-_2rem)] overflow-y-auto border border-slate-300 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-950/45">
      <div>
        <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3">
          <div className="min-w-0">
            <h2 id={heading} className="wrap-anywhere text-base font-semibold">{conflict.code}</h2>
            <p id={heading + "-summary"} className="mt-1 text-sm text-slate-600">{conflict.pages.length} pages {differentLabels ? "have conflicting codes" : "use this code"} in {notebookName}.</p>
          </div>
          <form method="dialog">
            <button type="submit" aria-label="Close comparison" className="grid size-8 cursor-pointer place-items-center border border-slate-300 text-slate-600 hover:bg-slate-50"><X size={15} /></button>
          </form>
        </header>
        <ul role="list" className="divide-y divide-slate-200">
          {conflict.pages.map(page => (
            <li key={page.id}>
              <a href={`/?page=${encodeURIComponent(page.id)}`} target="_blank" rel="noopener noreferrer"
                className="flex items-start justify-between gap-3 px-4 py-3 text-slate-900 hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-700">
                <div className="min-w-0">
                  <div className="wrap-anywhere text-sm font-semibold">{page.subject || "Untitled"}</div>
                  {differentLabels && <div className="text-sm text-slate-600">{page.code}</div>}
                  <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-slate-600">
                    {page.author && <span>{page.author}</span>}
                    <span>Created {formatDateTime(page.createdAt)}</span>
                  </div>
                </div>
                <ExternalLink size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-500" />
                <span className="sr-only">Opens in a new tab</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </dialog>
  );
}
