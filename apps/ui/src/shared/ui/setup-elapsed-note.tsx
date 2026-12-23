/**
 * Elapsed time since this note mounted, with a reminder that setup can take
 * several minutes (#4064). Mount it only while setup is running.
 */
import { createSignal, onCleanup } from "solid-js";
import { t } from "~/i18n";

export function formatElapsed(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export default function SetupElapsedNote(props: { class?: string }) {
  const startedAt = Date.now();
  const [now, setNow] = createSignal(startedAt);
  const timer = setInterval(() => setNow(Date.now()), 1000);
  onCleanup(() => clearInterval(timer));
  return (
    <div data-testid="setup-elapsed-note" class={props.class ?? "text-caption text-dls-secondary"}>
      <span class="tabular-nums">
        {t("capability.setup_elapsed").replace("{elapsed}", formatElapsed((now() - startedAt) / 1000))}
      </span>{" "}
      {t("capability.setup_elapsed_hint")}
    </div>
  );
}
