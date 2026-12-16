import { Show } from "solid-js";

import { AlertCircle, CheckCircle2, Info, X } from "lucide-solid";

import Button from "./button";
import CircularProgress from "./circular-progress";

export type StatusToastProps = {
  open: boolean;
  title: string;
  description?: string | null;
  tone?: "success" | "info" | "error" | "warning";
  actionLabel?: string;
  onAction?: () => void;
  dismissLabel?: string;
  onDismiss: () => void;
  durationMs?: number;
  // Time already spent when the toast is mounted again after leaving the stack.
  elapsedMs?: number;
  paused?: boolean;
  compact?: boolean;
  // 0-100 swaps the tone icon for a progress ring; 100 shows the check.
  progressPct?: number;
  "data-testid"?: string;
};

export default function StatusToast(props: StatusToastProps) {
  const tone = () => props.tone ?? "info";
  const accent = () =>
    tone() === "success"
      ? "bg-dls-success-dot"
      : tone() === "error"
        ? "bg-dls-danger-dot"
        : tone() === "warning"
          ? "bg-dls-warning-dot"
          : "bg-dls-info-dot";

  return (
    <Show when={props.open}>
      <div
        data-testid={props["data-testid"]}
        role={tone() === "error" ? "alert" : "status"}
        class="relative w-full max-w-[24rem] overflow-hidden rounded-shell border border-dls-border bg-dls-surface-solid font-sans shadow-[var(--dls-card-shadow)] backdrop-blur-xl"
      >
        <div
          class={`flex gap-3 px-4 py-4 ${
            props.description?.trim() || (props.actionLabel && props.onAction)
              ? "items-start"
              : "items-center"
          }`}
        >
          <div
            class={`flex h-10 w-10 shrink-0 items-center justify-center rounded-card border ${
              tone() === "success"
                ? "border-dls-success-border bg-dls-success-bg text-dls-success-text"
                : tone() === "error"
                  ? "border-dls-danger-border bg-dls-danger-bg text-dls-danger-text"
                  : tone() === "warning"
                    ? "border-dls-warning-border bg-dls-warning-bg text-dls-warning-text"
                    : "border-dls-info-border bg-dls-info-bg text-dls-info-text"
            }`.trim()}
          >
            <Show
              when={props.progressPct === undefined}
              fallback={<CircularProgress size={32} pct={props.progressPct ?? 0} done={tone() === "success" && (props.progressPct ?? 0) >= 100} />}
            >
              <Show
                when={tone() === "success"}
                fallback={
                  <Show when={tone() === "error" || tone() === "warning"} fallback={<Info size={18} />}>
                    <AlertCircle size={18} />
                  </Show>
                }
              >
                <CheckCircle2 size={18} />
              </Show>
            </Show>
          </div>

          <div class="min-w-0 flex-1">
            <div class="flex items-start justify-between gap-3">
              <div>
                <div class={`break-words text-body-lg font-medium text-dls-text ${props.compact ? "line-clamp-2" : ""}`} title={props.title}>{props.title}</div>
                <Show when={props.description?.trim()}>
                  <p class={`mt-1 break-words text-body leading-relaxed text-dls-secondary ${props.compact ? "line-clamp-2" : ""}`} title={props.description ?? undefined}>{props.description}</p>
                </Show>
              </div>

              <button
                type="button"
                onClick={props.onDismiss}
                data-testid={props["data-testid"] ? `${props["data-testid"]}-dismiss-btn` : undefined}
                class="rounded-pill p-1 text-dls-secondary transition hover:bg-dls-hover hover:text-dls-text"
                aria-label={props.dismissLabel ?? "Dismiss"}
              >
                <X size={16} />
              </button>
            </div>

            <Show when={props.actionLabel && props.onAction}>
              <div class="mt-3 flex items-center gap-2">
                <Button variant="primary" class="rounded-pill px-3 py-1.5 text-caption" onClick={() => props.onAction?.()}>
                  {props.actionLabel}
                </Button>
                <Button variant="ghost" class="rounded-pill px-3 py-1.5 text-caption" onClick={props.onDismiss}>
                  {props.dismissLabel ?? "Dismiss"}
                </Button>
              </div>
            </Show>
          </div>
        </div>
        <Show when={props.durationMs}>
          <span
            class={`absolute bottom-0 left-0 h-0.5 opacity-60 animate-toast-progress ${accent()}`}
            style={{
              "animation-duration": `${props.durationMs}ms`,
              "animation-delay": `-${props.elapsedMs ?? 0}ms`,
              "animation-play-state": props.paused ? "paused" : "running",
            }}
          />
        </Show>
      </div>
    </Show>
  );
}
