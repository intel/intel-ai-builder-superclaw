/**
 * Asks before the window closes while setup is running (#4064). Each part of
 * the app that runs setup holds the guard under its own name; the desktop shell
 * holds window closes while any holder is active and sends
 * `SETUP_CLOSE_REQUESTED_EVENT` instead.
 */
import { createSignal } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { isTauriRuntime } from "~/shared/platform/runtime-env";
import { uiLogWarn } from "~/shared/platform/log/log";

export const SETUP_CLOSE_REQUESTED_EVENT = "superclaw://setup-close-requested";

const holders = new Set<string>();
const [guardActive, setGuardActive] = createSignal(false);

export { guardActive as setupCloseGuardActive };

function sendGuard(active: boolean): void {
  if (!isTauriRuntime()) return;
  invoke<void>("set_setup_close_guard", { active }).catch((error: unknown) => {
    uiLogWarn("setup-close-guard", "Could not update the setup close guard", {
      active,
      message: error instanceof Error ? error.message : String(error),
    });
  });
}

export function holdSetupCloseGuard(holder: string, active: boolean): void {
  if (active) holders.add(holder);
  else holders.delete(holder);
  const next = holders.size > 0;
  if (next === guardActive()) return;
  setGuardActive(next);
  sendGuard(next);
}

/** The user chose to keep setup running: ask again on the next close. */
export function rearmSetupCloseGuard(): void {
  sendGuard(guardActive());
}

export function onSetupCloseRequested(handler: () => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return Promise.resolve(() => {});
  return listen(SETUP_CLOSE_REQUESTED_EVENT, () => handler());
}
