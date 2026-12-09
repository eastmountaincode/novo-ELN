import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

type UploadIndicator = {
  position: number;
  element: HTMLSpanElement;
  failed?: boolean;
  updateProgress?: (fraction: number) => void;
};

type IndicatorOptions = Pick<UploadIndicator, "position" | "failed"> & { name: string; sizeLabel: string };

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

function renderIndicator({ position, name, sizeLabel, failed }: IndicatorOptions): UploadIndicator {
  const element = document.createElement("span");
  element.className = "attachment-frame attachment-header inline-flex items-center gap-2 align-middle";
  element.dataset.inlineUploadIndicator = failed ? "failed" : "uploading";

  const filename = document.createElement("span");
  filename.className = "attachment-file-name";
  filename.textContent = name;
  filename.title = name;
  const size = document.createElement("span");
  size.className = "attachment-file-size whitespace-nowrap";
  size.textContent = sizeLabel;
  const status = document.createElement("span");
  status.className = "attachment-file-size whitespace-nowrap";
  status.textContent = "Uploading…";
  if (failed) {
    status.className = "shrink-0 whitespace-nowrap text-xs text-rose-700";
    status.textContent = "Upload failed";
    element.setAttribute("role", "alert");
    element.append(filename, size, status);
    return { position, element, failed };
  }

  const progress = document.createElement("progress");
  progress.className = "sr-only";
  progress.max = 100;
  progress.setAttribute("aria-label", `Uploading ${name}…`);
  const ring = document.createElement("span");
  ring.className = "novo-inline-upload-ring size-3.5 shrink-0 motion-safe:animate-spin";
  ring.setAttribute("aria-hidden", "true");
  status.setAttribute("aria-hidden", "true");
  element.append(filename, size, progress, ring, status);

  return {
    position,
    element,
    updateProgress(fraction) {
      const percent = Math.floor(Math.min(1, Math.max(0, fraction)) * progress.max);
      if (progress.getAttribute("value") !== String(percent)) {
        progress.value = percent;
        if (percent === progress.max) {
          progress.remove();
          ring.remove();
          element.setAttribute("role", "status");
          status.removeAttribute("aria-hidden");
          status.textContent = "Attaching…";
        } else {
          ring.style.setProperty("--inline-upload-progress", `${percent}%`);
          ring.classList.remove("motion-safe:animate-spin");
        }
      }
    },
  };
}
