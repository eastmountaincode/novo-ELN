import { Check, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { PageCodeLabel } from "@/features/pages/PageCodeRow";
import { formatPageCode, invalidPageCodeMessage, numberedPartOfPageCode, parseNumberedPageCode, type PageCodeFormat } from "@/lib/pageCodeFormat";

type Props = {
  code: string;
  number: number;
  format: PageCodeFormat;
  suggestedCode?: string;
  onSave: (expectedCode: string, draft: string) => Promise<void>;
};

export function PageCodeField({ code, number, format, suggestedCode, onSave }: Props) {
  const [draft, setDraft] = useState<{ original: string; value: string } | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const prefixId = useId();
  const suffixId = useId();
  const errorId = useId();
  const original = draft?.original;

  useLayoutEffect(() => {
    if (original !== undefined && input.current) {
      input.current.focus();
      input.current.select();
    } else if (restoreFocus.current) {
      trigger.current?.focus({ preventScroll: true });
      restoreFocus.current = false;
    }
  }, [original]);

  function close() {
    restoreFocus.current = !!input.current?.form?.contains(document.activeElement);
    setDraft(null);
    setError("");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft || saving) return;
    const position = parseNumberedPageCode(draft.value, number, Boolean(code) && number === 0);
    if (!position) {
      setError(invalidPageCodeMessage);
      input.current?.focus();
      return;
    }
    const pageCode = formatPageCode(format, position);
    if (pageCode.toLowerCase() === draft.original.toLowerCase()) return close();
    setSaving(true);
    try {
      await onSave(draft.original, pageCode);
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the page code.");
      input.current?.focus();
    } finally {
      setSaving(false);
    }
  }

  const actionLabel = code ? `Edit page code, ${code}` : "Assign page code";
  if (!draft) return (
    <button ref={trigger} type="button" aria-label={actionLabel}
      className="min-h-6 min-w-0 max-w-full text-left wrap-anywhere decoration-slate-400 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
      onClick={() => setDraft({ original: code, value: numberedPartOfPageCode(code || suggestedCode || "", format) ?? "" })}>
      {code ? <PageCodeLabel code={code} /> : actionLabel}
    </button>
  );

  return (
    <form noValidate onSubmit={submit} className="min-w-0 max-w-full" onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      if (event.key === "Escape" && !saving) { event.preventDefault(); event.stopPropagation(); close(); }
    }}>
      <div className="flex min-w-0 items-center gap-1">
        <label className="inline-flex min-w-0 max-w-full items-baseline">
          {format.prefix && <span id={prefixId} className="wrap-anywhere"><span className="sr-only">Notebook prefix </span>{format.prefix}</span>}
          <input ref={input} aria-label="Page code" aria-invalid={!!error}
            aria-describedby={[format.prefix && prefixId, format.suffix && suffixId, error && errorId].filter(Boolean).join(" ") || undefined}
            autoComplete="off" spellCheck={false} maxLength={128} readOnly={saving} required
            size={Math.max(3, Math.min(28, draft.value.length + 1))}
            className="min-w-0 border-b border-slate-400 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-offset-2"
            value={draft.value} onChange={event => { setDraft({ ...draft, value: event.target.value }); setError(""); }}
            onPaste={event => {
              if (saving || !(format.prefix || format.suffix)) return;
              const text = event.clipboardData.getData("text/plain").trim();
              // A pasted number is literal, even when the notebook prefix is itself numeric.
              if (parseNumberedPageCode(text, 0)) return;
              const part = numberedPartOfPageCode(text, format);
              if (part === null) return;
              event.preventDefault();
              setDraft({ ...draft, value: part });
              setError("");
            }} />
          {format.suffix && <span id={suffixId} className="wrap-anywhere"><span className="sr-only">Fixed suffix </span>{format.suffix}</span>}
        </label>
        <button type="submit" aria-label="Save page code" title="Save page code" disabled={saving}
          className="grid size-7 shrink-0 place-items-center rounded-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50"><Check aria-hidden="true" size={15} /></button>
        <button type="button" aria-label="Cancel page code edit" title="Cancel" disabled={saving} onClick={close}
          className="grid size-7 shrink-0 place-items-center rounded-sm text-slate-500 hover:bg-slate-100 disabled:opacity-50"><X aria-hidden="true" size={14} /></button>
      </div>
      {error && <p id={errorId} role="alert" className="mt-1 text-xs text-red-700">{error}</p>}
    </form>
  );
}
