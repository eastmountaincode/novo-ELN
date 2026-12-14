"use client";

import { CalendarClock, CalendarPlus, Copy, Loader2, MoreHorizontal, MoveRight, Paperclip, Trash2 } from "lucide-react";
import { useContext, useMemo } from "react";
import { PageCodeLabel, PageCodeRow, PageProtectionIcons } from "@/features/pages/PageCodeRow";
import { getPageStatusLabel, StatusDot } from "@/features/pages/PageStatus";
import { formatDateTime } from "@/lib/dateTime";
import { legacyTitleParts } from "@/lib/pageCodeConflicts";
import { PageReferenceContext } from "./PageReferenceContext";
import { bodyToEditorText, pageReferenceExcerpt } from "@/lib/editor";
import type { Notebook, PageEntry } from "@/lib/types";
import { colorWithAlpha, normalizeColor } from "@/lib/workspaceDisplay";

const PAGE_CARD_TINT_ALPHA = 0.035;
const PAGE_CARD_ACTIVE_ALPHA = 0.075;
// Keep descenders visible when truncating a label centered on its cap height.
const badgeLabelClass = "min-w-0 truncate [text-box:trim-both_cap_alphabetic] supports-[text-box:trim-both_cap_alphabetic]:py-[0.3em]";

type PageCardProps = {
  page: PageEntry;
  notebook?: Notebook;
  active?: boolean;
  contextLabel?: string;
  accentColor?: string;
  tinted?: boolean;
  menuOpen?: boolean;
  setMenuOpen?: (open: boolean) => void;
  onClick: () => void;
  onDuplicate?: () => void;
  duplicating?: boolean;
  onMove?: () => void;
  moveDisabled?: boolean;
  onDelete?: () => void;
  deleteDisabled?: boolean;
};

export function PageCard({
  page,
  notebook,
  active = false,
  contextLabel,
  accentColor = "#0891b2",
  tinted = false,
  menuOpen = false,
  setMenuOpen,
  onClick,
  onDuplicate,
  duplicating = false,
  onMove,
  moveDisabled = false,
  onDelete,
  deleteDisabled = false,
}: PageCardProps) {
  const fileCount = page.attachmentCount ?? page.attachments.length;
  const fileLabel = fileCount ? `${fileCount} files` : "No files";
  const color = normalizeColor(accentColor);
  const legacy = !page.pageCode ? legacyTitleParts(notebook, page.id, page.title) : undefined;
  const code = page.pageCode || legacy?.code;
  const hasMenu = !!setMenuOpen && !!(onDuplicate || onMove || onDelete);
  const cardStyle = pageCardStyle(color, { active, tinted });
  const visibleTags = page.tags.slice(0, 3);
  const referenceLabel = useContext(PageReferenceContext);
  const previewParts = useMemo(() => page.bodyLoaded ? pageReferenceExcerpt(page.body) : page.referenceExcerpt,
    [page.bodyLoaded, page.body, page.referenceExcerpt]);
  const storedPreview = useMemo(() => page.bodyLoaded ? bodyToEditorText(page.body) : page.bodyPreview,
    [page.bodyLoaded, page.body, page.bodyPreview]);
  const previewText = previewParts?.map(part => typeof part === "string" ? part : referenceLabel(part.id, part.display) ?? part.label).join("")
    || storedPreview || "Empty page";
  return (
    <div data-page-card-id={page.id} className="group relative w-full min-w-0 max-w-full overflow-visible font-normal">
      <div
        className={`relative isolate block min-w-0 w-full max-w-full overflow-hidden border p-3 pr-10 text-left ${active ? "" : "border-slate-200 bg-white hover:border-slate-400"}`}
        style={cardStyle}
      >
        {/* Keep a 1.5 spacing gap before the menu glyph, including the button’s invisible padding. */}
        {code && (
          <div className={`flex min-w-0 items-start gap-1.5 text-sm ${hasMenu ? "-mr-0.5" : "-mr-7"}`}>
            <PageCodeRow notebook={notebook} page={page}>
              <PageCodeLabel code={code} decorative />
            </PageCodeRow>
            <PageProtectionIcons page={page} />
          </div>
        )}
        <h3 className="flex min-w-0 max-w-full items-start gap-1 break-words text-sm font-semibold leading-5 text-slate-900 [overflow-wrap:anywhere]">
          <button type="button" onClick={onClick} className="min-w-0 cursor-pointer text-left after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-cyan-700">
            {code && <span className="sr-only">{code} </span>}
            {(legacy?.subject ?? page.title) || "Untitled"}
          </button>
          {!code && <PageProtectionIcons page={page} />}
        </h3>
        <p className="mt-[4px] max-h-10 min-w-0 max-w-full overflow-hidden break-words text-sm leading-5 text-slate-500 [overflow-wrap:anywhere]">{previewText}</p>
        {(page.status || visibleTags.length > 0) ? (
          <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px]">
            {page.status ? (
              <span className="inline-flex h-6 items-center gap-1.5 rounded-full border border-slate-300 bg-white px-2.5 text-slate-700">
                <StatusDot status={page.status} />
                <span className={badgeLabelClass}>{getPageStatusLabel(page.status)}</span>
              </span>
            ) : null}
            {visibleTags.map((tag) => (
              <span key={tag} className="inline-flex h-6 max-w-full items-center border border-slate-200 bg-slate-100 px-2 text-slate-600">
                <span className={badgeLabelClass}>{tag}</span>
              </span>
            ))}
            {page.tags.length > visibleTags.length ? (
              <span className="inline-flex h-6 items-center px-1 text-slate-400">
                <span className={badgeLabelClass}>+{page.tags.length - visibleTags.length} more</span>
              </span>
            ) : null}
          </div>
        ) : null}
        <div className="mt-3 space-y-1 text-[11px] leading-4 text-slate-500">
          {contextLabel ? (
            <div className="truncate text-slate-600">{contextLabel}</div>
          ) : null}
          <div className="flex items-center gap-1.5">
            <CalendarPlus size={12} className="shrink-0 text-slate-400" />
            <span>Created {formatDateTime(page.createdAt)}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <CalendarClock size={12} className="shrink-0 text-slate-400" />
            <span>Updated {formatDateTime(page.updatedAt)}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <Paperclip size={12} className="shrink-0 text-slate-400" />
            <span>{fileLabel}</span>
          </div>
        </div>
      </div>
      {hasMenu ? (
        <div data-transient-menu className="absolute right-[calc(0.5rem+1px)] top-[calc(0.75rem+1px)] flex h-[1.5em] items-center text-sm">
          <button
            onClick={(event) => {
              event.stopPropagation();
              setMenuOpen(!menuOpen);
            }}
            className={`grid size-7 place-items-center border text-slate-500 ${menuOpen ? "border-slate-300 bg-white" : "border-transparent bg-transparent opacity-80 hover:border-slate-300 hover:bg-white group-hover:opacity-100"}`}
            title="Page actions"
          >
            <MoreHorizontal className="size-5" />
          </button>
          {menuOpen ? (
            <div className="absolute right-0 top-8 z-20 w-40 border border-slate-800 bg-slate-950 py-1 text-slate-100 shadow-xl">
              {onDuplicate ? (
                <button
                  onClick={(event) => {
                    event.stopPropagation();
                    setMenuOpen(false);
                    onDuplicate();
                  }}
                  disabled={duplicating}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-slate-100 hover:bg-white/10 disabled:cursor-not-allowed disabled:text-slate-500"
                >
                  {duplicating ? <Loader2 size={14} className="animate-spin" /> : <Copy size={14} />}
                  {duplicating ? "Duplicating..." : "Duplicate"}
                </button>
              ) : null}
              {onMove ? (
                <button
                  onClick={(event) => {
                    event.stopPropagation();
                    if (moveDisabled) return;
                    setMenuOpen(false);
                    onMove();
                  }}
                  disabled={moveDisabled}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-slate-100 hover:bg-white/10 disabled:cursor-not-allowed disabled:text-slate-500"
                >
                  <MoveRight size={14} />
                  Move page
                </button>
              ) : null}
              {onDelete ? (
                <button
                  onClick={(event) => {
                    event.stopPropagation();
                    if (deleteDisabled) return;
                    setMenuOpen(false);
                    onDelete();
                  }}
                  disabled={deleteDisabled}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-rose-300 hover:bg-white/10 disabled:cursor-not-allowed disabled:text-slate-500"
                >
                  <Trash2 size={14} />
                  Delete page
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function pageCardStyle(value: string | undefined, state: { active: boolean; tinted: boolean }) {
  const color = normalizeColor(value);
  const backgroundAlpha = state.active ? PAGE_CARD_ACTIVE_ALPHA : state.tinted ? PAGE_CARD_TINT_ALPHA : null;
  if (backgroundAlpha === null) return undefined;

  return {
    backgroundColor: colorWithAlpha(color, backgroundAlpha),
    borderColor: colorWithAlpha(color, 0.65),
  };
}
