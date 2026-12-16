import { Show, onCleanup, onMount } from "solid-js";
import { Portal } from "solid-js/web";
import { Minimize2 } from "lucide-solid";

import { t } from "../../i18n";
import { formControlClass } from "~/shared/ui/text-input";

export type PromptEditorDialogProps = {
  open: boolean;
  value: string;
  onInput: (value: string) => void;
  onClose: () => void;
};

// Full-height editor for a long scheduler prompt (#4063). Typing writes straight
// to the caller's prompt; the create/edit dialog's own Cancel discards changes.
export function PromptEditorDialog(props: PromptEditorDialogProps) {
  return (
    <Show when={props.open}>
      <Portal>
        <EditorPanel {...props} />
      </Portal>
    </Show>
  );
}

function EditorPanel(props: PromptEditorDialogProps) {
  let textarea: HTMLTextAreaElement | undefined;

  onMount(() => {
    // Capture on window, like model-picker-modal, so Escape closes only this
    // editor and never reaches the create/edit dialog underneath. An Escape
    // during IME composition cancels the composition, so it is left alone.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      props.onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    onCleanup(() => window.removeEventListener("keydown", onKeyDown, true));

    if (!textarea) return;
    textarea.focus();
    const end = textarea.value.length;
    textarea.setSelectionRange(end, end);
  });

  return (
    // No backdrop click-to-close: a stray click must not end an edit.
    <div class="fixed inset-0 z-[60] flex items-center justify-center dls-modal-backdrop p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="scheduled-prompt-editor-title"
        class="w-full max-w-5xl h-[calc(100vh-4rem)] overflow-hidden border flex flex-col dls-modal-surface"
      >
        <div class="flex-1 min-h-0 p-8 flex flex-col gap-6">
          <div class="flex items-center justify-between gap-4">
            <h2 id="scheduled-prompt-editor-title" class="text-heading-lg font-semibold text-dls-text">
              {t("scheduled.field_prompt")}
            </h2>
            {/* Mirrors the expand button: this is only a bigger view of the prompt;
                saving stays with the create/edit dialog. */}
            <button
              type="button"
              onClick={() => props.onClose()}
              aria-label={t("scheduled.collapse_prompt")}
              title={t("scheduled.collapse_prompt")}
              class="rounded-pill p-1 text-dls-secondary transition-colors hover:bg-dls-hover hover:text-dls-text"
            >
              <Minimize2 size={14} />
            </button>
          </div>
          <textarea
            ref={textarea}
            aria-labelledby="scheduled-prompt-editor-title"
            value={props.value}
            onInput={(event) => props.onInput(event.currentTarget.value)}
            placeholder={t("scheduled.field_prompt_placeholder")}
            class={`${formControlClass} flex-1 min-h-0 resize-none placeholder:text-dls-secondary`}
          />
        </div>
      </div>
    </div>
  );
}
