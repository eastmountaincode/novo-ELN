import { Check, Pencil, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { PageCodeFormat } from "@/lib/pageCodeFormat";

type Props = {
  code: string;
  number: number;
  format: PageCodeFormat;
  onSave: (expectedCode: string, draft: string) => Promise<void>;
};

export function PageCodeField({ code, number, format, onSave }: Props) {
  const [draft, setDraft] = useState<{ original: string; value: string } | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const errorId = useId();
  const original = draft?.original;

  useLayoutEffect(() => {
    if (original !== undefined && input.current) {
      input.current.focus();
      // Typing B replaces an existing part, or appends it after the number.
      input.current.setSelectionRange(format.prefix.length + String(number).length, original.length - format.suffix.length);
    } else if (restoreFocus.current) {
      trigger.current?.focus({ preventScroll: true });
      restoreFocus.current = false;
    }
  }, [original, format.prefix, format.suffix, number]);

  function close() {
    restoreFocus.current = !!input.current?.form?.contains(document.activeElement);
    setDraft(null);
    setError("");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft || saving) return;
    if (draft.value === draft.original) return close();
    setSaving(true);
    try {
      await onSave(draft.original, draft.value);
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the page code.");
      input.current?.focus();
    } finally {
      setSaving(false);
    }
  }

  if (!draft) return (
    <button ref={trigger} type="button" aria-label={`Edit page code, ${code}`} title="Edit page code"
      className="group/code flex min-w-0 max-w-full items-center gap-1.5 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-offset-4"
      onClick={() => setDraft({ original: code, value: code })}>
      <span className="page-code-badge group-hover/code:border-slate-400">{code}</span>
      <Pencil aria-hidden="true" className="size-3.5 shrink-0 text-slate-400 group-hover/code:text-slate-700" />
    </button>
  );

  return (
    <form onSubmit={submit} className="min-w-0 max-w-full" onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      if (event.key === "Escape" && !saving) { event.preventDefault(); event.stopPropagation(); close(); }
    }}>
      <div className="flex min-w-0 items-center gap-1">
        <span className="page-code-badge min-w-0 border-slate-400 bg-white focus-within:outline-2 focus-within:outline-slate-500">
          <input ref={input} aria-label="Page code" aria-invalid={!!error} aria-describedby={error ? errorId : undefined}
            autoComplete="off" spellCheck={false} maxLength={128} readOnly={saving}
            size={Math.max(6, Math.min(68, draft.value.length + 1))}
            className="block min-w-0 max-w-full border-0 bg-transparent p-0 outline-none"
            value={draft.value} onChange={event => { setDraft({ ...draft, value: event.target.value }); setError(""); }} />
        </span>
        <button type="submit" aria-label="Save page code" title="Save page code" disabled={saving}
          className="grid size-7 shrink-0 place-items-center rounded-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50"><Check aria-hidden="true" size={15} /></button>
        <button type="button" aria-label="Cancel page code edit" title="Cancel" disabled={saving} onClick={close}
          className="grid size-7 shrink-0 place-items-center rounded-sm text-slate-500 hover:bg-slate-100 disabled:opacity-50"><X aria-hidden="true" size={14} /></button>
      </div>
      {error && <p id={errorId} role="alert" className="mt-1 text-xs text-red-700">{error}</p>}
    </form>
  );
}
