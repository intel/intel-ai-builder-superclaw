import { Show } from "solid-js";

import { t } from "../../../i18n";
import type { RunPhase, StallStage } from "../../pages/session.run-lifecycle";

const PULSING_PHASES: ReadonlySet<RunPhase> = new Set([
  "sending",
  "retrying",
  "thinking",
  "responding",
]);

const WARNING_BUTTON_CLASS =
  "rounded-control border border-dls-warning-border px-2 py-0.5 text-caption font-medium text-dls-warning-text transition-colors hover:bg-dls-warning-bg-strong";

export type RunStatusFooterProps = {
  phase: RunPhase;
  label: string;
  elapsedLabel: string;
  /** The live timer is for developer/debug builds only. */
  showElapsed: boolean;
  stallStage: StallStage;
  stallLabel: string | null;
  onStop: () => void;
  ref?: (el: HTMLDivElement) => void;
};

export function RunStatusFooter(props: RunStatusFooterProps) {
  return (
    <div class="flex justify-start pl-2" ref={(el) => props.ref?.(el)}>
      <div class="w-full max-w-[760px]">
        <div class="ml-3 mt-3">
          <div role="status" aria-live="polite" class="sr-only">
            {props.stallStage === "hard"
              ? t("session.run_stall_hard_announce")
              : props.stallStage === "soft"
                ? t("session.run_stall_soft_announce")
                : props.label}
          </div>
          <div
            aria-hidden="true"
            class={`flex items-center gap-2 text-caption py-1 ${props.phase === "error" ? "text-dls-danger-text" : "text-dls-secondary"}`}
          >
            <span
              class={`truncate ${PULSING_PHASES.has(props.phase) ? "animate-pulse" : ""}`}
            >
              {props.label}
            </span>
            <Show when={props.showElapsed}>
              <span class="text-tiny text-dls-subtle ml-auto shrink-0">
                {props.elapsedLabel}
              </span>
            </Show>
          </div>
          <Show when={props.stallStage === "soft" && props.stallLabel}>
            <div aria-hidden="true" class="text-tiny text-dls-secondary pb-1">{props.stallLabel}</div>
          </Show>
          <Show when={props.stallStage === "hard" && props.stallLabel}>
            <div class="mt-1 flex items-center gap-2 rounded-control border border-dls-warning-border bg-dls-warning-bg px-2 py-1.5 text-caption text-dls-warning-text">
              <span aria-hidden="true" class="min-w-0 flex-1">{props.stallLabel}</span>
              <button type="button" class={WARNING_BUTTON_CLASS} onClick={() => props.onStop()}>
                {t("session.run_stall_stop")}
              </button>
            </div>
          </Show>
        </div>
      </div>
    </div>
  );
}
