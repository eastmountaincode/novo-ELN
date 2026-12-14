import { FileSignature, Lock } from "lucide-react";
import type { ReactNode } from "react";
import { PageCodeWarning } from "@/features/pages/PageCodeWarning";
import type { Notebook, PageEntry } from "@/lib/types";

export function PageCodeLabel({ code, decorative }: { code: string; decorative?: boolean }) {
  return (
    <span aria-hidden={decorative}
      className="block min-w-0 font-normal leading-[1.5] wrap-anywhere text-slate-700 tabular-nums [text-box:trim-both_cap_alphabetic] supports-[text-box:trim-both_cap_alphabetic]:py-[0.39em]">
      {code}
    </span>
  );
}

export function PageProtectionIcons({ page, finalized = Boolean(page.finalizedAt) }: { page: PageEntry; finalized?: boolean }) {
  if (!page.lockedAt && !finalized) return null;
  return (
    <span className="pointer-events-none ms-auto inline-flex h-[1.5em] shrink-0 -translate-y-[0.25px] items-center gap-1.5 text-slate-500">
      {page.lockedAt && <Lock size="1.12em" strokeWidth={2.2} aria-label="Locked page" />}
      {finalized && <FileSignature size="1.12em" strokeWidth={2.1} aria-label="Finalized page" />}
    </span>
  );
}

type RowProps = { page: PageEntry; notebook?: Notebook; children: ReactNode };

export function PageCodeRow({ page, notebook, children }: RowProps) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      {children}
      <PageCodeWarning notebook={notebook} pageId={page.id} />
    </div>
  );
}
