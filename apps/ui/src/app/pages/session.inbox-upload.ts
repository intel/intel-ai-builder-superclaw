import type { OpenworkServerClient } from "../lib/openwork-server";
import type { WorkspaceInfo } from "../lib/tauri";
import { isTauriRuntime, isWindowsPlatform } from "../utils";

export type UploadedInboxFile = { name: string; path: string };

/**
 * Reactive values arrive as thunks so the controller reads them when a user
 * action runs rather than when it is created. The panel/selection setters are
 * passed in because the session page owns that UI state.
 */
type InboxUploadDeps = {
  serverClient: () => OpenworkServerClient | null | undefined;
  serverWorkspaceId: () => string | null | undefined;
  workspaces: () => WorkspaceInfo[];
  /** Bumped to make the Files panel re-read the chat's files. */
  bumpInboxVersion: () => void;
  setSelectedFiles: (update: (previous: string[]) => string[]) => void;
  /** Adds a batch to the selected folders' file counts, so the folder counts every file uploaded so far. */
  noteUploaded: (paths: string[]) => void;
  notify: (message: string) => void;
};

type InboxUploadController = {
  upload: (
    files: File[],
    options?: { notify?: boolean },
  ) => Promise<UploadedInboxFile[]>;
  revealWorkspaceInFinder: (workspaceId: string) => Promise<void>;
};

/**
 * For a folder upload (several files sharing one top-level directory) select
 * just that folder, so a large tree does not flood the context window with
 * individual paths.
 */
function selectionKeyForUpload(
  uploaded: UploadedInboxFile[],
  fromFolder: boolean,
): string | null {
  const topDirs = new Set(
    uploaded.map((file) => file.path.split("/")[0]).filter(Boolean),
  );
  // A folder upload arrives in batches; a one-file batch still belongs to its folder. The server
  // can strip a leading folder name such as `workspace/`, so a folder needs a directory left in the path.
  const inFolder = uploaded.every((file) => file.path.includes("/"));
  if (topDirs.size === 1 && inFolder && (uploaded.length > 1 || fromFolder)) {
    return `projects/${[...topDirs][0]}/`;
  }
  const single = uploaded.length === 1 ? uploaded[0] : undefined;
  if (single) return `projects/${single.path}`;
  // Several files across different directories: do not auto-select.
  return null;
}

export function createInboxUpload(
  deps: InboxUploadDeps,
): InboxUploadController {
  const upload = async (
    files: File[],
    options?: { notify?: boolean },
  ): Promise<UploadedInboxFile[]> => {
    const shouldNotify = options?.notify ?? true;
    const client = deps.serverClient();
    const workspaceId = deps.serverWorkspaceId()?.trim() ?? "";
    if (!client || !workspaceId) {
      if (shouldNotify) {
        deps.notify("Connect to the SuperClaw server to upload files.");
      }
      return [];
    }
    if (!files.length) return [];

    const label =
      files.length === 1 ? (files[0]?.name ?? "file") : `${files.length} files`;
    if (shouldNotify) deps.notify(`Uploading ${label}...`);

    try {
      const uploaded: UploadedInboxFile[] = [];
      for (const file of files) {
        const relativePath = file.webkitRelativePath?.trim();
        const result = await client.uploadInbox(
          workspaceId,
          file,
          relativePath ? { path: relativePath } : undefined,
        );
        const path = result.path?.trim() || file.name;
        uploaded.push({ name: file.name || path, path });
      }
      if (shouldNotify) {
        const summary = uploaded
          .map((file) => file.name)
          .filter(Boolean)
          .join(", ");
        deps.notify(
          summary ? `Added to workspace: ${summary}` : "Added to workspace.",
        );
      }

      if (uploaded.length > 0) {
        deps.bumpInboxVersion();
        const fromFolder = files.every((file) => file.webkitRelativePath?.includes("/"));
        const key = selectionKeyForUpload(uploaded, fromFolder);
        deps.noteUploaded(uploaded.map((file) => file.path));
        if (key) {
          deps.setSelectedFiles((previous) =>
            previous.includes(key) ? previous : [...previous, key],
          );
        }
      }

      return uploaded;
    } catch (error) {
      if (shouldNotify) {
        deps.notify(
          error instanceof Error ? error.message : "Upload failed",
        );
      }
      return [];
    }
  };

  const revealWorkspaceInFinder = async (workspaceId: string) => {
    const workspace =
      deps.workspaces().find((entry) => entry.id === workspaceId) ?? null;
    if (!workspace || workspace.workspaceType !== "local") return;
    const target = workspace.path?.trim() ?? "";
    if (!target) {
      deps.notify("Workspace path is unavailable.");
      return;
    }
    if (!isTauriRuntime()) {
      deps.notify("Reveal is available in the desktop app.");
      return;
    }
    try {
      const { openPath, revealItemInDir } = await import(
        "@tauri-apps/plugin-opener"
      );
      if (isWindowsPlatform()) {
        await openPath(target);
      } else {
        await revealItemInDir(target);
      }
    } catch (error) {
      deps.notify(
        error instanceof Error ? error.message : "Unable to reveal workspace",
      );
    }
  };

  return { upload, revealWorkspaceInFinder };
}
