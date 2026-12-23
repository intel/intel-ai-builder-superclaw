import { createEffect, createSignal, on, onCleanup } from "solid-js";
import type { SessionFilesResponse } from "@different-ai/openwork-contracts/session-files";
import type { OpenworkServerClient } from "~/shared/platform/transport/openwork-server.client";
import type { LoadSessionFolder } from "./session-files-folder-view";

/** A chat writes files in bursts; one reload after the burst settles is enough. */
const ACTIVITY_DEBOUNCE_MS = 1_500;

export type SessionFilesSource = {
  data: () => SessionFilesResponse | null;
  loading: () => boolean;
  error: () => boolean;
  /** Badge count: each file once, an attached folder once. */
  total: () => number;
  refresh: () => Promise<void>;
  loadFolder: LoadSessionFolder;
};

/**
 * The current chat's file list from the workspace server. Reloads when the chat changes,
 * and shortly after `activity` changes (new messages, a run finishing).
 */
export function createSessionFiles(deps: {
  client: () => OpenworkServerClient | null | undefined;
  workspaceId: () => string | null | undefined;
  sessionId: () => string | null | undefined;
  activity: () => unknown;
}): SessionFilesSource {
  const [data, setData] = createSignal<SessionFilesResponse | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal(false);
  let requestSeq = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const refresh = async () => {
    const client = deps.client();
    const workspaceId = deps.workspaceId()?.trim();
    const sessionId = deps.sessionId()?.trim();
    const seq = ++requestSeq;
    if (!client || !workspaceId || !sessionId) {
      setData(null);
      setError(false);
      return;
    }
    setLoading(true);
    // A retry or another chat shows its loading state, not the last request's failure.
    setError(false);
    try {
      const next = await client.getSessionFiles(workspaceId, sessionId);
      if (seq !== requestSeq) return;
      setData(next);
      setError(false);
    } catch (cause) {
      if (seq !== requestSeq) return;
      console.warn("[session-files] load failed", cause);
      setError(true);
    } finally {
      if (seq === requestSeq) setLoading(false);
    }
  };

  createEffect(
    on([deps.client, deps.workspaceId, deps.sessionId], () => {
      setData(null);
      void refresh();
    }),
  );

  createEffect(
    on(
      deps.activity,
      () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = undefined;
          void refresh();
        }, ACTIVITY_DEBOUNCE_MS);
      },
      { defer: true },
    ),
  );
  onCleanup(() => {
    if (timer) clearTimeout(timer);
  });

  const loadFolder: LoadSessionFolder = async (path, options) => {
    const client = deps.client();
    const workspaceId = deps.workspaceId()?.trim();
    const sessionId = deps.sessionId()?.trim();
    if (!client || !workspaceId || !sessionId) throw new Error("session_files_unavailable");
    return client.getSessionFolder(workspaceId, sessionId, path, options);
  };

  return { data, loading, error, total: () => data()?.total ?? 0, refresh, loadFolder };
}
