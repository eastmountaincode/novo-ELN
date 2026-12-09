import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

type UploadIndicator = {
  position: number;
  element: HTMLSpanElement;
  failed?: boolean;
  updateProgress?: (fraction: number, message?: string) => void;
};

type IndicatorOptions = Pick<UploadIndicator, "position" | "failed"> & { message: string };

type IndicatorChange = { id: number; indicator: UploadIndicator | null };

const uploadIndicatorKey = new PluginKey<Map<number, UploadIndicator>>("inlineUploadIndicator");

export const InlineUploadIndicator = Extension.create({
  name: "inlineUploadIndicator",
  addProseMirrorPlugins() {
    return [
      new Plugin<Map<number, UploadIndicator>>({
        key: uploadIndicatorKey,
        state: {
          init: () => new Map(),
          apply(transaction, current) {
            const change = transaction.getMeta(uploadIndicatorKey) as IndicatorChange | undefined;
            if (!transaction.docChanged && !change) return current;

            const startedUpload = change?.indicator && !change.indicator.failed;
            const next = new Map<number, UploadIndicator>();
            for (const [id, indicator] of current) {
              if (indicator.failed && (transaction.docChanged || startedUpload)) continue;
              next.set(id, {
                ...indicator,
                position: transaction.mapping.map(indicator.position),
              });
            }
            if (change?.indicator) next.set(change.id, change.indicator);
            else if (change) next.delete(change.id);
            return next;
          },
        },
        props: {
          decorations(state) {
            const indicators = uploadIndicatorKey.getState(state);
            if (!indicators?.size) return null;
            return DecorationSet.create(state.doc, Array.from(indicators, ([id, indicator]) =>
              Decoration.widget(indicator.position, indicator.element, { key: `${id}-${indicator.failed ? "failed" : "uploading"}` }),
            ));
          },
        },
      }),
    ];
  },
});

export function setInlineUploadIndicator(editor: Editor, id: number, options: IndicatorOptions | null) {
  const indicator = options ? renderIndicator(options) : null;
  editor.view.dispatch(editor.state.tr.setMeta(uploadIndicatorKey, { id, indicator } satisfies IndicatorChange));
  return indicator?.updateProgress;
}

export function inlineUploadIndicatorPosition(editor: Editor, id: number) {
  return uploadIndicatorKey.getState(editor.state)?.get(id)?.position;
}

function renderIndicator({ position, message, failed }: IndicatorOptions): UploadIndicator {
  const element = document.createElement("span");
  element.className = [
    "inline-flex max-w-full items-center gap-1.5 border px-2 py-0.5 align-middle text-xs font-medium",
    failed ? "border-rose-200 bg-rose-50 text-rose-700" : "border-slate-200 bg-slate-50 text-slate-600",
  ].join(" ");
  element.dataset.inlineUploadIndicator = failed ? "failed" : "uploading";

  const label = document.createElement("span");
  label.className = "min-w-0 truncate";
  label.textContent = message;
  if (failed) {
    element.setAttribute("role", "alert");
    element.append(label);
    return { position, element, failed };
  }

  const progress = document.createElement("progress");
  progress.className = "sr-only";
  progress.max = 100;
  progress.setAttribute("aria-label", message);
  const ring = document.createElement("span");
  ring.className = "novo-inline-upload-ring size-3.5 shrink-0 motion-safe:animate-spin";
  ring.setAttribute("aria-hidden", "true");
  label.setAttribute("aria-hidden", "true");
  element.append(progress, ring, label);

  return {
    position,
    element,
    updateProgress(fraction, nextMessage = message) {
      const percent = Math.floor(Math.min(1, Math.max(0, fraction)) * progress.max);
      if (progress.getAttribute("value") !== String(percent)) {
        progress.value = percent;
        if (percent === progress.max) {
          progress.remove();
          ring.remove();
          element.setAttribute("role", "status");
          label.removeAttribute("aria-hidden");
        } else {
          ring.style.setProperty("--inline-upload-progress", `${percent}%`);
          ring.classList.remove("motion-safe:animate-spin");
        }
      }
      if (label.textContent !== nextMessage) {
        label.textContent = nextMessage;
        progress.setAttribute("aria-label", nextMessage);
      }
    },
  };
}
