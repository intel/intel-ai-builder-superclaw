import { createEffect, createMemo, createSignal, on } from "solid-js";
import { workspaceItemId, type SessionFilesSource } from "~/features/session-files";
import { t } from "../../i18n";
import type { OpenworkServerClient } from "../lib/openwork-server";

/**
 * What the Files panel does to the session page: selecting files for the next message
 * (and the file count the hybrid deep research limit checks), and deleting a file.
 * Selection keys are `projects/<path>` for a file and `projects/<path>/` for a folder.
 */
export function createSessionFilesActions(deps: {
  serverClient: () => OpenworkServerClient | null | undefined;
  serverWorkspaceId: () => string | null | undefined;
  sessionId: () => string | null | undefined;
  files: SessionFilesSource;
  selectedFiles: () => string[];
  setSelectedFiles: (next: string[]) => void;
  setLeafFiles: (paths: string[]) => void;
  prompt: () => string;
  setPrompt: (text: string) => void;
  notify: (message: string) => void;
}) {
  createEffect(on(deps.sessionId, () => deps.setSelectedFiles([]), { defer: true }));

  // Paths, not counts, so a file both listed and uploaded is counted once.
  /** The workspace's files from its listing, plus uploads since; null until a listing loads. */
  const [workspaceFiles, setWorkspaceFiles] = createSignal<ReadonlySet<string> | null>(null);
  /** Uploads before the first listing loads. */
  const [unlistedUploads, setUnlistedUploads] = createSignal<ReadonlySet<string>>(new Set());
  // Until the listing loads: the chat's list, then the count the panel row carried.
  const [knownCounts, setKnownCounts] = createSignal<ReadonlyMap<string, number>>(new Map());
  const rememberFolderCount = (key: string, count: number) => setKnownCounts((current) => new Map(current).set(key, count));
  const listedCounts = createMemo(
    () =>
      new Map(
        (deps.files.data()?.items ?? []).filter((item) => item.folder).map((item) => [`projects/${item.path}/`, item.folder?.fileCount ?? 0]),
      ),
  );

  const countByFolder = (paths: Iterable<string>) => {
    const counts = new Map<string, number>();
    for (const path of paths) {
      const parts = path.split("/");
      for (let depth = 1; depth < parts.length; depth += 1) {
        const key = `projects/${parts.slice(0, depth).join("/")}/`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return counts;
  };
  const workspaceCounts = createMemo(() => {
    const files = workspaceFiles();
    return files ? countByFolder(files) : null;
  });
  const unlistedCounts = createMemo(() => countByFolder(unlistedUploads()));

  let countsSeq = 0;
  /** Resolves true when its last listing set the counts from disk. */
  let listing: Promise<boolean> | null = null;
  // Set when the counts change during a listing: that listing's result is older, so it is dropped and one more runs.
  let relist = false;
  const listOnce = async (seq: number): Promise<boolean> => {
    const client = deps.serverClient();
    const workspaceId = deps.serverWorkspaceId()?.trim();
    if (!client || !workspaceId) return false;
    try {
      const { items } = await client.listProjects(workspaceId);
      if (seq !== countsSeq || relist) return false;
      // No upload was noted since this listing started, so it holds every upload so far.
      setWorkspaceFiles(new Set(items.flatMap((item) => (item.kind !== "dir" && item.path ? [item.path] : []))));
      setUnlistedUploads(new Set<string>());
      return true;
    } catch (error) {
      console.warn("[session-files] folder count failed", error);
      return false;
    }
  };
  /** Recounts from disk, so uploads, files another chat added and deletes are all included. One listing runs at a time. */
  const refreshFolderCounts = () => {
    if (listing) {
      relist = true;
      return;
    }
    const seq = countsSeq;
    const run = async () => {
      let counted = false;
      try {
        do {
          relist = false;
          counted = await listOnce(seq);
        } while (relist && seq === countsSeq);
      } finally {
        if (seq === countsSeq) listing = null;
      }
      return counted && seq === countsSeq;
    };
    listing = run();
  };

  /**
   * Waits for the folders in `keys` to be counted from disk; false when they could not be.
   * The limit check awaits this, so an upload estimate never decides what is sent.
   */
  const settleFolderCounts = async (keys: readonly string[]): Promise<boolean> => {
    if (!keys.some((key) => key.endsWith("/"))) return true;
    if (!listing) refreshFolderCounts();
    return (await listing) ?? false;
  };

  /** Counts an upload batch at once; the next listing from disk replaces the estimate. */
  const noteUploaded = (paths: readonly string[]) => {
    if (listing) relist = true;
    const listed = workspaceFiles();
    if (listed) setWorkspaceFiles(new Set([...listed, ...paths]));
    else setUnlistedUploads((current) => new Set([...current, ...paths]));
  };

  // Counts belong to one workspace; the page stays mounted when it changes.
  createEffect(
    on(
      deps.serverWorkspaceId,
      () => {
        countsSeq += 1;
        listing = null;
        relist = false;
        setWorkspaceFiles(null);
        setUnlistedUploads(new Set<string>());
        setKnownCounts(new Map());
      },
      { defer: true },
    ),
  );
  const selectedFolders = createMemo(() => deps.selectedFiles().filter((key) => key.endsWith("/")).join("\n"));
  const hasFolder = () => selectedFolders() !== "";
  // A new folder in the selection or a refreshed chat list (files written since) recounts.
  createEffect(
    on([deps.serverWorkspaceId, selectedFolders, deps.files.data] as const, ([, folders]) => {
      if (folders) refreshFolderCounts();
    }),
  );

  /** Files `keys` sends: each file once, each folder by the files in it. */
  const countSelected = (keys: readonly string[]) => {
    const listing = workspaceCounts();
    // Before the listing: the chat's count, plus what was uploaded since, which it may not hold yet.
    const unlisted = unlistedCounts();
    const count = (key: string) =>
      listing
        ? (listing.get(key) ?? 0)
        : (listedCounts().get(key) ?? knownCounts().get(key) ?? (unlisted.has(key) ? 0 : 1)) + (unlisted.get(key) ?? 0);
    // A selection inside a selected folder is already in that folder's count.
    const counted = keys.filter((key) => !keys.some((other) => other !== key && other.endsWith("/") && key.startsWith(other)));
    return counted.reduce((sum, key) => sum + (key.endsWith("/") ? count(key) : 1), 0);
  };

  createEffect(() => {
    deps.setLeafFiles(deps.selectedFiles().filter((key) => !key.endsWith("/")));
  });

  const toggleSelect = (key: string, fileCount?: number) => {
    if (fileCount !== undefined) rememberFolderCount(key, fileCount);
    const current = deps.selectedFiles();
    deps.setSelectedFiles(current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key]);
  };

  /** Deletes from disk after the panel's confirmation. Resolves true when it is gone. `removedFiles`: files it held. */
  const deleteFile = async (path: string, removedFiles: number): Promise<boolean> => {
    const client = deps.serverClient();
    const workspaceId = deps.serverWorkspaceId()?.trim();
    const name = path.split("/").at(-1) ?? path;
    if (!client || !workspaceId) return false;
    try {
      await client.deleteProjectItem(workspaceId, workspaceItemId(path));
    } catch (error) {
      console.warn("[session-files] delete failed", error);
      deps.notify(t("session_files.delete_failed").replace("{name}", () => name));
      return false;
    }
    deps.notify(t("session_files.deleted").replace("{name}", () => name));
    // The selection and the composer now belong to another workspace, which may hold the same path.
    if (deps.serverWorkspaceId()?.trim() !== workspaceId) return true;
    const prefix = `projects/${path}`;
    deps.setSelectedFiles(deps.selectedFiles().filter((key) => key !== prefix && !key.startsWith(`${prefix}/`)));
    // The deleted folder's own counts go; the folders above it lose its files.
    setKnownCounts((current) => {
      const next = new Map<string, number>();
      for (const [key, count] of current) {
        if (key.startsWith(`${prefix}/`)) continue;
        next.set(key, prefix.startsWith(key) ? Math.max(0, count - removedFiles) : count);
      }
      return next;
    });
    if (hasFolder()) refreshFolderCounts();
    // A composer link to the deleted upload would point at nothing.
    const link = `/workspace/${path}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const prompt = deps.prompt();
    const cleaned = prompt.replace(new RegExp(`\\[([^\\]]*)\\]\\(${link}\\)\\n?`, "g"), "").trimEnd();
    if (prompt && cleaned !== prompt.trimEnd()) deps.setPrompt(cleaned);
    return true;
  };

  return { toggleSelect, deleteFile, noteUploaded, settleFolderCounts, countSelected };
}
