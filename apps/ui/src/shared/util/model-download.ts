import { createSignal } from "solid-js";

// Structural subset of the app's ToastApi, so this module needs no import from app/.
type ToastTone = "success" | "info" | "error" | "warning";
type ModelDownloadToastFields = {
  title: string;
  description?: string;
  tone: ToastTone;
  dismissLabel?: string;
  durationMs?: number;
  progressPct?: number;
  persistent?: boolean;
};
export type ModelDownloadToast = {
  show(input: ModelDownloadToastFields): number;
  update(id: number, patch: Partial<ModelDownloadToastFields>): boolean;
  dismiss(id: number): void;
};

/**
 * Runs one model download in the background and reports it as a single toast.
 * Each model gets its own controller, and its state lives at module level so it
 * survives leaving the page that started it.
 */

export type ModelDownloadSnapshot = {
  doneBytes: number;
  totalBytes: number;
  outcome: "pending" | "ready" | { error: string };
};

export type ModelDownloadCopy = {
  downloadingTitle: string;
  estimate: string;
  readyTitle: string;
  readyBody: string;
  failedTitle: string;
  statusFailed: string;
  saveFailed: string;
};

export type ModelDownloadConfig = {
  // Asks the backend to begin; a throw becomes the failure toast.
  begin: () => Promise<void>;
  // One poll of the backend; a throw counts as a failed poll.
  read: () => Promise<ModelDownloadSnapshot>;
  copy: () => ModelDownloadCopy;
  // Consecutive failed polls before giving up. Defaults to 15.
  maxConsecutiveFailures?: number;
};

export type StartModelDownloadOptions = {
  toast: ModelDownloadToast;
  // Runs once the model is verified. False means it failed to save.
  onReady: () => Promise<boolean>;
  // Runs once with the message when the download ends in failure.
  onFailed?: (error: string) => void;
};

export type ModelDownloadController = {
  start: (options: StartModelDownloadOptions) => Promise<void>;
  isActive: () => boolean;
  // Brings the progress toast back if the user dismissed it while the download runs.
  reveal: () => void;
  // Points the running download at the newest page so it refreshes after finishing.
  setReadyHandler: (onReady: () => Promise<boolean>) => void;
  // Stops polling and removes the progress toast. The backend download is not cancelled.
  cancel: () => void;
};

type Run = {
  toastId: number;
  toast: ModelDownloadToast;
  onReady: () => Promise<boolean>;
  onFailed?: (error: string) => void;
  timer?: ReturnType<typeof setTimeout>;
};

const POLL_INTERVAL_MS = 1000;
const MAX_CONSECUTIVE_FAILURES = 15;
const READY_TOAST_MS = 5000;

const formatMB = (bytes: number): string => `${(bytes / 1_000_000).toFixed(1)} MB`;

export function createModelDownload(config: ModelDownloadConfig): ModelDownloadController {
  let current: Run | null = null;
  // Reactive mirror of current, so controls can show they are busy.
  const [active, setActive] = createSignal(false);

  const progressToast = (copy: ModelDownloadCopy) => ({
    title: copy.downloadingTitle,
    description: copy.estimate,
    tone: "info" as const,
    persistent: true,
    progressPct: 0,
  });

  const finish = (run: Run, outcome: "ready" | { error: string }): void => {
    if (current !== run) return;
    current = null;
    setActive(false);
    const copy = config.copy();
    if (outcome === "ready") {
      // Finish in place so the ring can close, spin and draw its check.
      const ready = {
        title: copy.readyTitle,
        description: copy.readyBody,
        tone: "success" as const,
        progressPct: 100,
        persistent: false,
        durationMs: READY_TOAST_MS,
      };
      if (!run.toast.update(run.toastId, ready)) {
        // The user dismissed the progress toast, so show the result as a new one.
        run.toast.show({ ...ready, persistent: undefined });
      }
      return;
    }
    // Replace rather than update so a dismissed toast still gets its error.
    run.toast.dismiss(run.toastId);
    run.onFailed?.(outcome.error);
    run.toast.show({
      title: copy.failedTitle,
      description: outcome.error,
      tone: "error",
      persistent: true,
    });
  };

  const poll = async (run: Run, consecutiveFailures = 0): Promise<void> => {
    const schedule = (failures: number) => {
      run.timer = setTimeout(() => void poll(run, failures), POLL_INTERVAL_MS);
    };

    try {
      const snapshot = await config.read();
      if (current !== run) return;

      const copy = config.copy();
      const { doneBytes, totalBytes } = snapshot;
      run.toast.update(run.toastId, {
        description: totalBytes > 0 ? `${formatMB(doneBytes)} / ${formatMB(totalBytes)}` : copy.estimate,
        progressPct: totalBytes > 0 ? Math.min(99, (doneBytes / totalBytes) * 100) : 0,
      });

      if (snapshot.outcome === "ready") {
        const saveHandler = run.onReady;
        const saved = await saveHandler();
        // A page mounted during the save registered a newer handler; refresh it too.
        if (saved && run.onReady !== saveHandler) await run.onReady();
        finish(run, saved ? "ready" : { error: copy.saveFailed });
        return;
      }
      if (snapshot.outcome !== "pending") {
        finish(run, snapshot.outcome);
        return;
      }
      schedule(0);
    } catch (err) {
      if (current !== run) return;
      const failures = consecutiveFailures + 1;
      if (failures >= (config.maxConsecutiveFailures ?? MAX_CONSECUTIVE_FAILURES)) {
        finish(run, { error: err instanceof Error ? err.message : config.copy().statusFailed });
        return;
      }
      schedule(failures);
    }
  };

  return {
    isActive: active,
    reveal: () => {
      if (!current || current.toast.update(current.toastId, {})) return;
      current.toastId = current.toast.show(progressToast(config.copy()));
    },
    setReadyHandler: (onReady) => {
      if (current) current.onReady = onReady;
    },
    cancel: () => {
      if (!current) return;
      if (current.timer !== undefined) clearTimeout(current.timer);
      current.toast.dismiss(current.toastId);
      current = null;
      setActive(false);
    },
    start: async (options) => {
      if (current) return;
      const copy = config.copy();
      const run: Run = {
        toastId: options.toast.show(progressToast(copy)),
        toast: options.toast,
        onReady: options.onReady,
        onFailed: options.onFailed,
      };
      current = run;
      setActive(true);

      try {
        await config.begin();
      } catch (err) {
        finish(run, { error: err instanceof Error ? err.message : copy.statusFailed });
        return;
      }
      if (current !== run) return;
      void poll(run);
    },
  };
}
