"use client";

import { TriangleAlert } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { pageCodeConflict, type PageCodeConflict } from "@/lib/pageCodeConflicts";
import type { Notebook } from "@/lib/types";

type Props = { notebook?: Notebook; pageId: string };

export function PageCodeWarning({ notebook, pageId }: Props) {
  const conflict = pageCodeConflict(notebook, pageId);
  if (!conflict) return null;
  return <ConflictHint key={pageId} conflict={conflict} />;
}

function ConflictHint({ conflict }: { conflict: PageCodeConflict }) {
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

  const sameCode = conflict.pages.every(page => page.code.toLowerCase() === conflict.code.toLowerCase());
  const message = sameCode
    ? "Another page in this notebook uses this page code."
    : "Another page in this notebook has a conflicting page code.";

  // Keep the warning reachable above the page card's full-size button overlay.
  return <span className="relative z-1 inline-flex h-5 w-[1.25em] shrink-0 items-center justify-center"
    onPointerEnter={event => { if (event.pointerType !== "touch") setHovered(true); }}
    onPointerLeave={() => setHovered(false)}>
    <span ref={anchor} role="img" tabIndex={0} aria-label={`Duplicate page code ${conflict.code}`} aria-describedby={id}
      onFocus={event => setFocused(event.currentTarget.matches(":focus-visible"))} onBlur={() => setFocused(false)}
      className="inline-flex size-full cursor-help items-center justify-center rounded-sm text-amber-700 focus-visible:outline-2 focus-visible:outline-current">
      <TriangleAlert size="1.25em" aria-hidden="true" className="-translate-y-[0.75px]" />
    </span>
    <span ref={tooltip} id={id} role="tooltip" popover="manual" hidden={!open}
      className="fixed inset-auto z-50 m-0 w-max max-w-[min(20rem,calc(100vw_-_1rem))] overflow-visible border-0 bg-transparent px-0 py-1 text-left text-xs font-normal">
      <span className="block wrap-anywhere bg-slate-950 px-2 py-1 text-white shadow-sm">{message}</span>
    </span>
  </span>;
}
