import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

type UploadIndicator = {
  position: number;
  message: string;
  failed?: boolean;
};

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
              Decoration.widget(indicator.position, () => renderIndicator(indicator), { key: `${id}-${indicator.message}` }),
            ));
          },
        },
      }),
    ];
  },
});

export function setInlineUploadIndicator(editor: Editor, id: number, indicator: UploadIndicator | null) {
  editor.view.dispatch(editor.state.tr.setMeta(uploadIndicatorKey, { id, indicator } satisfies IndicatorChange));
}

export function inlineUploadIndicatorPosition(editor: Editor, id: number) {
  return uploadIndicatorKey.getState(editor.state)?.get(id)?.position;
}

function renderIndicator({ message, failed }: UploadIndicator) {
  const indicator = document.createElement("span");
  indicator.className = [
    "inline-flex max-w-full items-center gap-1.5 border px-2 py-0.5 align-middle text-xs font-medium",
    failed ? "border-rose-200 bg-rose-50 text-rose-700" : "border-slate-200 bg-slate-50 text-slate-600",
  ].join(" ");
  indicator.dataset.inlineUploadIndicator = failed ? "failed" : "uploading";

  const label = document.createElement("span");
  label.className = "min-w-0 truncate";
  label.textContent = message;
  if (failed) {
    indicator.setAttribute("role", "alert");
  } else {
    const progress = document.createElement("progress");
    progress.className = "sr-only";
    progress.setAttribute("aria-label", message);
    const spinner = document.createElement("span");
    spinner.className = "size-3 shrink-0 rounded-full border-2 border-slate-300 border-t-slate-600 motion-safe:animate-spin";
    spinner.setAttribute("aria-hidden", "true");
    label.setAttribute("aria-hidden", "true");
    indicator.append(progress, spinner);
  }
  indicator.append(label);
  return indicator;
}
