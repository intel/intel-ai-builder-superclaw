import { Show } from "solid-js";
import { Files } from "lucide-solid";
import { t } from "../../i18n";
import { Tooltip } from "~/shared/ui/tooltip";

export function SessionFilesButton(props: {
  open: boolean;
  total: number;
  onToggle: () => void;
  ref?: (element: HTMLButtonElement) => void;
}) {
  return (
    <Tooltip content={t("session_files.button_tooltip")} placement="left" maxWidthClass="max-w-[180px]">
      <button
        ref={props.ref}
        type="button"
        data-testid="session-files-toggle"
        data-tour-id="session-files-toggle"
        aria-expanded={props.open}
        class={`flex h-9 items-center gap-1.5 rounded-pill border px-3 text-caption font-medium transition-colors ${
          props.open
            ? "border-dls-border-strong bg-dls-active text-dls-text"
            : "border-dls-border bg-dls-surface text-dls-secondary hover:bg-dls-hover hover:text-dls-text"
        }`}
        onClick={() => props.onToggle()}
      >
        <Files size={15} />
        <span>{t("session_files.button")}</span>
        <Show when={props.total > 0}>
          <span class="rounded-pill bg-dls-hover px-1.5 text-tiny font-semibold text-dls-text">{props.total}</span>
        </Show>
      </button>
    </Tooltip>
  );
}
