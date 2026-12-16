import { Show } from "solid-js";
import { Download } from "lucide-solid";
import { t } from "../../i18n";
import Button from "./button";

export type PrivacyModelDownloadDialogProps = {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
};

/** Consent step only. The download itself runs in the background and reports as a toast. */
export default function PrivacyModelDownloadDialog(props: PrivacyModelDownloadDialogProps) {
  return (
    <Show when={props.open}>
      <div class="fixed inset-0 z-[100000] flex items-center justify-center dls-modal-backdrop p-4 [font-family:'Intel_One_Mono',ui-monospace,monospace]">
        <div
          data-testid="privacy-model-download-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="privacy-model-download-title"
          aria-describedby="privacy-model-download-description"
          class="w-[min(460px,92vw)] border p-5 space-y-4 dls-modal-surface"
        >
          <div class="flex items-center gap-2">
            <Download size={16} class="text-dls-text" />
            <div id="privacy-model-download-title" class="text-body-lg font-semibold text-dls-text">
              {t("security.model_download_consent_title")}
            </div>
          </div>

          <div id="privacy-model-download-description" class="text-caption text-dls-secondary leading-relaxed">
            {t("security.model_download_consent_body")}
          </div>

          <div class="text-caption text-dls-secondary">
            <div class="font-medium">{t("security.model_download_models_heading")}</div>
            <ul class="mt-1 list-disc pl-5">
              <li>{t("security.model_download_pii_model")}</li>
            </ul>
          </div>

          <div class="rounded-inset border border-dls-border/50 bg-dls-panel-bg p-3">
            <div class="flex items-center gap-3">
              <Download size={15} class="shrink-0 text-dls-secondary" />
              <div class="min-w-0 flex-1">
                <div class="text-caption text-dls-text">{t("security.model_download_name")}</div>
                <div class="text-caption text-dls-secondary tabular-nums">{t("security.model_download_estimate")}</div>
              </div>
            </div>
          </div>

          <div class="flex items-center justify-end gap-2 pt-1">
            <Button variant="outline" class="text-caption h-8 py-0 px-4" onClick={props.onCancel}>
              {t("security.model_download_cancel")}
            </Button>
            <Button variant="secondary" class="text-caption h-8 py-0 px-4" onClick={props.onConfirm}>
              {t("security.model_download_confirm")}
            </Button>
          </div>
        </div>
      </div>
    </Show>
  );
}
