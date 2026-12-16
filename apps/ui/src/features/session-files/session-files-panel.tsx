import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { FolderOpen, FolderTree, Paperclip, Search, Sparkles, X } from "lucide-solid";
import type { SessionFileEntry, SessionFileOrigin, SessionFolderResponse } from "@different-ai/openwork-contracts/session-files";
import { t } from "../../i18n";
import ConfirmModal from "~/shared/ui/confirm-modal";
import type { SessionFilesSource } from "./create-session-files";
import {
  GROUP_CAP,
  SEARCH_THRESHOLD,
  cappedRows,
  folderEntryRow,
  folderOf,
  groupFiles,
  mergeFolderMatches,
  reachableFileCount,
  selectionKey,
  type SessionFileRow,
} from "./session-files-model";
import { SessionFilesFolderView, type LoadSessionFolder } from "./session-files-folder-view";
import { FileRow, fill, type FileRowItem } from "./session-files-row";
import { VIRTUALIZE_AT, VirtualRows, focusRow, focusSiblingRow } from "./session-files-virtual";

const GROUP_LABEL_KEY: Record<SessionFileOrigin, string> = {
  generated: "session_files.group_generated",
  attached: "session_files.group_attached",
  workspace: "session_files.group_workspace",
};

const FOLDER_SEARCH_DEBOUNCE_MS = 250;
/** Folder searches in flight at once; each one walks the chat's history on the server. */
const FOLDER_SEARCH_CONCURRENCY = 4;

const GROUP_ICON: Record<SessionFileOrigin, typeof Sparkles> = {
  generated: Sparkles,
  attached: Paperclip,
  workspace: FolderTree,
};

export type SessionFilesPanelProps = {
  files: SessionFilesSource;
  connected: boolean;
  sessionId: string | null | undefined;
  obsidianAvailable: boolean;
  selectedKeys: readonly string[];
  isPreviewable: (name: string) => boolean;
  onPreview: (path: string) => void;
  onReveal: (path: string, kind: "file" | "folder") => void;
  onOpenInObsidian: (path: string) => void;
  /** `fileCount`: the files the deleted row held. */
  onDelete: (path: string, fileCount: number) => Promise<boolean>;
  /** `fileCount`: the files below a folder, for the selection limit. */
  onToggleSelect: (key: string, fileCount?: number) => void;
  onAttachFiles: () => void;
  onOpenWorkspaceInExplorer: () => void;
  onClose: () => void;
  ref?: (element: HTMLElement) => void;
};

function rowItem(row: SessionFileRow): FileRowItem {
  return {
    path: row.path,
    name: row.name,
    kind: row.kind,
    type: row.type,
    folderPath: row.folderPath,
    changed: row.changed,
    protected: row.protected,
    folder: row.folder,
    isCopy: row.kind === "folder" && row.origin === "attached",
  };
}

export function SessionFilesPanel(props: SessionFilesPanelProps) {
  let scrollElement: HTMLDivElement | undefined;
  let searchInput: HTMLInputElement | undefined;
  let panelElement: HTMLElement | undefined;
  const [query, setQuery] = createSignal("");
  const [expanded, setExpanded] = createSignal<ReadonlySet<SessionFileOrigin>>(new Set());
  const [pendingDelete, setPendingDelete] = createSignal<SessionFileRow | null>(null);
  const [deleting, setDeleting] = createSignal<ReadonlySet<string>>(new Set());
  /** `copy`: the folder is the workspace copy of an uploaded folder. */
  const [openFolder, setOpenFolder] = createSignal<{ root: string; path: string; copy: boolean } | null>(null);
  const [folderVersion, setFolderVersion] = createSignal(0);
  const folderView = (): { root: string; path: string; copy: boolean; load: LoadSessionFolder } | null => {
    const folder = openFolder();
    return folder ? { ...folder, load: props.files.loadFolder } : null;
  };

  createEffect(
    on(
      () => props.sessionId,
      () => {
        setQuery("");
        setExpanded(new Set<SessionFileOrigin>());
        setPendingDelete(null);
        setOpenFolder(null);
      },
      { defer: true },
    ),
  );

  // Leaving a folder puts focus back on its row; leaving it to search all files puts focus in the search box.
  let focusSearchOnExit = false;
  createEffect(
    on(openFolder, (current, previous) => {
      if (current || !previous) return;
      const toSearch = focusSearchOnExit;
      focusSearchOnExit = false;
      queueMicrotask(() => {
        if (toSearch || !focusRow(panelElement, previous.root)) searchInput?.focus();
      });
    }, { defer: true }),
  );

  const items = () => props.files.data()?.items ?? [];
  const searchVisible = () => reachableFileCount(items()) > SEARCH_THRESHOLD;
  const activeQuery = () => (searchVisible() ? query().trim() : "");

  // A refresh can change what an open folder holds.
  createEffect(on(() => props.files.data(), () => setFolderVersion((version) => version + 1), { defer: true }));

  // Files inside the chat's folders are not rows; the server searches them by name or path.
  const [debouncedQuery, setDebouncedQuery] = createSignal("");
  const [folderMatches, setFolderMatches] = createSignal<SessionFileRow[]>([]);
  /** `failed`: some folders could not be searched. `truncated`: a folder had more matches than it returned. */
  const [folderSearch, setFolderSearch] = createSignal({ failed: false, truncated: false });
  let folderSearchSeq = 0;
  // A closed panel stops queued folder searches.
  onCleanup(() => {
    folderSearchSeq += 1;
  });
  const clearFolderMatches = () => {
    folderSearchSeq += 1;
    setFolderMatches([]);
    setFolderSearch({ failed: false, truncated: false });
  };
  createEffect(
    on(activeQuery, (value) => {
      clearFolderMatches();
      setDebouncedQuery("");
      const timer = setTimeout(() => setDebouncedQuery(value), value ? FOLDER_SEARCH_DEBOUNCE_MS : 0);
      onCleanup(() => clearTimeout(timer));
    }),
  );
  const searchableFolders = createMemo(() => items().filter((item) => item.kind === "folder" && item.folder));
  const searchFolders = async (q: string, folders: readonly SessionFileEntry[], load: LoadSessionFolder) => {
    const seq = ++folderSearchSeq;
    const stale = () => seq !== folderSearchSeq || q !== activeQuery();
    const results: PromiseSettledResult<SessionFolderResponse>[] = [];
    const run = async (index: number) => {
      const folder = folders[index];
      if (folder) [results[index]] = await Promise.allSettled([load(folder.path, { q })]);
    };
    // The first request builds the server's activity cache that the rest reuse.
    await run(0);
    let next = 1;
    const work = async () => {
      while (next < folders.length && !stale()) await run(next++);
    };
    await Promise.all(Array.from({ length: FOLDER_SEARCH_CONCURRENCY }, work));
    if (stale()) return;
    setFolderMatches(
      results.flatMap((result, index) =>
        result.status === "fulfilled" ? result.value.entries.map((entry) => folderEntryRow(entry, folders[index]?.origin ?? "attached")) : [],
      ),
    );
    setFolderSearch({
      failed: results.some((result) => result.status === "rejected"),
      truncated: results.some((result) => result.status === "fulfilled" && result.value.truncated),
    });
  };
  const retryFolderSearch = () => void searchFolders(debouncedQuery(), searchableFolders(), props.files.loadFolder);
  createEffect(
    on([debouncedQuery, searchableFolders, () => props.files.loadFolder] as const, ([q, folders, load]) => {
      if (!q || !folders.length) {
        clearFolderMatches();
        return;
      }
      void searchFolders(q, folders, load);
    }),
  );

  const groups = createMemo(() => {
    const q = activeQuery();
    const listed = groupFiles(items(), q);
    return q ? mergeFolderMatches(listed, folderMatches()) : listed;
  });
  // A folder just uploaded is selected before the chat's history lists it; it stays removable here.
  const pendingSelections = createMemo(() => {
    const listed = new Set(items().map(selectionKey));
    return props.selectedKeys.filter((key) => !listed.has(key));
  });
  const selectionName = (key: string) => key.replace(/^projects\//, "").replace(/\/$/, "").split("/").at(-1) ?? key;
  const selected = createMemo(() => new Set(props.selectedKeys));

  const toggleExpanded = (id: SessionFileOrigin) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const open = (row: SessionFileRow) => {
    if (row.kind === "folder") {
      const current = openFolder();
      if (current) setOpenFolder({ ...current, path: row.path });
      else if (row.folder) setOpenFolder({ root: row.path, path: row.path, copy: row.origin === "attached" });
      else props.onReveal(row.path, "folder");
      return;
    }
    if (props.isPreviewable(row.name)) props.onPreview(row.path);
    else props.onReveal(row.path, "file");
  };

  const confirmDelete = async (row: SessionFileRow) => {
    setPendingDelete(null);
    setDeleting((current) => new Set(current).add(row.path));
    try {
      if (await props.onDelete(row.path, row.kind === "file" ? 1 : (row.fileCount ?? 0))) {
        if (openFolder()?.root === row.path) setOpenFolder(null);
        setFolderVersion((version) => version + 1);
        await props.files.refresh();
      }
    } finally {
      setDeleting((current) => {
        const next = new Set(current);
        next.delete(row.path);
        return next;
      });
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    // Keys from the delete confirmation bubble here through its Portal; they belong to the dialog.
    if (event.defaultPrevented || pendingDelete()) return;
    if (event.key === "Escape") {
      event.preventDefault();
      const folder = openFolder();
      if (!folder) props.onClose();
      else if (folder.path === folder.root) setOpenFolder(null);
      else setOpenFolder({ ...folder, path: folderOf(folder.path) });
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
      const input = openFolder() ? panelElement?.querySelector<HTMLInputElement>("input[type=search]") : searchVisible() ? searchInput : null;
      if (!input) return;
      event.preventDefault();
      // The session page opens the chat's message search on Ctrl+F at the window.
      event.stopPropagation();
      input.focus();
      return;
    }
    focusSiblingRow(panelElement, event);
  };

  const renderRow = (row: SessionFileRow, rowQuery = activeQuery(), showFolder = Boolean(rowQuery)) => (
    <FileRow
      item={rowItem(row)}
      query={rowQuery}
      showFolder={showFolder}
      selected={selected().has(selectionKey(row))}
      canSelect
      canOpenInObsidian={props.obsidianAvailable && row.type === "doc" && /\.(md|mdx|markdown)$/i.test(row.name)}
      deleting={deleting().has(row.path)}
      onOpen={() => open(row)}
      onToggleSelect={() => props.onToggleSelect(selectionKey(row), row.fileCount)}
      onOpenInObsidian={() => props.onOpenInObsidian(row.path)}
      onReveal={() => props.onReveal(row.path, row.kind)}
      onDelete={() => {
        if (!deleting().has(row.path)) setPendingDelete(row);
      }}
    />
  );

  const deleteMessage = (row: SessionFileRow) => {
    if (row.kind === "file") return fill("workspace_files.delete_file_message", { name: row.name });
    if (row.origin === "attached") {
      return row.fileCount
        ? fill("session_files.delete_copy_message", { name: row.name, count: row.fileCount.toLocaleString() })
        : fill("session_files.delete_copy_message_no_count", { name: row.name });
    }
    if (!row.fileCount) return fill("workspace_files.delete_folder_message_empty", { name: row.name });
    return fill("workspace_files.delete_folder_message", { name: row.name, count: row.fileCount.toLocaleString() });
  };
  const deleteTitle = (row: SessionFileRow) => {
    if (row.kind === "file") return t("workspace_files.delete_file_title");
    return row.origin === "attached" ? t("session_files.delete_copy_title") : t("workspace_files.delete_folder_title");
  };

  return (
    <aside
      ref={(element) => {
        panelElement = element;
        props.ref?.(element);
      }}
      data-testid="session-files-panel"
      aria-label={t("session_files.title")}
      class="relative flex h-full w-full flex-col overflow-hidden rounded-shell border border-dls-border bg-dls-sidebar"
      onKeyDown={onKeyDown}
    >
      <div class="flex items-center gap-2 px-3 pb-2 pt-3">
        <h2 class="text-caption font-semibold text-dls-text">{t("session_files.title")}</h2>
        <Show when={props.files.total() > 0}>
          <span class="rounded-pill bg-dls-hover px-1.5 text-tiny font-medium text-dls-secondary">{props.files.total()}</span>
        </Show>
        <button
          type="button"
          class="ml-auto flex h-7 w-7 items-center justify-center rounded-pill text-dls-secondary transition-colors hover:bg-dls-hover hover:text-dls-text"
          aria-label={t("session_files.close")}
          title={t("session_files.close")}
          onClick={() => props.onClose()}
        >
          <X size={14} />
        </button>
      </div>

      <Show when={pendingSelections().length > 0}>
        <div class="mx-3 mb-2 flex flex-wrap items-center gap-1" data-testid="session-files-pending">
          <span class="text-label text-dls-secondary">{t("session_files.pending_selection")}</span>
          <For each={pendingSelections()}>
            {(key) => (
              <span class="flex max-w-full items-center gap-1 rounded-pill bg-dls-hover px-2 py-0.5 text-label text-dls-text">
                <span class="min-w-0 truncate" title={key.replace(/^projects\//, "")}>{selectionName(key)}</span>
                <button
                  type="button"
                  class="flex h-4 w-4 shrink-0 items-center justify-center rounded-pill text-dls-secondary hover:text-dls-text"
                  aria-label={fill("session_files.remove_selection", { name: selectionName(key) })}
                  title={fill("session_files.remove_selection", { name: selectionName(key) })}
                  onClick={() => props.onToggleSelect(key)}
                >
                  <X size={10} />
                </button>
              </span>
            )}
          </For>
        </div>
      </Show>

      <Show when={folderView()} fallback={
        <>
          <Show when={searchVisible()}>
            <label class="mx-3 mb-2 flex items-center gap-2 rounded-control border border-dls-border bg-dls-surface px-2 py-1.5">
              <Search size={13} class="shrink-0 text-dls-secondary" />
              <input
                ref={searchInput}
                type="search"
                value={query()}
                placeholder={t("session_files.search_placeholder")}
                aria-label={t("session_files.search_label")}
                class="min-w-0 flex-1 bg-transparent text-caption text-dls-text outline-none placeholder:text-dls-muted"
                onInput={(event) => setQuery(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && query()) {
                    event.preventDefault();
                    setQuery("");
                  }
                }}
              />
            </label>
          </Show>
          <Show when={activeQuery() && folderSearch().failed}>
            <p class="mx-3 mb-2 text-label text-dls-danger-text">
              {t("session_files.folder_search_failed")}{" "}
              <button type="button" class="underline" onClick={retryFolderSearch}>{t("session_files.retry")}</button>
            </p>
          </Show>
          <Show when={activeQuery() && folderSearch().truncated}>
            <p class="mx-3 mb-2 text-tiny text-dls-secondary">
              {fill("session_files.truncated", { count: folderMatches().length.toLocaleString() })}
            </p>
          </Show>

          <div ref={scrollElement} class="relative min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
            <div>
              <Show when={props.connected} fallback={<p class="px-2 py-2 text-label text-dls-secondary">{t("session_files.disconnected")}</p>}>
                <Show when={props.sessionId?.trim()} fallback={<p class="px-2 py-2 text-label text-dls-secondary">{t("session_files.empty")}</p>}>
                <Show when={!props.files.error() || props.files.data()} fallback={
                  <div class="px-2 py-2 text-label text-dls-danger-text">
                    {t("session_files.load_failed")}{" "}
                    <button type="button" class="underline" onClick={() => void props.files.refresh()}>{t("session_files.retry")}</button>
                  </div>
                }>
                  <Show when={props.files.data()} fallback={<p class="px-2 py-2 text-label text-dls-secondary">{t("session_files.loading")}</p>}>
                    <Show when={items().length > 0} fallback={<p class="px-2 py-2 text-label text-dls-secondary">{t("session_files.empty")}</p>}>
                      <Show when={groups().length > 0} fallback={<p class="px-2 py-2 text-label text-dls-secondary">{t("session_files.no_matches")}</p>}>
                        <For each={groups()}>
                          {(group) => {
                            const isExpanded = () => expanded().has(group.id);
                            const visible = () => cappedRows(group.rows, isExpanded());
                            return (
                              <section aria-label={t(GROUP_LABEL_KEY[group.id])} class="mb-2">
                                <h3 class="sticky top-0 z-10 flex items-center gap-1.5 bg-dls-sidebar px-2 py-1.5 text-label font-semibold uppercase tracking-wider text-dls-secondary">
                                  {(() => {
                                    const Icon = GROUP_ICON[group.id];
                                    return <Icon size={12} class="shrink-0" aria-hidden="true" />;
                                  })()}
                                  {t(GROUP_LABEL_KEY[group.id])}
                                  <span class="font-medium normal-case">{group.rows.length}</span>
                                </h3>
                                <Show
                                  when={isExpanded() && group.rows.length > VIRTUALIZE_AT}
                                  fallback={<For each={visible()}>{(row) => renderRow(row)}</For>}
                                >
                                  <VirtualRows items={group.rows} scrollElement={() => scrollElement}>
                                    {(row) => renderRow(row)}
                                  </VirtualRows>
                                </Show>
                                <Show when={group.rows.length > GROUP_CAP}>
                                  <div class="flex items-center justify-between px-2 pt-1">
                                    <button
                                      type="button"
                                      class="rounded-control px-1 py-0.5 text-label font-medium text-dls-link hover:bg-dls-hover"
                                      onClick={() => toggleExpanded(group.id)}
                                    >
                                      {isExpanded()
                                        ? t("session_files.show_fewer")
                                        : fill("session_files.show_all", { count: group.rows.length.toLocaleString() })}
                                    </button>
                                    <Show when={!isExpanded()}>
                                      <span class="text-tiny text-dls-secondary">
                                        {fill("session_files.shown_count", { shown: GROUP_CAP, count: group.rows.length.toLocaleString() })}
                                      </span>
                                    </Show>
                                  </div>
                                </Show>
                              </section>
                            );
                          }}
                        </For>
                      </Show>
                    </Show>
                  </Show>
                </Show>
                </Show>
              </Show>
            </div>
          </div>
        </>
      }>
        {(folder) => (
          <SessionFilesFolderView
            rootPath={folder().root}
            path={folder().path}
            origin={folder().copy ? "attached" : "workspace"}
            version={folderVersion()}
            loadFolder={folder().load}
            onNavigate={(path) => setOpenFolder(path ? { root: folder().root, path, copy: folder().copy } : null)}
            onSearchAll={searchVisible() ? (text) => {
              focusSearchOnExit = true;
              setOpenFolder(null);
              setQuery(text);
            } : undefined}
            renderRow={renderRow}
          />
        )}
      </Show>

      <div class="flex items-center gap-1 border-t border-dls-border px-2 py-2">
        <button
          type="button"
          class="flex items-center gap-1.5 rounded-control px-2 py-1 text-label font-medium text-dls-secondary transition-colors hover:bg-dls-hover hover:text-dls-text"
          onClick={() => props.onAttachFiles()}
        >
          <Paperclip size={13} />
          {t("session_files.attach")}
        </button>
        <button
          type="button"
          class="ml-auto flex items-center gap-1.5 rounded-control px-2 py-1 text-label font-medium text-dls-secondary transition-colors hover:bg-dls-hover hover:text-dls-text"
          onClick={() => {
            const folder = folderView();
            if (folder) props.onReveal(folder.path, "folder");
            else props.onOpenWorkspaceInExplorer();
          }}
        >
          <FolderOpen size={13} />
          {folderView()?.copy ? t("session_files.open_copy_explorer") : t("session_files.open_explorer")}
        </button>
      </div>

      <Show when={pendingDelete()}>
        {(row) => (
          <Portal mount={panelElement?.ownerDocument.body}>
            <ConfirmModal
              open
              title={deleteTitle(row())}
              message={deleteMessage(row())}
              confirmLabel={t("common.delete")}
              cancelLabel={t("common.cancel")}
              variant="danger"
              data-testid="session-files-delete-confirm"
              onConfirm={() => void confirmDelete(row())}
              onCancel={() => setPendingDelete(null)}
            />
          </Portal>
        )}
      </Show>
    </aside>
  );
}
