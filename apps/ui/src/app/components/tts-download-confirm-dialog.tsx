/**
 * TtsDownloadConfirmDialog — consent step for the on-demand Kokoro TTS voice-model
 * download (~350 MB ONNX model: kokoro-v1.0.onnx + voices-v1.0.bin), shown the first
 * time the user clicks the 🔊 "Speak" icon while the model is not yet on the
 * persistent volume.
 *
 * Confirm starts the download, which then runs in the background and reports its
 * progress and result as a toast. Cancel dismisses the dialog (narration stays off).
 */
import { Show } from "solid-js";
import { Download, Languages } from "lucide-solid";
import { t } from "../../i18n";
import Button from "./button";

export type TtsDownloadConfirmDialogProps = {
  open: boolean;
  /** Human-readable model name, e.g. "Kokoro-82M (English voice)". */
  modelName: string;
  /** Confirm — start the download. */
  onConfirm: () => void;
  /** Cancel — dismiss the dialog; narration stays off. */
  onCancel: () => void;
};

export default function TtsDownloadConfirmDialog(props: TtsDownloadConfirmDialogProps) {
  return (
    <Show when={props.open}>
      {/* Non-dismissive backdrop: require an explicit Confirm / Cancel. */}
      <div class="fixed inset-0 z-[100000] flex items-center justify-center dls-modal-backdrop p-4">
        <div class="w-[min(460px,92vw)] border p-5 space-y-4 dls-modal-surface">
          <div class="flex items-center gap-2">
            <Download size={16} class="text-dls-text" />
            <div class="text-body-lg font-semibold text-dls-text">{t("capability.tts_download_confirm_title")}</div>
          </div>

          <div class="text-caption text-dls-secondary leading-relaxed">{t("capability.tts_download_confirm_body")}</div>

          {/* English-only advisory so users know the voice model speaks English before they commit. */}
          <div class="flex items-start gap-2 rounded-inset border border-[rgb(var(--dls-accent-rgb)/0.3)] bg-[rgb(var(--dls-accent-rgb)/0.06)] p-3 text-caption text-dls-secondary leading-relaxed">
            <Languages size={14} class="mt-0.5 shrink-0 text-[rgb(var(--dls-accent-rgb)/1)]" />
            <span>{t("capability.tts_download_lang_note")}</span>
          </div>

          <div class="rounded-inset border border-dls-border/50 bg-dls-panel-bg p-3">
            <div class="flex items-center gap-3">
              <span class="shrink-0">
                <Download size={15} class="text-dls-secondary" />
              </span>
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-1.5">
                  <div class="text-caption text-dls-text truncate">{props.modelName}</div>
                  {/* Language chip: narration is English-only for now. */}
                  <span class="shrink-0 rounded-pill border border-dls-panel-border bg-dls-surface-tint/50 px-1.5 py-px text-tiny font-medium text-dls-secondary">
                    English
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div class="flex items-center justify-end gap-2 pt-1">
            <Button variant="outline" class="text-caption h-8 py-0 px-4" onClick={props.onCancel}>
              {t("capability.download_cancel")}
            </Button>
            <Button variant="secondary" class="text-caption h-8 py-0 px-4" onClick={props.onConfirm}>
              {t("capability.download_confirm")}
            </Button>
          </div>
        </div>
      </div>
    </Show>
  );
}
