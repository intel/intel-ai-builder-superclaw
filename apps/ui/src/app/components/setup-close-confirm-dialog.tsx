/**
 * Shown when the user closes the window while setup is running (#4064). The
 * desktop shell holds the close and sends `SETUP_CLOSE_REQUESTED_EVENT`.
 */
import { createEffect, createSignal, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { t } from "~/i18n";
import Button from "./button";
import {
  onSetupCloseRequested,
  rearmSetupCloseGuard,
  setupCloseGuardActive,
} from "~/shared/platform/setup-close-guard";
import { exitApp } from "../capability/capability-startup-resolver.steps";

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

export default function SetupCloseConfirmDialog(props: { onCloseAnyway?: () => void }) {
  const [requested, setRequested] = createSignal(false);
  let dialogRef: HTMLDivElement | undefined;

  onMount(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    // A close sent just before setup ended still reaches here: the user only wanted to close.
    void onSetupCloseRequested(() => {
      if (setupCloseGuardActive()) setRequested(true);
      else void getCurrentWindow().close();
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    onCleanup(() => {
      disposed = true;
      unlisten?.();
    });
  });

  createEffect(() => {
    if (!setupCloseGuardActive()) setRequested(false);
  });

  createEffect(() => {
    if (!requested()) return;
    const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    onCleanup(() => {
      if (returnFocus?.isConnected) returnFocus.focus();
    });
  });

  const keepRunning = () => {
    setRequested(false);
    rearmSetupCloseGuard();
  };
  const closeAnyway = () => (props.onCloseAnyway ?? exitApp)();

  return (
    <Show when={requested()}>
      <Portal>
        <div
          class="fixed inset-0 z-[100001] dls-modal-backdrop flex items-center justify-center font-sans"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="setup-close-confirm-title"
          aria-describedby="setup-close-confirm-body"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              keepRunning();
              return;
            }
            if (event.key !== "Tab" || !dialogRef) return;
            const focusable = dialogRef.querySelectorAll<HTMLElement>(FOCUSABLE);
            if (focusable.length === 0) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first.focus();
            }
          }}
        >
          <div
            ref={(el) => {
              dialogRef = el;
              queueMicrotask(() => el.querySelector<HTMLElement>("[data-autofocus]")?.focus());
            }}
            class="w-[min(420px,92vw)] border p-5 space-y-3 dls-modal-surface"
          >
            <h3 id="setup-close-confirm-title" class="text-body-lg font-semibold text-dls-warning-text">
              {t("capability.setup_close_title")}
            </h3>
            <div id="setup-close-confirm-body" class="text-caption text-dls-secondary leading-relaxed">
              {t("capability.setup_close_body")}
            </div>
            <div class="flex items-center justify-end gap-2 pt-1">
              <Button variant="outline" class="text-caption h-8 py-0 px-4" onClick={closeAnyway}>
                {t("capability.setup_close_anyway")}
              </Button>
              <Button variant="secondary" class="text-caption h-8 py-0 px-4" data-autofocus onClick={keepRunning}>
                {t("capability.setup_close_keep")}
              </Button>
            </div>
          </div>
        </div>
      </Portal>
    </Show>
  );
}
