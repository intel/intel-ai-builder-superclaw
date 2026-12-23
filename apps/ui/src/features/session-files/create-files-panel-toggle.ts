import { createEffect, on } from "solid-js";
import { isFilesPanelOpen, rememberFilesPanelOpen } from "./session-files-open-state";

/**
 * Opens and closes the Files panel per chat: a new chat starts closed, and switching chats
 * restores that chat's last state. Closing returns focus to the header button.
 */
export function createFilesPanelToggle(deps: {
  sessionId: () => string | null | undefined;
  expanded: () => boolean;
  setExpanded: (open: boolean) => void;
  /** Runs when the user opens the panel, so it shows what changed on disk while it was closed. */
  onOpen?: () => void;
}) {
  let button: HTMLButtonElement | undefined;
  createEffect(on(deps.sessionId, (sessionId) => deps.setExpanded(isFilesPanelOpen(sessionId))));

  const set = (open: boolean) => {
    if (open && !deps.expanded()) deps.onOpen?.();
    deps.setExpanded(open);
    rememberFilesPanelOpen(deps.sessionId(), open);
  };

  return {
    toggle: () => set(!deps.expanded()),
    open: () => set(true),
    close: () => {
      set(false);
      queueMicrotask(() => button?.focus());
    },
    setButton: (element: HTMLButtonElement) => {
      button = element;
    },
  };
}

/** The workspace server's item id for a workspace-relative path: UTF-8, base64url. */
export function workspaceItemId(path: string): string {
  const bytes = new TextEncoder().encode(path);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
