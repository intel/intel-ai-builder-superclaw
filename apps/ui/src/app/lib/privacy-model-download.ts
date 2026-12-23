import type { ToastApi } from "../context/toast";
import { t } from "../../i18n";
import {
  getPrivacyModelsHealth,
  preparePrivacyModels,
} from "~/shared/platform/transport/privacy-models";
import { createModelDownload, type ModelDownloadSnapshot } from "~/shared/util/model-download";

/** The privacy-model (File Protection) download, reported as one background toast. */

export type PrivacyModelDownloadHub = { baseUrl: string; token: string };

export type StartPrivacyModelDownloadOptions = {
  // Read on every request, so a ServiceHub restart's new URL and token are used.
  hub: () => PrivacyModelDownloadHub | null;
  toast: ToastApi;
  // Turns File Protection on once the models are verified. False means it failed.
  onReady: () => Promise<boolean>;
};

let readHub: () => PrivacyModelDownloadHub | null = () => null;

const requireHub = (): PrivacyModelDownloadHub => {
  const hub = readHub();
  if (!hub) throw new Error(t("security.model_download_status_failed"));
  return hub;
};

// Privacy Manager does not download missing models on startup, so a restart mid-download leaves
// the status at "pending". After this many polls in that state, ask it to prepare again.
const PENDING_RESUME_POLLS = 3;
let pendingPolls = 0;
// Failed re-prepares are counted apart from failed polls: good polls in between reset those.
const MAX_PREPARE_FAILURES = 3;
let prepareFailures = 0;

const download = createModelDownload({
  begin: async () => {
    pendingPolls = 0;
    prepareFailures = 0;
    const { baseUrl, token } = requireHub();
    await preparePrivacyModels(baseUrl, token);
  },
  read: async (): Promise<ModelDownloadSnapshot> => {
    const { baseUrl, token } = requireHub();
    const health = await getPrivacyModelsHealth(baseUrl, token);
    const progress = { doneBytes: health.models_done_bytes, totalBytes: health.models_total_bytes };
    if (health.models_state === "ready") {
      return health.models_present
        ? { ...progress, outcome: "ready" }
        : { ...progress, outcome: { error: t("security.model_download_unverified_models") } };
    }
    if (health.models_state === "failed") {
      return { ...progress, outcome: { error: t("security.model_download_try_later") } };
    }
    if (health.models_state === "disabled" || health.models_state === "unsupported") {
      return {
        ...progress,
        outcome: { error: health.models_error ?? t("security.model_download_unavailable") },
      };
    }
    if (health.models_state === "pending" && ++pendingPolls >= PENDING_RESUME_POLLS) {
      pendingPolls = 0;
      try {
        await preparePrivacyModels(baseUrl, token);
        prepareFailures = 0;
      } catch (err) {
        prepareFailures += 1;
        if (prepareFailures >= MAX_PREPARE_FAILURES) {
          return {
            ...progress,
            outcome: {
              error: err instanceof Error ? err.message : t("security.model_download_status_failed"),
            },
          };
        }
        // Try again on the next pending poll instead of waiting out another round.
        pendingPolls = PENDING_RESUME_POLLS - 1;
      }
    } else if (health.models_state !== "pending") {
      pendingPolls = 0;
    }
    return { ...progress, outcome: "pending" };
  },
  copy: () => ({
    downloadingTitle: t("security.model_download_downloading_title"),
    estimate: t("security.model_download_estimate"),
    readyTitle: t("security.model_download_ready_title"),
    readyBody: t("security.model_download_ready_body"),
    failedTitle: t("security.model_download_failed_title"),
    statusFailed: t("security.model_download_status_failed"),
    saveFailed: t("security.save_failed"),
  }),
});

export const isPrivacyModelDownloadActive = download.isActive;

/** Point the running download at the newest Privacy page so it refreshes after enabling. */
export const setPrivacyModelDownloadReadyHandler = download.setReadyHandler;

/** Stop polling and remove the progress toast. The backend download itself is not cancelled. */
export const cancelPrivacyModelDownload = download.cancel;

export async function startPrivacyModelDownload(
  options: StartPrivacyModelDownloadOptions,
): Promise<void> {
  if (download.isActive()) return;
  readHub = options.hub;
  await download.start({ toast: options.toast, onReady: options.onReady });
}
