"use client";

import { ExternalLink, TriangleAlert, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatDateTime } from "@/lib/dateTime";
import { pageCodeConflict, type PageCodeConflict } from "@/lib/pageCodeConflicts";
import type { Notebook } from "@/lib/types";

type Props = { notebook?: Notebook; pageId: string; linkText?: string };

export function PageCodeWarning({ notebook, pageId, linkText }: Props) {
  const conflict = pageCodeConflict(notebook, pageId);
  if (!notebook || !conflict) return linkText ?? null;
  if (linkText) return <ComparisonButton key={pageId} conflict={conflict} notebookName={notebook.name} linkText={linkText} />;
  return <ConflictHint key={pageId} conflict={conflict} pageId={pageId} notebookName={notebook.name} />;
}

function ConflictHint({ conflict, pageId, notebookName }: { conflict: PageCodeConflict; pageId: string; notebookName: string }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const tooltip = useRef<HTMLSpanElement>(null);
  const id = useId();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const open = hovered || focused;

  useLayoutEffect(() => {
    const trigger = anchor.current;
    const hint = tooltip.current;
    if (!open || !trigger || !hint) return;
    hint.showPopover?.();
    const position = () => {
      const rect = trigger.getBoundingClientRect();
      const box = hint.getBoundingClientRect();
      const left = Math.min(rect.left + (rect.width - box.width) / 2, document.documentElement.clientWidth - box.width - 8);
      const above = rect.bottom + box.height > window.innerHeight && rect.top >= box.height;
      hint.style.left = `${Math.max(8, left)}px`;
      hint.style.top = `${above ? rect.top - box.height : rect.bottom}px`;
    };
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setHovered(false);
        setFocused(false);
      }
    }
    position();
    window.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    document.addEventListener("keydown", dismiss);
    return () => {
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", position, true);
      document.removeEventListener("keydown", dismiss);
      if (hint.isConnected) hint.hidePopover?.();
    };
  }, [open]);

  const other = conflict.pages.length === 2 ? conflict.pages.find(page => page.id !== pageId) : undefined;
  const sameCode = conflict.pages.every(page => page.code.toLowerCase() === conflict.code.toLowerCase());
  const message = other
    ? `${sameCode ? "This code is also used" : `This code conflicts with ${other.code}`} on “${other.subject || "Untitled"}”.`
    : `${conflict.pages.length} pages in ${notebookName} ${sameCode ? "share this code" : "have conflicting codes"}.`;

  return <span className="relative inline-flex size-5 shrink-0 items-center justify-center"
    onPointerEnter={event => { if (event.pointerType !== "touch") setHovered(true); }}
    onPointerLeave={() => setHovered(false)}>
    <span ref={anchor} role="img" tabIndex={0} aria-label={`Duplicate page code ${conflict.code}`} aria-describedby={id}
      onFocus={event => setFocused(event.currentTarget.matches(":focus-visible"))} onBlur={() => setFocused(false)}
      className="inline-flex size-full cursor-help items-center justify-center rounded-sm text-amber-700 focus-visible:outline-2 focus-visible:outline-current">
      <TriangleAlert size={15} aria-hidden="true" className="-translate-y-px" />
    </span>
    <span ref={tooltip} id={id} role="tooltip" popover="manual" hidden={!open}
      className="fixed inset-auto z-50 m-0 w-max max-w-[min(20rem,calc(100vw_-_1rem))] overflow-visible border-0 bg-transparent px-0 py-1 text-left text-xs font-normal">
      <span className="block wrap-anywhere bg-slate-950 px-2 py-1 text-white shadow-sm">{message}</span>
    </span>
  </span>;
}

function ComparisonButton({ conflict, notebookName, linkText }: { conflict: PageCodeConflict; notebookName: string; linkText: string }) {
  const [open, setOpen] = useState(false);
  const label = `${linkText}. Compare ${conflict.pages.length} pages with code ${conflict.code}`;
  return <>
    <button type="button" aria-label={label} title={label} aria-haspopup="dialog"
      className="cursor-pointer rounded-sm text-left underline decoration-slate-400 underline-offset-2 hover:decoration-current focus-visible:outline-2 focus-visible:outline-current"
      onClick={() => setOpen(true)}>
      {linkText}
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
